import { describe, expect, it } from "vitest";
import { applyBid, closeOutcome, DEFAULT_INCREMENTS, fallingPrice, isBuyNowAvailable, minNextBid, priceNow } from "../src/index.ts";
import type { AuctionState } from "../src/index.ts";
import { auction, T0 } from "./helpers.ts";

const bid = (state: AuctionState, bidderId: string, maxAmount: number, ownMax: number | null = null, now = T0) =>
  applyBid(state, { bidderId, maxAmount, ownMax }, DEFAULT_INCREMENTS, now);
const next = (...args: Parameters<typeof bid>) => {
  const result = bid(...args);
  if (!result.ok) throw new Error(result.error.code);
  return result;
};

describe("falling price", () => {
  const falling = (data: Partial<AuctionState> = {}) => auction({
    format: "FALLING", startPrice: 10_000, currentPrice: 10_000, reservePrice: 7_500, dropAmount: 1_000, dropEverySec: 60,
    startsAt: T0, ...data,
  });
  it.each([
    [-1, 10_000, 60], [0, 10_000, 60], [59_999, 10_000, 60], [60_000, 9_000, 120], [120_000, 8_000, 180],
    [180_000, 7_500, null], [9e9, 7_500, null], // the last step stops at the lowest price
  ])("after %i ms costs %i", (ms, price, nextSec) => {
    expect(fallingPrice(falling(), T0 + ms)).toEqual({ price, nextDropAt: nextSec === null ? null : T0 + nextSec * 1000 });
  });
  it("sells to the first taker at the price of that moment, never above what they saw", () => {
    const at = T0 + 61_000;
    expect(bid(falling(), "A", 8_999, null, at)).toEqual({ ok: false, error: { code: "BID_TOO_LOW", minNextBid: 9_000 } });
    const { sale, newState, bidRows } = next(falling(), "A", 10_000, null, at);
    expect(sale).toEqual({ outcome: "BOUGHT_NOW", winnerBidderId: "A", hammerPrice: 9_000 });
    expect(newState).toMatchObject({ currentPrice: 9_000, leaderBidderId: "A", bidCount: 1 });
    expect(bidRows).toEqual([{ bidderId: "A", maxAmount: 9_000, visiblePrice: 9_000, kind: "BUY_NOW" }]);
  });
  it("shows the moving price only while live", () => {
    const later = T0 + 60_000;
    expect(priceNow(falling(), later)).toBe(9_000);
    expect(priceNow({ ...falling(), startsAt: new Date(T0) }, later)).toBe(9_000);
    expect(priceNow(falling({ status: "SCHEDULED" }), later)).toBe(10_000);
    expect(priceNow(auction({ currentPrice: 1_234 }), later)).toBe(1_234);
  });
});

describe("sealed bids", () => {
  const sealed = (data: Partial<AuctionState> = {}) => auction({ format: "SEALED", ...data });
  it("keeps the public price, gives nobody a hint and never extends", () => {
    const state = sealed({ endsAt: T0 + 1_000 });
    const { newState, events } = next(next(state, "A", 5_000).newState, "B", 3_000);
    expect(newState).toMatchObject({ currentPrice: 1_000, leaderBidderId: "A", leaderMaxBid: 5_000, bidCount: 2, endsAt: T0 + 1_000 });
    expect(events).toEqual([]);
    expect(minNextBid(newState)).toBe(1_000);
  });
  it("sells to the highest at their own amount; the earlier wins a tie", () => {
    const state = next(next(sealed(), "A", 5_000).newState, "B", 5_000).newState;
    expect(closeOutcome(state)).toEqual({ outcome: "SOLD", winnerBidderId: "A", hammerPrice: 5_000 });
    expect(closeOutcome({ ...state, reservePrice: 5_001 })).toMatchObject({ outcome: "RESERVE_NOT_MET" });
    expect(closeOutcome(sealed())).toMatchObject({ outcome: "NO_BIDS" });
  });
  it("lets a bidder only raise their own bid", () => {
    expect(bid(sealed(), "A", 2_000, 2_000)).toEqual({ ok: false, error: { code: "BID_NOT_HIGHER", yourMax: 2_000 } });
    expect(bid(sealed(), "A", 999)).toEqual({ ok: false, error: { code: "BID_TOO_LOW", minNextBid: 1_000 } });
    expect(bid(sealed(), "A", 2_001, 2_000).ok).toBe(true);
  });
});

describe("offers", () => {
  const offers = (data: Partial<AuctionState> = {}) => auction({ format: "OFFER", reservePrice: 8_000, buyNowPrice: 10_000, ...data });
  it("waits for the merchant below the automatic amount and sells from there", () => {
    const first = next(offers(), "A", 7_999);
    expect(first.sale).toBeUndefined();
    expect(isBuyNowAvailable(first.newState)).toBe(true);
    expect(next(first.newState, "B", 8_000).sale).toEqual({ outcome: "SOLD", winnerBidderId: "B", hammerPrice: 8_000 });
    expect(next(offers({ reservePrice: null }), "A", 99_999).sale).toBeUndefined();
  });
  it("ends unsold when no offer was accepted", () => {
    expect(closeOutcome(next(offers(), "A", 5_000).newState)).toEqual({ outcome: "UNSOLD", winnerBidderId: null, hammerPrice: null });
  });
});
