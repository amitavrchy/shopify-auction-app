import { clearOldJobs, clearOldRateLimits, encrypt, expireOffers, invoiceDueSettlements, prisma, queueLapses, queueReminders } from "@card-auctions/db";
import { closeDueAuctions } from "./closer.ts";
import { createUsdRate } from "./fx.ts";
import { createHandlers } from "./handlers/index.ts";
import { loop } from "./loops.ts";
import { LotReader } from "./lots.ts";
import { postDiscord } from "./notify/discord.ts";
import { createWebhookSender } from "./notify/webhook.ts";
import { createEmailSender } from "./notify/email.ts";
import { processOutbox, recoverStuckJobs } from "./outbox.ts";
import { queueDailySummaries, queueEndingSoon, startDueAuctions, updateEventStatuses } from "./scheduler.ts";
import { buildServer } from "./server.ts";
import { createShopifyApi } from "./shopify/api.ts";
import { createGraphQL } from "./shopify/transport.ts";
import { SseHub } from "./sse.ts";
import { createStoreApi } from "./woo/api.ts";
import { beat, recordDowntime, watchCloseLag } from "./status.ts";

const { env } = process;
if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const instance = env.ENGINE_INSTANCE_ID || `engine-${process.pid}`;
encrypt("check"); // fails now, not at the first Discord post, when ENCRYPTION_KEY is wrong
if (!env.SHOPIFY_API_KEY || !env.SHOPIFY_API_SECRET) {
  console.warn("SHOPIFY_API_KEY / SHOPIFY_API_SECRET are not set: Shopify tokens cannot be renewed");
}
const handlers = createHandlers({
  db: prisma,
  shopify: createStoreApi(prisma, createShopifyApi(createGraphQL({
    db: prisma, apiVersion: env.SHOPIFY_API_VERSION || "2026-10",
    apiKey: env.SHOPIFY_API_KEY ?? "", apiSecret: env.SHOPIFY_API_SECRET ?? "",
  })), createWebhookSender({ allowPrivate: env.ALLOW_PRIVATE_WEBHOOKS === "true", timeoutMs: 20_000 })),
  sendEmail: createEmailSender(env),
  postDiscord,
  sendWebhook: createWebhookSender({ allowPrivate: env.ALLOW_PRIVATE_WEBHOOKS === "true" }),
  usdRate: createUsdRate(env.FX_RATES_URL || "https://open.er-api.com/v6/latest/USD"),
});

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
    await invoiceDueSettlements(prisma);
    await expireOffers(prisma);
    await queueLapses(prisma);
  }),
  loop("reminders", 30_000, async () => {
    await queueReminders(prisma);
    await queueDailySummaries(prisma);
  }),
  loop("outbox", 250, drain(20, () => processOutbox(prisma, handlers, 20))),
  loop("webhooks", 250, drain(20, () => processOutbox(prisma, handlers, 20, "webhooks"))),
  loop("cleanup", 3_600_000, drain(5_000, () => clearOldJobs(prisma, 5_000))),
  loop("heartbeat", 5_000, () => beat(prisma, instance)),
  loop("watchdog", 10_000, async () => {
    await watchCloseLag(prisma);
    await recoverStuckJobs(prisma);
    await clearOldRateLimits(prisma);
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
