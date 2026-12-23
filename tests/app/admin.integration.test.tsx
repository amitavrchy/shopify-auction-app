import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDiscordBot, getPlatformConfig, placeBid, prisma, removeDiscordBot, savePlatformConfig } from "@card-auctions/db";
import { DEFAULT_PLATFORM_CONFIG } from "@card-auctions/core";
import { makeBidder, makeLiveAuction, key } from "../../packages/db/test/fixtures";
import { LotReader } from "../../services/engine/src/lots";
import { buildServer } from "../../services/engine/src/server";
import { admin, newWorld, post, shopRow, show, world } from "./harness";

vi.mock("../../app/shopify.server", () => ({
  authenticate: { admin: async () => ({
    admin, session: { shop: world.shop }, redirect: (url: string) => new Response(null, { status: 302, headers: { Location: url } }),
  }) },
}));
vi.mock("@shopify/app-bridge-react", () => ({ useAppBridge: () => ({}) }));

const home = await import("../../app/routes/app._index");
const list = await import("../../app/routes/app.auctions._index");
const create = await import("../../app/routes/app.auctions.new");
const detail = await import("../../app/routes/app.auctions.$id");
const edit = await import("../../app/routes/app.auctions.$id_.edit");
const events = await import("../../app/routes/app.events._index");
const newEvent = await import("../../app/routes/app.events.new");
const event = await import("../../app/routes/app.events.$id");
const importer = await import("../../app/routes/app.import");
const bidders = await import("../../app/routes/app.bidders");
const settlements = await import("../../app/routes/app.settlements");
const settings = await import("../../app/routes/app.settings");
const billing = await import("../../app/routes/app.billing");
const platform = await import("../../app/routes/app.platform");
const developers = await import("../../app/routes/app.developers");

const auctionForm = {
  variantId: "gid://shopify/ProductVariant/11", startsDate: "2030-01-01", startsTime: "10:00", endsDate: "2030-01-08",
  endsTime: "18:30", startPrice: "1.50", reservePrice: "20", buyNowPrice: "", softCloseWindowSec: "120",
  softCloseExtendSec: "120", maxExtensions: "", incrementTableId: "", grader: "PSA", grade: "10", intent: "schedule",
};
const settingsFields = async () => {
  const { html } = await show(settings);
  const fields: Record<string, string> = { intent: "settings" };
  const form = html.slice(html.indexOf('value="settings"'), html.indexOf("</form>"));
  for (const [tag] of form.matchAll(/<s-(?:text-field|number-field|text-area|checkbox)[^>]*>/g)) {
    const attr = (n: string) => new RegExp(`\\s${n}="([^"]*)"`).exec(tag)?.[1];
    if (tag.startsWith("<s-checkbox") && !/\schecked/.test(tag)) continue;
    fields[attr("name")!] = (attr("value") ?? "").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  }
  return fields;
};

beforeEach(() => newWorld());

describe("shop setup", () => {
  it("takes currency, time zone, plan and the agreed fee from Shopify and publishes the engine address", async () => {
    process.env.ENGINE_PUBLIC_URL = "https://engine.example/";
    world.plan = "PRO";
    await show(list);
    expect(await shopRow()).toMatchObject({
      currency: "USD", timezone: "America/New_York", plan: "PRO", agreedFeeBps: 75,
      usageLineItemId: "gid://shopify/AppSubscriptionLineItem/1",
    });
    const metafield = world.calls.find((c) => c.name === "AppMetafieldsSet")!.variables.metafields;
    expect(metafield).toMatchObject([{ namespace: "engine", key: "url", value: "https://engine.example" }]);
  });
});

describe("auctions", () => {
  it("schedules an auction in the shop's time zone with product facts from Shopify", async () => {
    await show(create);
    const { location } = await post(create, auctionForm);
    const id = String(location).split("/").pop()!;
    const row = await prisma.auction.findUniqueOrThrow({ where: { id }, include: { details: true } });
    expect(row).toMatchObject({
      status: "SCHEDULED", title: "Card 11", productHandle: "card-11", startPrice: 150, reservePrice: 2_000,
      details: { grader: "PSA", grade: "10" },
    });
    expect(row.endsAt.toISOString()).toBe("2030-01-08T23:30:00.000Z");
    expect((await show(detail, { id })).html).toContain("Card 11");
    expect((await show(list)).html).toContain(`/app/auctions/${id}`);

    const page = await show(edit, { id });
    expect(page.html).toContain('value="18:30"');
    await post(edit, { ...auctionForm, startPrice: "2.00", intent: "save" }, { id });
    expect(await prisma.auction.findUniqueOrThrow({ where: { id } })).toMatchObject({ startPrice: 200, currentPrice: 200, status: "SCHEDULED" });
    expect(await post(edit, { ...auctionForm, variantId: "gid://shopify/ProductVariant/12", intent: "save" }, { id }))
      .toMatchObject({ error: expect.stringContaining("Cancel this auction") });
  });

  it("marks wrong fields and refuses an inactive product", async () => {
    const result = await post(create, { ...auctionForm, startPrice: "abc", endsTime: "6pm", variantId: "x" });
    expect(Object.keys(result.fields!).sort()).toEqual(["endsTime", "startPrice", "variantId"]);
    expect(await post(create, { ...auctionForm, variantId: "gid://shopify/ProductVariant/404" }))
      .toMatchObject({ error: expect.stringContaining("not active") });
  });

  it("retracts a bid, blocks a bidder and cancels, and only for the shop's own lots", async () => {
    await show(list);
    const shop = await shopRow();
    const lot = await makeLiveAuction(shop.id);
    const [a, b] = [await makeBidder(shop.id), await makeBidder(shop.id)];
    await placeBid(prisma, { shopId: shop.id, auctionId: lot.id, bidderId: a.id, maxAmount: 2_000, idempotencyKey: key() });
    await placeBid(prisma, { shopId: shop.id, auctionId: lot.id, bidderId: b.id, maxAmount: 5_000, idempotencyKey: key() });
    const params = { id: lot.id };
    expect((await show(detail, params)).html).toContain(b.handle);
    const bid = await prisma.bid.findFirstOrThrow({ where: { bidderId: b.id, kind: "MANUAL" } });
    expect(await post(detail, { intent: "retract", bidId: bid.id, reason: "" }, params)).toHaveProperty("error");
    expect(await post(detail, { intent: "retract", bidId: bid.id, reason: "Typo" }, params)).toEqual({ ok: "Bid retracted" });
    expect(await prisma.auction.findUniqueOrThrow({ where: params })).toMatchObject({ leaderBidderId: a.id, currentPrice: 1_000 });
    await post(detail, { intent: "block", bidderId: b.id }, params);
    expect(await prisma.bidder.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: "BLOCKED" });

    const owner = world.shop;
    newWorld();
    expect(await post(detail, { intent: "cancel" }, params)).toEqual({ error: "Auction not found." });
    await expect(show(detail, params)).rejects.toMatchObject({ init: { status: 404 } });
    world.shop = owner;
    expect(await post(detail, { intent: "cancel" }, params)).toEqual({ ok: "Auction cancelled" });
    expect((await post(detail, { intent: "relist" }, params)).location).toMatch(/edit$/);
  });
});

describe("Discord bot settings", () => {
  // The only test that touches the one bot row all shops share.
  it("registers the commands, hides the token, and lets only signed requests in", async () => {
    world.plan = "PRO";
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const hex = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
    const token = "bot-token.with.enough-characters-in-it";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 401 }));
    process.env.PLATFORM_ADMIN_SHOPS = world.shop;
    const server = buildServer({ db: prisma, reader: new LotReader(prisma), hub: {} as never, statusTitle: "Test" });
    const knock = (body: string, signature: string) => server.inject({
      method: "POST", url: "/discord/interactions", payload: body,
      headers: { "content-type": "application/json", "x-signature-ed25519": signature, "x-signature-timestamp": "1" },
    });
    try {
      const form = { intent: "discordBot", applicationId: "123456789012345678", publicKey: hex, token };
      expect(await post(platform, form)).toMatchObject({ error: expect.stringContaining("did not accept") });
      expect(await getDiscordBot(prisma)).toBeNull();
      fetchSpy.mockImplementation(async () => Response.json([]));
      expect(await post(platform, form)).toHaveProperty("ok");
      expect(await post(platform, { ...form, token: "" })).toHaveProperty("ok"); // keeps the stored one
      expect(fetchSpy.mock.lastCall![1]!.headers).toMatchObject({ Authorization: `Bot ${token}` });
      const page = await show(platform);
      expect(page.html + JSON.stringify(page.data)).not.toContain(token);

      const body = '{ "id": "1", "type": 1 }';
      const good = sign(null, Buffer.from(`1${body}`), privateKey).toString("hex");
      expect((await knock(body, good)).json()).toEqual({ type: 1 });
      expect((await knock(`${body} `, good)).statusCode).toBe(401);
      expect((await knock(body, "00")).statusCode).toBe(401);

      expect((await show(settings)).html).toContain("/connect code:");
      expect(await post(platform, { intent: "removeDiscordBot" })).toHaveProperty("ok");
      expect((await knock(body, good)).statusCode).toBe(401);
    } finally {
      fetchSpy.mockRestore();
      delete process.env.PLATFORM_ADMIN_SHOPS;
      await removeDiscordBot(prisma);
      await server.close();
    }
  });
});

describe("developers", () => {
  it("shows a key and a secret once, and never again", async () => {
    world.plan = "PRO";
    await show(developers);
    const made = await post(developers, { intent: "key", name: "Website" }) as { secret: { value: string } };
    expect(made.secret.value).toMatch(/^ca_/);
    expect(await post(developers, { intent: "webhook", url: "http://example.com", events: "bid.placed" })).toHaveProperty("error");
    const hook = await post(developers, { intent: "webhook", url: "https://example.com/x", events: "bid.placed" }) as { secret: { value: string } };
    const page = await show(developers);
    const all = page.html + JSON.stringify(page.data);
    expect(all).toContain("https://example.com/x");
    expect(all).not.toContain(made.secret.value);
    expect(all).not.toContain(hook.secret.value);
    world.plan = "FREE";
    await prisma.shop.update({ where: { domain: world.shop }, data: { plan: "FREE" } });
    expect(await post(developers, { intent: "key", name: "More" })).toHaveProperty("error");
  });
});

describe("other kinds of auction", () => {
  it("makes a falling-price auction from its own form", async () => {
    await show(create);
    await prisma.shop.update({ where: { domain: world.shop }, data: { plan: "STARTER" } });
    world.plan = "STARTER";
    const form = { ...auctionForm, format: "FALLING", startPrice: "100", reservePrice: "40", dropAmount: "5", dropEveryMin: "30" };
    expect((await post(create, { ...form, reservePrice: "", dropEveryMin: "0" })).fields).toMatchObject({ reservePrice: expect.any(String), dropEveryMin: expect.any(String) });
    const id = String((await post(create, form)).location).split("/").pop()!;
    expect(await prisma.auction.findUniqueOrThrow({ where: { id } })).toMatchObject({ format: "FALLING", dropAmount: 500, dropEverySec: 1_800, reservePrice: 4_000 });
    expect((await show(detail, { id })).html).toContain("$5.00 every 30 min");
    expect((await show(edit, { id })).html).toContain("Lowest price");
  });
  it("accepts an offer from the auction page", async () => {
    await show(list);
    const shop = await shopRow();
    const lot = await makeLiveAuction(shop.id, { format: "OFFER" });
    const buyer = await makeBidder(shop.id);
    await placeBid(prisma, { shopId: shop.id, auctionId: lot.id, bidderId: buyer.id, maxAmount: 4_200, idempotencyKey: key() });
    const params = { id: lot.id };
    expect((await show(detail, params)).html).toContain("$42.00");
    const bid = await prisma.bid.findFirstOrThrow({ where: { auctionId: lot.id } });
    expect(await post(detail, { intent: "accept", bidId: bid.id }, params)).toEqual({ ok: "Offer accepted" });
    expect(await prisma.auction.findUniqueOrThrow({ where: params })).toMatchObject({ outcome: "SOLD", winnerBidderId: buyer.id });
  });
});

describe("events and import", () => {
  const eventForm = {
    title: "Friday Night", startsDate: "2030-01-01", startsTime: "10:00", endsDate: "2030-01-02", endsTime: "20:00",
    staggerSeconds: "60", premium: "10",
  };
  it("needs a plan with events", async () => {
    expect((await show(events)).html).toContain("needs a higher plan");
    expect(await post(newEvent, eventForm)).toMatchObject({ error: "Your plan does not include events." });
  });

  it("turns a 30-row CSV into an event whose lots end a minute apart", async () => {
    world.plan = "PRO";
    await show(newEvent);
    const id = String((await post(newEvent, eventForm)).location).split("/").pop()!;
    await post(event, { intent: "add", variantId: ["gid://shopify/ProductVariant/1", "gid://shopify/ProductVariant/2"], startPrice: "5" }, { id });
    const [first] = await prisma.auction.findMany({ where: { eventId: id }, orderBy: { lotNumber: "asc" } });
    await post(event, { intent: "down", auctionId: first.id }, { id });
    await post(event, { intent: "remove", auctionId: first.id }, { id });

    const csv = ["title,start_price,grader,grade", ...Array.from({ length: 30 }, (_, i) => `"Card, ${i + 1}",1.00,psa,9`)].join("\r\n");
    expect((await show(importer, {}, `?event=${id}`)).html).toContain("CSV file");
    expect((await post(importer, { intent: "check", csv })).rows).toHaveLength(30);
    expect(await post(importer, { intent: "import", csv, eventId: id })).toMatchObject({ done: { count: 30 }, problems: [] });

    const preview = (await show(event, { id })).data as unknown as { lots: { endsAt: Date }[] };
    expect(await post(event, { intent: "publish" }, { id })).toEqual({ ok: "Event published" });
    const lots = await prisma.auction.findMany({ where: { eventId: id }, orderBy: { lotNumber: "asc" }, include: { details: true } });
    expect(lots).toHaveLength(31);
    expect(lots.map((l) => l.endsAt.getTime())).toEqual(preview.lots.map((l) => l.endsAt.getTime()));
    expect(lots[30].endsAt.getTime() - lots[0].endsAt.getTime()).toBe(30 * 60_000);
    expect(lots[1]).toMatchObject({ title: "Card, 1", buyersPremiumBps: 1_000, publishProduct: true, details: { grader: "PSA" }, status: "SCHEDULED" });
    expect(await post(event, { intent: "publish" }, { id })).toHaveProperty("error");
    expect(await post(event, { intent: "cancel" }, { id })).toEqual({ ok: "Event cancelled" });
    expect(await prisma.auction.count({ where: { eventId: id, status: "CANCELLED" } })).toBe(31);
  });

  it("reports the rows Shopify refused and imports the rest", async () => {
    world.plan = "STARTER";
    await show(importer);
    const csv = "title,start_price\nGood,1\nRefused,2\n";
    const result = await post(importer, { intent: "import", csv, endsDate: "2030-02-01", endsTime: "12:00" });
    expect(result).toMatchObject({ done: { count: 1 }, problems: [{ row: 3, message: "Image is not reachable" }] });
  });
});

describe("settings", () => {
  it("saves the form it shows without changing anything", async () => {
    await show(settings);
    const before = (await show(settings)).data;
    expect(await post(settings, await settingsFields())).toEqual({ ok: "Settings saved" });
    expect((await show(settings)).data).toEqual(before);
  });
  it("changes values, names the wrong ones and keeps the old values then", async () => {
    const fields = await settingsFields();
    await post(settings, { ...fields, paymentDeadlineHours: "72", "shipping.firstMinor": "7.25", "shipping.capMinor": "", reminderHoursBeforeDue: "48, 6" });
    const saved = async () => (await shopRow()).settings;
    expect(await saved()).toMatchObject({
      paymentDeadlineHours: 72, shipping: { firstMinor: 725, capMinor: null }, reminderHoursBeforeDue: [48, 6],
    });
    const bad = await post(settings, { ...fields, strikeThreshold: "0", "shipping.additionalMinor": "x", paymentDeadlineHours: "10" });
    expect(Object.keys(bad.fields!).sort()).toEqual(["shipping.additionalMinor", "strikeThreshold"]);
    expect(await saved()).toMatchObject({ paymentDeadlineHours: 72 });
  });
  it("keeps increment tables and hides the Discord address", async () => {
    world.plan = "PRO";
    await show(settings);
    expect(await post(settings, { intent: "table", name: "Big", steps: "0.00, 1.00\n50.00, 5.00" })).toEqual({ ok: "Increments saved" });
    const shop = await shopRow();
    const table = await prisma.incrementTable.findFirstOrThrow({ where: { shopId: shop.id } });
    expect(table.steps).toEqual([{ fromMinor: 0, incrementMinor: 100 }, { fromMinor: 5_000, incrementMinor: 500 }]);
    expect(await post(settings, { intent: "table", name: "Bad", steps: "1.00, 1.00" })).toEqual({ error: "The first step must start at 0." });
    await post(settings, { intent: "defaultTable", id: table.id });
    await post(settings, { intent: "deleteTable", id: table.id });
    expect((await shopRow()).settings).toMatchObject({ defaultIncrementTableId: null });

    expect(await post(settings, { intent: "discord", url: "https://evil.example/api/webhooks/1/x" })).toHaveProperty("error");
    await post(settings, { intent: "discord", url: "https://discord.com/api/webhooks/1/secret-token" });
    expect(JSON.stringify((await shopRow()).settings)).not.toContain("secret-token");
    const page = await show(settings);
    expect(page.html + JSON.stringify(page.data)).not.toMatch(/secret-token|v1\./);
    expect(page.html).toContain("A Discord channel is connected.");
  });
});

describe("plans", () => {
  it("subscribes with the app owner's prices and cap", async () => {
    await show(billing);
    const config = await getPlatformConfig(prisma);
    expect(await post(billing, { intent: "subscribe", plan: "STARTER" })).toEqual({ location: "https://admin.shopify.com/confirm" });
    const sent = world.calls.find((c) => c.name === "Subscribe")!.variables;
    const { priceMinor, usageCapMinor, usageFeeBps, trialDays } = config.plans.STARTER;
    expect(sent).toMatchObject({ name: "Starter", test: true, trialDays, lineItems: [
      { plan: { appRecurringPricingDetails: { price: { amount: (priceMinor / 100).toFixed(2) } } } },
      { plan: { appUsagePricingDetails: { cappedAmount: { amount: (usageCapMinor / 100).toFixed(2) }, terms: expect.stringMatching(`^${usageFeeBps / 100}%`) } } },
    ] });
  });
  it("shows the fee the shop agreed to, lets it accept a higher cap, and goes back to Free", async () => {
    world.plan = "STARTER";
    const page = await show(billing);
    expect(page.data).toMatchObject({ current: "STARTER", feeBps: 75, cap: 10_000, charged: 150 });
    expect(page.html).toContain("Raise the cap to $");
    expect((await post(billing, { intent: "cap" })).location).toContain("/cap");
    await post(billing, { intent: "free" });
    expect(await shopRow()).toMatchObject({ plan: "FREE", agreedFeeBps: null, usageLineItemId: null });
  });
  it("lets only the app owner edit plan prices, fees, caps and limits", async () => {
    await expect(show(platform)).rejects.toMatchObject({ init: { status: 404 } });
    await expect(post(platform, {})).rejects.toMatchObject({ init: { status: 404 } });
    process.env.PLATFORM_ADMIN_SHOPS = `other.myshopify.com, ${world.shop}`;
    try {
      await savePlatformConfig(prisma, DEFAULT_PLATFORM_CONFIG, "test");
      const { html } = await show(platform);
      const fields: Record<string, string> = {};
      for (const [tag] of html.matchAll(/<s-(?:text-field|number-field|checkbox)[^>]*>/g)) {
        const attr = (n: string) => new RegExp(`\\s${n}="([^"]*)"`).exec(tag)?.[1] ?? "";
        if (!tag.startsWith("<s-checkbox") || /\schecked/.test(tag)) fields[attr("name")] = attr("value");
      }
      expect(await post(platform, { ...fields, "STARTER.usageCapMinor": "250", "FREE.monthlyAuctionLimit": "10" })).toEqual({ ok: "Plans saved" });
      const config = await getPlatformConfig(prisma);
      expect(config.plans.STARTER).toEqual({ ...DEFAULT_PLATFORM_CONFIG.plans.STARTER, usageCapMinor: 25_000 });
      expect(config.plans.PRO).toEqual(DEFAULT_PLATFORM_CONFIG.plans.PRO);
      expect(await post(platform, { ...fields, "PRO.usageCapMinor": "0" })).toMatchObject({ fields: { "PRO.usageCapMinor": expect.any(String) } });
    } finally {
      delete process.env.PLATFORM_ADMIN_SHOPS;
      await savePlatformConfig(prisma, DEFAULT_PLATFORM_CONFIG, "test");
    }
  });
});

describe("home, bidders and payments", () => {
  it("walks through the setup steps", async () => {
    const page = await show(home);
    expect(page.html).toContain("0 of 5 done");
    expect(page.html).toContain("activateAppId=test-key/auction-embed");
    await post(home, { intent: "guard" });
    await post(home, { intent: "step", step: "embed" });
    expect((await show(home)).html).toContain("2 of 5 done");
  });
  it("shows bidders with strikes and clears them", async () => {
    await show(bidders);
    const shop = await shopRow();
    const bidder = await makeBidder(shop.id, { status: "BLOCKED", strikeCount: 1 });
    const strike = await prisma.strike.create({ data: { shopId: shop.id, bidderId: bidder.id, settlementId: key(), reason: "Unpaid invoice" } });
    expect((await show(bidders, {}, "?show=strikes")).html).toContain("Unpaid invoice");
    await post(bidders, { intent: "clear", strikeId: strike.id });
    await post(bidders, { intent: "unblock", bidderId: bidder.id });
    expect(await prisma.bidder.findUniqueOrThrow({ where: { id: bidder.id } })).toMatchObject({ status: "ACTIVE", strikeCount: 0 });
  });
  it("marks an invoice paid by hand and moves a deadline", async () => {
    await show(settlements);
    const shop = await shopRow();
    const bidder = await makeBidder(shop.id);
    const s = await prisma.settlement.create({ data: {
      shopId: shop.id, bidderId: bidder.id, currency: "USD", status: "INVOICED", collectUntil: new Date(), dueAt: new Date(Date.now() + 3_600_000), total: 1_500,
    } });
    expect((await show(settlements)).html).toContain("$15.00");
    expect(await post(settlements, { intent: "extend", settlementId: s.id, date: "2030-01-01", time: "12:00" })).toEqual({ ok: "Deadline changed" });
    expect(await post(settlements, { intent: "paid", settlementId: s.id })).toEqual({ ok: "Marked as paid" });
    expect(await prisma.settlement.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ status: "PAID", orderId: null });
  });
});
