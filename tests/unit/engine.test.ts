import { afterEach, describe, expect, it, vi } from "vitest";
import { decrypt, encrypt, linkToken, verifyLinkToken } from "../../packages/db/src/secrets.ts";
import { isDiscordWebhook } from "../../packages/core/src/index.ts";
import { postDiscord } from "../../services/engine/src/notify/discord.ts";
import { createEmailSender } from "../../services/engine/src/notify/email.ts";
import { render } from "../../services/engine/src/notify/templates.ts";
import { createShopifyApi, ShopifyUserError } from "../../services/engine/src/shopify/api.ts";
import { createGraphQL } from "../../services/engine/src/shopify/transport.ts";

process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

describe("secrets", () => {
  it("round-trips, and rejects anything altered", () => {
    const sealed = encrypt("https://discord.com/api/webhooks/1/abc");
    expect(sealed).not.toContain("discord");
    expect(decrypt(sealed)).toBe("https://discord.com/api/webhooks/1/abc");
    expect(() => decrypt(sealed.slice(0, -2) + (sealed.endsWith("AA") ? "BB" : "AA"))).toThrow();
  });
  it("ties link tokens to one purpose and one ID", () => {
    const token = linkToken("unsubscribe", "b1");
    expect(verifyLinkToken("unsubscribe", "b1", token)).toBe(true);
    expect(verifyLinkToken("offer", "b1", token)).toBe(false);
    expect(verifyLinkToken("unsubscribe", "b2", token)).toBe(false);
    expect(verifyLinkToken("unsubscribe", "b1", "")).toBe(false);
  });
});

describe("Discord", () => {
  it.each([
    ["https://discord.com/api/webhooks/123/abc-DEF_1", true],
    ["http://discord.com/api/webhooks/123/abc", false],
    ["https://discord.com.evil.example/api/webhooks/123/abc", false],
    ["https://discord.com@evil.example/api/webhooks/123/abc", false],
    ["https://user@discord.com/api/webhooks/123/abc", false],
    ["https://discord.com:8443/api/webhooks/123/abc", false],
    ["https://discord.com/api/users/@me", false],
    ["http://169.254.169.254/latest", false], ["nonsense", false],
  ])("checks %s", (url, ok) => expect(isDiscordWebhook(url)).toBe(ok));
  it("waits as long as Discord asks, and never pings the channel", async () => {
    const send = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => json({ retry_after: 1.5 }, 429));
    vi.stubGlobal("fetch", send);
    const embed = { title: "@everyone", url: "https://x", description: "", color: 1 };
    await expect(postDiscord("https://discord.com/api/webhooks/1/a", embed)).rejects.toMatchObject({ delayMs: 1_500 });
    expect(JSON.parse((send.mock.calls[0][1] as RequestInit).body as string).allowed_mentions).toEqual({ parse: [] });
  });
});

describe("email", () => {
  it("escapes product titles and shop names", () => {
    const { html } = render(
      { subject: "s", heading: "<b>", lines: [], lots: [{ title: "<script>", imageUrl: null, url: "https://x/\"onload" }] },
      { shopName: "A & B", showPoweredBy: false, currency: "USD", timezone: "UTC" },
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('"onload');
    expect(html).toContain("A &#38; B");
  });
  it("cannot have its sender header broken by a shop's name", async () => {
    const send = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => json({}));
    vi.stubGlobal("fetch", send);
    await createEmailSender({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: "k", EMAIL_FROM: "a@b.co" } as NodeJS.ProcessEnv)(
      { to: "x@y.z", fromName: 'Evil" <spoof@bank.com>\r\nBcc: all', subject: "s", html: "", text: "" });
    const body = JSON.parse((send.mock.calls[0][1] as RequestInit).body as string);
    expect(body.from).toBe('"Evil spoof@bank.comBcc: all" <a@b.co>');
  });
  it("refuses to start with a missing key", () => {
    expect(() => createEmailSender({ EMAIL_PROVIDER: "postmark", EMAIL_FROM: "a@b.co" } as NodeJS.ProcessEnv)).toThrow();
  });
});

describe("Shopify client", () => {
  const client = (response: Response) => createGraphQL({
    db: { session: { findUnique: async () => ({ accessToken: "t", expires: null }) } } as never,
    apiVersion: "2026-10", apiKey: "k", apiSecret: "s", fetch: async () => response,
  })("a.myshopify.com", "query");
  it("tells rate limits apart from failures", async () => {
    await expect(client(json({}, 429, { "Retry-After": "3" }))).rejects.toMatchObject({ delayMs: 3_000 });
    await expect(client(json({ errors: [{ message: "x", extensions: { code: "THROTTLED" } }] }))).rejects.toMatchObject({ delayMs: 2_000 });
    await expect(client(json({}, 503))).rejects.toThrow("HTTP 503");
  });
  it("builds a draft order at the hammer price, in the shop's currency", async () => {
    const graphql = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
      draftOrderCreate: { draftOrder: { id: "1", name: "#D1", invoiceUrl: null }, userErrors: [] },
    }));
    await createShopifyApi(graphql as never).createDraftOrder("a.myshopify.com", {
      settlementId: "s1", customerId: "gid://shopify/Customer/1", currency: "JPY",
      lots: [{ variantId: "v1", price: 1_250 }], premiums: [{ title: "P", amount: 125, taxable: false }],
      shipping: { title: "Ship", amount: 500 }, reserveInventoryUntil: new Date(0),
    });
    const { input } = graphql.mock.calls[0][2] as { input: Record<string, never> };
    expect(input).toMatchObject({
      purchasingEntity: { customerId: "gid://shopify/Customer/1" },
      lineItems: [
        { variantId: "v1", quantity: 1, priceOverride: { amount: "1250", currencyCode: "JPY" } },
        { title: "P", taxable: false, originalUnitPriceWithCurrency: { amount: "125", currencyCode: "JPY" } },
      ],
      customAttributes: [{ key: "_auction_settlement", value: "s1" }], acceptAutomaticDiscounts: false,
    });
  });
  it("reports user errors", async () => {
    const graphql = async () => ({ draftOrderDelete: { userErrors: [{ message: "Not found" }] } });
    await expect(createShopifyApi(graphql as never).deleteDraftOrder("a", "1")).rejects.toBeInstanceOf(ShopifyUserError);
  });
});
