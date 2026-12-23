import { prisma } from "@card-auctions/db";
import { closeDueAuctions } from "./closer.ts";
import { loop } from "./loops.ts";
import { LotReader } from "./lots.ts";
import { processOutbox, recoverStuckJobs } from "./outbox.ts";
import type { Handlers } from "./outbox.ts";
import { queueEndingSoon, startDueAuctions, updateEventStatuses } from "./scheduler.ts";
import { buildServer } from "./server.ts";
import { SseHub } from "./sse.ts";
import { beat, recordDowntime, watchCloseLag } from "./status.ts";

const { env } = process;
if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const instance = env.ENGINE_INSTANCE_ID || `engine-${process.pid}`;
const handlers: Handlers = {};

const reader = new LotReader(prisma);
const hub = new SseHub(reader, env.DATABASE_URL);
const server = buildServer({
  db: prisma, reader, hub, statusTitle: env.STATUS_PAGE_TITLE || "Card Auctions status", logger: true,
});

await recordDowntime(prisma);
await beat(prisma, instance);
await hub.start();

/** Keep going while there is a full batch, so a busy closing minute drains at once. */
const drain = (batch: number, work: () => Promise<number>) => async () => {
  while ((await work()) >= batch);
};
const stops = [
  loop("closer", 500, drain(50, () => closeDueAuctions(prisma, 50))),
  loop("scheduler", 1_000, async () => {
    await startDueAuctions(prisma);
    await queueEndingSoon(prisma);
    await updateEventStatuses(prisma);
  }),
  loop("outbox", 250, drain(20, () => processOutbox(prisma, handlers, 20))),
  loop("heartbeat", 5_000, () => beat(prisma, instance)),
  loop("watchdog", 10_000, async () => {
    await watchCloseLag(prisma);
    await recoverStuckJobs(prisma);
  }),
];

await server.listen({ port: Number(env.ENGINE_PORT || 3001), host: "0.0.0.0" });

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await Promise.all(stops.map((stop) => stop()));
    await hub.stop();
    await server.close();
    await prisma.$disconnect();
    process.exit(0);
  });
}
