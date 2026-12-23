import type { Accepted, AuctionState, Rejected } from "./auction.ts";
import type { Minor } from "./money.ts";

type Falling = Pick<AuctionState, "startPrice" | "reservePrice" | "dropAmount" | "dropEverySec" | "startsAt">;

/** The price of a FALLING auction, and when it drops next (null once it is at its lowest). */
export function fallingPrice(a: Falling, now: number): { price: Minor; nextDropAt: number | null } {
  const lowest = a.reservePrice ?? 0;
  const every = (a.dropEverySec ?? 0) * 1000;
  if (!a.dropAmount || !every) return { price: a.startPrice, nextDropAt: null };
  const steps = Math.max(0, Math.floor((now - a.startsAt) / every));
  const price = Math.max(lowest, a.startPrice - steps * a.dropAmount);
  return { price, nextDropAt: price > lowest ? a.startsAt + (steps + 1) * every : null };
}

/** What a lot costs at this moment, whatever its format. */
export function priceNow(
  a: Omit<Falling, "startsAt"> & Pick<AuctionState, "format" | "status" | "currentPrice"> & { startsAt: number | Date | string }, now = Date.now(),
): Minor {
  return a.format === "FALLING" && a.status === "LIVE"
    ? fallingPrice({ ...a, startsAt: new Date(a.startsAt).getTime() }, now).price : a.currentPrice;
}

/**
 * FALLING: a bid is "I take it, up to the price I saw". The buyer pays the price of this
 * moment, which can only be the same or lower.
 */
export function takeFalling<S extends AuctionState>(
  state: S, bid: { bidderId: string; maxAmount: Minor }, now: number,
): Accepted<S> | Rejected {
  const { price } = fallingPrice(state, now);
  if (bid.maxAmount < price) return { ok: false, error: { code: "BID_TOO_LOW", minNextBid: price } };
  const { bidderId } = bid;
  return {
    ok: true, events: [],
    bidRows: [{ bidderId, maxAmount: price, visiblePrice: price, kind: "BUY_NOW" }],
    newState: {
      ...state, currentPrice: price, bidCount: state.bidCount + 1, leaderBidderId: bidderId, leaderMaxBid: price,
      version: state.version + 1,
    },
    sale: { outcome: "BOUGHT_NOW", winnerBidderId: bidderId, hammerPrice: price },
  };
}

/**
 * SEALED and OFFER: each bidder has one amount, which they may raise. `ownMax` is what this
 * bidder already has in. The public price stays at the start price.
 */
export function applyHiddenBid<S extends AuctionState>(
  state: S, bid: { bidderId: string; maxAmount: Minor; ownMax: Minor | null },
): Accepted<S> | Rejected {
  const { bidderId, maxAmount, ownMax } = bid;
  if (ownMax !== null && maxAmount <= ownMax) return { ok: false, error: { code: "BID_NOT_HIGHER", yourMax: ownMax } };
  if (maxAmount < state.startPrice) return { ok: false, error: { code: "BID_TOO_LOW", minNextBid: state.startPrice } };
  // On a tie the earlier bid stays ahead.
  const ahead = state.leaderMaxBid === null || maxAmount > state.leaderMaxBid;
  const accepted = state.format === "OFFER" && state.reservePrice !== null && maxAmount >= state.reservePrice;
  return {
    ok: true, events: [],
    bidRows: [{ bidderId, maxAmount, visiblePrice: maxAmount, kind: "MANUAL" }],
    newState: {
      ...state, bidCount: state.bidCount + 1, version: state.version + 1,
      ...(ahead ? { leaderBidderId: bidderId, leaderMaxBid: maxAmount } : {}),
    },
    ...(accepted ? { sale: { outcome: "SOLD" as const, winnerBidderId: bidderId, hammerPrice: maxAmount } } : {}),
  };
}
