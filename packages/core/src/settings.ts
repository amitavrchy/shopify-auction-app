import { FEATURES, DEFAULT_PLATFORM_CONFIG, PLANS } from "./plans.ts";
import type { Feature, PlanConfig, PlatformConfig } from "./plans.ts";
import type { ShippingRule } from "./settlement.ts";

/** Everything a merchant can change from the Settings page. */
export type ShopSettings = {
  paymentDeadlineHours: number;
  reminderHoursBeforeDue: number[];
  strikeThreshold: number;
  strikeWindowMonths: number;
  secondChanceHours: number;
  maxSecondChanceOffers: number;
  combineWindowHours: number;
  eventGraceMinutes: number;
  shipping: ShippingRule;
  premiumTaxable: boolean;
  softCloseWindowSec: number;
  softCloseExtendSec: number;
  defaultMaxExtensions: number | null;
  highValueThresholdMinor: number | null;
  bidRateLimit: { bids: number; perSeconds: number };
  outbidEmailCooldownSec: number;
  endingSoonMinutes: number;
  dailySummaryHour: number;
  defaultIncrementTableId: string | null;
  discordWebhookUrl: string | null;
  discordEvents: { live: boolean; endingSoon: boolean; sold: boolean };
  /** Show amounts in the shopper's currency too, and let them type bids in it. */
  shopperCurrency: boolean;
  termsText: string;
  senderName: string;
};

export const DEFAULT_SHOP_SETTINGS: ShopSettings = {
  paymentDeadlineHours: 48,
  reminderHoursBeforeDue: [24, 4],
  strikeThreshold: 2,
  strikeWindowMonths: 12,
  secondChanceHours: 24,
  maxSecondChanceOffers: 2,
  combineWindowHours: 6,
  eventGraceMinutes: 15,
  shipping: { firstMinor: 500, additionalMinor: 100, capMinor: 1_500, title: "Combined shipping" },
  premiumTaxable: true,
  softCloseWindowSec: 120,
  softCloseExtendSec: 120,
  defaultMaxExtensions: null,
  highValueThresholdMinor: null,
  bidRateLimit: { bids: 5, perSeconds: 10 },
  outbidEmailCooldownSec: 60,
  endingSoonMinutes: 10,
  dailySummaryHour: 8,
  defaultIncrementTableId: null,
  discordWebhookUrl: null,
  discordEvents: { live: true, endingSoon: true, sold: true },
  shopperCurrency: false,
  termsText:
    "A bid is a binding offer to buy. If you win, you agree to pay the invoice before its deadline. Unpaid wins can lead to your account being blocked from bidding.",
  senderName: "",
};

type Range = readonly [min: number, max: number];
const MAX_MONEY = 2_000_000_000;

/** Allowed range of every numeric setting; the admin forms use the same table. */
export const SETTING_RANGES = {
  paymentDeadlineHours: [1, 720],
  strikeThreshold: [1, 20],
  strikeWindowMonths: [1, 60],
  secondChanceHours: [1, 168],
  maxSecondChanceOffers: [0, 10],
  combineWindowHours: [0, 168],
  eventGraceMinutes: [0, 1_440],
  softCloseWindowSec: [0, 3_600],
  softCloseExtendSec: [0, 3_600],
  outbidEmailCooldownSec: [0, 86_400],
  endingSoonMinutes: [1, 1_440],
  dailySummaryHour: [0, 23],
} as const satisfies Partial<Record<keyof ShopSettings, Range>>;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** Collects problems, and falls back to a safe value for each one. */
class Reader {
  errors: Record<string, string> = {};
  int(source: Obj, key: string, range: Range, fallback: number, path = key): number {
    const value = source[key];
    if (value === undefined) return fallback;
    if (Number.isInteger(value) && (value as number) >= range[0] && (value as number) <= range[1]) {
      return value as number;
    }
    this.errors[path] = `Enter a whole number from ${range[0]} to ${range[1]}.`;
    return fallback;
  }
  nullableInt(source: Obj, key: string, range: Range, fallback: number | null, path = key) {
    return source[key] === null ? null : this.int(source, key, range, fallback as number, path) ?? null;
  }
  bool(source: Obj, key: string, fallback: boolean, path = key): boolean {
    const value = source[key];
    if (value === undefined) return fallback;
    if (typeof value === "boolean") return value;
    this.errors[path] = "Choose on or off.";
    return fallback;
  }
  text(source: Obj, key: string, max: number, fallback: string, path = key): string {
    const value = source[key];
    if (value === undefined) return fallback;
    if (typeof value === "string" && value.length <= max) return value;
    this.errors[path] = `Use at most ${max} characters.`;
    return fallback;
  }
  nullableText(source: Obj, key: string, fallback: string | null): string | null {
    const value = source[key];
    return typeof value === "string" ? value || null : value === null ? null : fallback;
  }
}

export type Parsed<T> = { value: T; errors: Record<string, string> };

/** Reads stored or submitted settings: missing keys get defaults, bad ones an error. */
export function parseShopSettings(input: unknown): Parsed<ShopSettings> {
  const d = DEFAULT_SHOP_SETTINGS;
  const s = obj(input);
  const r = new Reader();
  const ranged = Object.fromEntries(
    Object.entries(SETTING_RANGES).map(([key, range]) => [
      key,
      r.int(s, key, range, d[key as keyof typeof SETTING_RANGES]),
    ]),
  ) as Record<keyof typeof SETTING_RANGES, number>;

  let reminders = d.reminderHoursBeforeDue;
  if (s.reminderHoursBeforeDue !== undefined) {
    const list = s.reminderHoursBeforeDue;
    if (
      Array.isArray(list) &&
      list.length <= 5 &&
      list.every((h) => Number.isInteger(h) && h >= 1 && h <= 720)
    ) {
      reminders = [...new Set(list as number[])].sort((a, b) => b - a);
    } else {
      r.errors.reminderHoursBeforeDue = "Enter up to 5 whole numbers of hours, from 1 to 720.";
    }
  }

  const ship = obj(s.shipping);
  const rate = obj(s.bidRateLimit);
  const discord = obj(s.discordEvents);
  const value: ShopSettings = {
    ...ranged,
    reminderHoursBeforeDue: reminders,
    shipping: {
      firstMinor: r.int(ship, "firstMinor", [0, MAX_MONEY], d.shipping.firstMinor, "shipping.firstMinor"),
      additionalMinor: r.int(
        ship, "additionalMinor", [0, MAX_MONEY], d.shipping.additionalMinor, "shipping.additionalMinor",
      ),
      capMinor: r.nullableInt(ship, "capMinor", [0, MAX_MONEY], d.shipping.capMinor, "shipping.capMinor"),
      title: r.text(ship, "title", 100, d.shipping.title, "shipping.title"),
    },
    premiumTaxable: r.bool(s, "premiumTaxable", d.premiumTaxable),
    defaultMaxExtensions: r.nullableInt(s, "defaultMaxExtensions", [0, 1_000], d.defaultMaxExtensions),
    highValueThresholdMinor: r.nullableInt(
      s, "highValueThresholdMinor", [1, MAX_MONEY], d.highValueThresholdMinor,
    ),
    bidRateLimit: {
      bids: r.int(rate, "bids", [1, 100], d.bidRateLimit.bids, "bidRateLimit.bids"),
      perSeconds: r.int(rate, "perSeconds", [1, 3_600], d.bidRateLimit.perSeconds, "bidRateLimit.perSeconds"),
    },
    defaultIncrementTableId: r.nullableText(s, "defaultIncrementTableId", d.defaultIncrementTableId),
    discordWebhookUrl: r.nullableText(s, "discordWebhookUrl", d.discordWebhookUrl),
    discordEvents: {
      live: r.bool(discord, "live", d.discordEvents.live, "discordEvents.live"),
      endingSoon: r.bool(discord, "endingSoon", d.discordEvents.endingSoon, "discordEvents.endingSoon"),
      sold: r.bool(discord, "sold", d.discordEvents.sold, "discordEvents.sold"),
    },
    shopperCurrency: r.bool(s, "shopperCurrency", d.shopperCurrency),
    termsText: r.text(s, "termsText", 10_000, d.termsText),
    senderName: r.text(s, "senderName", 100, d.senderName),
  };
  return { value, errors: r.errors };
}

/** The app owner's plan prices, fees, caps and limits. */
export function parsePlatformConfig(input: unknown): Parsed<PlatformConfig> {
  const plansIn = obj(obj(input).plans);
  const r = new Reader();
  const plans = {} as PlatformConfig["plans"];
  for (const plan of PLANS) {
    const d = DEFAULT_PLATFORM_CONFIG.plans[plan];
    const p = obj(plansIn[plan]);
    const at = (key: string) => `${plan}.${key}`;
    const config: PlanConfig = {
      priceMinor: r.int(p, "priceMinor", [0, 1_000_000], d.priceMinor, at("priceMinor")),
      trialDays: r.int(p, "trialDays", [0, 365], d.trialDays, at("trialDays")),
      usageFeeBps: r.int(p, "usageFeeBps", [0, 2_000], d.usageFeeBps, at("usageFeeBps")),
      usageCapMinor: r.int(p, "usageCapMinor", [0, 1_000_000], d.usageCapMinor, at("usageCapMinor")),
      monthlyAuctionLimit: r.nullableInt(
        p, "monthlyAuctionLimit", [0, 1_000_000], d.monthlyAuctionLimit, at("monthlyAuctionLimit"),
      ),
      features: Array.isArray(p.features)
        ? (Object.keys(FEATURES) as Feature[]).filter((f) => (p.features as unknown[]).includes(f))
        : d.features,
    };
    if (plan === "FREE" && (config.priceMinor > 0 || config.usageFeeBps > 0)) {
      r.errors[at("priceMinor")] = "The Free plan cannot charge a price or a fee.";
      config.priceMinor = 0;
      config.usageFeeBps = 0;
    }
    if (config.usageFeeBps > 0 && config.usageCapMinor === 0) {
      r.errors[at("usageCapMinor")] = "Shopify requires a cap when there is a usage fee.";
      config.usageCapMinor = d.usageCapMinor;
    }
    plans[plan] = config;
  }
  const apiPerMinute = r.int(obj(input), "apiPerMinute", [1, 10_000], DEFAULT_PLATFORM_CONFIG.apiPerMinute);
  return { value: { plans, apiPerMinute }, errors: r.errors };
}
