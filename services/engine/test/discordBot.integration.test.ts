import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma, redactCustomer, shortCode } from "@card-auctions/db";
import { makeBidder, makeLiveAuction, makeShop } from "../../../packages/db/test/fixtures.ts";
import { answerInteraction } from "../src/discordBot.ts";

process.env.ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
afterAll(() => prisma.$disconnect());
let n = Date.now();
const snowflake = () => `1${++n}`;

describe("Discord bot", () => {
  const guild = snowflake(), user = snowflake();
  let shop: Awaited<ReturnType<typeof makeShop>>;
  type Reply = { type: number; data: { content: string; flags: number; components: { components: { custom_id: string }[] }[]; choices: unknown[] } };
  const send = (type: number, data: object, extra: object = {}) =>
    answerInteraction(prisma, { id: snowflake(), type, guild_id: guild, member: { user: { id: user }, permissions: "0" }, data, ...extra }) as Promise<Reply>;
  const command = (name: string, options: Record<string, string> = {}, extra: object = {}) =>
    send(2, { name, options: Object.entries(options).map(([k, value]) => ({ name: k, value })) }, extra);
  beforeAll(async () => { shop = await makeShop({ plan: "PRO" }); });

  it("answers Discord's check", async () => {
    expect(await answerInteraction(prisma, { id: "1", type: 1 })).toEqual({ type: 1 });
  });

  it("connects a server only for its managers and only with a fresh code", async () => {
    const manager = { member: { user: { id: user }, permissions: String(0x20) } };
    const code = shortCode("discord-shop", shop.id);
    expect((await command("auctions")).data.content).toContain("not connected");
    expect((await command("connect", { code })).data.content).toContain("Only people who manage");
    for (const wrong of [shortCode("discord-shop", shop.id, Date.now() - 16 * 60_000), shortCode("discord-bidder", shop.id), `${code}x`, ""]) {
      expect((await command("connect", { code: wrong }, manager)).data.content).toContain("wrong or older");
    }
    expect((await command("connect", { code }, manager)).data.content).toContain("is connected");
  });

  it("links a customer, asks for the terms once, bids once, and answers only that person", async () => {
    const lot = await makeLiveAuction(shop.id, { title: "@everyone [Mew](x) *PSA*" });
    const bidder = await prisma.bidder.create({ data: { shopId: shop.id, customerId: "gid://shopify/Customer/1", handle: "m***w" } });
    expect((await command("bid", { lot: lot.id, amount: "25" })).data.content).toContain("First connect your account");
    const elsewhere = await makeBidder((await makeShop()).id);
    expect((await command("link", { code: shortCode("discord-bidder", elsewhere.id) })).data.content).toContain("wrong or older");
    expect((await command("link", { code: shortCode("discord-bidder", bidder.id) })).data.content).toContain("is connected");

    expect((await command("bid", { lot: lot.id, amount: "abc" })).data.content).toContain("Write an amount");
    const terms = await command("bid", { lot: lot.id, amount: "$25" });
    expect(terms.data.content).toContain("binding offer");
    const { custom_id } = terms.data.components[0].components[0];
    const once = { id: snowflake() };
    for (let i = 0; i < 2; i++) {
      const reply = await send(3, { custom_id }, once);
      expect(reply.data).toMatchObject({ content: expect.stringContaining("You're the highest bidder"), flags: 64, allowed_mentions: { parse: [] } });
    }
    expect(await prisma.bid.count({ where: { auctionId: lot.id } })).toBe(1);
    expect((await command("bid", { lot: lot.id, amount: "20" })).data.content).toContain("already 25.00 USD");

    const list = (await command("auctions")).data.content;
    expect(list).toContain("\\[Mew\\]\\(x\\)");
    expect(list).toContain(`<https://${shop.domain}/products/`);
    expect((await send(4, { name: "bid", options: [{ name: "lot", value: "mew", focused: true }] })).data.choices).toEqual([{ name: lot.title, value: lot.id }]);
  });

  it("keeps sealed bids secret", async () => {
    const lot = await makeLiveAuction(shop.id, { title: "Sealed", format: "SEALED" });
    const reply = await command("bid", { lot: lot.id, amount: "40" });
    expect(reply.data.content).toBe("The shop has your sealed bid of 40.00 USD for Sealed.");
  });

  it("stops when the plan no longer has Discord, and forgets a removed customer", async () => {
    await prisma.shop.update({ where: { id: shop.id }, data: { plan: "FREE" } });
    expect((await command("auctions")).data.content).toContain("not connected");
    expect(await prisma.discordLink.count({ where: { shopId: shop.id } })).toBe(1);
    await redactCustomer(prisma, shop.id, "gid://shopify/Customer/1");
    expect(await prisma.discordLink.count({ where: { shopId: shop.id } })).toBe(0);
  });
});
