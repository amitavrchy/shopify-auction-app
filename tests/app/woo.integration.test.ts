import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { addWooStore, createApiKey, findApiKey, placeBid, prisma, redactShop, uninstallShop } from "@card-auctions/db";
import { key, makeBidder, makeLiveAuction, makeShop } from "../../packages/db/test/fixtures";
import { createWebhookSender, signature } from "../../services/engine/src/notify/webhook";
import { createStoreApi } from "../../services/engine/src/woo/api";
import type { ShopifyApi } from "../../services/engine/src/shopify/api";

Object.assign(process.env, { SHOPIFY_API_KEY: "test-key", SHOPIFY_API_SECRET: "test-secret", SHOPIFY_APP_URL: "https://app.example", SCOPES: "read_products" });
process.env.ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
const route = {
  admin: await import("../../app/routes/woo.admin"), events: await import("../../app/routes/woo.events"),
  bid: await import("../../app/routes/proxy.bid"), terms: await import("../../app/routes/proxy.terms"),
  catalog: await import("../../app/routes/proxy._index"), me: await import("../../app/routes/proxy.me"),
};

let domain: string, token: string, shopId: string;
beforeEach(async () => {
  domain = `cards-${randomUUID()}.example`;
  token = await addWooStore(prisma, `https://${domain}/`);
  shopId = (await prisma.shop.update({ where: { domain }, data: { plan: "PRO" } })).id;
});

type Options = { form?: Record<string, string>; json?: object; as?: string; bearer?: string; path?: string };
async function call(module: object, { form, json, as, bearer = token, path = "x" }: Options = {}) {
  const headers: Record<string, string> = { Authorization: `Bearer ${bearer}`, ...(as ? { "X-Customer-Id": as, "X-Customer-Name": "Ren%C3%A9" } : {}) };
  if (json) headers["Content-Type"] = "application/json";
  const body = json ? JSON.stringify(json) : form && new URLSearchParams(form);
  const request = new Request(`https://app.example/${path}`, body ? { method: "POST", headers, body } : { headers });
  const { loader, action } = module as Record<"loader" | "action", (a: object) => Promise<Response>>;
  const response = await (body ? action : loader)({ request, params: {}, context: {} }).catch((e) => { if (e instanceof Response) return e; throw e; });
  const text = await response.text();
  return { status: response.status, text, json: response.headers.get("Content-Type")?.includes("json") ? JSON.parse(text) : null };
}
const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const newLot = {
  intent: "create", productId: "31", handle: "charizard", title: "Charizard & friends", imageUrl: "javascript:alert(1)", format: "ENGLISH",
  startsDate: "2020-01-01", startsTime: "10:00", endsDate: tomorrow, endsTime: "18:30", startPrice: "10", reservePrice: "", buyNowPrice: "",
  softCloseWindowSec: "120", softCloseExtendSec: "120", maxExtensions: "", incrementTableId: "", grader: "PSA", grade: "9",
};

describe("connecting a store", () => {
  it("accepts only a whole https domain that is not a Shopify store", async () => {
    const shopify = await makeShop();
    for (const address of ["cards.example", "http://cards.example", "https://a:b@cards.example", "https://cards.example/shop", "https://x.myshopify.com", "ftp://x.example"]) {
      await expect(addWooStore(prisma, address), address).rejects.toMatchObject({ code: "INVALID" });
    }
    await prisma.shop.update({ where: { id: shopify.id }, data: { domain: `own-${domain}` } });
    await expect(addWooStore(prisma, `https://own-${domain}`)).rejects.toThrow("belongs to a Shopify store");
  });

  it("gives a new key when added again, and forgets everything when deleted", async () => {
    const second = await addWooStore(prisma, `https://${domain}`);
    expect(await findApiKey(prisma, token)).toBeNull();
    expect(await findApiKey(prisma, second)).toMatchObject({ shopId });
    expect((await prisma.wooStore.findUniqueOrThrow({ where: { shopId } })).key).not.toContain(second);
    await makeLiveAuction(shopId);
    await uninstallShop(prisma, domain);
    await redactShop(prisma, domain);
    expect(await prisma.shop.count({ where: { id: shopId } })).toBe(0);
    expect(await prisma.wooStore.count({ where: { shopId } })).toBe(0);
  });

  it("refuses wrong keys, and the API key of a Shopify store, everywhere", async () => {
    const other = await createApiKey(prisma, (await makeShop({ plan: "PRO" })).id, "Test");
    for (const bearer of ["", "nope", other]) {
      expect((await call(route.admin, { bearer })).status).toBe(401);
      expect((await call(route.admin, { bearer, form: { intent: "cancel" } })).status).toBe(401);
      expect((await call(route.events, { bearer, json: { event: "uninstalled" } })).status).toBe(401);
      expect((await call(route.bid, { bearer, as: "5", json: {} })).status).toBe(401);
      expect((await call(route.catalog, { bearer })).status).toBe(401);
    }
  });
});

describe("the plugin's admin pages", () => {
  it("connects, lists a product for auction and cancels it", async () => {
    expect((await call(route.admin, { form: { intent: "connect", currency: "usd", timezone: "Asia/Dhaka" } })).status).toBe(422);
    expect((await call(route.admin, { form: { intent: "connect", currency: "EUR", timezone: "Asia/Dhaka" } })).json).toMatchObject({ ok: true });
    expect((await call(route.admin, { form: { ...newLot, productId: "0" } })).status).toBe(422);
    expect((await call(route.admin, { form: { ...newLot, startPrice: "abc" } })).json).toMatchObject({ ok: false, fields: { startPrice: expect.any(String) } });
    expect((await call(route.admin, { form: newLot })).json).toEqual({ ok: true, message: "Auction scheduled" });
    const row = await prisma.auction.findFirstOrThrow({ where: { shopId } });
    expect(row).toMatchObject({ productId: "gid://woo/Product/31", variantId: "gid://woo/ProductVariant/31", startPrice: 1_000, imageUrl: null, title: "Charizard & friends" });
    expect(row.endsAt.toISOString()).toBe(`${tomorrow}T12:30:00.000Z`); // 18:30 in Dhaka

    const { json } = await call(route.admin);
    expect(json).toMatchObject({ shop: { domain, currency: "EUR", plan: "PRO" }, auctions: [{ productId: 31, actions: ["cancel", "extend"] }] });
    expect(json.formats).toHaveLength(4);
    expect((await call(route.admin, { form: { intent: "cancel", id: row.id } })).json).toMatchObject({ ok: true });
    expect((await call(route.admin)).json.auctions[0]).toMatchObject({ status: "Cancelled", actions: ["relist"] });
  });

  it("cannot touch another shop's auctions or bidders", async () => {
    const other = await makeShop();
    const lot = await makeLiveAuction(other.id), bidder = await makeBidder(other.id);
    expect((await call(route.admin, { form: { intent: "cancel", id: lot.id } })).status).toBe(422);
    expect((await call(route.admin, { form: { intent: "extend", id: lot.id, endsDate: tomorrow, endsTime: "10:00" } })).status).toBe(422);
    await call(route.admin, { form: { intent: "block", id: bidder.id } }).catch(() => null);
    expect(await prisma.auction.findUniqueOrThrow({ where: { id: lot.id } })).toMatchObject({ status: "LIVE", endsAt: lot.endsAt });
    expect(await prisma.bidder.findUniqueOrThrow({ where: { id: bidder.id } })).toMatchObject({ status: "ACTIVE" });
  });
});

describe("the store's shoppers", () => {
  it("bid as the customer WordPress names, and read pages without Liquid tags", async () => {
    const lot = await makeLiveAuction(shopId, { title: "Mew" });
    const bid = { auctionId: lot.id, maxAmount: 5_000, idempotencyKey: key() };
    for (const as of [undefined, "0", "5; DROP"]) expect((await call(route.bid, { as, json: bid })).status).toBe(401);
    expect((await call(route.bid, { as: "5", json: bid })).json).toMatchObject({ error: "TERMS_REQUIRED" });
    await call(route.terms, { as: "5", json: {} });
    expect((await call(route.bid, { as: "5", json: bid })).json).toMatchObject({ ok: true, you: { leading: true } });
    const bidder = await prisma.bidder.findFirstOrThrow({ where: { shopId } });
    expect(bidder.customerId).toBe("gid://woo/Customer/5");
    expect(bidder.handle).toMatch(/^r/i); // from the name René
    for (const page of [await call(route.catalog), await call(route.me, { as: "5" })]) {
      expect(page).toMatchObject({ status: 200 });
      expect(page.text).toContain("Mew");
      expect(page.text).not.toMatch(/\{%/);
    }
  });
});

describe("what the plugin reports", () => {
  it("treats a repeated order as one, and only a known invoice as a payment", async () => {
    const lot = await makeLiveAuction(shopId, { productId: "gid://woo/Product/8" });
    const bidder = await makeBidder(shopId, { customerId: "gid://woo/Customer/6" });
    const s = await prisma.settlement.create({ data: { shopId, bidderId: bidder.id, currency: "USD", status: "INVOICED", collectUntil: new Date(), draftOrderId: "gid://woo/Order/70" } });
    const paid = { event: "order.paid", orderId: 70, orderName: "70", productIds: [9], settlementId: s.id };
    for (let i = 0; i < 2; i++) expect((await call(route.events, { json: paid })).json).toEqual({ ok: true });
    const jobs = await prisma.outboxJob.findMany({ where: { shopId, type: "ORDER_PAID" } });
    expect(jobs).toMatchObject([{ payload: { settlementId: s.id, orderId: "gid://woo/Order/70" } }]);

    const foreign = await makeShop();
    const theirs = await prisma.settlement.create({ data: { shopId: foreign.id, bidderId: (await makeBidder(foreign.id)).id, currency: "USD", status: "INVOICED", collectUntil: new Date() } });
    for (let i = 0; i < 2; i++) await call(route.events, { json: { event: "order.paid", orderId: 71, orderName: "71", productIds: [8], settlementId: theirs.id } });
    expect(await prisma.outboxJob.count({ where: { shopId: foreign.id } })).toBe(0);
    expect(await prisma.incident.findMany({ where: { shopId } })).toMatchObject([{ kind: "OUTSIDE_SALE" }]);

    expect((await call(route.events, { json: { event: "product.deleted", productId: 8 } })).status).toBe(200);
    expect((await prisma.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe("CANCELLED");
    expect((await call(route.events, { json: { event: "product.deleted", productId: "8/../9" } })).status).toBe(400);
    expect((await call(route.events, { json: { event: "nonsense" } })).status).toBe(400);
  });

  it("hands over and erases a customer's data, and disconnects", async () => {
    const lot = await makeLiveAuction(shopId);
    const bidder = await makeBidder(shopId, { customerId: "gid://woo/Customer/6" });
    await placeBid(prisma, { shopId, bidderId: bidder.id, auctionId: lot.id, maxAmount: 3_000, idempotencyKey: key() });
    expect((await call(route.events, { json: { event: "customer.export", customerId: 6 } })).text).toContain('"maxAmountMinor":3000');
    await call(route.events, { json: { event: "customer.deleted", customerId: 6 } });
    expect((await call(route.events, { json: { event: "customer.export", customerId: 6 } })).json.data).toBeNull();
    await call(route.events, { json: { event: "uninstalled" } });
    expect((await prisma.shop.findUniqueOrThrow({ where: { id: shopId } })).uninstalledAt).not.toBeNull();
    expect((await prisma.auction.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe("CANCELLED");
  });
});

describe("the engine's calls to a store", () => {
  it("go signed to the right store, and Shopify shops keep using Shopify", async () => {
    const seen: { path: string; valid: boolean; body: { method: string; args: Record<string, unknown> } }[] = [];
    let status = 200;
    const store = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => { raw += d; }).on("end", () => {
        const header = String(req.headers["card-auctions-signature"]);
        const t = Number(/t=(\d+)/.exec(header)?.[1]);
        seen.push({ path: req.url!, valid: header === signature(token, raw, t), body: JSON.parse(raw) });
        res.statusCode = status;
        res.end(JSON.stringify({ result: { id: "gid://woo/Order/1", name: "#1", invoiceUrl: "https://pay" } }));
      });
    });
    await new Promise<void>((done) => { store.listen(0, "127.0.0.1", done); });
    try {
      await prisma.wooStore.update({ where: { shopId }, data: { url: `http://127.0.0.1:${(store.address() as AddressInfo).port}` } });
      const shopify = { shopInfo: async (shop: string) => ({ name: shop, email: "", url: "" }), createDraftOrder: async () => { throw new Error("wrong platform"); } } as unknown as ShopifyApi;
      const api = createStoreApi(prisma, shopify, createWebhookSender({ allowPrivate: true }));
      expect(await api.shopInfo("some.myshopify.com")).toMatchObject({ name: "some.myshopify.com" });
      expect(seen).toHaveLength(0);
      const order = {
        settlementId: "s1", customerId: "gid://woo/Customer/6", currency: "JPY", lots: [{ variantId: "gid://woo/ProductVariant/8", price: 1_500 }],
        premiums: [], shipping: { title: "Shipping", amount: 700 }, reserveInventoryUntil: new Date(),
      };
      expect(await api.createDraftOrder(domain, order)).toMatchObject({ id: "gid://woo/Order/1" });
      expect(seen).toMatchObject([{ path: "/?rest_route=/card-auctions/v1/call", valid: true, body: { method: "createOrder", args: { lots: [{ price: "1500" }], shipping: { amount: "700" } } } }]);
      status = 500;
      await expect(api.createDraftOrder(domain, order)).rejects.toThrow("HTTP 500");
    } finally {
      store.close();
    }
  });
});

describe("the plugin package", () => {
  it("builds from the theme extension without leftover Liquid", () => {
    execFileSync(process.execPath, ["integrations/woocommerce/build.mjs"]);
    const dist = "integrations/woocommerce/dist";
    expect(existsSync(`${dist}/card-auctions.zip`)).toBe(true);
    for (const file of ["bid-panel.html", "live-auctions.html"]) expect(readFileSync(`${dist}/card-auctions/assets/${file}`, "utf8")).not.toMatch(/\{[{%]/);
    expect(readFileSync(`${dist}/card-auctions/assets/auction.js`, "utf8")).toBe(readFileSync("extensions/auction-theme/assets/auction.js", "utf8"));
    expect(Object.keys(JSON.parse(readFileSync(`${dist}/card-auctions/assets/words.json`, "utf8")))).toEqual(["bid", "error"]);
  });
});
