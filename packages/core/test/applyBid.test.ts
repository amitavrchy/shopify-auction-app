import { describe, expect, it } from "vitest";
import { applyBid, DEFAULT_INCREMENTS, minNextBid } from "../src/index.ts";
import type { AuctionState } from "../src/index.ts";
import { auction, led, T0 } from "./helpers.ts";

const bid = (state: AuctionState, bidderId: string, maxAmount: number, now = T0) =>
  applyBid(state, { bidderId, maxAmount }, DEFAULT_INCREMENTS, now);
const accepted = (...args: Parameters<typeof bid>) => {
  const result = bid(...args);
  if (!result.ok) throw new Error(result.error.code);
  return result;
};
const error = (...args: Parameters<typeof bid>) => {
  const result = bid(...args);
  return result.ok ? null : result.error;
};

describe("validity", () => {
  it.each([
    ["scheduled", { status: "SCHEDULED" }, "AUCTION_NOT_LIVE"],
    ["draft", { status: "DRAFT" }, "AUCTION_NOT_LIVE"],
    ["cancelled", { status: "CANCELLED" }, "AUCTION_NOT_LIVE"],
    ["live before its start", { startsAt: T0 + 1 }, "AUCTION_NOT_LIVE"],
    ["ended", { status: "ENDED" }, "AUCTION_ENDED"],
    ["exactly at the end", { endsAt: T0 }, "AUCTION_ENDED"],
    ["after the end but not closed yet", { endsAt: T0 - 1 }, "AUCTION_ENDED"],
  ] as const)("rejects a bid on a lot that is %s", (_name, state, code) => {
    expect(error(auction(state), "A", 2_000)).toEqual({ code });
  });
  it("accepts a bid in the last millisecond and at the exact start", () => {
    expect(bid(auction({ endsAt: T0 + 1 }), "A", 2_000).ok).toBe(true);
    expect(bid(auction({ startsAt: T0 }), "A", 2_000).ok).toBe(true);
  });
  it.each([-1, 1.5, Number.NaN])("refuses %s as money", (amount) => {
    expect(() => bid(auction(), "A", amount)).toThrow(RangeError);
  });
});

describe("price and leader", () => {
  it("opens at the start price whatever the first max is", () => {
    const { newState, bidRows, events } = accepted(auction(), "A", 5_000);
    expect(newState).toMatchObject({
      currentPrice: 1_000, leaderBidderId: "A", leaderMaxBid: 5_000, bidCount: 1, version: 1,
    });
    expect(bidRows).toEqual([{ bidderId: "A", maxAmount: 5_000, visiblePrice: 1_000, kind: "MANUAL" }]);
    expect(events).toEqual([]);
  });
  it("requires the start price first, then price plus increment", () => {
    expect(error(auction(), "A", 999)).toEqual({ code: "BID_TOO_LOW", minNextBid: 1_000 });
    expect(minNextBid(led())).toBe(1_050);
    expect(error(led(), "B", 1_049)).toEqual({ code: "BID_TOO_LOW", minNextBid: 1_050 });
    expect(bid(led(), "B", 1_050).ok).toBe(true);
  });
  it("lets the leader raise a max without moving the price", () => {
    const { newState, bidRows, events } = accepted(led(), "A", 6_000);
    expect(newState).toMatchObject({ currentPrice: 1_000, leaderMaxBid: 6_000, bidCount: 2 });
    expect(bidRows).toHaveLength(1);
    expect(events).toEqual([]);
  });
  it.each([5_000, 4_000])("refuses a leader's new max of %s", (max) => {
    expect(error(led(), "A", max)).toEqual({ code: "BID_NOT_HIGHER", yourMax: 5_000 });
  });
  it("makes a higher challenger the leader one increment above the old max", () => {
    const { newState, bidRows, events } = accepted(led(), "B", 9_000);
    expect(newState).toMatchObject({ currentPrice: 5_100, leaderBidderId: "B", leaderMaxBid: 9_000 });
    expect(bidRows.map((r) => r.kind)).toEqual(["MANUAL"]);
    expect(events).toEqual([{ type: "OUTBID", bidderId: "A" }]);
  });
  it("never shows more than the new leader's max", () => {
    expect(accepted(led(), "B", 5_001).newState.currentPrice).toBe(5_001);
  });
  it("answers a losing challenger with an automatic bid", () => {
    const { newState, bidRows, events } = accepted(led(), "B", 3_000);
    expect(newState).toMatchObject({ currentPrice: 3_100, leaderBidderId: "A", bidCount: 3, version: 2 });
    expect(bidRows).toEqual([
      { bidderId: "B", maxAmount: 3_000, visiblePrice: 3_100, kind: "MANUAL" },
      { bidderId: "A", maxAmount: 5_000, visiblePrice: 3_100, kind: "AUTO" },
    ]);
    expect(events).toEqual([{ type: "OUTBID", bidderId: "B" }]);
  });
  it("caps the automatic bid at the leader's max, and the earlier bid wins a tie", () => {
    expect(accepted(led(), "B", 4_950).newState.currentPrice).toBe(5_000);
    expect(accepted(led(), "B", 5_000).newState).toMatchObject({
      currentPrice: 5_000, leaderBidderId: "A",
    });
  });
});

describe("reserve", () => {
  const reserve = { reservePrice: 4_000 };
  it("jumps to the reserve when the first max reaches it", () => {
    expect(accepted(auction(reserve), "A", 4_000).newState.currentPrice).toBe(4_000);
    expect(accepted(auction(reserve), "A", 3_999).newState.currentPrice).toBe(1_000);
  });
  it("jumps when the leader raises to it", () => {
    const state = led({ ...reserve, leaderMaxBid: 2_000 });
    expect(accepted(state, "A", 4_500).newState.currentPrice).toBe(4_000);
  });
  it("leaves a price that is already above the reserve", () => {
    expect(accepted(led(reserve), "B", 9_000).newState.currentPrice).toBe(5_100);
  });
});

describe("soft close", () => {
  const ending = (seconds: number, extra = {}) => auction({ endsAt: T0 + seconds * 1_000, ...extra });
  it("moves the end to now plus the extension inside the window", () => {
    const { newState, events } = accepted(ending(30), "A", 1_000);
    expect(newState).toMatchObject({ endsAt: T0 + 120_000, extensionCount: 1 });
    expect(events).toEqual([{ type: "EXTENDED", endsAt: T0 + 120_000 }]);
  });
  it("does nothing outside the window", () => {
    expect(accepted(ending(121), "A", 1_000).newState).toMatchObject({
      endsAt: T0 + 121_000, extensionCount: 0,
    });
  });
  it("never shortens the auction, or spends an extension without moving the end", () => {
    const { newState, events } = accepted(ending(100, { softCloseExtendSec: 60 }), "A", 1_000);
    expect(newState).toMatchObject({ endsAt: T0 + 100_000, extensionCount: 0 });
    expect(events).toEqual([]);
  });
  it("stops at the merchant's extension cap", () => {
    const at = (extensionCount: number) =>
      accepted(ending(30, { maxExtensions: 2, extensionCount }), "A", 1_000).newState;
    expect(at(1)).toMatchObject({ endsAt: T0 + 120_000, extensionCount: 2 });
    expect(at(2)).toMatchObject({ endsAt: T0 + 30_000, extensionCount: 2 });
  });
});
