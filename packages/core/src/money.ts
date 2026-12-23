/** Money is always an integer number of minor units (cents). */
export type Minor = number;

export function assertMinor(value: number, name = "amount"): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer in minor units`);
  }
}

/** amount * bps / 10000, rounded half up to a whole minor unit. */
export function applyBps(amount: Minor, bps: number): Minor {
  assertMinor(amount);
  assertMinor(bps, "bps");
  return Number((BigInt(amount) * BigInt(bps) + 5000n) / 10000n);
}

const digitsCache = new Map<string, number>();
/** Number of decimal places a currency uses (USD 2, JPY 0, KWD 3). */
export function currencyDigits(currency: string): number {
  let digits = digitsCache.get(currency);
  if (digits === undefined) {
    digits =
      new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2;
    digitsCache.set(currency, digits);
  }
  return digits;
}

/** 1250, "USD" -> "12.50". The decimal string Shopify's API expects. */
export function toDecimal(amount: Minor, currency: string): string {
  assertMinor(amount);
  const digits = currencyDigits(currency);
  if (digits === 0) return String(amount);
  const text = String(amount).padStart(digits + 1, "0");
  return `${text.slice(0, -digits)}.${text.slice(-digits)}`;
}

/** "12.50", "USD" -> 1250. Returns null when the text is not a valid amount. */
export function parseDecimal(text: string, currency: string): Minor | null {
  const digits = currencyDigits(currency);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > digits) return null;
  const value = Number(match[1] + fraction.padEnd(digits, "0"));
  return Number.isSafeInteger(value) ? value : null;
}

export function formatMoney(amount: Minor, currency: string, locale = "en-US"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(
    Number(toDecimal(amount, currency)),
  );
}
