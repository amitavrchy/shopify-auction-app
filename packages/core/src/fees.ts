import { applyBps } from "./money.ts";
import type { Minor } from "./money.ts";
import { DEFAULT_PLATFORM_CONFIG } from "./plans.ts";
import type { Plan } from "./plans.ts";

/** Fee on hammer prices only: not shipping, tax or buyer's premium. */
export function usageFee(plan: Plan, hammerTotal: Minor, config = DEFAULT_PLATFORM_CONFIG, agreedBps?: number | null): Minor {
  return applyBps(hammerTotal, feeBps(plan, config, agreedBps));
}

/** The rate a merchant accepted stays theirs when the plan's rate changes later. */
export function feeBps(plan: Plan, config = DEFAULT_PLATFORM_CONFIG, agreedBps?: number | null): number {
  return plan === "FREE" ? 0 : (agreedBps ?? config.plans[plan].usageFeeBps);
}
