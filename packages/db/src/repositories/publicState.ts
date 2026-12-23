import { fallingPrice, hidesBids, isBuyNowAvailable, minNextBid } from "@card-auctions/core";
import type { Auction, Tx } from "../types.ts";
import { getIncrementTable } from "./shops.ts";

/** BUILD_SPEC 11.2. Sent to anyone: no max bids, reserve amount, customer IDs or emails. */
export type PublicLotState = {
  id: string;
  productHandle: string;
  format: Auction["format"];
  title: string;
  imageUrl: string | null;
  lotNumber: number | null;
  status: "SCHEDULED" | "LIVE" | "ENDED" | "CANCELLED";
  outcome: string | null;
  currency: string;
  currentPrice: number;
  minNextBid: number;
  bidCount: number;
  startsAt: string;
  endsAt: string;
  serverTime: string;
  leaderHandle: string | null;
  reserveSet: boolean;
  reserveMet: boolean;
  buyNowPrice: number | null;
  /** FALLING: when the price drops next. */
  nextDropAt: string | null;
  version: number;
};

/** Drafts are left out: they are not public yet. */
export async function publicLots(
  tx: Tx,
  shop: { id: string; currency: string },
  auctions: Auction[],
  now: Date,
): Promise<PublicLotState[]> {
  const visible = auctions.filter((a) => a.status !== "DRAFT");
  const leaders = visible.flatMap((a) => a.leaderBidderId ?? []);
  const handles = new Map(
    leaders.length
      ? (await tx.bidder.findMany({ where: { id: { in: leaders } }, select: { id: true, handle: true } }))
          .map((b) => [b.id, b.handle])
      : [],
  );
  const tables = new Map<string | null, Awaited<ReturnType<typeof getIncrementTable>>>();
  for (const id of new Set(visible.map((a) => a.incrementTableId))) {
    tables.set(id, await getIncrementTable(tx, shop.id, id));
  }
  return visible.map((a) => {
    const hidden = hidesBids(a.format);
    const ended = a.status === "ENDED" || a.status === "CANCELLED";
    const falling = a.format === "FALLING" && !ended ? fallingPrice({ ...a, startsAt: a.startsAt.getTime() }, now.getTime()) : null;
    return {
    id: a.id,
    productHandle: a.productHandle,
    format: a.format,
    title: a.title,
    imageUrl: a.imageUrl,
    lotNumber: a.lotNumber,
    status: a.status as PublicLotState["status"],
    outcome: a.outcome,
    currency: shop.currency,
    currentPrice: falling?.price ?? a.currentPrice,
    minNextBid: falling?.price ?? minNextBid(a, tables.get(a.incrementTableId)),
    bidCount: a.bidCount,
    startsAt: a.startsAt.toISOString(),
    endsAt: a.endsAt.toISOString(),
    serverTime: now.toISOString(),
    leaderHandle: a.leaderBidderId && !(hidden && !ended) ? (handles.get(a.leaderBidderId) ?? null) : null,
    // Only an open auction shows whether its reserve is met.
    reserveSet: a.format === "ENGLISH" && a.reservePrice !== null,
    reserveMet: a.format !== "ENGLISH" || a.reservePrice === null || (a.bidCount > 0 && a.currentPrice >= a.reservePrice),
    buyNowPrice: !ended && isBuyNowAvailable(a) ? a.buyNowPrice : null,
    nextDropAt: falling?.nextDropAt ? new Date(falling.nextDropAt).toISOString() : null,
    version: a.version,
    };
  });
}
