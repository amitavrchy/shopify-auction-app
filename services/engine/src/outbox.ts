import { enqueue } from "@card-auctions/db";
import type { Db, JobType, OutboxJob } from "@card-auctions/db";

const SECOND = 1_000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
/** Wait after failure 1, 2, ... 8 (BUILD_SPEC 9.5); the next failure is final. */
export const BACKOFF_MS = [
  5 * SECOND, 30 * SECOND, 2 * MINUTE, 10 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR,
];
const STUCK_AFTER_MS = 5 * MINUTE;

export type Handler = (job: OutboxJob) => Promise<void>;
export type Handlers = Partial<Record<JobType, Handler>>;

/** Throw to give up at once: trying again cannot help. */
export class PermanentError extends Error {}
/** Throw to try again at a set time without counting it as a failure (rate limits). */
export class RetryLater extends Error {
  delayMs: number;
  constructor(delayMs: number, message = "Rate limited") {
    super(message);
    this.delayMs = delayMs;
  }
}

/** Webhooks go to servers we do not run, so slow ones wait in a lane of their own. */
export type Lane = "main" | "webhooks";

async function claim(db: Db, limit: number, lane: Lane): Promise<OutboxJob[]> {
  // runAt doubles as the time of the claim, which is how stuck jobs are found.
  const rows = await db.$queryRaw<{ id: string }[]>`
    UPDATE "OutboxJob" SET status = 'RUNNING', "runAt" = clock_timestamp()
    WHERE id IN (
      SELECT id FROM "OutboxJob" WHERE status = 'PENDING' AND "runAt" <= clock_timestamp() AND (type = 'WEBHOOK') = ${lane === "webhooks"}
      ORDER BY "runAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING id`;
  return rows.length ? db.outboxJob.findMany({ where: { id: { in: rows.map((r) => r.id) } } }) : [];
}

async function fail(db: Db, job: OutboxJob, error: unknown): Promise<void> {
  const lastError = (error instanceof Error ? error.message : String(error)).slice(0, 1_000);
  if (error instanceof RetryLater) {
    await db.outboxJob.update({
      where: { id: job.id },
      data: { status: "PENDING", lastError, runAt: new Date(Date.now() + error.delayMs) },
    });
    return;
  }
  const attempts = job.attempts + 1;
  if (attempts <= BACKOFF_MS.length && !(error instanceof PermanentError)) {
    await db.outboxJob.update({
      where: { id: job.id },
      data: { status: "PENDING", attempts, lastError, runAt: new Date(Date.now() + BACKOFF_MS[attempts - 1]) },
    });
    return;
  }
  await db.$transaction(async (tx) => {
    await tx.outboxJob.update({ where: { id: job.id }, data: { status: "DEAD", attempts, lastError } });
    const incident = await tx.incident.create({
      data: { shopId: job.shopId, kind: "JOB_DEAD", detail: `${job.type} failed: ${lastError}` },
    });
    // An alert that cannot be sent must not raise another alert.
    if (job.type !== "EMAIL_MERCHANT_INCIDENT") {
      await enqueue(tx, [{
        shopId: job.shopId, type: "EMAIL_MERCHANT_INCIDENT",
        payload: { incidentId: incident.id }, key: incident.id,
      }]);
    }
  });
}

export async function processOutbox(db: Db, handlers: Handlers, limit = 20, lane: Lane = "main"): Promise<number> {
  const jobs = await claim(db, limit, lane);
  await Promise.all(
    jobs.map(async (job) => {
      try {
        const handler = handlers[job.type as JobType];
        if (!handler) throw new PermanentError(`No handler for ${job.type}`);
        await handler(job);
        await db.outboxJob.update({ where: { id: job.id }, data: { status: "DONE", lastError: null } });
      } catch (error) {
        await fail(db, job, error);
      }
    }),
  );
  return jobs.length;
}

/** Puts back jobs whose instance crashed while running them. */
export async function recoverStuckJobs(db: Db): Promise<number> {
  const { count } = await db.outboxJob.updateMany({
    where: { status: "RUNNING", runAt: { lt: new Date(Date.now() - STUCK_AFTER_MS) } },
    data: { status: "PENDING" },
  });
  return count;
}
