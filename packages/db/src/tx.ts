import type { AuctionState } from "@card-auctions/core";
import type { Auction, Db, Tx } from "./types.ts";

/** Many bids can queue for one lot, so allow longer than Prisma's 2 s / 5 s defaults. */
export function inTransaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(work, { maxWait: 10_000, timeout: 20_000 });
}

/** The database clock decides everything; app servers' clocks are never used. */
export async function dbNow(tx: Tx): Promise<Date> {
  const [row] = await tx.$queryRaw<{ now: Date }[]>`
    SELECT date_trunc('milliseconds', clock_timestamp()) AS now`;
  return row.now;
}

/** Row lock on one lot: every change to an auction goes through here first. */
export async function lockAuction(tx: Tx, auctionId: string): Promise<Auction | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Auction" WHERE id = ${auctionId} FOR UPDATE`;
  return rows.length ? tx.auction.findUnique({ where: { id: auctionId } }) : null;
}

export async function notifyAuction(tx: Tx, a: Pick<Auction, "id" | "shopId" | "version">) {
  const message = JSON.stringify({ shopId: a.shopId, auctionId: a.id, version: a.version });
  // Delivered by Postgres only when the transaction commits.
  await tx.$executeRaw`SELECT pg_notify('auction_events', ${message})`;
}

export function toState(a: Auction): AuctionState {
  return { ...a, startsAt: a.startsAt.getTime(), endsAt: a.endsAt.getTime() };
}

/** The columns a bid can change. */
export function stateColumns(s: AuctionState) {
  return {
    currentPrice: s.currentPrice,
    bidCount: s.bidCount,
    leaderBidderId: s.leaderBidderId,
    leaderMaxBid: s.leaderMaxBid,
    endsAt: new Date(s.endsAt),
    extensionCount: s.extensionCount,
    version: s.version,
  };
}
