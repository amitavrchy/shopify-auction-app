import type { AuctionState } from "../src/index.ts";

export const T0 = Date.UTC(2026, 11, 23, 12);
export function auction(overrides: Partial<AuctionState> = {}): AuctionState {
  return {
    format: "ENGLISH",
    dropAmount: null,
    dropEverySec: null,
    status: "LIVE",
    startsAt: T0 - 3_600_000,
    endsAt: T0 + 3_600_000,
    startPrice: 1_000,
    reservePrice: null,
    buyNowPrice: null,
    buyNowUntilReserve: false,
    currentPrice: 1_000,
    bidCount: 0,
    leaderBidderId: null,
    leaderMaxBid: null,
    softCloseWindowSec: 120,
    softCloseExtendSec: 120,
    extensionCount: 0,
    maxExtensions: null,
    version: 0,
    ...overrides,
  };
}
/** A leads at 1000 with a secret max of 5000. */
export const led = (overrides: Partial<AuctionState> = {}) =>
  auction({ bidCount: 1, leaderBidderId: "A", leaderMaxBid: 5_000, version: 1, ...overrides });
