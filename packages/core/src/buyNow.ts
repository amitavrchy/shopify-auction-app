import { checkLive } from "./auction.ts";
import type { Accepted, AuctionEvent, AuctionState, Rejected } from "./auction.ts";

export function isBuyNowAvailable(
  state: Pick<
    AuctionState,
    "format" | "buyNowPrice" | "bidCount" | "buyNowUntilReserve" | "reservePrice" | "currentPrice"
  >,
): boolean {
  if (state.buyNowPrice === null) return false;
  if (state.format === "OFFER") return true; // "Buy it now, or make an offer"
  if (state.bidCount === 0) return true;
  return (
    state.buyNowUntilReserve &&
    state.reservePrice !== null &&
    state.currentPrice < state.reservePrice
  );
}

export function buyNow<S extends AuctionState>(
  state: S,
  bidderId: string,
  now: number,
):
  | (Accepted<S> & { outcome: "BOUGHT_NOW"; winnerBidderId: string; hammerPrice: number })
  | Rejected {
  const invalid = checkLive(state, now);
  if (invalid) return { ok: false, error: invalid };
  if (!isBuyNowAvailable(state)) return { ok: false, error: { code: "BUY_NOW_UNAVAILABLE" } };

  const price = state.buyNowPrice as number;
  const events: AuctionEvent[] = [];
  if (state.leaderBidderId !== null && state.leaderBidderId !== bidderId) {
    events.push({ type: "OUTBID", bidderId: state.leaderBidderId });
  }
  return {
    ok: true,
    outcome: "BOUGHT_NOW",
    winnerBidderId: bidderId,
    hammerPrice: price,
    newState: {
      ...state,
      status: "ENDED",
      currentPrice: price,
      leaderBidderId: bidderId,
      leaderMaxBid: price,
      bidCount: state.bidCount + 1,
      version: state.version + 1,
    },
    bidRows: [{ bidderId, maxAmount: price, visiblePrice: price, kind: "BUY_NOW" }],
    events,
  };
}
