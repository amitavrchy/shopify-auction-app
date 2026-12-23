import { randomUUID } from "node:crypto";
import { collectUntil, shouldBlock, usageFee } from "@card-auctions/core";
import type { ShopSettings } from "@card-auctions/core";
import { emitInvoice } from "./integrations.ts";
import { enqueue } from "./outbox.ts";
import type { NewJob } from "./outbox.ts";
import { syncLot } from "./repositories/auctions.ts";
import { getShopContext } from "./repositories/shops.ts";
import { linkToken, sha256 } from "./secrets.ts";
import { dbNow, inTransaction, lockAuction } from "./tx.ts";
import type { Auction, Db, SecondChanceOffer, Settlement, Tx } from "./types.ts";
import { RuleError } from "./errors.ts";

const HOUR = 3_600_000;

export async function lockSettlement(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "Settlement" WHERE id = ${id} FOR UPDATE`;
  return tx.settlement.findUnique({ where: { id }, include: { items: true } });
}

async function startInvoicing(tx: Tx, settlement: Pick<Settlement, "id" | "shopId">) {
  await tx.settlement.update({ where: { id: settlement.id }, data: { status: "INVOICING" } });
  await enqueue(tx, [{
    shopId: settlement.shopId, type: "CREATE_INVOICE",
    payload: { settlementId: settlement.id }, key: settlement.id,
  }]);
}

/** Puts a won lot on the bidder's invoice (BUILD_SPEC 12, steps 1 and 2). Safe to repeat. */
export function settleWin(db: Db, auctionId: string): Promise<void> {
  return inTransaction(db, async (tx) => {
    const auction = await lockAuction(tx, auctionId);
    if (!auction?.winnerBidderId || auction.hammerPrice === null) return;
    if (await tx.settlementItem.findFirst({ where: { auctionId } })) return;
    const { shopId, winnerBidderId: bidderId, isTest } = auction;
    const now = await dbNow(tx);
    const ctx = await getShopContext(tx, shopId);
    const boughtNow = auction.outcome === "BOUGHT_NOW";
    const lastLot = auction.eventId
      ? await tx.auction.aggregate({
          where: { eventId: auction.eventId, status: { in: ["SCHEDULED", "LIVE", "ENDED"] } },
          _max: { endsAt: true },
        })
      : null;
    const until = collectUntil({
      kind: boughtNow ? "BUY_NOW" : auction.eventId ? "EVENT" : "SINGLE",
      now: now.getTime(), canCombine: ctx.can("COMBINED_CHECKOUT"),
      combineWindowHours: ctx.settings.combineWindowHours, eventGraceMinutes: ctx.settings.eventGraceMinutes,
      eventLastLotEndsAt: lastLot?._max.endsAt?.getTime() ?? null,
    });
    const item = {
      auctionId, price: auction.hammerPrice, premiumBps: auction.buyersPremiumBps,
      source: boughtNow ? ("BUY_NOW" as const) : ("WIN" as const),
    };
    const base = { shopId, bidderId, isTest, currency: ctx.shop.currency };

    if (until <= now.getTime()) {
      const settlement = await tx.settlement.create({
        data: { ...base, collectUntil: now, status: "INVOICING", items: { create: item } },
      });
      return startInvoicing(tx, settlement);
    }
    // One bidder's wins are added one at a time, so they share one settlement.
    await tx.$queryRaw`SELECT id FROM "Bidder" WHERE id = ${bidderId} FOR NO KEY UPDATE`;
    const open = await tx.settlement.findFirst({
      where: { shopId, bidderId, isTest, status: "COLLECTING" }, select: { id: true },
    });
    const collecting = open && (await lockSettlement(tx, open.id));
    if (collecting?.status === "COLLECTING") {
      await tx.settlement.update({
        where: { id: collecting.id },
        data: {
          items: { create: item },
          // An event keeps the invoice open until its last lot; single wins do not extend it.
          ...(auction.eventId && until > collecting.collectUntil.getTime()
            ? { collectUntil: new Date(until) } : {}),
        },
      });
    } else {
      await tx.settlement.create({ data: { ...base, collectUntil: new Date(until), items: { create: item } } });
    }
  });
}

export function invoiceDueSettlements(db: Db, limit = 50): Promise<number> {
  return inTransaction(db, async (tx) => {
    const due = await tx.$queryRaw<{ id: string; shopId: string }[]>`
      SELECT id, "shopId" FROM "Settlement"
      WHERE status = 'COLLECTING' AND "collectUntil" <= clock_timestamp()
      ORDER BY "collectUntil" LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
    for (const settlement of due) await startInvoicing(tx, settlement);
    return due.length;
  });
}

/** "Pay now" on My bids: stops waiting for more wins. */
export function payNow(db: Db, bidderId: string): Promise<{ invoiceUrl: string | null; started: number }> {
  return inTransaction(db, async (tx) => {
    const open = await tx.settlement.findMany({ where: { bidderId, status: "COLLECTING" }, select: { id: true } });
    let started = 0;
    for (const { id } of open) {
      const settlement = await lockSettlement(tx, id);
      if (settlement?.status !== "COLLECTING") continue;
      await startInvoicing(tx, settlement);
      started += 1;
    }
    const invoiced = await tx.settlement.findFirst({
      where: { bidderId, status: "INVOICED" }, orderBy: { dueAt: "asc" }, select: { invoiceUrl: true },
    });
    return { invoiceUrl: invoiced?.invoiceUrl ?? null, started };
  });
}

/** How many reminders are already in the past for this deadline, so they are skipped. */
function pastReminders(settings: ShopSettings, dueAt: Date, now: Date): number {
  return settings.reminderHoursBeforeDue.filter((h) => dueAt.getTime() - h * HOUR <= now.getTime()).length;
}

export function markInvoiced(db: Db, settlementId: string, invoiceUrl: string | null) {
  return inTransaction(db, async (tx) => {
    const settlement = await lockSettlement(tx, settlementId);
    if (settlement?.status !== "INVOICING") return;
    const { settings } = await getShopContext(tx, settlement.shopId);
    const now = await dbNow(tx);
    const dueAt = new Date(now.getTime() + settings.paymentDeadlineHours * HOUR);
    const sent = await tx.settlement.update({
      where: { id: settlementId },
      data: { status: "INVOICED", invoicedAt: now, dueAt, invoiceUrl, remindersSent: pastReminders(settings, dueAt, now) },
    });
    await emitInvoice(tx, "invoice.sent", sent);
  });
}

export async function queueReminders(db: Db): Promise<number> {
  let queued = 0;
  const invoiced = await db.settlement.findMany({
    where: { status: "INVOICED", dueAt: { gt: new Date() } }, select: { id: true, shopId: true },
  });
  const settingsByShop = new Map<string, ShopSettings>();
  for (const { id, shopId } of invoiced) {
    let settings = settingsByShop.get(shopId);
    if (!settings) settingsByShop.set(shopId, (settings = (await getShopContext(db, shopId)).settings));
    const hours = settings.reminderHoursBeforeDue;
    await inTransaction(db, async (tx) => {
      const s = await lockSettlement(tx, id);
      if (s?.status !== "INVOICED" || !s.dueAt || s.remindersSent >= hours.length) return;
      const now = await dbNow(tx);
      const passed = hours.filter((h) => s.dueAt!.getTime() - h * HOUR <= now.getTime()).length;
      if (s.dueAt <= now || passed <= s.remindersSent) return;
      // After downtime several may have passed; the bidder gets one email, not a burst.
      await tx.settlement.update({ where: { id }, data: { remindersSent: passed } });
      await enqueue(tx, [{
        shopId, type: "EMAIL_REMINDER", payload: { settlementId: id }, key: `${id}:${s.dueAt.getTime()}:${passed}`,
      }]);
      queued += 1;
    });
  }
  return queued;
}

/**
 * At the deadline the draft order is checked and deleted first, and only then does
 * the settlement lapse: a payment made in the last minute must never earn a strike.
 */
export async function queueLapses(db: Db): Promise<void> {
  const due = await db.settlement.findMany({
    where: { status: "INVOICED", dueAt: { lte: new Date() } }, select: { id: true, shopId: true, dueAt: true }, take: 200,
  });
  await enqueue(db, due.map((s) => ({
    shopId: s.shopId, type: "DELETE_DRAFT_ORDER" as const,
    payload: { settlementId: s.id, lapse: true }, key: `${s.id}:lapse:${s.dueAt!.getTime()}`,
  })));
}

/** Frees a lot nobody will pay for and tells the merchant, who can relist it. */
async function releaseLot(tx: Tx, auction: Auction, alert: boolean): Promise<void> {
  const updated = await tx.auction.update({
    where: { id: auction.id },
    data: { outcome: "UNSOLD", winnerBidderId: null, hammerPrice: null, version: { increment: 1 } },
  });
  await syncLot(tx, updated);
  if (alert) {
    await enqueue(tx, [{
      shopId: auction.shopId, type: "EMAIL_MERCHANT_UNSOLD", payload: { auctionId: auction.id },
      key: `${auction.id}:v${updated.version}`,
    }]);
  }
}

/** Offers the lot to the next-highest bidder at their own max, or releases it. */
async function offerNext(tx: Tx, auctionId: string): Promise<SecondChanceOffer | null> {
  const auction = await lockAuction(tx, auctionId);
  if (!auction) return null;
  const { shopId } = auction;
  const { settings } = await getShopContext(tx, shopId);
  const [offers, items] = await Promise.all([
    tx.secondChanceOffer.findMany({ where: { auctionId } }),
    tx.settlementItem.findMany({ where: { auctionId }, include: { settlement: { select: { bidderId: true } } } }),
  ]);
  if (items.some((i) => i.active) || offers.some((o) => o.status === "OFFERED")) return null;

  if (offers.length < settings.maxSecondChanceOffers) {
    const tried = new Set([...offers.map((o) => o.bidderId), ...items.map((i) => i.settlement.bidderId)]);
    const bids = await tx.bid.findMany({
      where: {
        auctionId, retractedAt: null, kind: "MANUAL", bidderId: { notIn: [...tried] },
        maxAmount: { gte: auction.reservePrice ?? 0 }, bidder: { status: "ACTIVE" },
      },
      orderBy: [{ maxAmount: "desc" }, { createdAt: "asc" }], take: 1,
    });
    if (bids[0]) {
      const now = await dbNow(tx);
      const id = randomUUID();
      const offer = await tx.secondChanceOffer.create({
        data: {
          id, shopId, auctionId, bidderId: bids[0].bidderId, price: bids[0].maxAmount,
          tokenHash: sha256(linkToken("offer", id)),
          expiresAt: new Date(now.getTime() + settings.secondChanceHours * HOUR),
        },
      });
      // The lot stays reserved, but no longer for the bidder who did not pay.
      await syncLot(tx, await tx.auction.update({
        where: { id: auctionId }, data: { winnerBidderId: null, version: { increment: 1 } },
      }));
      await enqueue(tx, [{ shopId, type: "EMAIL_OFFER", payload: { offerId: id }, key: id }]);
      return offer;
    }
  }
  await releaseLot(tx, auction, true);
  return null;
}

async function addStrike(tx: Tx, settlement: Settlement, settings: ShopSettings, now: Date): Promise<void> {
  const { shopId, bidderId, id: settlementId } = settlement;
  await tx.$queryRaw`SELECT id FROM "Bidder" WHERE id = ${bidderId} FOR NO KEY UPDATE`;
  await tx.strike.create({ data: { shopId, bidderId, settlementId, reason: "Invoice not paid by the deadline", createdAt: now } });
  await refreshStrikes(tx, bidderId, settings, now, true);
  await enqueue(tx, [{ shopId, type: "EMAIL_STRIKE", payload: { settlementId, bidderId }, key: settlementId }]);
}

/** Recounts strikes; `mayBlock` blocks the bidder when the shop's threshold is reached. */
async function refreshStrikes(tx: Tx, bidderId: string, settings: ShopSettings, now: Date, mayBlock: boolean) {
  const strikes = await tx.strike.findMany({ where: { bidderId } });
  const times = strikes.map((s) => ({ createdAt: s.createdAt.getTime(), clearedAt: s.clearedAt?.getTime() ?? null }));
  return tx.bidder.update({
    where: { id: bidderId },
    data: {
      strikeCount: times.filter((s) => s.clearedAt === null).length,
      ...(mayBlock && shouldBlock(times, settings, now.getTime()) ? { status: "BLOCKED" as const } : {}),
    },
  });
}

export function clearStrike(db: Db, shopId: string, strikeId: string) {
  return inTransaction(db, async (tx) => {
    const strike = await tx.strike.findFirst({ where: { id: strikeId, shopId } });
    if (!strike) throw new RuleError("NOT_FOUND", "Strike not found.");
    const now = await dbNow(tx);
    await tx.$queryRaw`SELECT id FROM "Bidder" WHERE id = ${strike.bidderId} FOR NO KEY UPDATE`;
    await tx.strike.update({ where: { id: strikeId }, data: { clearedAt: strike.clearedAt ?? now } });
    return refreshStrikes(tx, strike.bidderId, (await getShopContext(tx, shopId)).settings, now, false);
  });
}

/** Called once the draft order is confirmed unpaid and gone. */
export function lapseSettlement(db: Db, settlementId: string): Promise<boolean> {
  return inTransaction(db, async (tx) => {
    const settlement = await lockSettlement(tx, settlementId);
    const now = await dbNow(tx);
    if (settlement?.status !== "INVOICED" || !settlement.dueAt || settlement.dueAt > now) return false;
    const ctx = await getShopContext(tx, settlement.shopId);
    await emitInvoice(tx, "invoice.lapsed", await tx.settlement.update({ where: { id: settlementId }, data: { status: "LAPSED" } }));
    await tx.settlementItem.updateMany({ where: { settlementId }, data: { active: false } });
    await enqueue(tx, [{
      shopId: settlement.shopId, type: "EMAIL_MERCHANT_UNPAID", payload: { settlementId }, key: settlementId,
    }]);
    const automated = ctx.can("UNPAID_AUTOMATION");
    if (automated) await addStrike(tx, settlement, ctx.settings, now);
    // Always lock lots in the same order, so two transactions cannot deadlock.
    for (const auctionId of settlement.items.map((i) => i.auctionId).sort()) {
      if (automated) await offerNext(tx, auctionId);
      else {
        const auction = await lockAuction(tx, auctionId);
        if (auction) await releaseLot(tx, auction, false);
      }
    }
    return true;
  });
}

export type OfferResult = { ok: true; settlementId?: string } | { ok: false; reason: "NOT_FOUND" | "CLOSED" | "EXPIRED" };

async function lockOffer(tx: Tx, where: { tokenHash: string } | { id: string }) {
  const found = await tx.secondChanceOffer.findUnique({ where });
  if (!found) return null;
  await lockAuction(tx, found.auctionId);
  return tx.secondChanceOffer.findUniqueOrThrow({ where: { id: found.id } });
}

/** `bidderId` is the logged-in bidder: the emailed link alone is not enough. */
export function answerOffer(db: Db, token: string, bidderId: string, accept: boolean): Promise<OfferResult> {
  return inTransaction(db, async (tx) => {
    const offer = await lockOffer(tx, { tokenHash: sha256(token) });
    if (!offer || offer.bidderId !== bidderId) return { ok: false, reason: "NOT_FOUND" };
    if (offer.status !== "OFFERED") return { ok: false, reason: offer.status === "EXPIRED" ? "EXPIRED" : "CLOSED" };
    const now = await dbNow(tx);
    if (offer.expiresAt <= now) return { ok: false, reason: "EXPIRED" };
    await tx.secondChanceOffer.update({
      where: { id: offer.id }, data: { status: accept ? "ACCEPTED" : "DECLINED" },
    });
    if (!accept) {
      await offerNext(tx, offer.auctionId);
      return { ok: true };
    }
    const auction = await tx.auction.update({
      where: { id: offer.auctionId },
      data: { winnerBidderId: bidderId, hammerPrice: offer.price, version: { increment: 1 } },
      include: { shop: true },
    });
    const settlement = await tx.settlement.create({
      data: {
        shopId: offer.shopId, bidderId, currency: auction.shop.currency, isTest: auction.isTest, collectUntil: now,
        items: { create: {
          auctionId: auction.id, price: offer.price, premiumBps: auction.buyersPremiumBps, source: "SECOND_CHANCE",
        } },
        status: "INVOICING",
      },
    });
    await startInvoicing(tx, settlement);
    await syncLot(tx, auction);
    return { ok: true, settlementId: settlement.id };
  });
}

export async function expireOffers(db: Db): Promise<number> {
  const due = await db.secondChanceOffer.findMany({
    where: { status: "OFFERED", expiresAt: { lte: new Date() } }, select: { id: true }, take: 50,
  });
  for (const { id } of due) {
    await inTransaction(db, async (tx) => {
      const offer = await lockOffer(tx, { id });
      if (offer?.status !== "OFFERED" || offer.expiresAt > (await dbNow(tx))) return;
      await tx.secondChanceOffer.update({ where: { id }, data: { status: "EXPIRED" } });
      await offerNext(tx, offer.auctionId);
    });
  }
  return due.length;
}

/**
 * Marks a settlement paid, from Shopify's webhook or by hand (cash at a card show).
 * Safe to repeat. A payment that lands after a lapse is honoured unless the lot has
 * gone to somebody else; then the merchant is told, because money needs a decision.
 */
export function markPaid(
  db: Db, input: { settlementId: string; shopId: string; orderId?: string },
): Promise<"PAID" | "ALREADY_PAID" | "NOT_FOUND" | "CONFLICT"> {
  return inTransaction(db, async (tx) => {
    const settlement = await lockSettlement(tx, input.settlementId);
    if (!settlement || settlement.shopId !== input.shopId) return "NOT_FOUND";
    if (settlement.status === "PAID") return "ALREADY_PAID";
    const { id, shopId, bidderId } = settlement;
    const now = await dbNow(tx);
    const ctx = await getShopContext(tx, shopId);
    const auctionIds = settlement.items.map((i) => i.auctionId).sort();
    const locked: Auction[] = [];
    for (const auctionId of auctionIds) {
      const auction = await lockAuction(tx, auctionId);
      if (auction) locked.push(auction);
    }

    if (settlement.status === "LAPSED" || settlement.status === "CANCELLED") {
      const [taken, reopened] = await Promise.all([
        tx.settlementItem.count({ where: { auctionId: { in: auctionIds }, active: true } }),
        tx.auction.count({ where: {
          shopId, productId: { in: locked.map((a) => a.productId) }, status: { in: ["SCHEDULED", "LIVE"] },
        } }),
      ]);
      if (taken + reopened > 0) {
        const incident = await tx.incident.create({ data: {
          shopId, kind: "PAID_AFTER_LAPSE",
          detail: `Order ${input.orderId ?? "(manual)"} paid a lapsed invoice whose lots were already offered again. Refund it or cancel the other sale.`,
        } });
        await tx.settlement.update({ where: { id }, data: { orderId: input.orderId } });
        await enqueue(tx, [{
          shopId, type: "EMAIL_MERCHANT_INCIDENT", payload: { incidentId: incident.id }, key: incident.id,
        }]);
        return "CONFLICT";
      }
      await tx.secondChanceOffer.updateMany({
        where: { auctionId: { in: auctionIds }, status: "OFFERED" }, data: { status: "EXPIRED" },
      });
      await tx.settlementItem.updateMany({ where: { settlementId: id }, data: { active: true } });
      await tx.strike.updateMany({ where: { settlementId: id, clearedAt: null }, data: { clearedAt: now } });
      await refreshStrikes(tx, bidderId, ctx.settings, now, false);
    }

    await emitInvoice(tx, "invoice.paid", await tx.settlement.update({
      where: { id }, data: { status: "PAID", paidAt: now, orderId: input.orderId },
    }));
    for (const auction of locked) {
      const item = settlement.items.find((i) => i.auctionId === auction.id)!;
      await syncLot(tx, await tx.auction.update({
        where: { id: auction.id },
        data: {
          outcome: item.source === "BUY_NOW" ? "BOUGHT_NOW" : "SOLD",
          winnerBidderId: bidderId, hammerPrice: item.price, version: { increment: 1 },
        },
      }));
    }
    const payload = { settlementId: id };
    const jobs: NewJob[] = [{ shopId, type: "EMAIL_RECEIPT", payload, key: id }];
    if (input.orderId) {
      const hammer = settlement.items.reduce((sum, i) => sum + i.price, 0);
      if (!settlement.isTest && ctx.shop.usageLineItemId && usageFee(ctx.shop.plan, hammer, ctx.platform, ctx.shop.agreedFeeBps) > 0) {
        jobs.push({ shopId, type: "USAGE_RECORD", payload, key: id });
      }
    } else if (settlement.draftOrderId) {
      // Paid outside Shopify: the invoice must not be payable a second time.
      jobs.push({ shopId, type: "DELETE_DRAFT_ORDER", payload, key: `${id}:manual` });
    }
    await enqueue(tx, jobs);
    return "PAID";
  });
}

export function cancelSettlement(db: Db, shopId: string, settlementId: string) {
  return inTransaction(db, async (tx) => {
    const settlement = await lockSettlement(tx, settlementId);
    if (!settlement || settlement.shopId !== shopId) throw new RuleError("NOT_FOUND", "Settlement not found.");
    if (["LAPSED", "CANCELLED"].includes(settlement.status)) return;
    await emitInvoice(tx, "invoice.cancelled", await tx.settlement.update({ where: { id: settlementId }, data: { status: "CANCELLED" } }));
    await tx.settlementItem.updateMany({ where: { settlementId }, data: { active: false } });
    for (const { auctionId } of [...settlement.items].sort((a, b) => a.auctionId.localeCompare(b.auctionId))) {
      const auction = await lockAuction(tx, auctionId);
      if (auction) await releaseLot(tx, auction, false);
    }
    if (settlement.status !== "PAID" && settlement.draftOrderId) {
      await enqueue(tx, [{
        shopId, type: "DELETE_DRAFT_ORDER", payload: { settlementId }, key: `${settlementId}:cancel`,
      }]);
    }
  });
}

export function extendDeadline(db: Db, shopId: string, settlementId: string, dueAt: Date) {
  return inTransaction(db, async (tx) => {
    const settlement = await lockSettlement(tx, settlementId);
    if (!settlement || settlement.shopId !== shopId) throw new RuleError("NOT_FOUND", "Settlement not found.");
    const now = await dbNow(tx);
    if (settlement.status !== "INVOICED" || settlement.dueAt! <= now) {
      throw new RuleError("NOT_OPEN", "Only an open invoice can be extended.");
    }
    if (dueAt <= now) throw new RuleError("INVALID", "Choose a time in the future.");
    const { settings } = await getShopContext(tx, shopId);
    return tx.settlement.update({
      where: { id: settlementId }, data: { dueAt, remindersSent: pastReminders(settings, dueAt, now) },
    });
  });
}
