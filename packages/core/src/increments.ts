import type { Minor } from "./money.ts";

export type IncrementStep = { fromMinor: Minor; incrementMinor: Minor };
export type IncrementTable = readonly IncrementStep[];

/** BUILD_SPEC 9.1. The same numbers are used in minor units for any currency. */
export const DEFAULT_INCREMENTS: IncrementTable = [
  { fromMinor: 0, incrementMinor: 5 },
  { fromMinor: 100, incrementMinor: 25 },
  { fromMinor: 500, incrementMinor: 50 },
  { fromMinor: 2_500, incrementMinor: 100 },
  { fromMinor: 10_000, incrementMinor: 250 },
  { fromMinor: 25_000, incrementMinor: 500 },
  { fromMinor: 50_000, incrementMinor: 1_000 },
  { fromMinor: 100_000, incrementMinor: 2_500 },
  { fromMinor: 250_000, incrementMinor: 5_000 },
  { fromMinor: 500_000, incrementMinor: 10_000 },
];

export function increment(price: Minor, table: IncrementTable = DEFAULT_INCREMENTS): Minor {
  let result = table[0].incrementMinor;
  for (const step of table) {
    if (step.fromMinor > price) break;
    result = step.incrementMinor;
  }
  return result;
}

/** Validates a merchant's table; returns an error message, or null when valid. */
export function validateIncrementTable(table: unknown): string | null {
  if (!Array.isArray(table) || table.length === 0) return "Add at least one step.";
  let previous = -1;
  for (const [index, step] of table.entries()) {
    const from = step?.fromMinor;
    const amount = step?.incrementMinor;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(amount)) {
      return `Step ${index + 1} must use whole minor units.`;
    }
    if (index === 0 && from !== 0) return "The first step must start at 0.";
    if (from <= previous) return "Steps must be in increasing order.";
    if (amount <= 0) return `Step ${index + 1} needs an increment above 0.`;
    previous = from;
  }
  return null;
}
