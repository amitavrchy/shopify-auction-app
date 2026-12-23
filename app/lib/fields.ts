import { FEATURES, PLANS, parseDecimal, toDecimal } from "@card-auctions/core";
import type { Feature, PlatformConfig, ShopSettings } from "@card-auctions/core";

/** One list describes a form: the page draws it and the server reads it back. */
export type Field = {
  path: string;
  label: string;
  kind: "int" | "money" | "percent" | "bool" | "text" | "longText" | "hours";
  details?: string;
  suffix?: string;
  /** Empty means "none" and is stored as null. */
  optional?: boolean;
};
export type FieldGroup = { heading: string; intro?: string; fields: Field[] };

export const SETTINGS_FORM: FieldGroup[] = [
  { heading: "Payment", fields: [
    { path: "paymentDeadlineHours", label: "Time to pay an invoice", kind: "int", suffix: "hours" },
    { path: "reminderHoursBeforeDue", label: "Payment reminders", kind: "hours",
      details: "Hours before the deadline, separated by commas. Up to 5." },
    { path: "combineWindowHours", label: "Combine single wins for", kind: "int", suffix: "hours",
      details: "Wins in this window go on one invoice. 0 sends each invoice at once." },
    { path: "eventGraceMinutes", label: "Send event invoices after the last lot", kind: "int", suffix: "minutes" },
    { path: "premiumTaxable", label: "Charge tax on the buyer's premium", kind: "bool" },
  ] },
  { heading: "Shipping on auction invoices", intro: "Set all amounts to 0 for free shipping.", fields: [
    { path: "shipping.title", label: "Shipping name on the invoice", kind: "text" },
    { path: "shipping.firstMinor", label: "First item", kind: "money" },
    { path: "shipping.additionalMinor", label: "Each additional item", kind: "money" },
    { path: "shipping.capMinor", label: "Highest shipping charge", kind: "money", optional: true,
      details: "Leave empty for no limit." },
  ] },
  { heading: "Unpaid invoices", fields: [
    { path: "strikeThreshold", label: "Block a bidder after", kind: "int", suffix: "strikes" },
    { path: "strikeWindowMonths", label: "Count strikes from the last", kind: "int", suffix: "months" },
    { path: "maxSecondChanceOffers", label: "Second-chance offers per lot", kind: "int",
      details: "0 turns the offers off." },
    { path: "secondChanceHours", label: "Second-chance offer stays open", kind: "int", suffix: "hours" },
  ] },
  { heading: "Bidding", intro: "The first three are starting values for new auctions.", fields: [
    { path: "softCloseWindowSec", label: "Extend when a bid comes in the last", kind: "int", suffix: "seconds",
      details: "0 turns extensions off." },
    { path: "softCloseExtendSec", label: "Extend to at least", kind: "int", suffix: "seconds" },
    { path: "defaultMaxExtensions", label: "Most extensions per auction", kind: "int", optional: true,
      details: "Leave empty for no limit." },
    { path: "highValueThresholdMinor", label: "Require approval from", kind: "money", optional: true,
      details: "Bidders need your approval for lots at or above this price. Leave empty for never." },
    { path: "bidRateLimit.bids", label: "Bids allowed per bidder", kind: "int" },
    { path: "bidRateLimit.perSeconds", label: "Within", kind: "int", suffix: "seconds" },
    { path: "shopperCurrency", label: "Let shoppers bid in their own currency", kind: "bool",
      details: "For stores that sell in several currencies. Bids are kept, and invoices are sent, in your store's currency." },
    { path: "termsText", label: "Auction terms", kind: "longText",
      details: "Bidders accept these once, before their first bid." },
  ] },
  { heading: "Emails and alerts", fields: [
    { path: "senderName", label: "Sender name", kind: "text", details: "Leave empty to use your shop's name." },
    { path: "outbidEmailCooldownSec", label: "Wait between outbid emails", kind: "int", suffix: "seconds",
      details: "Per bidder and lot." },
    { path: "endingSoonMinutes", label: "Send \"ending soon\" alerts", kind: "int", suffix: "minutes before the end" },
    { path: "dailySummaryHour", label: "Send the daily summary at", kind: "int", suffix: "o'clock (0-23)" },
    { path: "discordEvents.live", label: "Discord: lot goes live", kind: "bool" },
    { path: "discordEvents.endingSoon", label: "Discord: lot is ending soon", kind: "bool" },
    { path: "discordEvents.sold", label: "Discord: lot is sold", kind: "bool" },
  ] },
];

export const PLATFORM_FORM: FieldGroup[] = [...PLANS.map((plan): FieldGroup => ({
  heading: plan === "FREE" ? "Free" : plan === "STARTER" ? "Starter" : "Pro",
  fields: [
    ...(plan === "FREE" ? [] : ([
      { path: `${plan}.priceMinor`, label: "Price per 30 days", kind: "money" },
      { path: `${plan}.trialDays`, label: "Free trial", kind: "int", suffix: "days" },
      { path: `${plan}.usageFeeBps`, label: "Fee on each paid auction", kind: "percent" },
      { path: `${plan}.usageCapMinor`, label: "Fee cap per 30 days", kind: "money" },
    ] satisfies Field[])),
    { path: `${plan}.monthlyAuctionLimit`, label: "Auctions per month", kind: "int", optional: true,
      details: "Leave empty for unlimited." },
    ...(Object.keys(FEATURES) as Feature[]).map((f): Field => ({
      path: `${plan}.features.${f}`, label: FEATURES[f], kind: "bool",
    })),
  ],
})), { heading: "Bidding API", fields: [
  { path: "apiPerMinute", label: "Calls per key", kind: "int", suffix: "per minute" },
] }];

type Obj = Record<string, unknown>;
const read = (source: unknown, path: string) =>
  path.split(".").reduce<unknown>((v, key) => (v as Obj | undefined)?.[key], source);
function write(target: Obj, path: string, value: unknown) {
  const keys = path.split(".");
  const last = keys.pop()!;
  let at = target;
  for (const key of keys) at = (at[key] ??= {}) as Obj;
  at[last] = value;
}

/** What a field shows for a stored value. */
export function fieldValue(source: unknown, field: Field, currency: string): string | boolean {
  const value = read(source, field.path);
  if (field.kind === "bool") return value === true;
  if (value === null || value === undefined) return "";
  if (field.kind === "money") return toDecimal(value as number, currency);
  if (field.kind === "percent") return String((value as number) / 100);
  if (field.kind === "hours") return (value as number[]).join(", ");
  return String(value);
}

/** Reads submitted text into plain values. A value that cannot be read becomes NaN, which the validator refuses. */
export function readFields(form: FormData, groups: FieldGroup[], currency: string): Obj {
  const out: Obj = {};
  for (const field of groups.flatMap((g) => g.fields)) {
    const raw = form.get(field.path);
    const text = typeof raw === "string" ? raw.trim() : "";
    const whole = (t: string) => (/^\d+$/.test(t) ? Number(t) : NaN);
    let value: unknown;
    if (field.kind === "bool") value = raw !== null;
    else if (field.kind === "text" || field.kind === "longText") value = text;
    else if (field.kind === "hours") value = text ? text.split(",").map((t) => whole(t.trim())) : [];
    else if (!text) value = field.optional ? null : NaN;
    else if (field.kind === "money") value = parseDecimal(text, currency) ?? NaN;
    else if (field.kind === "percent") value = parseDecimal(text, "USD") ?? NaN;
    else value = whole(text);
    write(out, field.path, value);
  }
  return out;
}

/** The form leaves out the Discord address and the default table, which have controls of their own. */
export const readSettingsForm = (form: FormData, current: ShopSettings, currency: string) => ({
  ...current, ...readFields(form, SETTINGS_FORM, currency),
});

export function readPlatformForm(form: FormData): unknown {
  const { apiPerMinute, ...values } = readFields(form, PLATFORM_FORM, "USD") as Record<string, Obj>;
  const plans = Object.fromEntries(Object.entries(values).map(([plan, config]) => [plan, {
    ...config,
    ...(plan === "FREE" ? { priceMinor: 0, trialDays: 0, usageFeeBps: 0, usageCapMinor: 0 } : {}),
    features: Object.entries(config.features as Obj).filter(([, on]) => on).map(([f]) => f),
  }]));
  return { plans, apiPerMinute };
}

/** Features as an object, the way the form addresses them. */
export function platformFormValues(config: PlatformConfig) {
  return { apiPerMinute: config.apiPerMinute, ...Object.fromEntries(PLANS.map((plan) => [plan, {
    ...config.plans[plan],
    features: Object.fromEntries(config.plans[plan].features.map((f) => [f, true])),
  }])) };
}
