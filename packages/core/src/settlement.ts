import { applyBps } from "./money.ts";
import type { Minor } from "./money.ts";

export type ShippingRule = {
  firstMinor: Minor;
  additionalMinor: Minor;
  capMinor: Minor | null;
  title: string;
};

export type WinKind = "SINGLE" | "EVENT" | "BUY_NOW" | "SECOND_CHANCE";

/** When a win stops waiting for others and is invoiced. BUILD_SPEC 12, step 2. */
export function collectUntil(input: {
  kind: WinKind;
  now: number;
  canCombine: boolean;
  combineWindowHours: number;
  eventGraceMinutes: number;
  eventLastLotEndsAt: number | null;
}): number {
  if (!input.canCombine || input.kind === "BUY_NOW" || input.kind === "SECOND_CHANCE") {
    return input.now;
  }
  if (input.kind === "EVENT" && input.eventLastLotEndsAt !== null) {
    return Math.max(input.now, input.eventLastLotEndsAt + input.eventGraceMinutes * 60_000);
  }
  return input.now + input.combineWindowHours * 3_600_000;
}

export function shippingFor(itemCount: number, rule: ShippingRule): Minor {
  if (itemCount <= 0) return 0;
  const total = rule.firstMinor + (itemCount - 1) * rule.additionalMinor;
  return rule.capMinor === null ? total : Math.min(total, rule.capMinor);
}

export type SettlementTotals = {
  subtotal: Minor;
  premiumLines: { bps: number; amount: Minor }[];
  buyersPremium: Minor;
  shipping: Minor;
  total: Minor;
};

/** Premium is worked out per rate, so lots from different events can share an invoice. */
export function settlementTotals(
  items: { price: Minor; premiumBps: number }[],
  shippingRule: ShippingRule,
): SettlementTotals {
  const subtotal = items.reduce((sum, item) => sum + item.price, 0);
  const byRate = new Map<number, Minor>();
  for (const { price, premiumBps } of items) {
    if (premiumBps > 0) byRate.set(premiumBps, (byRate.get(premiumBps) ?? 0) + price);
  }
  const premiumLines = [...byRate]
    .sort(([a], [b]) => a - b)
    .map(([bps, base]) => ({ bps, amount: applyBps(base, bps) }));
  const buyersPremium = premiumLines.reduce((sum, line) => sum + line.amount, 0);
  const shipping = shippingFor(items.length, shippingRule);
  return { subtotal, premiumLines, buyersPremium, shipping, total: subtotal + buyersPremium + shipping };
}
