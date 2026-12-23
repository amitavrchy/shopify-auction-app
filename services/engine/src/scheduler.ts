import { hidesBids, monthKey } from "@card-auctions/core";
import {
  dbNow, discordEnabled, emitAuction, enqueue, getShopContext, inTransaction, syncLot,
} from "@card-auctions/db";
import type { Db } from "@card-auctions/db";

/** SCHEDULED -> LIVE at the start time. */
export function startDueAuctions(db: Db, limit = 50): Promise<number> {
  return inTransaction(db, async (tx) => {
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Auction"
      WHERE status = 'SCHEDULED' AND "startsAt" <= clock_timestamp()
      ORDER BY "startsAt" LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
    const now = await dbNow(tx);
    for (const { id } of due) {
      const lot = await tx.auction.update({
        where: { id }, data: { status: "LIVE", version: { increment: 1 } },
      });
      const ctx = await getShopContext(tx, lot.shopId);
      if (!lot.isTest) {
        const month = monthKey(now.getTime(), ctx.shop.timezone);
        await tx.usageCounter.upsert({
          where: { shopId_month: { shopId: lot.shopId, month } },
          create: { shopId: lot.shopId, month, liveAuctions: 1 },
          update: { liveAuctions: { increment: 1 } },
        });
      }
      await syncLot(tx, lot);
      await emitAuction(tx, "auction.live", lot);
      if (discordEnabled(ctx, "live")) {
        await enqueue(tx, [{
          shopId: lot.shopId, type: "DISCORD_LIVE", payload: { auctionId: id }, key: id,
        }]);
      }
    }
    return due.length;
  });
}

/** Once per lot, `endingSoonMinutes` (a shop setting) before the end. */
export function queueEndingSoon(db: Db, limit = 50): Promise<number> {
  return inTransaction(db, async (tx) => {
    const due = await tx.$queryRaw<{ id: string; shopId: string }[]>`
      SELECT a.id, a."shopId" FROM "Auction" a JOIN "Shop" s ON s.id = a."shopId"
      WHERE a.status = 'LIVE' AND NOT a."endingSoonQueued"
        AND a."endsAt" - make_interval(mins => COALESCE((s.settings->>'endingSoonMinutes')::int, 10))
            <= clock_timestamp()
      LIMIT ${limit}
      FOR UPDATE OF a SKIP LOCKED`;
    for (const { id, shopId } of due) {
      const lot = await tx.auction.update({ where: { id }, data: { endingSoonQueued: true } });
      const watches = await tx.watch.findMany({ where: { auctionId: id }, select: { bidderId: true } });
      await enqueue(tx, watches.filter((w) => hidesBids(lot.format) || w.bidderId !== lot.leaderBidderId).map(({ bidderId }) => ({
        shopId, type: "EMAIL_ENDING_SOON" as const, payload: { auctionId: id, bidderId }, key: `${id}:${bidderId}`,
      })));
      if (discordEnabled(await getShopContext(tx, shopId), "endingSoon")) {
        await enqueue(tx, [{ shopId, type: "DISCORD_ENDING_SOON", payload: { auctionId: id }, key: id }]);
      }
    }
    return due.length;
  });
}

/** An event is live from its first live lot until its last lot is over. */
export async function updateEventStatuses(db: Db): Promise<void> {
  await db.$executeRaw`
    UPDATE "Event" e SET status = 'LIVE'
    WHERE e.status = 'SCHEDULED'
      AND EXISTS (SELECT 1 FROM "Auction" a WHERE a."eventId" = e.id AND a.status IN ('LIVE', 'ENDED'))`;
  await db.$executeRaw`
    UPDATE "Event" e SET status = 'ENDED'
    WHERE e.status = 'LIVE'
      AND NOT EXISTS (
        SELECT 1 FROM "Auction" a WHERE a."eventId" = e.id AND a.status IN ('SCHEDULED', 'LIVE'))`;
}

/** One summary per shop per day, at the hour the merchant chose in their own time zone. */
export async function queueDailySummaries(db: Db, now = new Date()): Promise<void> {
  const shops = await db.shop.findMany({ where: { uninstalledAt: null }, select: { id: true } });
  for (const { id } of shops) {
    const ctx = await getShopContext(db, id);
    if (!ctx.can("DAILY_SUMMARY")) continue;
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: ctx.shop.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
      }).formatToParts(now).map((p) => [p.type, p.value]),
    );
    if (Number(parts.hour) !== ctx.settings.dailySummaryHour) continue;
    await enqueue(db, [{
      shopId: id, type: "EMAIL_MERCHANT_SUMMARY", payload: { to: now.toISOString() },
      key: `${id}:${parts.year}-${parts.month}-${parts.day}`,
    }]);
  }
}
