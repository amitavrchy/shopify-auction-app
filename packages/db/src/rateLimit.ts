import type { Tx } from "./types.ts";

/**
 * Counts one use of `key` and says how long to wait when there were too many.
 * Kept in Postgres, so the limit holds across all app instances.
 */
export async function hitRateLimit(
  tx: Tx, key: string, limit: number, perSeconds: number,
): Promise<{ ok: true } | { ok: false; retryAfterSec: number }> {
  const [row] = await tx.$queryRaw<{ count: number; wait: number }[]>`
    INSERT INTO "RateLimit" AS r (key, count, "resetAt")
    VALUES (${key}, 1, clock_timestamp() + make_interval(secs => ${perSeconds}))
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN r."resetAt" <= clock_timestamp() THEN 1 ELSE r.count + 1 END,
      "resetAt" = CASE WHEN r."resetAt" <= clock_timestamp()
        THEN clock_timestamp() + make_interval(secs => ${perSeconds}) ELSE r."resetAt" END
    RETURNING count, ceil(extract(epoch FROM "resetAt" - clock_timestamp()))::int AS wait`;
  return row.count <= limit ? { ok: true } : { ok: false, retryAfterSec: Math.max(1, row.wait) };
}

export async function clearOldRateLimits(tx: Tx): Promise<void> {
  await tx.$executeRaw`DELETE FROM "RateLimit" WHERE "resetAt" < clock_timestamp() - interval '1 minute'`;
}
