import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addWebhookEndpoint, buyNow, createApiKey, prisma } from "@card-auctions/db";
import { key, makeBidder, makeLiveAuction, makeShop } from "../../../packages/db/test/fixtures.ts";
import { LotReader } from "../src/lots.ts";
import { createWebhookSender, isPublicAddress, signature } from "../src/notify/webhook.ts";
import { buildServer } from "../src/server.ts";
import { SseHub } from "../src/sse.ts";
import { makeWorld } from "./fakes.ts";

const reader = new LotReader(prisma);
const server = buildServer({ db: prisma, reader, hub: new SseHub(reader, process.env.DATABASE_URL!), statusTitle: "Test" });
beforeAll(async () => { await server.ready(); });
afterAll(async () => { await server.close(); await prisma.$disconnect(); });

async function setup(plan: "PRO" | "STARTER" = "PRO") {
  const shop = await makeShop({ plan });
  const token = await createApiKey(prisma, shop.id, "Test");
  const call = async (method: "GET" | "POST", path: string, body?: object, bearer = token) => {
    const response = await server.inject({ method, url: `/api/v1${path}`, headers: { authorization: `Bearer ${bearer}` }, payload: body });
    return { status: response.statusCode, body: response.json(), headers: response.headers };
  };
  return { shop, token, call };
}

describe("bidding API", () => {
  it("needs a valid key of a shop whose plan has the API", async () => {
    const { call, token } = await setup();
    expect((await call("GET", "/auctions")).status).toBe(200);
    expect((await call("GET", "/auctions")).headers["access-control-allow-origin"]).toBeUndefined();
    expect(await call("GET", "/auctions", undefined, `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toMatchObject({ status: 401, body: { error: "INVALID_KEY" } });
    expect(await (await setup("STARTER")).call("GET", "/auctions")).toMatchObject({ status: 403, body: { error: "PLAN_FEATURE" } });
  });

  it("bids for a customer once per key, after they accept the terms, and only in its own shop", async () => {
    const { shop, call } = await setup();
    const lot = await makeLiveAuction(shop.id);
    const bid = { customerId: "4711", maxAmount: 5_000, idempotencyKey: key() };
    expect(await call("POST", `/auctions/${lot.id}/bids`, bid)).toMatchObject({ status: 403, body: { error: "TERMS_REQUIRED", termsText: expect.any(String) } });
    expect(await call("POST", `/auctions/${lot.id}/bids`, { ...bid, customerId: "x" })).toMatchObject({ status: 400, body: { error: "INVALID_CUSTOMER" } });
    for (let i = 0; i < 2; i++) {
      expect(await call("POST", `/auctions/${lot.id}/bids`, { ...bid, termsAccepted: true })).toMatchObject({ status: 200, body: { ok: true, you: { leading: true }, state: { bidCount: 1 } } });
    }
    expect((await call("GET", "/customers/4711/bids")).body).toMatchObject({ bids: [{ maxAmount: 5_000, leading: true, auction: { id: lot.id } }] });
    const shown = (await call("GET", `/auctions/${lot.id}`)).body;
    expect(shown.auction.currentPrice).toBe(1_000);
    expect(shown.auction).not.toHaveProperty("maxAmount");
    expect(shown.auction).not.toHaveProperty("leaderMaxBid");

    const other = await setup();
    expect((await other.call("GET", `/auctions/${lot.id}`)).status).toBe(404);
    expect((await other.call("POST", `/auctions/${lot.id}/bids`, { ...bid, termsAccepted: true })).status).toBe(404);
  });

  it("pages through auctions", async () => {
    const { shop, call } = await setup();
    const lots = [];
    for (let i = 0; i < 3; i++) lots.push(await makeLiveAuction(shop.id, { endsAt: new Date(Date.now() + 3_600_000 + i * 1000) }));
    const first = (await call("GET", "/auctions?limit=2")).body;
    expect(first.auctions.map((a: { id: string }) => a.id)).toEqual([lots[0].id, lots[1].id]);
    const second = (await call("GET", `/auctions?limit=2&after=${first.next}`)).body;
    expect(second).toMatchObject({ auctions: [{ id: lots[2].id }], next: null });
    expect((await call("GET", "/auctions?after=nope")).status).toBe(400);
  });
});

describe("webhooks", () => {
  it("tells the shop's server about a sale, without anybody's maximum", async () => {
    const { shop } = await setup();
    const world = makeWorld(shop.id);
    const secret = await addWebhookEndpoint(prisma, shop.id, { url: "https://shop.example/hook", events: ["auction.ended", "invoice.sent", "nonsense"] });
    const lot = await makeLiveAuction(shop.id, { buyNowPrice: 7_000, leaderMaxBid: 6_543 });
    const buyer = await makeBidder(shop.id);
    await buyNow(prisma, { shopId: shop.id, auctionId: lot.id, bidderId: buyer.id, idempotencyKey: key() });
    await world.run();
    expect(world.hooks.map((h) => h.body.event)).toEqual(["auction.ended", "invoice.sent"]);
    expect(world.hooks[0]).toMatchObject({ secret, body: { shop: shop.domain, data: { auctionId: lot.id, hammerPrice: 7_000, winnerCustomerId: buyer.customerId } } });
    expect(world.hooks[1].body.data).toMatchObject({ status: "INVOICED", total: expect.any(Number), lots: [{ auctionId: lot.id, price: 7_000 }] });
    for (const hook of world.hooks) {
      expect(hook.body.data).not.toHaveProperty("leaderMaxBid");
      expect(hook.body.data).not.toHaveProperty("maxAmount");
    }
  });

  it("turns a dead webhook off with one alert", async () => {
    const { shop } = await setup();
    const world = makeWorld(shop.id);
    await addWebhookEndpoint(prisma, shop.id, { url: "https://gone.example/", events: ["auction.ended"] });
    const endpoint = await prisma.webhookEndpoint.findFirstOrThrow({ where: { shopId: shop.id } });
    world.problems.webhook = new Error("The server answered HTTP 500");
    const job = { id: "1", shopId: shop.id, attempts: 0, payload: { endpointId: endpoint.id, event: "auction.ended", data: {} } };
    await expect(world.handlers.WEBHOOK!(job as never)).rejects.toThrow("500");
    for (let i = 0; i < 3; i++) await world.handlers.WEBHOOK!({ ...job, attempts: 5 } as never);
    expect(await prisma.webhookEndpoint.findFirst({ where: { id: endpoint.id } })).toMatchObject({ active: false, lastError: expect.stringContaining("500") });
    expect(await prisma.incident.count({ where: { shopId: shop.id, kind: "WEBHOOK_OFF" } })).toBe(1);
  });

  it("signs what it sends, and never calls an address inside a network", async () => {
    const got: { body: string; signature: string }[] = [];
    const receiver = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => { got.push({ body, signature: String(req.headers["card-auctions-signature"]) }); res.writeHead(req.url === "/moved" ? 302 : 204).end(); });
    });
    await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
    const { port } = receiver.address() as AddressInfo;
    try {
      const local = createWebhookSender({ allowPrivate: true });
      await local(`http://127.0.0.1:${port}/`, "s3cret", '{"é":1}');
      const t = Number(/t=(\d+)/.exec(got[0].signature)![1]);
      expect(got[0]).toEqual({ body: '{"é":1}', signature: signature("s3cret", '{"é":1}', t) });
      await expect(local(`http://127.0.0.1:${port}/moved`, "s", "{}")).rejects.toThrow("302");
      const strict = createWebhookSender();
      await expect(strict(`http://127.0.0.1:${port}/`, "s", "{}")).rejects.toThrow("https");
      for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, "[::1]", "10.0.0.1", "[::ffff:169.254.169.254]"]) {
        await expect(strict(`https://${host}/`, "s", "{}"), host).rejects.toThrow("not public");
      }
    } finally {
      receiver.close();
    }
    expect(["8.8.8.8", "2606:4700::1111"].map(isPublicAddress)).toEqual([true, true]);
    expect(["172.31.0.1", "100.64.1.1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "0.0.0.0", "x"].some(isPublicAddress)).toBe(false);
  });
});
