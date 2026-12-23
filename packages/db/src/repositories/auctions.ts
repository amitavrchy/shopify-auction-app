import { applyBid, monthKey, withinMonthlyLimit } from "@card-auctions/core";
import type { AuctionState } from "@card-auctions/core";
import type { Prisma } from "@prisma/client";
import { finishAuction } from "../closing.ts";
import { RuleError } from "../errors.ts";
import { emitAuction } from "../integrations.ts";
import { enqueue } from "../outbox.ts";
import { dbNow, inTransaction, lockAuction, notifyAuction, stateColumns, toState } from "../tx.ts";
import type { Auction, Db, Tx } from "../types.ts";
import { getIncrementTable, getShopContext } from "./shops.ts";

/** This month's auctions: those that already went live plus those still waiting to. */
export async function monthlyAuctionsUsed(tx: Tx, shopId: string, timezone: string, now: Date) {
  const month = monthKey(now.getTime(), timezone);
  const counter = await tx.usageCounter.findUnique({ where: { shopId_month: { shopId, month } } });
  const waiting = await tx.auction.count({ where: { shopId, status: "SCHEDULED", isTest: false } });
  return (counter?.liveAuctions ?? 0) + waiting;
}

/** Refuses with PLAN_LIMIT when `adding` more non-test auctions would pass the plan's limit. */
export async function assertPlanLimit(tx: Tx, shopId: string, adding: number, now: Date) {
  // NO KEY: inserting an auction already holds a key-share lock on the shop row, and a
  // plain FOR UPDATE would deadlock when two auctions are created at the same moment.
  await tx.$queryRaw`SELECT id FROM "Shop" WHERE id = ${shopId} FOR NO KEY UPDATE`;
  const { shop, platform } = await getShopContext(tx, shopId);
  const used = await monthlyAuctionsUsed(tx, shopId, shop.timezone, now);
  if (adding > 0 && !withinMonthlyLimit(shop.plan, used + adding - 1, platform)) {
    const limit = platform.plans[shop.plan].monthlyAuctionLimit;
    throw new RuleError("PLAN_LIMIT", `Your plan includes ${limit} auctions per month. Upgrade to add more.`);
  }
}

/** A product can only be in one open auction: the checkout guard keeps one state per product. */
export async function assertProductFree(tx: Tx, shopId: string, productId: string, exceptId?: string) {
  const other = await tx.auction.findFirst({
    where: {
      shopId, productId, status: { in: ["SCHEDULED", "LIVE"] }, ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { title: true },
  });
  if (other) throw new RuleError("PRODUCT_IN_USE", `"${other.title}" is already in an open auction.`);
}

export type NewAuction = Omit<
  Prisma.AuctionUncheckedCreateInput,
  "shopId" | "status" | "currentPrice" | "originalEndsAt" | "details" | "bids"
> & { details?: Omit<Prisma.LotDetailsUncheckedCreateInput, "auctionId"> };

export function checkAuctionInput(a: NewAuction): void {
  const money = [a.startPrice, a.reservePrice, a.buyNowPrice, a.dropAmount].filter((v) => v != null) as number[];
  if (money.some((v) => !Number.isInteger(v) || v < 0 || v > 2_000_000_000)) {
    throw new RuleError("INVALID", "Prices must be valid amounts.");
  }
  if (new Date(a.endsAt) <= new Date(a.startsAt)) {
    throw new RuleError("INVALID", "The end must be after the start.");
  }
  const format = a.format ?? "ENGLISH";
  if (format !== "ENGLISH" && a.eventId) throw new RuleError("INVALID", "Events hold open auctions only.");
  if (format === "FALLING") {
    if (a.reservePrice == null || a.reservePrice >= a.startPrice) {
      throw new RuleError("INVALID", "The lowest price must be below the starting price.");
    }
    if (!a.dropAmount) throw new RuleError("INVALID", "Say how much the price drops each time.");
    if (!Number.isInteger(a.dropEverySec) || a.dropEverySec! < 10 || a.dropEverySec! > 604_800) {
      throw new RuleError("INVALID", "The price can drop every 10 seconds up to every 7 days.");
    }
  } else if (a.dropAmount != null || a.dropEverySec != null) {
    throw new RuleError("INVALID", "Only a falling-price auction has price drops.");
  }
  if ((format === "FALLING" || format === "SEALED") && a.buyNowPrice != null) {
    throw new RuleError("INVALID", "This kind of auction has no Buy it now price.");
  }
  if (format !== "FALLING" && a.reservePrice != null && a.reservePrice < a.startPrice) {
    throw new RuleError("INVALID", "The reserve must be at least the start price.");
  }
  if (a.buyNowPrice != null && a.buyNowPrice <= Math.max(a.startPrice, a.reservePrice ?? 0)) {
    throw new RuleError("INVALID", "Buy it now must be above the start price and the reserve.");
  }
}

export async function createAuction(
  tx: Tx,
  shopId: string,
  input: NewAuction,
  options: { schedule: boolean },
): Promise<Auction> {
  checkAuctionInput(input);
  const { details, ...data } = input;
  const auction = await tx.auction.create({
    data: {
      ...data,
      shopId,
      currentPrice: data.startPrice,
      originalEndsAt: data.endsAt,
      ...(details ? { details: { create: details } } : {}),
    },
  });
  return options.schedule ? scheduleAuction(tx, auction) : auction;
}

export async function scheduleAuction(tx: Tx, auction: Auction): Promise<Auction> {
  if (auction.status !== "DRAFT") throw new RuleError("NOT_DRAFT", "Only a draft can be scheduled.");
  const now = await dbNow(tx);
  if (auction.endsAt <= now) throw new RuleError("INVALID", "The end time is already in the past.");
  if (auction.format !== "ENGLISH" && !(await getShopContext(tx, auction.shopId)).can("FORMATS")) {
    throw new RuleError("PLAN_FEATURE", "Your plan includes open auctions only. Upgrade for sealed bids, falling prices and offers.");
  }
  await assertPlanLimit(tx, auction.shopId, auction.isTest ? 0 : 1, now);
  await assertProductFree(tx, auction.shopId, auction.productId, auction.id);
  const updated = await tx.auction.update({
    where: { id: auction.id },
    data: { status: "SCHEDULED", version: { increment: 1 } },
  });
  await syncLot(tx, updated);
  return updated;
}

/** Tells Shopify (through the outbox) and live viewers that a lot changed. */
export async function syncLot(tx: Tx, auction: Auction): Promise<void> {
  await enqueue(tx, [{
    shopId: auction.shopId, type: "SET_LOT_METAFIELD",
    payload: { auctionId: auction.id }, key: `${auction.id}:v${auction.version}`,
  }]);
  await notifyAuction(tx, auction);
}

async function lockOwned(tx: Tx, shopId: string, auctionId: string): Promise<Auction> {
  const auction = await lockAuction(tx, auctionId);
  if (!auction || auction.shopId !== shopId) throw new RuleError("NOT_FOUND", "Auction not found.");
  return auction;
}

export async function cancelAuctionTx(tx: Tx, shopId: string, auctionId: string): Promise<Auction> {
  const auction = await lockOwned(tx, shopId, auctionId);
  if (!["DRAFT", "SCHEDULED", "LIVE"].includes(auction.status)) {
    throw new RuleError("NOT_OPEN", "This auction has already ended.");
  }
  const updated = await tx.auction.update({
    where: { id: auctionId },
    data: { status: "CANCELLED", closedAt: await dbNow(tx), version: { increment: 1 } },
  });
  if (auction.status !== "DRAFT") {
    await syncLot(tx, updated);
    await emitAuction(tx, "auction.cancelled", updated);
  }
  const bidders = await tx.bid.findMany({
    where: { auctionId, retractedAt: null }, distinct: ["bidderId"], select: { bidderId: true },
  });
  await enqueue(tx, bidders.map(({ bidderId }) => ({
    shopId, type: "EMAIL_CANCELLED" as const, payload: { auctionId, bidderId }, key: `${auctionId}:${bidderId}`,
  })));
  return updated;
}
export const cancelAuction = (db: Db, shopId: string, auctionId: string) =>
  inTransaction(db, (tx) => cancelAuctionTx(tx, shopId, auctionId));

export function extendAuction(db: Db, shopId: string, auctionId: string, endsAt: Date) {
  return inTransaction(db, async (tx) => {
    const auction = await lockOwned(tx, shopId, auctionId);
    const now = await dbNow(tx);
    // A lot past its end is only waiting for the closer: it must not come back to life.
    if (!["SCHEDULED", "LIVE"].includes(auction.status) || auction.endsAt <= now) {
      throw new RuleError("NOT_OPEN", "This auction has already ended.");
    }
    if (endsAt <= auction.endsAt) throw new RuleError("INVALID", "Choose a time after the current end.");
    const updated = await tx.auction.update({
      where: { id: auctionId },
      data: { endsAt, endingSoonQueued: false, version: { increment: 1 } },
    });
    await syncLot(tx, updated);
    return updated;
  });
}

/**
 * Takes back one bid and works the price out again from the bids that remain,
 * so the result is what the auction would show if it had never been placed.
 */
export function retractBid(db: Db, shopId: string, bidId: string, reason: string) {
  if (!reason.trim()) throw new RuleError("INVALID", "Give a reason for retracting the bid.");
  return inTransaction(db, async (tx) => {
    const found = await tx.bid.findUnique({ where: { id: bidId }, select: { auctionId: true } });
    if (!found) throw new RuleError("NOT_FOUND", "Bid not found.");
    const auction = await lockOwned(tx, shopId, found.auctionId);
    const now = await dbNow(tx);
    if (auction.status !== "LIVE" || auction.endsAt <= now) {
      throw new RuleError("NOT_OPEN", "Bids can only be retracted while the auction is live.");
    }
    const bid = await tx.bid.findUniqueOrThrow({ where: { id: bidId } });
    if (bid.kind !== "MANUAL" || bid.retractedAt) {
      throw new RuleError("INVALID", "This bid cannot be retracted.");
    }
    // The automatic bids this max produced go with it.
    await tx.bid.updateMany({
      where: {
        auctionId: auction.id, bidderId: bid.bidderId, retractedAt: null,
        OR: [{ id: bid.id }, { kind: "AUTO", maxAmount: bid.maxAmount }],
      },
      data: { retractedAt: now, retractReason: reason.trim() },
    });
    const remaining = await tx.bid.findMany({
      where: { auctionId: auction.id, retractedAt: null },
      orderBy: [{ createdAt: "asc" }, { visiblePrice: "asc" }, { id: "asc" }],
    });
    const table = await getIncrementTable(tx, shopId, auction.incrementTableId);
    let state: AuctionState = {
      ...toState(auction), currentPrice: auction.startPrice, bidCount: 0,
      leaderBidderId: null, leaderMaxBid: null, maxExtensions: 0,
    };
    const own = new Map<string, number>();
    for (const { bidderId, maxAmount } of remaining.filter((b) => b.kind === "MANUAL")) {
      const result = applyBid(state, { bidderId, maxAmount, ownMax: own.get(bidderId) ?? null }, table, now.getTime());
      if (!result.ok) continue;
      state = result.newState;
      own.set(bidderId, maxAmount);
    }
    const updated = await tx.auction.update({
      where: { id: auction.id },
      data: {
        ...stateColumns(state),
        bidCount: state.leaderBidderId ? remaining.length : 0,
        endsAt: auction.endsAt, extensionCount: auction.extensionCount, version: auction.version + 1,
      },
    });
    if (auction.format === "OFFER") {
      await enqueue(tx, [{
        shopId, type: "EMAIL_OFFER_DECLINED", payload: { auctionId: auction.id, bidderId: bid.bidderId, bidId }, key: bidId,
      }]);
    }
    await notifyAuction(tx, updated);
    return updated;
  });
}

/** OFFER: sells the lot to the bidder who made this offer, at the amount they offered. */
export function acceptOffer(db: Db, shopId: string, bidId: string): Promise<Auction> {
  return inTransaction(db, async (tx) => {
    const found = await tx.bid.findUnique({ where: { id: bidId }, select: { auctionId: true } });
    if (!found) throw new RuleError("NOT_FOUND", "Offer not found.");
    const auction = await lockOwned(tx, shopId, found.auctionId);
    const now = await dbNow(tx);
    if (auction.format !== "OFFER" || auction.status !== "LIVE" || auction.endsAt <= now) {
      throw new RuleError("NOT_OPEN", "This lot no longer takes offers.");
    }
    const bid = await tx.bid.findUniqueOrThrow({ where: { id: bidId }, include: { bidder: true } });
    if (bid.retractedAt) throw new RuleError("INVALID", "This offer was declined.");
    if (bid.bidder.status === "BLOCKED") throw new RuleError("INVALID", "This bidder is blocked.");
    return finishAuction(tx, auction, { outcome: "SOLD", winnerBidderId: bid.bidderId, hammerPrice: bid.maxAmount }, now);
  });
}

/** A new draft copy of an unsold lot. */
export async function relistAuction(tx: Tx, shopId: string, auctionId: string): Promise<Auction> {
  const old = await tx.auction.findFirst({ where: { id: auctionId, shopId }, include: { details: true } });
  if (!old) throw new RuleError("NOT_FOUND", "Auction not found.");
  if (old.status !== "ENDED" && old.status !== "CANCELLED") {
    throw new RuleError("NOT_ENDED", "Only an auction that has ended can be relisted.");
  }
  if (old.outcome === "SOLD" || old.outcome === "BOUGHT_NOW") {
    throw new RuleError("SOLD", "This lot was sold.");
  }
  const now = await dbNow(tx);
  const length = Math.max(3_600_000, old.originalEndsAt.getTime() - old.startsAt.getTime());
  const { details } = old;
  return createAuction(tx, shopId, {
    productId: old.productId, variantId: old.variantId, productHandle: old.productHandle,
    title: old.title, imageUrl: old.imageUrl, startsAt: now, endsAt: new Date(now.getTime() + length),
    format: old.format, dropAmount: old.dropAmount, dropEverySec: old.dropEverySec,
    maxExtensions: old.maxExtensions, softCloseWindowSec: old.softCloseWindowSec,
    softCloseExtendSec: old.softCloseExtendSec, startPrice: old.startPrice, reservePrice: old.reservePrice,
    buyNowPrice: old.buyNowPrice, buyNowUntilReserve: old.buyNowUntilReserve,
    incrementTableId: old.incrementTableId, requiresApproval: old.requiresApproval, isTest: old.isTest,
    ...(details ? { details: {
      grader: details.grader, grade: details.grade, certNumber: details.certNumber,
      condition: details.condition, year: details.year, setName: details.setName, cardNumber: details.cardNumber,
    } } : {}),
  }, { schedule: false });
}

/** Changes an auction nobody could have bid on yet. An event decides its own lots' times. */
export function updateAuction(db: Db, shopId: string, auctionId: string, input: NewAuction): Promise<Auction> {
  checkAuctionInput(input);
  return inTransaction(db, async (tx) => {
    const auction = await lockOwned(tx, shopId, auctionId);
    if (auction.status !== "DRAFT" && auction.status !== "SCHEDULED") {
      throw new RuleError("NOT_DRAFT", "An auction can only be changed before it starts.");
    }
    const { details, startsAt, endsAt, isTest, ...rest } = input;
    // Undefined leaves a column alone: a lot stays in its event.
    const data = { ...rest, eventId: undefined, lotNumber: undefined };
    if (auction.status === "SCHEDULED") {
      if (input.productId !== auction.productId) {
        throw new RuleError("INVALID", "Cancel this auction to sell another product.");
      }
      if (new Date(endsAt) <= (await dbNow(tx))) throw new RuleError("INVALID", "The end time is already in the past.");
    }
    if (details) {
      await tx.lotDetails.upsert({ where: { auctionId }, create: { auctionId, ...details }, update: details });
    }
    const updated = await tx.auction.update({
      where: { id: auctionId },
      data: {
        ...data, currentPrice: data.startPrice, version: { increment: 1 },
        ...(auction.eventId ? {} : { startsAt, endsAt, originalEndsAt: endsAt }),
        // A scheduled auction was already counted (or not) against the plan.
        ...(auction.status === "DRAFT" && !auction.eventId ? { isTest } : {}),
      },
    });
    if (updated.status === "SCHEDULED") await syncLot(tx, updated);
    return updated;
  });
}
