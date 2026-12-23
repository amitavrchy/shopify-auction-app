import { afterAll, expect, it } from "vitest";
import { clearOldJobs, enqueue, prisma } from "@card-auctions/db";
import type { JobType } from "@card-auctions/db";
import { key, makeShop } from "../../../packages/db/test/fixtures.ts";
import { BACKOFF_MS, PermanentError, processOutbox, recoverStuckJobs, RetryLater } from "../src/outbox.ts";
import type { Handler, Handlers } from "../src/outbox.ts";

afterAll(() => prisma.$disconnect());

/** Other test files share the queue, so every job is handled and ours is recorded. */
function harness(shopId: string, mine: Handler) {
  const handlers = new Proxy({} as Handlers, {
    get: (): Handler => async (job) => { if (job.shopId === shopId) await mine(job); },
  });
  const run = async (id: string) => {
    await prisma.outboxJob.update({ where: { id }, data: { runAt: new Date(0) } });
    await processOutbox(prisma, handlers, 20);
    return prisma.outboxJob.findUniqueOrThrow({ where: { id } });
  };
  return { handlers, run };
}
async function add(shopId: string, type: JobType = "EMAIL_OUTBID") {
  const job = { shopId, type, payload: {}, key: key() };
  await enqueue(prisma, [job, job]);
  return prisma.outboxJob.findUniqueOrThrow({ where: { dedupeKey: `${type}:${job.key}` } });
}

it("runs a job once, even when two instances compete", async () => {
  const shop = await makeShop();
  let runs = 0;
  const { handlers } = harness(shop.id, async () => { runs += 1; });
  const job = await add(shop.id);
  await prisma.outboxJob.update({ where: { id: job.id }, data: { runAt: new Date(0) } });
  await Promise.all(Array.from({ length: 4 }, () => processOutbox(prisma, handlers, 5)));
  expect(runs).toBe(1);
});

it("backs off after each failure, then gives up and alerts the merchant", async () => {
  const shop = await makeShop();
  const { run } = harness(shop.id, async () => { throw new Error("Shopify is down"); });
  let job = await add(shop.id);
  for (const wait of BACKOFF_MS) {
    job = await run(job.id);
    expect(job.status).toBe("PENDING");
    const delay = job.runAt.getTime() - Date.now();
    expect(delay).toBeGreaterThan(wait - 2_000);
    expect(delay).toBeLessThanOrEqual(wait);
  }
  job = await run(job.id);
  expect(job).toMatchObject({ status: "DEAD", lastError: "Shopify is down" });
  expect(await prisma.incident.count({ where: { shopId: shop.id, kind: "JOB_DEAD" } })).toBe(1);
  expect(await prisma.outboxJob.count({ where: { shopId: shop.id, type: "EMAIL_MERCHANT_INCIDENT" } })).toBe(1);
});

it("gives up at once on a permanent error, without an alert about an alert", async () => {
  const shop = await makeShop();
  const { run } = harness(shop.id, async () => { throw new PermanentError("No such customer"); });
  expect(await run((await add(shop.id, "EMAIL_MERCHANT_INCIDENT")).id)).toMatchObject({ status: "DEAD" });
  expect(await prisma.outboxJob.count({ where: { shopId: shop.id } })).toBe(1);
});

it("waits out a rate limit without counting it as a failure", async () => {
  const shop = await makeShop();
  const { run } = harness(shop.id, async () => { throw new RetryLater(9_000); });
  expect(await run((await add(shop.id)).id)).toMatchObject({ status: "PENDING", attempts: 0 });
});

it("recovers a job whose instance crashed, but not one that is still running", async () => {
  const shop = await makeShop();
  const [old, recent] = [await add(shop.id), await add(shop.id)];
  const running = (id: string, ms: number) =>
    prisma.outboxJob.update({ where: { id }, data: { status: "RUNNING", runAt: new Date(Date.now() - ms) } });
  await running(old.id, 6 * 60_000);
  await running(recent.id, 60_000);
  await recoverStuckJobs(prisma);
  const status = async (id: string) => (await prisma.outboxJob.findUniqueOrThrow({ where: { id } })).status;
  expect(await status(old.id)).not.toBe("RUNNING");
  expect(await status(recent.id)).toBe("RUNNING");
});

it("forgets finished jobs after 30 days and failed ones after 90", async () => {
  const shop = await makeShop();
  const old = async (status: "DONE" | "DEAD", days: number) => {
    const job = await add(shop.id);
    await prisma.outboxJob.update({ where: { id: job.id }, data: { status, runAt: new Date(Date.now() - days * 86_400_000) } });
    return job.id;
  };
  const gone = [await old("DONE", 31), await old("DEAD", 91)];
  const kept = [await old("DONE", 29), await old("DEAD", 89)];
  await clearOldJobs(prisma);
  const left = (await prisma.outboxJob.findMany({ where: { shopId: shop.id } })).map((j) => j.id);
  expect(left).toEqual(expect.arrayContaining(kept));
  expect(left.filter((id) => gone.includes(id))).toEqual([]);
});
