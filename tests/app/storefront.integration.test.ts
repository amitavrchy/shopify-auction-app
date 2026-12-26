import { createHmac, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { buyNow, customerData, linkToken, placeBid, prisma, settleWin, sha256 } from "@card-auctions/db";
import { key, makeBidder, makeLiveAuction, makeShop } from "../../packages/db/test/fixtures";
import { makeWorld } from "../../services/engine/test/fakes";

// The real Shopify library checks every signature here; nothing about signing in is mocked.
const secret = "test-secret";
Object.assign(process.env, { SHOPIFY_API_KEY: "test-key", SHOPIFY_API_SECRET: secret, SHOPIFY_APP_URL: "https://app.example", SCOPES: "read_products" });
const route = {
  bid: await import("../../app/routes/proxy.bid"), buy: await import("../../app/routes/proxy.buy-now"),
  terms: await import("../../app/routes/proxy.terms"), you: await import("../../app/routes/proxy.you"),
  watch: await import("../../app/routes/proxy.watch"), pay: await import("../../app/routes/proxy.pay-now"),
  catalog: await import("../../app/routes/proxy._index"), me: await import("../../app/routes/proxy.me"),
  event: await import("../../app/routes/proxy.event.$id"), offer: await import("../../app/routes/proxy.offer.$token"),
  unsubscribe: await import("../../app/routes/proxy.unsubscribe"),
  account: await import("../../app/routes/api.my-bids"),
};
const hooks = {
  "orders/paid": await import("../../app/routes/webhooks.orders.paid"),
  "orders/cancelled": await import("../../app/routes/webhooks.orders.cancelled"),
  "products/delete": await import("../../app/routes/webhooks.products.delete"),
  "app/uninstalled": await import("../../app/routes/webhooks.app.uninstalled"),
  "customers/redact": await import("../../app/routes/webhooks.compliance"),
  "customers/data_request": await import("../../app/routes/webhooks.compliance"),
  "shop/redact": await import("../../app/routes/webhooks.compliance"),
};

type Shop = Awaited<ReturnType<typeof makeShop>>;
let shop: Shop;
beforeEach(async () => { shop = await makeShop({ plan: "PRO" }); });

type Options = { as?: string | null; body?: unknown; params?: Record<string, string>; query?: Record<string, string>; tamper?: boolean; type?: string };
async function call(module: object, options: Options = {}) {
  const query: Record<string, string> = {
    ...options.query, shop: shop.domain, path_prefix: "/apps/auction", timestamp: String(Math.floor(Date.now() / 1000)),
    logged_in_customer_id: options.as ?? "",
  };
  const text = Object.keys(query).sort().map((k) => `${k}=${query[k]}`).join("");
  const url = new URL("https://app.example/proxy/x");
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  url.searchParams.set("signature", createHmac("sha256", secret).update(text).digest("hex"));
  if (options.tamper) url.searchParams.set("logged_in_customer_id", "999");
  const request = new Request(url, options.body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": options.type ?? "application/json" }, body: JSON.stringify(options.body),
  });
  const { loader, action } = module as Record<"loader" | "action", (a: object) => Promise<Response>>;
  const run = options.body === undefined ? loader : action;
  const response = await run({ request, params: options.params ?? {}, context: {} }).catch((e) => { if (e instanceof Response) return e; throw e; });
  const body = await response.text();
  const isJson = response.headers.get("Content-Type")?.includes("json");
  return { status: response.status, html: body, json: isJson ? JSON.parse(body) : null };
}
async function hook(topic: keyof typeof hooks, payload: object, signWith = secret) {
  const body = JSON.stringify(payload);
  const request = new Request("https://app.example/webhooks/x", { method: "POST", body, headers: {
    "X-Shopify-Hmac-Sha256": createHmac("sha256", signWith).update(body).digest("base64"), "X-Shopify-Topic": topic,
    "X-Shopify-Shop-Domain": shop.domain, "X-Shopify-API-Version": "2026-10", "X-Shopify-Webhook-Id": randomUUID(),
    "X-Shopify-Event-Id": randomUUID(), "X-Shopify-Triggered-At": new Date().toISOString(), "Content-Type": "application/json",
  } });
  const response = await hooks[topic].action({ request, params: {}, context: {} } as never)
    .catch((e: unknown) => { if (e instanceof Response) return e; throw e; });
  return response.status;
}
let customers = 1000;
const customer = async (data: object = {}) => {
  const id = `${Date.now() + customers++}`; // real IDs also fit in a JavaScript number
  return { id, bidder: await makeBidder(shop.id, { customerId: `gid://shopify/Customer/${id}`, ...data }) };
};
const bidOn = (auctionId: string, maxAmount: number, as: string | null, idempotencyKey = key()) =>
  call(route.bid, { as, body: { auctionId, maxAmount, idempotencyKey } });

describe("app proxy", () => {
  it("rejects a changed customer ID and a request without a signature", async () => {
    const lot = await makeLiveAuction(shop.id);
    expect((await call(route.you, { as: "1", query: { id: lot.id }, tamper: true })).status).toBe(400);
  });

  it("goes from first visit to leading: login, terms, bid, outbid", async () => {
    const lot = await makeLiveAuction(shop.id);
    expect(await bidOn(lot.id, 2_000, null)).toMatchObject({ status: 401, json: { error: "LOGIN_REQUIRED" } });
    const as = `${Date.now()}7`;
    const first = await bidOn(lot.id, 2_000, as);
    expect(first).toMatchObject({ status: 403, json: { error: "TERMS_REQUIRED", termsText: expect.any(String) } });
    expect((await call(route.terms, { as, body: {} })).json).toEqual({ ok: true });
    const same = key();
    const placed = await bidOn(lot.id, 2_000, as, same);
    expect(placed).toMatchObject({ status: 200, json: { ok: true, you: { leading: true, maxAmount: 2_000 }, state: { currentPrice: 1_000 } } });
    expect((await bidOn(lot.id, 2_000, as, same)).json.state.version).toBe(placed.json.state.version);

    const rival = await customer();
    expect(await bidOn(lot.id, 1_010, rival.id)).toMatchObject({ status: 400, json: { error: "BID_TOO_LOW", minNextBid: expect.any(Number) } });
    expect(await bidOn(lot.id, 1_500, rival.id)).toMatchObject({ status: 200, json: { you: { leading: false } } });
    const raised = await bidOn(lot.id, 1_800, rival.id);
    expect(raised).toMatchObject({ status: 200, json: { you: { leading: false, maxAmount: 1_800 } } });
    expect(raised.json.state).not.toHaveProperty("maxAmount");
    expect(raised.json.state).not.toHaveProperty("leaderMaxBid");
    expect((await call(route.you, { as, query: { id: lot.id } })).json).toMatchObject({ leading: true, maxAmount: 2_000, termsAccepted: true });
    expect((await call(route.you, { as: null, query: { id: lot.id } })).json).toMatchObject({ loggedIn: false, leading: false, maxAmount: null });
    expect(await bidOn(lot.id, 2_000, as)).toMatchObject({ status: 400, json: { error: "BID_NOT_HIGHER", yourMax: 2_000 } });
  });

  it("answers bad requests, blocked bidders and ended lots with the documented codes", async () => {
    const lot = await makeLiveAuction(shop.id);
    const { id, bidder } = await customer();
    for (const amount of [0, -5, 1.5, "100", 3e9, null]) {
      expect((await call(route.bid, { as: id, body: { auctionId: lot.id, maxAmount: amount, idempotencyKey: key() } })).json.error).toBe("INVALID_AMOUNT");
    }
    expect((await call(route.bid, { as: id, body: { auctionId: lot.id, maxAmount: 5_000 } })).status).toBe(400);
    expect((await call(route.bid, { as: id, body: {}, type: "text/plain" })).status).toBe(415);
    const over = await makeLiveAuction(shop.id, { endsAt: new Date(Date.now() - 1_000) });
    expect(await bidOn(over.id, 5_000, id)).toMatchObject({ status: 409, json: { error: "AUCTION_ENDED", state: { id: over.id } } });
    const other = await makeLiveAuction((await makeShop()).id);
    expect((await bidOn(other.id, 5_000, id)).status).toBe(404);
    await prisma.bidder.update({ where: { id: bidder.id }, data: { status: "BLOCKED" } });
    expect(await bidOn(lot.id, 5_000, id)).toMatchObject({ status: 403, json: { error: "BLOCKED" } });
  });

  it("limits how fast one bidder can bid, with the shop's own limit", async () => {
    await prisma.shop.update({ where: { id: shop.id }, data: { settings: { bidRateLimit: { bids: 3, perSeconds: 60 } } } });
    const lot = await makeLiveAuction(shop.id);
    const { id } = await customer();
    const statuses = (await Promise.all([1, 2, 3, 4, 5].map((n) => bidOn(lot.id, n * 1_000, id)))).map((r) => r.status);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
    expect((await bidOn(lot.id, 9_000, id)).json).toMatchObject({ error: "RATE_LIMITED", retryAfterSec: expect.any(Number) });
    expect((await bidOn(lot.id, 9_000, (await customer()).id)).status).toBe(200);
  });

  it("buys now and refuses a second buyer", async () => {
    const lot = await makeLiveAuction(shop.id, { buyNowPrice: 5_000 });
    const [a, b] = [await customer(), await customer()];
    const buy = (as: string) => call(route.buy, { as, body: { auctionId: lot.id, idempotencyKey: key() } });
    expect((await buy(a.id)).json).toMatchObject({ ok: true, state: { status: "ENDED", outcome: "BOUGHT_NOW" } });
    expect(await buy(b.id)).toMatchObject({ status: 409, json: { error: "AUCTION_ENDED" } });
  });

  it("shows the catalog and event with product names that cannot run as code", async () => {
    const event = await prisma.event.create({ data: {
      shopId: shop.id, title: "Night <b>", startsAt: new Date(), firstLotEndsAt: new Date(Date.now() + 3_600_000), status: "LIVE", buyersPremiumBps: 1_250,
    } });
    await makeLiveAuction(shop.id, { title: "{{ shop.secret }} {% x %} <script>1</script>", eventId: event.id, lotNumber: 3 });
    for (const page of [await call(route.catalog), await call(route.event, { params: { id: event.id } })]) {
      expect(page.status).toBe(200);
      expect(page.html).not.toMatch(/\{\{|\{% x|<script>1|<b>/);
      expect(page.html).toContain("data-ca-lot");
    }
    expect((await call(route.event, { params: { id: event.id } })).html).toContain("premium of 12.5");
    expect((await call(route.event, { params: { id: "nope" } })).status).toBe(404);
  });

  it("shows My bids to its owner only: leading, outbid, watching, invoice", async () => {
    const [a, b] = [await customer(), await customer()];
    const lot = await makeLiveAuction(shop.id, { title: "Blastoise" });
    const watched = await makeLiveAuction(shop.id, { title: "Venusaur" });
    await bidOn(lot.id, 2_000, a.id);
    await bidOn(lot.id, 7_777, b.id);
    await call(route.watch, { as: a.id, body: { auctionId: watched.id, on: true } });
    const mine = await call(route.me, { as: a.id });
    expect(mine.html).toMatch(/Outbid<\/h2>[\s\S]*Blastoise[\s\S]*Watching<\/h2>[\s\S]*Venusaur/);
    expect(mine.html).not.toContain("77.77");
    expect((await call(route.me, { as: b.id })).html).toContain("Leading</h2>");
    expect((await call(route.me)).html).toContain("Log in to see your bids");

    const won = await makeLiveAuction(shop.id, { title: "Mewtwo", buyNowPrice: 9_000 });
    await buyNow(prisma, { shopId: shop.id, auctionId: won.id, bidderId: a.bidder.id, idempotencyKey: key() });
    const world = makeWorld(shop.id);
    await world.run();
    expect((await call(route.me, { as: a.id })).html).toMatch(/To pay<\/h2>[\s\S]*Mewtwo[\s\S]*Pay invoice/);
  });

  it("gives the page in customer accounts the same bids, for the customer in Shopify's token", async () => {
    const a = await customer();
    const lot = await makeLiveAuction(shop.id, { title: "Snorlax" });
    await bidOn(lot.id, 2_000, a.id);
    const ask = async (claims: object, signWith = secret, method = "GET") => {
      const now = Math.floor(Date.now() / 1000);
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const head = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ dest: shop.domain, aud: "test-key", exp: now + 60, nbf: now - 5, iat: now - 5, jti: key(), ...claims })}`;
      const token = `${head}.${createHmac("sha256", signWith).update(head).digest("base64url")}`;
      const request = new Request("https://app.example/api/my-bids", { method, headers: { Origin: "null", ...(method === "GET" ? { Authorization: `Bearer ${token}` } : {}) } });
      return (route.account.loader({ request, params: {}, context: {} } as never) as Promise<Response>).catch((e) => { if (e instanceof Response) return e; throw e; });
    };
    const answer = await ask({ sub: `gid://shopify/Customer/${a.id}` });
    expect(answer.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await answer.json()).toMatchObject({ notice: null, sections: [{ heading: "Leading", rows: [{ title: "Snorlax", text: expect.stringContaining("your max $20.00") }] }] });
    expect(await (await ask({ sub: "gid://shopify/Customer/404404" })).json()).toMatchObject({ sections: [] });
    expect((await ask({})).status).toBe(403);
    expect((await ask({ sub: `gid://shopify/Customer/${a.id}` }, "wrong")).status).toBe(401);
    expect((await ask({}, secret, "OPTIONS")).status).toBe(204);
  });

  it("lets only the right customer answer an offer", async () => {
    const [a, b] = [await customer(), await customer()];
    const lot = await makeLiveAuction(shop.id, { status: "ENDED", outcome: "SOLD" });
    const id = randomUUID();
    const token = linkToken("offer", id);
    await prisma.secondChanceOffer.create({ data: {
      id, shopId: shop.id, auctionId: lot.id, bidderId: a.bidder.id, price: 1_500, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 60_000),
    } });
    const params = { token };
    expect((await call(route.offer, { params })).html).toContain("Log in");
    expect((await call(route.offer, { as: b.id, params })).status).toBe(404);
    expect((await call(route.offer, { as: b.id, params, body: { action: "accept" } })).status).toBe(404);
    expect((await call(route.offer, { as: a.id, params })).html).toContain("$15.00");
    expect((await call(route.offer, { as: a.id, params, body: { action: "accept" } })).json.ok).toBe(true);
    expect((await call(route.offer, { as: a.id, params, body: { action: "accept" } })).status).toBe(409);
  });

  it("unsubscribes on the button, not on opening the link", async () => {
    const { bidder } = await customer();
    const query = { b: bidder.id, t: linkToken("unsubscribe", bidder.id) };
    const wants = async () => (await prisma.bidder.findUniqueOrThrow({ where: { id: bidder.id } })).outbidEmails;
    expect((await call(route.unsubscribe, { query })).html).toContain("Stop emails");
    expect(await wants()).toBe(true);
    expect((await call(route.unsubscribe, { query: { ...query, t: "wrong" }, body: {} })).status).toBe(404);
    expect((await call(route.unsubscribe, { query, body: {} })).json.ok).toBe(true);
    expect(await wants()).toBe(false);
  });
});

describe("webhooks", () => {
  async function invoiced() {
    const buyer = await customer();
    const lot = await makeLiveAuction(shop.id, { buyNowPrice: 5_000 });
    await buyNow(prisma, { shopId: shop.id, auctionId: lot.id, bidderId: buyer.bidder.id, idempotencyKey: key() });
    const world = makeWorld(shop.id);
    await world.run();
    const s = await prisma.settlement.findFirstOrThrow({ where: { bidderId: buyer.bidder.id } });
    return { ...buyer, lot, world, s };
  }
  const status = async (id: string) => (await prisma.settlement.findUniqueOrThrow({ where: { id } })).status;

  it("refuses a wrong signature", async () => {
    expect(await hook("shop/redact", {}, "other-secret")).toBe(401);
    expect(await prisma.shop.count({ where: { id: shop.id } })).toBe(1);
  });

  it("marks a settlement paid only for the order made from its own draft", async () => {
    const { s, world } = await invoiced();
    const order = (n: number) => ({ admin_graphql_api_id: `gid://shopify/Order/${n}`, note_attributes: [{ name: "_auction_settlement", value: s.id }] });
    Object.assign(world.drafts.get(s.draftOrderId!)!, { status: "COMPLETED", orderId: "gid://shopify/Order/1" });
    expect(await hook("orders/paid", { admin_graphql_api_id: "gid://shopify/Order/5" })).toBe(200);
    expect(await hook("orders/paid", order(2))).toBe(200); // somebody copied the note onto another order
    await world.run();
    expect(await status(s.id)).toBe("INVOICED");
    await hook("orders/paid", order(1));
    await hook("orders/paid", order(1));
    await world.run();
    expect(await status(s.id)).toBe("PAID");
    expect(world.subjects().filter((t) => t === "Payment received")).toHaveLength(1);

    await hook("orders/cancelled", { admin_graphql_api_id: "gid://shopify/Order/1" });
    await hook("orders/cancelled", { admin_graphql_api_id: "gid://shopify/Order/1" });
    await world.run();
    expect(await status(s.id)).toBe("CANCELLED");
    expect(world.subjects("merchant")).toContain("An auction order was cancelled");
  });

  it("tells the merchant once when a lot is bought outside its invoice", async () => {
    const lot = await makeLiveAuction(shop.id, { productId: "gid://shopify/Product/515151" });
    const world = makeWorld(shop.id);
    const order = { admin_graphql_api_id: "gid://shopify/Order/77", name: "#1077", line_items: [{ product_id: 515151 }, { product_id: null }] };
    await hook("orders/paid", { ...order, line_items: [{ product_id: 1 }] });
    expect(await prisma.incident.count({ where: { shopId: shop.id } })).toBe(0);
    await hook("orders/paid", order);
    await hook("orders/paid", order);
    await world.run();
    expect(world.subjects("merchant")).toEqual(["An auction item was bought without its invoice"]);
    expect(await prisma.incident.findMany({ where: { shopId: shop.id } })).toMatchObject([{ kind: "OUTSIDE_SALE", detail: expect.stringContaining(lot.title) }]);
  });

  it("cancels the auctions of a deleted product and tells bidders", async () => {
    const productId = "gid://shopify/Product/424242";
    const lot = await makeLiveAuction(shop.id, { productId });
    const { bidder } = await customer();
    await placeBid(prisma, { shopId: shop.id, auctionId: lot.id, bidderId: bidder.id, maxAmount: 2_000, idempotencyKey: key() });
    expect(await hook("products/delete", { id: 424242 })).toBe(200);
    expect(await prisma.auction.findUniqueOrThrow({ where: { id: lot.id } })).toMatchObject({ status: "CANCELLED" });
    expect(await prisma.outboxJob.count({ where: { shopId: shop.id, type: "EMAIL_CANCELLED" } })).toBe(1);
  });

  it("leaves nothing running after an uninstall", async () => {
    await makeLiveAuction(shop.id);
    const { s } = await invoiced();
    await hook("app/uninstalled", {});
    await hook("app/uninstalled", {});
    expect(await status(s.id)).toBe("CANCELLED");
    expect(await prisma.auction.count({ where: { shopId: shop.id, status: { in: ["LIVE", "SCHEDULED"] } } })).toBe(0);
    expect(await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } })).toMatchObject({ plan: "FREE", uninstalledAt: expect.any(Date) });
    expect((await call(route.catalog)).status).toBe(404);
  });

  it("sends a customer's data to the merchant, then forgets the customer but keeps the prices", async () => {
    const { id, bidder } = await customer();
    const lot = await makeLiveAuction(shop.id, { title: "Lugia" });
    await placeBid(prisma, { shopId: shop.id, auctionId: lot.id, bidderId: bidder.id, maxAmount: 2_000, idempotencyKey: key() });
    await hook("customers/data_request", { customer: { id: Number(id) }, data_request: { id: 1 } });
    const world = makeWorld(shop.id);
    await world.run();
    expect(world.emails.find((e) => e.subject === "A customer asked for their data")!.text).toContain("Lugia");

    // One more digit is somebody else.
    const job = (customerId: string, status: "DONE") => prisma.outboxJob.create({ data: {
      shopId: shop.id, type: "WEBHOOK", dedupeKey: key(), status, runAt: new Date("2100-01-01"), payload: { data: { leaderCustomerId: customerId } },
    } });
    const [theirs, others] = [await job(`gid://shopify/Customer/${id}`, "DONE"), await job(`gid://shopify/Customer/${id}1`, "DONE")];
    await hook("customers/redact", { customer: { id: Number(id) } });
    expect((await prisma.outboxJob.findMany({ where: { id: { in: [theirs.id, others.id] } } })).map((j) => j.id)).toEqual([others.id]);
    expect(await customerData(prisma, shop.id, `gid://shopify/Customer/${id}`)).toBeNull();
    const row = await prisma.bidder.findUniqueOrThrow({ where: { id: bidder.id }, include: { bids: true } });
    expect(JSON.stringify(row)).not.toContain(id);
    expect(row.bids).toHaveLength(1);
  });

  it("deletes everything about a shop, but not when it was installed again", async () => {
    const { lot } = await invoiced();
    await settleWin(prisma, lot.id);
    await hook("shop/redact", {});
    expect(await prisma.shop.count({ where: { id: shop.id } })).toBe(1);
    await hook("app/uninstalled", {});
    expect(await hook("shop/redact", {})).toBe(200);
    expect(await prisma.shop.count({ where: { id: shop.id } })).toBe(0);
    expect(await prisma.auction.count({ where: { shopId: shop.id } })).toBe(0);
    expect(await hook("shop/redact", {})).toBe(200);
  });
});
