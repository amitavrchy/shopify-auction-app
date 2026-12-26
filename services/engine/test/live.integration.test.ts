import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { placeBid, prisma, retractBid } from "@card-auctions/db";
import type { PublicLotState } from "@card-auctions/db";
import { key, makeBidder, makeLiveAuction, makeShop } from "../../../packages/db/test/fixtures.ts";
import { LotReader } from "../src/lots.ts";
import { buildServer } from "../src/server.ts";
import { SseHub } from "../src/sse.ts";
import { beat } from "../src/status.ts";

const reader = new LotReader(prisma);
const hub = new SseHub(reader, process.env.DATABASE_URL!);
const server = buildServer({ db: prisma, reader, hub, statusTitle: "Test <status>" });
let base = "";
beforeAll(async () => {
  await hub.start();
  await server.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await hub.stop();
  await server.close();
  await prisma.$disconnect();
});

async function watch(shop: string, ids: string[]) {
  const abort = new AbortController();
  const response = await fetch(`${base}/sse/${shop}/lots?ids=${ids}`, { signal: abort.signal });
  const lots: (PublicLotState & { receivedAt: number })[] = [];
  let raw = "";
  (async () => {
    let buffer = "";
    const text = response.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>;
    for await (const chunk of text) {
      raw += chunk;
      buffer += chunk;
      const parts = buffer.split("\n\n");
      buffer = parts.pop()!;
      for (const part of parts) {
        const data = /^data: (.*)$/m.exec(part)?.[1];
        if (data) lots.push({ ...JSON.parse(data), receivedAt: Date.now() });
      }
    }
  })().catch(() => {});
  return { lots, raw: () => raw, close: () => abort.abort(), type: response.headers.get("content-type") };
}

it("sends the lot at once, then the final state within a second of each bid", async () => {
  const shop = await makeShop();
  const lot = await makeLiveAuction(shop.id, { reservePrice: 777_123, endsAt: new Date(Date.now() + 30_000) });
  const bidders = [await makeBidder(shop.id), await makeBidder(shop.id)];
  const viewers = await Promise.all([1, 2, 3].map(() => watch(shop.domain, [lot.id])));
  await expect.poll(() => viewers.every((v) => v.lots.length === 1)).toBe(true);
  expect(viewers[0].type).toBe("text/event-stream");

  const bid = (i: number, maxAmount: number) => placeBid(prisma, {
    shopId: shop.id, auctionId: lot.id, bidderId: bidders[i].id, maxAmount, idempotencyKey: key(),
  });
  for (let n = 1; n <= 10; n++) await bid(n % 2, n * 5_000);
  const sentAt = Date.now();
  await expect.poll(() => viewers.map((v) => v.lots.at(-1)!.version)).toEqual([10, 10, 10]);
  for (const viewer of viewers) {
    expect(viewer.lots.at(-1)!.receivedAt - sentAt).toBeLessThan(1_000);
    expect(new Date(viewer.lots.at(-1)!.endsAt).getTime()).toBeGreaterThan(sentAt + 60_000);
    const versions = viewer.lots.map((l) => l.version);
    expect(versions).toEqual([...new Set(versions)].sort((a, b) => a - b));
    for (const secret of ["777123", "50000", bidders[0].id, bidders[0].customerId]) {
      expect(viewer.raw()).not.toContain(secret);
    }
    viewer.close();
  }
  await expect.poll(() => hub.viewerCount).toBe(0);
});

it("answers public reads, and keeps shops apart", async () => {
  const [shop, other] = [await makeShop(), await makeShop()];
  const lot = await makeLiveAuction(shop.id);
  const bidder = await makeBidder(shop.id);
  const place = (maxAmount: number) => placeBid(prisma, {
    shopId: shop.id, auctionId: lot.id, bidderId: bidder.id, maxAmount, idempotencyKey: key(),
  });
  await place(4_000);
  await place(6_000);
  const get = async (path: string) => {
    const response = await fetch(base + path);
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
  const byHandle = await get(`/public/${shop.domain}/lots?handles=${lot.productHandle},missing`);
  expect(byHandle.body.lots).toHaveLength(1);
  expect(byHandle.headers.get("access-control-allow-origin")).toBe("*");
  expect((await get(`/public/${other.domain}/lots?ids=${lot.id}`)).body.lots).toEqual([]);
  expect((await get(`/public/${other.domain}/lots/${lot.id}`)).status).toBe(404);
  expect((await get(`/public/${shop.domain}/live`)).body.lots).toHaveLength(1);

  const raise = await prisma.bid.findFirstOrThrow({ where: { auctionId: lot.id, maxAmount: 6_000 } });
  await retractBid(prisma, shop.id, raise.id, "Mistake");
  const detail = await get(`/public/${shop.domain}/lots/${lot.id}`);
  expect(detail.body.recentBids).toEqual([
    { handle: bidder.handle, amount: 1_000, at: expect.any(String) },
  ]);
  expect(detail.body.lot.currentPrice).toBe(1_000);
  expect(detail.body.lot).not.toHaveProperty("maxAmount");
  expect(detail.body.recentBids.map((bid: { amount: number }) => bid.amount)).not.toContain(4_000);
  expect(detail.body.recentBids.map((bid: { amount: number }) => bid.amount)).not.toContain(6_000);

  expect((await get(`/public/${shop.domain}/lots`)).status).toBe(400);
  expect((await get(`/public/${shop.domain}/lots?ids=${Array.from({ length: 51 }, (_, i) => i)}`)).status).toBe(400);
  // Any host may be a WooCommerce store; one we do not know sees nothing of other shops.
  expect(await get(`/public/unknown.example.com/lots?ids=${lot.id}`)).toMatchObject({ status: 200, body: { lots: [] } });
  for (const name of ["-x.example", "a_b.example", "x%20y", "x%2Fy", "x:port"]) expect((await get(`/public/${name}/lots?ids=x`)).status, name).toBe(400);
});

it("reports health and status", async () => {
  await beat(prisma, "test-worker");
  expect((await fetch(`${base}/health`)).status).toBe(200);
  const json = await fetch(`${base}/status`, { headers: { accept: "application/json" } });
  expect(await json.json()).toMatchObject({ up: true, lotsClosed24h: expect.any(Number) });
  const html = await (await fetch(`${base}/status`)).text();
  expect(html).toContain("Test &#60;status&#62;");
});
