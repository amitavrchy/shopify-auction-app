import { toDecimal } from "@card-auctions/core";
import type { PlanConfig } from "@card-auctions/core";
import { prisma } from "@card-auctions/db";
import type { ShopInfo } from "./admin.server";

type Subscription = ShopInfo["currentAppInstallation"]["activeSubscriptions"][number];
export const PLAN_NAMES = { STARTER: "Starter", PRO: "Pro" } as const;
export type PaidPlan = keyof typeof PLAN_NAMES;

/** The terms start with the rate, so the rate a merchant agreed to can be read back from Shopify. */
export const usageTerms = (feeBps: number) =>
  `${feeBps / 100}% of the winning bid of each paid auction, converted to USD at the day's rate`;
export const agreedBps = (terms: string | undefined): number | null => {
  const match = /^(\d+(?:\.\d+)?)%/.exec(terms ?? "");
  return match ? Math.round(Number(match[1]) * 100) : null;
};

/** Makes the shop's plan match what Shopify says is active. */
export async function syncSubscription(shopId: string, active: Subscription[]) {
  const current = active.find((s) => s.status === "ACTIVE" && Object.values(PLAN_NAMES).includes(s.name as "Pro"));
  const plan = (Object.keys(PLAN_NAMES) as PaidPlan[]).find((p) => PLAN_NAMES[p] === current?.name);
  const usage = current?.lineItems.find((l) => l.plan.pricingDetails.__typename === "AppUsagePricing");
  await prisma.shop.update({
    where: { id: shopId },
    data: {
      plan: plan ?? "FREE", subscriptionId: current?.id ?? null, usageLineItemId: usage?.id ?? null,
      agreedFeeBps: usage ? agreedBps(usage.plan.pricingDetails.terms) : null,
    },
  });
  return { current, usage };
}

export function subscriptionInput(plan: PaidPlan, config: PlanConfig) {
  const usd = (minor: number) => ({ amount: toDecimal(minor, "USD"), currencyCode: "USD" });
  const lineItems = [
    ...(config.priceMinor > 0
      ? [{ plan: { appRecurringPricingDetails: { price: usd(config.priceMinor), interval: "EVERY_30_DAYS" } } }] : []),
    ...(config.usageFeeBps > 0 ? [{ plan: { appUsagePricingDetails: {
      terms: usageTerms(config.usageFeeBps), cappedAmount: usd(config.usageCapMinor),
    } } }] : []),
  ];
  return { name: PLAN_NAMES[plan], lineItems, trialDays: config.trialDays };
}
