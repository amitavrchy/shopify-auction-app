import type { Db } from "./types.ts";

/** Everything one customer sees under "My bids", on every channel. */
export async function myBids(db: Db, shopId: string, bidderId: string) {
  const [active, watched, invoices, offers, strikes] = await Promise.all([
    db.auction.findMany({
      where: { shopId, status: "LIVE", bids: { some: { bidderId, retractedAt: null } } }, orderBy: { endsAt: "asc" }, take: 100,
      include: { bids: { where: { bidderId, retractedAt: null }, orderBy: { maxAmount: "desc" }, take: 1 } },
    }),
    db.auction.findMany({
      where: { shopId, status: { in: ["SCHEDULED", "LIVE"] }, watches: { some: { bidderId } } }, orderBy: { endsAt: "asc" }, take: 100,
    }),
    db.settlement.findMany({
      where: { bidderId, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 50,
      include: { items: { include: { auction: { select: { title: true, productHandle: true } } } } },
    }),
    db.secondChanceOffer.findMany({
      where: { bidderId, status: "OFFERED", expiresAt: { gt: new Date() } }, include: { auction: { select: { title: true } } },
    }),
    db.strike.findMany({ where: { bidderId, clearedAt: null }, orderBy: { createdAt: "desc" } }),
  ]);
  return { active, watched, invoices, offers, strikes };
}
