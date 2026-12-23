import type { Minor } from "./money.ts";

export type Plan = "FREE" | "STARTER" | "PRO";
export const PLANS: readonly Plan[] = ["FREE", "STARTER", "PRO"];

/** Features that depend on the plan. Everything else is available to every shop. */
export const FEATURES = {
  UNPAID_AUTOMATION: "Strikes and second-chance offers",
  COMBINED_CHECKOUT: "Combined checkout",
  CSV_IMPORT: "CSV import",
  DAILY_SUMMARY: "Daily summary email",
  NO_BRANDING: "Remove Card Auctions branding",
  FORMATS: "Sealed bids, falling prices and offers",
  EVENTS: "Events with staggered closing",
  BUYERS_PREMIUM: "Buyer's premium",
  DISCORD: "Discord alerts",
  LIVE_VIDEO: "Live video on event pages",
  API: "Bidding API and webhooks",
} as const;
export type Feature = keyof typeof FEATURES;

export type PlanConfig = {
  /** Price per 30 days in US cents. */
  priceMinor: Minor;
  trialDays: number;
  /** Fee on each paid auction's hammer price; 100 = 1%. */
  usageFeeBps: number;
  /** Most that usage fees can reach per 30 days, in US cents. */
  usageCapMinor: Minor;
  /** Non-test auctions a shop may schedule per calendar month; null = unlimited. */
  monthlyAuctionLimit: number | null;
  features: Feature[];
};
export type PlatformConfig = {
  plans: Record<Plan, PlanConfig>;
  /** Calls one API key may make per minute. */
  apiPerMinute: number;
};

const STARTER_FEATURES: Feature[] = [
  "UNPAID_AUTOMATION",
  "COMBINED_CHECKOUT",
  "CSV_IMPORT",
  "DAILY_SUMMARY",
  "NO_BRANDING",
  "FORMATS",
];

/** BUILD_SPEC 14. Starting values only: the app owner edits them in the admin. */
export const DEFAULT_PLATFORM_CONFIG: PlatformConfig = {
  apiPerMinute: 120,
  plans: {
    FREE: {
      priceMinor: 0,
      trialDays: 0,
      usageFeeBps: 0,
      usageCapMinor: 0,
      monthlyAuctionLimit: 10,
      features: [],
    },
    STARTER: {
      priceMinor: 1_900,
      trialDays: 14,
      usageFeeBps: 100,
      usageCapMinor: 50_000,
      monthlyAuctionLimit: null,
      features: STARTER_FEATURES,
    },
    PRO: {
      priceMinor: 4_900,
      trialDays: 14,
      usageFeeBps: 50,
      usageCapMinor: 30_000,
      monthlyAuctionLimit: null,
      features: [...STARTER_FEATURES, "EVENTS", "BUYERS_PREMIUM", "DISCORD", "LIVE_VIDEO", "API"],
    },
  },
};

export function can(plan: Plan, feature: Feature, config = DEFAULT_PLATFORM_CONFIG): boolean {
  return config.plans[plan].features.includes(feature);
}

export function limits(plan: Plan, config = DEFAULT_PLATFORM_CONFIG) {
  return { monthlyAuctionLimit: config.plans[plan].monthlyAuctionLimit };
}

export function withinMonthlyLimit(plan: Plan, used: number, config = DEFAULT_PLATFORM_CONFIG): boolean {
  const limit = config.plans[plan].monthlyAuctionLimit;
  return limit === null || used < limit;
}

/** "2026-12" for the month `now` falls in, in the shop's own time zone. */
export function monthKey(now: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}`;
}
