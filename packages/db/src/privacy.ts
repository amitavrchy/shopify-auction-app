import { inTransaction } from "./tx.ts";
import type { Db } from "./types.ts";

/** customers/data_request: everything we hold about one customer. */
export async function customerData(db: Db, shopId: string, customerId: string) {
  const bidder = await db.bidder.findUnique({
    where: { shopId_customerId: { shopId, customerId } },
    include: {
      bids: { orderBy: { createdAt: "asc" }, include: { auction: { select: { title: true } } } },
      settlements: { include: { items: { include: { auction: { select: { title: true } } } } } },
      strikes: true, offers: { include: { auction: { select: { title: true } } } },
      watches: { include: { auction: { select: { title: true } } } },
    },
  });
  if (!bidder) return null;
  const discord = await db.discordLink.findUnique({ where: { bidderId: bidder.id } });
  return {
    customerId, publicName: bidder.handle, status: bidder.status, approvedForHighValueLots: bidder.approvedHighValue,
    termsAcceptedAt: bidder.termsAcceptedAt, outbidEmails: bidder.outbidEmails, firstSeenAt: bidder.createdAt,
    bids: bidder.bids.map((b) => ({
      lot: b.auction.title, kind: b.kind, maxAmountMinor: b.maxAmount, priceMinor: b.visiblePrice, at: b.createdAt,
      retractedAt: b.retractedAt, retractReason: b.retractReason,
    })),
    invoices: bidder.settlements.map((s) => ({
      status: s.status, currency: s.currency, totalMinor: s.total, invoicedAt: s.invoicedAt, dueAt: s.dueAt, paidAt: s.paidAt,
      orderId: s.orderId, lots: s.items.map((i) => ({ lot: i.auction.title, priceMinor: i.price })),
    })),
    strikes: bidder.strikes.map((s) => ({ reason: s.reason, at: s.createdAt, clearedAt: s.clearedAt })),
    secondChanceOffers: bidder.offers.map((o) => ({ lot: o.auction.title, priceMinor: o.price, status: o.status, at: o.createdAt })),
    discordUserId: discord?.userId ?? null,
    watching: bidder.watches.map((w) => w.auction.title),
  };
}

/**
 * customers/redact: bids stay, because they set prices other people paid, but nothing
 * links them to a person any more. Emails stop, as there is no customer to look up.
 */
export async function redactCustomer(db: Db, shopId: string, customerId: string): Promise<boolean> {
  return inTransaction(db, async (tx) => {
    const bidder = await tx.bidder.findUnique({ where: { shopId_customerId: { shopId, customerId } } });
    if (!bidder) return false;
    await tx.watch.deleteMany({ where: { bidderId: bidder.id } });
    await tx.discordLink.deleteMany({ where: { bidderId: bidder.id } });
    // Finished jobs, such as delivered webhooks, name the customer too.
    await tx.$executeRaw`
      DELETE FROM "OutboxJob" WHERE "shopId" = ${shopId} AND status IN ('DONE', 'DEAD')
        AND position(${JSON.stringify(customerId)} IN payload::text) > 0`;
    await tx.bidder.update({
      where: { id: bidder.id },
      data: { customerId: `redacted:${bidder.id}`, handle: "removed bidder", outbidEmails: false },
    });
    return true;
  });
}

/** shop/redact: nothing about the shop stays. */
export async function redactShop(db: Db, domain: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.session.deleteMany({ where: { shop: domain } });
    const shop = await tx.shop.findUnique({ where: { domain } });
    // Installed again since: the request is about an earlier installation.
    if (!shop || !shop.uninstalledAt) return;
    const shopId = shop.id;
    const auctions = await tx.auction.findMany({ where: { shopId }, select: { id: true } });
    await tx.closeMetric.deleteMany({ where: { auctionId: { in: auctions.map((a) => a.id) } } });
    await tx.outboxJob.deleteMany({ where: { shopId } });
    await tx.incident.deleteMany({ where: { shopId } });
    await tx.usageCounter.deleteMany({ where: { shopId } });
    await tx.watch.deleteMany({ where: { auction: { shopId } } });
    await tx.secondChanceOffer.deleteMany({ where: { shopId } });
    await tx.strike.deleteMany({ where: { shopId } });
    await tx.settlementItem.deleteMany({ where: { settlement: { shopId } } });
    await tx.settlement.deleteMany({ where: { shopId } });
    await tx.bid.deleteMany({ where: { auction: { shopId } } });
    await tx.auction.deleteMany({ where: { shopId } });
    await tx.event.deleteMany({ where: { shopId } });
    await tx.discordLink.deleteMany({ where: { shopId } });
    await tx.discordServer.deleteMany({ where: { shopId } });
    await tx.apiKey.deleteMany({ where: { shopId } });
    await tx.webhookEndpoint.deleteMany({ where: { shopId } });
    await tx.incrementTable.deleteMany({ where: { shopId } });
    await tx.bidder.deleteMany({ where: { shopId } });
    await tx.wooStore.deleteMany({ where: { shopId } });
    await tx.shop.delete({ where: { id: shopId } });
  }, { maxWait: 10_000, timeout: 60_000 });
}
