import { describe, expect, it } from "vitest";
import * as core from "../src/index.ts";
import { auction, led, T0 } from "./helpers.ts";

const HOUR = 3_600_000;

describe("increments", () => {
  it.each([
    [0, 5], [99, 5], [100, 25], [499, 25], [500, 50], [2_499, 50], [2_500, 100], [9_999, 100],
    [10_000, 250], [24_999, 250], [25_000, 500], [49_999, 500], [50_000, 1_000], [99_999, 1_000],
    [100_000, 2_500], [249_999, 2_500], [250_000, 5_000], [499_999, 5_000], [500_000, 10_000],
    [9_000_000, 10_000],
  ])("at %i is %i", (price, step) => expect(core.increment(price)).toBe(step));
  it("validates custom tables", () => {
    const step = (fromMinor: number, incrementMinor: number) => ({ fromMinor, incrementMinor });
    expect(core.validateIncrementTable(core.DEFAULT_INCREMENTS)).toBeNull();
    for (const bad of [[], null, [step(1, 5)], [step(0, 0)], [step(0, 5), step(0, 6)], [step(0, 1.5)]]) {
      expect(core.validateIncrementTable(bad)).toBeTypeOf("string");
    }
  });
});

describe("money", () => {
  it("rounds basis points half up without floating point", () => {
    expect(core.applyBps(50, 100)).toBe(1);
    expect(core.applyBps(49, 100)).toBe(0);
    expect(core.applyBps(12_345, 1_000)).toBe(1_235);
    expect(core.applyBps(9_007_199_254_740_991, 10_000)).toBe(9_007_199_254_740_991);
  });
  it("converts for currencies with 0, 2 and 3 decimals", () => {
    expect(core.toDecimal(5, "USD")).toBe("0.05");
    expect(core.toDecimal(1_250, "JPY")).toBe("1250");
    expect(core.toDecimal(1_250, "KWD")).toBe("1.250");
    expect(core.parseDecimal("12.5", "USD")).toBe(1_250);
    expect(core.parseDecimal("12.5", "JPY")).toBeNull();
    for (const bad of ["", "-1", "1.234", "1e3", "abc"]) expect(core.parseDecimal(bad, "USD")).toBeNull();
    expect(core.formatMoney(1_250, "USD")).toBe("$12.50");
  });
});

describe("buy it now", () => {
  const bin = { buyNowPrice: 8_000 };
  it("ends the auction at once and tells the previous leader", () => {
    const first = core.buyNow(auction(bin), "B", T0);
    expect(first).toMatchObject({
      ok: true, outcome: "BOUGHT_NOW", winnerBidderId: "B", hammerPrice: 8_000, events: [],
      newState: { status: "ENDED", currentPrice: 8_000, bidCount: 1, version: 1 },
    });
    const late = led({ ...bin, buyNowUntilReserve: true, reservePrice: 6_000 });
    expect(core.buyNow(late, "B", T0)).toMatchObject({ events: [{ type: "OUTBID", bidderId: "A" }] });
    expect(core.buyNow(late, "A", T0)).toMatchObject({ ok: true, events: [] });
  });
  it.each([
    ["no price", auction()],
    ["a bid", led(bin)],
    ["the until-reserve option but no reserve", led({ ...bin, buyNowUntilReserve: true })],
    ["the reserve met", led({ ...bin, buyNowUntilReserve: true, reservePrice: 1_000 })],
  ])("is unavailable with %s", (_name, state) => {
    expect(core.buyNow(state, "B", T0)).toEqual({ ok: false, error: { code: "BUY_NOW_UNAVAILABLE" } });
  });
  it("is refused after the end", () => {
    expect(core.buyNow(auction({ ...bin, endsAt: T0 }), "B", T0)).toMatchObject({ ok: false });
  });
});

describe("close outcome", () => {
  it.each([
    [auction(), "NO_BIDS", null, null],
    [led({ reservePrice: 1_001 }), "RESERVE_NOT_MET", null, null],
    [led({ reservePrice: 1_000 }), "SOLD", "A", 1_000],
    [led(), "SOLD", "A", 1_000],
  ])("case %#", (state, outcome, winnerBidderId, hammerPrice) => {
    expect(core.closeOutcome(state)).toEqual({ outcome, winnerBidderId, hammerPrice });
  });
});

describe("events and settlements", () => {
  it("staggers lots", () => {
    expect(core.staggerEndTimes(T0, 60, 3)).toEqual([T0, T0 + 60_000, T0 + 120_000]);
    expect(() => core.staggerEndTimes(T0, -1, 3)).toThrow(RangeError);
  });
  const window = {
    now: T0, canCombine: true, combineWindowHours: 6, eventGraceMinutes: 15, eventLastLotEndsAt: null,
  };
  it("collects wins for the right time", () => {
    expect(core.collectUntil({ ...window, kind: "SINGLE" })).toBe(T0 + 6 * HOUR);
    expect(core.collectUntil({ ...window, kind: "SINGLE", canCombine: false })).toBe(T0);
    expect(core.collectUntil({ ...window, kind: "BUY_NOW" })).toBe(T0);
    expect(core.collectUntil({ ...window, kind: "SECOND_CHANCE" })).toBe(T0);
    expect(core.collectUntil({ ...window, kind: "EVENT", eventLastLotEndsAt: T0 + HOUR })).toBe(
      T0 + HOUR + 15 * 60_000,
    );
    expect(core.collectUntil({ ...window, kind: "EVENT", eventLastLotEndsAt: T0 - HOUR })).toBe(T0);
  });
  const rule = core.DEFAULT_SHOP_SETTINGS.shipping;
  it.each([[0, 0], [1, 500], [2, 600], [11, 1_500], [50, 1_500]])("ships %i items for %i", (n, cost) => {
    expect(core.shippingFor(n, rule)).toBe(cost);
  });
  it("ships without a cap, and for free", () => {
    expect(core.shippingFor(50, { ...rule, capMinor: null })).toBe(5_400);
    expect(core.shippingFor(5, { ...rule, firstMinor: 0, additionalMinor: 0 })).toBe(0);
  });
  it("adds up an invoice with one premium line per rate", () => {
    const items = [
      { price: 1_005, premiumBps: 1_000 }, { price: 1_000, premiumBps: 1_000 },
      { price: 2_000, premiumBps: 500 }, { price: 700, premiumBps: 0 },
    ];
    expect(core.settlementTotals(items, rule)).toEqual({
      subtotal: 4_705,
      premiumLines: [{ bps: 500, amount: 100 }, { bps: 1_000, amount: 201 }],
      buyersPremium: 301, shipping: 800, total: 5_806,
    });
  });
});

describe("strikes", () => {
  const strike = (createdAt: number, clearedAt: number | null = null) => ({ createdAt, clearedAt });
  const rules = { strikeThreshold: 2, strikeWindowMonths: 12 };
  it("counts only recent strikes that were not cleared", () => {
    const recent = strike(T0 - HOUR);
    expect(core.shouldBlock([recent, recent], rules, T0)).toBe(true);
    expect(core.shouldBlock([recent, strike(T0 - HOUR, T0)], rules, T0)).toBe(false);
    expect(core.shouldBlock([recent, strike(Date.UTC(2025, 11, 23, 11))], rules, T0)).toBe(false);
    expect(core.shouldBlock([recent, strike(Date.UTC(2025, 11, 23, 12))], rules, T0)).toBe(true);
  });
  it("clamps to the end of a short month", () => {
    expect(core.monthsBefore(Date.UTC(2026, 2, 31), 1)).toBe(Date.UTC(2026, 1, 28));
  });
});

describe("plans and fees", () => {
  it("gates features by plan", () => {
    expect(core.can("FREE", "COMBINED_CHECKOUT")).toBe(false);
    expect(core.can("STARTER", "COMBINED_CHECKOUT")).toBe(true);
    expect(core.can("STARTER", "EVENTS")).toBe(false);
    expect(core.can("PRO", "EVENTS")).toBe(true);
  });
  it("stops the Free plan at its 11th auction", () => {
    expect(core.withinMonthlyLimit("FREE", 9)).toBe(true);
    expect(core.withinMonthlyLimit("FREE", 10)).toBe(false);
    expect(core.withinMonthlyLimit("PRO", 10_000)).toBe(true);
  });
  it("charges the plan's fee", () => {
    expect(core.usageFee("FREE", 10_000)).toBe(0);
    expect(core.usageFee("STARTER", 12_350)).toBe(124);
    expect(core.usageFee("PRO", 12_350)).toBe(62);
  });
  it("uses the shop's own month", () => {
    const lateDecemberUtc = Date.UTC(2026, 11, 31, 20);
    expect(core.monthKey(lateDecemberUtc, "UTC")).toBe("2026-12");
    expect(core.monthKey(lateDecemberUtc, "Asia/Dhaka")).toBe("2027-01");
  });
});

describe("admin-editable settings", () => {
  it("fills in defaults, and round-trips them", () => {
    expect(core.parseShopSettings({})).toEqual({ value: core.DEFAULT_SHOP_SETTINGS, errors: {} });
    expect(core.parseShopSettings(null).value).toEqual(core.DEFAULT_SHOP_SETTINGS);
    expect(core.parseShopSettings(core.DEFAULT_SHOP_SETTINGS).errors).toEqual({});
    expect(core.parsePlatformConfig({})).toEqual({ value: core.DEFAULT_PLATFORM_CONFIG, errors: {} });
  });
  it("keeps good values and reports bad ones", () => {
    const { value, errors } = core.parseShopSettings({
      paymentDeadlineHours: 72, strikeThreshold: 0, reminderHoursBeforeDue: [2, 12, 2],
      shipping: { firstMinor: -1, capMinor: null }, highValueThresholdMinor: null,
      bidRateLimit: { bids: 1.5 },
    });
    expect(value).toMatchObject({
      paymentDeadlineHours: 72, strikeThreshold: 2, reminderHoursBeforeDue: [12, 2],
      shipping: { firstMinor: 500, capMinor: null },
    });
    expect(Object.keys(errors).sort()).toEqual([
      "bidRateLimit.bids", "shipping.firstMinor", "strikeThreshold",
    ]);
  });
  it("lets the app owner change caps, fees, limits and features", () => {
    const { value, errors } = core.parsePlatformConfig({
      plans: {
        FREE: { monthlyAuctionLimit: 25 },
        STARTER: { usageCapMinor: 75_000, usageFeeBps: 150, features: ["EVENTS", "NOPE"] },
      },
    });
    expect(errors).toEqual({});
    expect(core.withinMonthlyLimit("FREE", 24, value)).toBe(true);
    expect(core.usageFee("STARTER", 10_000, value)).toBe(150);
    expect(value.plans.STARTER).toMatchObject({ usageCapMinor: 75_000, features: ["EVENTS"] });
    expect(value.plans.PRO).toEqual(core.DEFAULT_PLATFORM_CONFIG.plans.PRO);
  });
  it("refuses a fee without a cap, and any charge on Free", () => {
    const { errors } = core.parsePlatformConfig({
      plans: { FREE: { usageFeeBps: 100 }, PRO: { usageCapMinor: 0 } },
    });
    expect(Object.keys(errors).sort()).toEqual(["FREE.priceMinor", "PRO.usageCapMinor"]);
  });
});
