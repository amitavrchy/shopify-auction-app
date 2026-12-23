import { closeOutcome } from "@card-auctions/core";
import { dbNow, finishAuction, inTransaction } from "@card-auctions/db";
import type { Db } from "@card-auctions/db";

/**
 * BUILD_SPEC 9.4. Ends lots whose time is up. SKIP LOCKED lets several engine
 * instances share the work without closing a lot twice.
 */
export function closeDueAuctions(db: Db, limit = 50): Promise<number> {
  return inTransaction(db, async (tx) => {
    // Postgres re-checks the WHERE after taking each lock, so a lot that a bid
    // extended in the meantime is not returned.
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Auction"
      WHERE status = 'LIVE' AND "endsAt" <= clock_timestamp()
      ORDER BY "endsAt" LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
    if (!due.length) return 0;
    const lots = await tx.auction.findMany({
      where: { id: { in: due.map((d) => d.id) } }, orderBy: { endsAt: "asc" },
    });
    for (const lot of lots) {
      const now = await dbNow(tx);
      await finishAuction(tx, lot, closeOutcome(lot), now);
      await tx.closeMetric.create({
        data: {
          auctionId: lot.id, scheduledAt: lot.endsAt, closedAt: now,
          lagMs: now.getTime() - lot.endsAt.getTime(),
        },
      });
    }
    return lots.length;
  });
}
