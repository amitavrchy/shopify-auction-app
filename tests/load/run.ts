/**
 * The load test of BUILD_SPEC 15: starts the built app and two engines, lets 500 bidders loose
 * with k6, follows every lot over SSE, and checks the targets. See docs/OPERATIONS.md.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const BIDDERS = 500, LOTS = 50, SECONDS = 45, FIRST_END = 15;
const url = new URL(process.env.DATABASE_URL ?? "none:");
if (!url.pathname.endsWith("_load")) throw new Error("DATABASE_URL must name an empty database that ends in _load");
url.searchParams.set("connection_limit", "10");
const APP = 4021, ENGINES = [4022, 4023];
Object.assign(process.env, {
  DATABASE_URL: url.href, ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), SHOPIFY_API_KEY: "load", SHOPIFY_API_SECRET: "load-secret",
  SHOPIFY_APP_URL: `http://localhost:${APP}`, SCOPES: "read_products", ENGINE_PUBLIC_URL: `http://localhost:${ENGINES[0]}`,
  EMAIL_PROVIDER: "console", ALLOW_PRIVATE_WEBHOOKS: "true", NODE_ENV: "production",
});
const { encrypt, prisma } = await import("../../packages/db/src/index.ts");
const dir = mkdtempSync(join(tmpdir(), "auction-load-"));

// A store that answers every call after 150 ms, like a real one far away.
let orders = 0;
const store = createServer((request, response) => {
  let raw = "";
  request.on("data", (d) => { raw += d; }).on("end", () => {
    const { method, args } = JSON.parse(raw);
    const order = () => ({ id: `gid://woo/Order/${++orders}`, name: `#${orders}`, invoiceUrl: "https://pay.example" });
    const result = method === "shopInfo" ? { name: "Load", email: "m@example.com", url: "https://x" }
      : method === "customer" ? { firstName: "Load", email: `${args.id.split("/").pop()}@example.com` }
      : method === "createOrder" ? order() : method === "sendInvoice" ? "https://pay.example" : null;
    setTimeout(() => response.end(JSON.stringify({ result })), 150);
  });
});
await new Promise<void>((done) => { store.listen(0, "127.0.0.1", done); });

const domain = `load-${randomUUID()}.myshopify.com`;
const shop = await prisma.shop.create({ data: { domain, plan: "PRO", settings: {} } });
await prisma.wooStore.create({ data: { shopId: shop.id, url: `http://127.0.0.1:${(store.address() as AddressInfo).port}`, key: encrypt("load") } });
const customers = Array.from({ length: BIDDERS }, (_, i) => String(i + 1));
await prisma.bidder.createMany({ data: customers.map((n) => ({
  shopId: shop.id, customerId: `gid://shopify/Customer/${n}`, handle: `b***${n}`, termsAcceptedAt: new Date(),
})) });

const children: ChildProcess[] = [];
const start = (name: string, args: string[], env: Record<string, string>) => {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => { log += d; });
  child.on("exit", (code) => { if (code) console.error(`${name} stopped with ${code}\n${log.slice(-2000)}`); });
  children.push(child);
  return () => log;
};
start("app", ["--import", "./scripts/keep-alive.mjs", "node_modules/.bin/react-router-serve", "build/server/index.js"], { PORT: String(APP) });
const engineLogs = ENGINES.map((port) => start(`engine ${port}`, ["services/engine/src/index.ts"], { ENGINE_PORT: String(port), ENGINE_INSTANCE_ID: `load-${port}` }));
const reachable = async (address: string) => {
  for (let i = 0; i < 100; i++) {
    if (await fetch(address).then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${address} did not start`);
};

try {
  await Promise.all([reachable(`http://localhost:${APP}/`), ...ENGINES.map((p) => reachable(`http://localhost:${p}/health`))]);
  const begin = Date.now() + 2_000;
  await prisma.auction.createMany({ data: Array.from({ length: LOTS }, (_, i) => {
    const endsAt = new Date(begin + (FIRST_END + (i / LOTS) * (SECONDS - FIRST_END - 5)) * 1000);
    return {
      shopId: shop.id, productId: `gid://woo/Product/${i + 1}`, variantId: `gid://woo/ProductVariant/${i + 1}`, productHandle: `lot-${i + 1}`,
      title: `Lot ${i + 1}`, status: "LIVE" as const, startsAt: new Date(begin - 60_000), endsAt, originalEndsAt: endsAt,
      startPrice: 1_000, currentPrice: 1_000, softCloseWindowSec: 3, softCloseExtendSec: 3, maxExtensions: 1,
    };
  }) });
  const lots = await prisma.auction.findMany({ where: { shopId: shop.id }, orderBy: { endsAt: "asc" }, select: { id: true, endsAt: true } });

  // Every bidder has five lots on screen, half of them on each engine.
  const heard = new Map<string, { at: number; hammer: number }[]>(lots.map((l) => [l.id, []]));
  const abort = new AbortController();
  const views = customers.map(async (_, i) => {
    const ids = Array.from({ length: 5 }, (__, k) => lots[(i + k * 10) % LOTS].id);
    const response = await fetch(`http://localhost:${ENGINES[i % 2]}/sse/${domain}/lots?ids=${ids}`, { signal: abort.signal });
    let text = "";
    const decoder = new TextDecoder();
    for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
      const at = Date.now();
      text += decoder.decode(part, { stream: true });
      const events = text.split("\n\n");
      text = events.pop()!;
      for (const event of events) {
        if (!event.includes('"status":"ENDED"')) continue;
        const lot = JSON.parse(event.slice(event.indexOf("data: ") + 6));
        heard.get(lot.id)!.push({ at, hammer: lot.currentPrice });
      }
    }
  });
  const settled = Promise.allSettled(views);

  writeFileSync(join(dir, "data.json"), JSON.stringify({ shop: domain, customers, seconds: SECONDS, lots: lots.map((l) => ({ id: l.id, endsAt: +l.endsAt })) }));
  const k6 = spawn(process.env.K6 ?? "k6", ["run", "--quiet", "--summary-export", join(dir, "summary.json"), "--log-output", `file=${join(dir, "bids.log")}`,
    "tests/load/closing-minute.k6.js"], { env: { ...process.env, DATA: join(dir, "data.json"), APP_URL: `http://localhost:${APP}`, K6_NO_USAGE_REPORT: "true" }, stdio: ["ignore", "ignore", "inherit"] });
  const k6Code = await new Promise<number | null>((done, fail) => { k6.on("exit", done).on("error", fail); });
  await new Promise((r) => setTimeout(r, 1_500));
  abort.abort();
  await settled;

  const log = readFileSync(join(dir, "bids.log"), "utf8");
  const accepted = new Set([...log.matchAll(/ACCEPTED (\S+) (\d+) (\S+) (\d+)/g)].map((m) => m.slice(1, 5).join(" ")));
  const bids = await prisma.bid.findMany({ where: { auction: { shopId: shop.id }, idempotencyKey: { not: null } }, include: { bidder: true }, orderBy: { createdAt: "asc" } });
  const stored = bids.map((b) => [b.auctionId, b.bidder.customerId.split("/").pop(), b.idempotencyKey!.split(":")[1], b.maxAmount].join(" "));
  const final = await prisma.auction.findMany({ where: { shopId: shop.id }, include: { _count: { select: { bids: true } } } });
  const metrics = await prisma.closeMetric.findMany({ where: { auctionId: { in: lots.map((l) => l.id) } } });
  const wrongWinner = final.filter((a) => {
    const best = bids.filter((b) => b.auctionId === a.id).reduce<(typeof bids)[number] | null>((top, b) => (!top || b.maxAmount > top.maxAmount ? b : top), null);
    return a.status !== "ENDED" || a.bidCount !== a._count.bids || (best && (a.winnerBidderId !== best.bidderId || a.hammerPrice! > best.maxAmount));
  });
  const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? NaN;
  const delays = final.flatMap((a) => heard.get(a.id)!.map((h) => h.at - +a.closedAt!));
  const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")).metrics;
  const bidTime = summary["http_req_duration{name:bid}"];
  const rows: [string, string, boolean][] = [
    ["Bid requests", String(summary.http_reqs.count), summary.http_reqs.count > BIDDERS],
    ["Bid p95 under 300 ms", `${bidTime["p(95)"].toFixed(0)} ms (median ${bidTime.med.toFixed(0)}, max ${bidTime.max.toFixed(0)})`, bidTime["p(95)"] < 300],
    ["Unexpected answers", String(summary.unexpected_answers?.count ?? 0), !log.includes("UNEXPECTED")],
    ["Accepted bids lost", String([...accepted].filter((k) => !stored.includes(k)).length), [...accepted].every((k) => stored.includes(k)) && accepted.size > 0],
    ["Bids stored twice or unknown to the bidder", String(stored.length - accepted.size), stored.length === accepted.size],
    ["Lots with a wrong winner, price or count", String(wrongWinner.length), wrongWinner.length === 0],
    ["Lots closed exactly once", `${new Set(metrics.map((m) => m.auctionId)).size} of ${LOTS}, ${metrics.length} closings`, metrics.length === LOTS],
    ["Close lag p95 under 2 s", `${p95(metrics.map((m) => m.lagMs))} ms`, p95(metrics.map((m) => m.lagMs)) < 2_000],
    ["Final price on every screen within 1 s", `${delays.length} of ${BIDDERS * 5}, slowest ${Math.max(...delays)} ms`,
      delays.length === BIDDERS * 5 && Math.max(...delays) < 1_000 && final.every((a) => heard.get(a.id)!.every((h) => h.hammer === (a.hammerPrice ?? a.currentPrice)))],
  ];
  for (const [name, value, ok] of rows) console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${value}`);
  const problems = [...log.matchAll(/UNEXPECTED [^"\n]*/g)].slice(0, 3).map(String);
  if (problems.length) console.log(problems.join("\n"));
  const errors = engineLogs.flatMap((read) => read().split("\n").filter((l) => /^\[(closer|scheduler|outbox|webhooks)\]|"level":50/.test(l)));
  if (errors.length) console.log(`Engine errors: ${errors.length}\n${[...new Set(errors)].slice(0, 5).join("\n")}`);
  const jobs = await prisma.outboxJob.groupBy({ by: ["status"], _count: true });
  console.log(`Jobs: ${jobs.map((j) => `${j.status} ${j._count}`).join(", ")}. k6 exit ${k6Code}. Files: ${dir}`);
  process.exitCode = rows.every(([, , ok]) => ok) ? 0 : 1;
} finally {
  for (const child of children) child.kill();
  store.close();
  await prisma.$disconnect();
}
