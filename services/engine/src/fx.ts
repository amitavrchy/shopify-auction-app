export type UsdRate = (currency: string) => Promise<number>;
const DAY = 86_400_000;

/** US dollars for one unit of a currency, from a public daily rate table. */
export function createUsdRate(url: string): UsdRate {
  let cached: { at: number; rates: Record<string, number> } | null = null;
  return async (currency) => {
    if (currency === "USD") return 1;
    if (!cached || Date.now() - cached.at > DAY / 2) {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`Exchange rates answered HTTP ${response.status}`);
      cached = { at: Date.now(), rates: ((await response.json()) as { rates: Record<string, number> }).rates };
    }
    const perDollar = cached.rates[currency];
    if (!perDollar) throw new Error(`No exchange rate for ${currency}`);
    return 1 / perDollar;
  };
}
