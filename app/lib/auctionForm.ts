import { fromZoned, parseDecimal } from "@card-auctions/core";
import type { ShopSettings } from "@card-auctions/core";

export const GRADERS = ["PSA", "BGS", "CGC", "SGC", "Other"] as const;
export const DETAIL_FIELDS = [
  ["grade", "Grade"], ["certNumber", "Cert number"], ["condition", "Condition"],
  ["year", "Year"], ["setName", "Set name"], ["cardNumber", "Card number"],
] as const;

export type AuctionFormInput = {
  variantId: string;
  startsAt: Date; endsAt: Date;
  startPrice: number; reservePrice: number | null; buyNowPrice: number | null; buyNowUntilReserve: boolean;
  softCloseWindowSec: number; softCloseExtendSec: number; maxExtensions: number | null;
  incrementTableId: string | null; requiresApproval: boolean; isTest: boolean;
  details: Record<"grader" | (typeof DETAIL_FIELDS)[number][0], string | null>;
};

/** Reads the auction form. `errors` is keyed by field name. */
export function readAuctionForm(
  form: FormData, shop: { currency: string; timezone: string }, settings: ShopSettings, now: number,
): { input: AuctionFormInput; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const amount = (name: string, required: boolean) => {
    if (!text(name)) {
      if (required) errors[name] = "Enter an amount.";
      return null;
    }
    const value = parseDecimal(text(name), shop.currency);
    if (value === null) errors[name] = "Enter an amount such as 12.50.";
    return value;
  };
  const seconds = (name: string, fallback: number) => {
    const value = text(name) ? Number(text(name)) : fallback;
    if (!Number.isInteger(value) || value < 0 || value > 3_600) errors[name] = "Enter 0 to 3600 seconds.";
    return value;
  };
  const at = (name: string) => {
    const value = fromZoned(text(`${name}Date`), text(`${name}Time`), shop.timezone);
    if (value === null) errors[`${name}Time`] = "Enter a date, and a time such as 18:30.";
    return new Date(value ?? now);
  };
  const variantId = text("variantId");
  if (!/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(variantId)) errors.variantId = "Choose a product.";
  const max = text("maxExtensions");
  if (max && !/^\d{1,4}$/.test(max)) errors.maxExtensions = "Enter a whole number.";
  const grader = text("grader");
  const input: AuctionFormInput = {
    variantId,
    startsAt: form.has("startNow") ? new Date(now) : at("starts"),
    endsAt: at("ends"),
    startPrice: amount("startPrice", true) ?? 0,
    reservePrice: amount("reservePrice", false),
    buyNowPrice: amount("buyNowPrice", false),
    buyNowUntilReserve: form.has("buyNowUntilReserve"),
    softCloseWindowSec: seconds("softCloseWindowSec", settings.softCloseWindowSec),
    softCloseExtendSec: seconds("softCloseExtendSec", settings.softCloseExtendSec),
    maxExtensions: max ? Number(max) : null,
    incrementTableId: text("incrementTableId") || null,
    requiresApproval: form.has("requiresApproval"),
    isTest: form.has("isTest"),
    details: {
      grader: (GRADERS as readonly string[]).includes(grader) ? grader : null,
      ...(Object.fromEntries(DETAIL_FIELDS.map(([name]) => [name, text(name).slice(0, 100) || null])) as
        Record<(typeof DETAIL_FIELDS)[number][0], string | null>),
    },
  };
  return { input, errors };
}
