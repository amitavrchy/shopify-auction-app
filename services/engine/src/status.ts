import { enqueue } from "@card-auctions/db";
import type { Db } from "@card-auctions/db";

const HEARTBEAT_FRESH_MS = 15_000;
const LATE_MS = 30_000;

export async function beat(db: Db, workerId: string): Promise<void> {
  await db.$executeRaw`
    INSERT INTO "WorkerHeartbeat" ("workerId", "lastBeatAt") VALUES (${workerId}, clock_timestamp())
    ON CONFLICT ("workerId") DO UPDATE SET "lastBeatAt" = EXCLUDED."lastBeatAt"`;
}

async function sinceLastBeat(db: Db): Promise<number | null> {
  const [row] = await db.$queryRaw<{ ms: number | null }[]>`
    SELECT (EXTRACT(EPOCH FROM clock_timestamp() - max("lastBeatAt")) * 1000)::float8 AS ms
    FROM "WorkerHeartbeat"`;
  return row.ms;
}

/** Call at start-up, before the first beat: a gap means every instance was down. */
export async function recordDowntime(db: Db): Promise<void> {
  const ms = await sinceLastBeat(db);
  if (ms === null || ms <= LATE_MS) return;
  const now = Date.now();
  await db.incident.create({
    data: {
      kind: "ENGINE_DOWN", detail: `No engine was running for ${Math.round(ms / 1000)} seconds.`,
      startedAt: new Date(now - ms), resolvedAt: new Date(now),
    },
  });
}

export async function isHealthy(db: Db): Promise<boolean> {
  const ms = await sinceLastBeat(db);
  return ms !== null && ms < HEARTBEAT_FRESH_MS;
}

/** Opens an incident for each shop with a lot more than 30 s late; resolves it once closed. */
export async function watchCloseLag(db: Db): Promise<void> {
  const late = await db.$queryRaw<{ shopId: string; count: number }[]>`
    SELECT "shopId", count(*)::int AS count FROM "Auction"
    WHERE status = 'LIVE' AND "endsAt" < clock_timestamp() - interval '30 seconds'
    GROUP BY "shopId"`;
  const lateShops = late.map((l) => l.shopId);
  await db.incident.updateMany({
    where: { kind: "CLOSE_LAG", resolvedAt: null, shopId: { notIn: lateShops } },
    data: { resolvedAt: new Date() },
  });
  for (const { shopId, count } of late) {
    await db.$transaction(async (tx) => {
      // One instance at a time per shop, so two cannot open the same incident.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lag:${shopId}`}))`;
      if (await tx.incident.findFirst({ where: { shopId, kind: "CLOSE_LAG", resolvedAt: null } })) return;
      const incident = await tx.incident.create({
        data: { shopId, kind: "CLOSE_LAG", detail: `${count} lot(s) closing more than 30 seconds late.` },
      });
      await enqueue(tx, [{
        shopId, type: "EMAIL_MERCHANT_INCIDENT", payload: { incidentId: incident.id }, key: incident.id,
      }]);
    });
  }
}

export type StatusReport = {
  up: boolean;
  closeLagMs: { p50: number | null; p95: number | null };
  lotsClosed24h: number;
  openIncidents: number;
  lastIncident: { kind: string; startedAt: string; resolvedAt: string | null } | null;
};

export async function statusReport(db: Db): Promise<StatusReport> {
  const [up, [lag], openIncidents, last] = await Promise.all([
    isHealthy(db),
    db.$queryRaw<{ p50: number | null; p95: number | null; count: number }[]>`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY "lagMs") AS p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY "lagMs") AS p95, count(*)::int AS count
      FROM "CloseMetric" WHERE "closedAt" > clock_timestamp() - interval '24 hours'`,
    db.incident.count({ where: { resolvedAt: null, kind: { not: "JOB_DEAD" } } }),
    // A failed job is private to its shop; only platform problems are public.
    db.incident.findFirst({ where: { kind: { not: "JOB_DEAD" } }, orderBy: { startedAt: "desc" } }),
  ]);
  const round = (n: number | null) => (n === null ? null : Math.round(n));
  return {
    up, openIncidents, closeLagMs: { p50: round(lag.p50), p95: round(lag.p95) }, lotsClosed24h: lag.count,
    lastIncident: last && {
      kind: last.kind, startedAt: last.startedAt.toISOString(), resolvedAt: last.resolvedAt?.toISOString() ?? null,
    },
  };
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const INCIDENT_TEXT: Record<string, string> = {
  CLOSE_LAG: "Some lots closed late", ENGINE_DOWN: "The auction engine was offline",
};

export function statusHtml(report: StatusReport, title: string): string {
  const ms = (n: number | null) => (n === null ? "No closings yet" : `${(n / 1000).toFixed(2)} s`);
  const { lastIncident: last } = report;
  const incident = last
    ? `${INCIDENT_TEXT[last.kind] ?? last.kind}, ${last.startedAt.slice(0, 16).replace("T", " ")} UTC` +
      (last.resolvedAt ? " (resolved)" : " (ongoing)")
    : "None recorded";
  const row = (name: string, value: string) => `<div><dt>${name}</dt><dd>${escapeHtml(value)}</dd></div>`;
  const good = report.up && report.openIncidents === 0;
  const headline = !report.up
    ? "Auctions are not closing right now"
    : good ? "Auctions are closing on time" : "Some auctions are affected";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60">
<title>${escapeHtml(title)}</title><style>
:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1.25rem}
h1{font-size:1rem;font-weight:500;margin:0}p{font-size:1.75rem;font-weight:650;line-height:1.2;margin:.5rem 0 2rem;color:${good ? "#13795b" : "#c2410c"}}
dl{margin:0}dl div{display:flex;justify-content:space-between;gap:1rem;padding:.75rem 0;border-top:1px solid #8884}dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
</style></head><body><h1>${escapeHtml(title)}</h1><p>${headline}</p><dl>
${row("Typical closing delay, last 24 hours", ms(report.closeLagMs.p50))}
${row("95% of lots closed within", ms(report.closeLagMs.p95))}
${row("Lots closed, last 24 hours", String(report.lotsClosed24h))}
${row("Last incident", incident)}
</dl></body></html>`;
}
