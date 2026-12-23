import { applyBps } from "./money.ts";
import type { Minor } from "./money.ts";
import { DEFAULT_PLATFORM_CONFIG } from "./plans.ts";
import type { Plan } from "./plans.ts";

/** Fee on hammer prices only: not shipping, tax or buyer's premium. */
export function usageFee(plan: Plan, hammerTotal: Minor, config = DEFAULT_PLATFORM_CONFIG): Minor {
  return applyBps(hammerTotal, config.plans[plan].usageFeeBps);
}
