import { afterAll, describe, expect, it } from "vitest";
import {
  answerOffer, cancelSettlement, clearStrike, encrypt, expireOffers, extendDeadline, invoiceDueSettlements, linkToken,
  markPaid, payNow, prisma, queueLapses, queueReminders, settleWin,
} from "@card-auctions/db";
import { makeBidder, makeLiveAuction, makeShop } from "../../../packages/db/test/fixtures.ts";
import { queueDailySummaries } from "../src/scheduler.ts";
import { ShopifyUserError } from "../src/shopify/api.ts";
import { finishAuction } from "../../../packages/db/src/closing.ts";
import { makeWorld } from "./fakes.ts";

afterAll(() => prisma.$disconnect());
const HOUR = 3_600_000;
const customer = (b: { customerId: string }) => b.customerId.split("/").pop()!;

async function setup(shopData: Parameters<typeof makeShop>[0] = { plan: "STARTER" }) {
  const shop = await makeShop(shopData);
  const world = makeWorld(shop.id);
  const bidders = [await makeBidder(shop.id), await makeBidder(shop.id), await makeBidder(shop.id)];
  /** A lot that closed with these secret maxes, highest first. */
  async function sold(maxes: number[], data: object = {}) {
    const lot = await makeLiveAuction(shop.id, {
      bidCount: maxes.length, leaderBidderId: bidders[0].id, leaderMaxBid: maxes[0], ...data,
    });
    await prisma.bid.createMany({ data: maxes.map((maxAmount, i) => ({
      auctionId: lot.id, bidderId: bidders[i].id, maxAmount, visiblePrice: 1_000, kind: "MANUAL" as const,
    })) });
    const hammer = maxes[1] ?? 1_000;
    return prisma.$transaction((tx) => finishAuction(tx, lot,
      { outcome: "SOLD", winnerBidderId: bidders[0].id, hammerPrice: hammer }, new Date()));
  }
  const settlements = () => prisma.settlement.findMany({
    where: { shopId: shop.id }, include: { items: true }, orderBy: { createdAt: "asc" },
  });
  const endWindow = async () => {
    await prisma.settlement.updateMany({
      where: { shopId: shop.id, status: "COLLECTING" }, data: { collectUntil: new Date(0) },
    });
    while ((await invoiceDueSettlements(prisma)) > 0);
    await world.run();
  };
  const passDeadline = async () => {
    await prisma.settlement.updateMany({
      where: { shopId: shop.id, status: "INVOICED" }, data: { dueAt: new Date(Date.now() - 1_000) },
    });
    await queueLapses(prisma);
    await world.run();
  };
  const auction = (id: string) => prisma.auction.findUniqueOrThrow({ where: { id } });
  const bidder = (i: number) => prisma.bidder.findUniqueOrThrow({ where: { id: bidders[i].id } });
  const offer = (auctionId: string) => prisma.secondChanceOffer.findFirst({ where: { auctionId, status: "OFFERED" } });
  return { shop, world, bidders, sold, settlements, endWindow, passDeadline, auction, bidder, offer };
}

describe("invoicing", () => {
  it("combines wins into one draft order with one shipping charge", async () => {
    const { shop, world, bidders, sold, settlements, endWindow } = await setup();
    const lots = await Promise.all([sold([9_000, 5_000]), sold([9_000, 3_000]), sold([9_000, 2_000], { buyersPremiumBps: 1_000 })]);
    await Promise.all([...lots, ...lots].map((l) => settleWin(prisma, l.id)));
    await world.run();
    expect(await settlements()).toMatchObject([{ status: "COLLECTING", items: [{}, {}, {}] }]);
    expect(world.drafts.size).toBe(0);
    await endWindow();

    const [s] = await settlements();
    expect(s).toMatchObject({ status: "INVOICED", subtotal: 10_000, buyersPremium: 200, shipping: 700, total: 10_900 });
    expect(s.dueAt!.getTime() - s.invoicedAt!.getTime()).toBe(48 * HOUR);
    const [{ request, status }] = [...world.drafts.values()];
    expect(status).toBe("INVOICE_SENT");
    expect(request.customerId).toBe(bidders[0].customerId);
    expect(request.lots.map((l) => l.price).sort()).toEqual([2_000, 3_000, 5_000]);
    expect(request.premiums).toEqual([{ title: "Buyer's premium (10%)", amount: 200, taxable: true }]);
    expect(world.subjects(customer(bidders[0])).filter((x) => x.startsWith("You won"))).toHaveLength(3);
    expect(shop.plan).toBe("STARTER");
  });

  it("invoices each win at once on the Free plan, with branding", async () => {
    const { world, sold, settlements } = await setup({});
    await sold([9_000, 5_000]);
    await sold([9_000, 3_000]);
    await world.run();
    expect((await settlements()).map((s) => s.status)).toEqual(["INVOICED", "INVOICED"]);
    expect(world.emails[0].text).toContain("Auctions powered by Card Auctions");
  });

  it("does not create a second draft order after a crash", async () => {
    const { world, sold, settlements } = await setup({});
    world.problems.afterCreate = true;
    await sold([9_000, 5_000]);
    await expect(world.run()).rejects.toThrow("Connection lost");
    await world.run();
    expect(world.drafts.size).toBe(1);
    expect((await settlements())[0].status).toBe("INVOICED");
  });

  it("lets the bidder stop waiting with Pay now", async () => {
    const { world, bidders, sold, settlements } = await setup();
    await sold([9_000, 5_000]);
    await world.run();
    expect(await payNow(prisma, bidders[0].id)).toMatchObject({ started: 1 });
    await world.run();
    expect((await settlements())[0].status).toBe("INVOICED");
    expect((await payNow(prisma, bidders[0].id)).invoiceUrl).toMatch(/^https:/);
  });

  it("reminds once per step, and skips steps already past", async () => {
    const { shop, world, sold, settlements } = await setup({
      settings: { paymentDeadlineHours: 12, reminderHoursBeforeDue: [24, 4] },
    });
    await sold([9_000, 5_000]);
    await world.run();
    const [s] = await settlements();
    expect(s.remindersSent).toBe(1);
    await queueReminders(prisma);
    await prisma.settlement.update({ where: { id: s.id }, data: { dueAt: new Date(Date.now() + 3 * HOUR) } });
    await Promise.all([queueReminders(prisma), queueReminders(prisma)]);
    await world.run();
    expect(world.subjects().filter((x) => x.startsWith("Payment due"))).toHaveLength(1);
    const later = await extendDeadline(prisma, shop.id, s.id, new Date(Date.now() + 30 * HOUR));
    expect(later.remindersSent).toBe(0);
  });
});

describe("payment", () => {
  it("marks paid once, charges the fee once, and frees the product", async () => {
    const { shop, world, sold, settlements, endWindow } = await setup();
    await prisma.shop.update({ where: { id: shop.id }, data: { usageLineItemId: "gid://line", currency: "EUR" } });
    const lot = await sold([20_000, 12_350]);
    await world.run();
    expect(world.states.get(lot.productId)).toMatchObject({ status: "ENDED", winnerCustomerId: expect.any(String) });
    await endWindow();
    const [s] = await settlements();
    const pay = () => markPaid(prisma, { settlementId: s.id, shopId: shop.id, orderId: "gid://shopify/Order/77" });
    expect((await Promise.all([pay(), pay(), pay()])).sort()).toEqual(["ALREADY_PAID", "ALREADY_PAID", "PAID"]);
    await world.run();
    // 1% of EUR 123.50 = EUR 1.24, at 1.1 = USD 1.36
    expect(world.usage).toMatchObject([{ usdMinor: 136, key: s.id }]);
    expect(world.usage[0].description).toContain("1 EUR = 1.100000 USD");
    expect(world.states.get(lot.productId)).toBeNull();
    expect(world.subjects()).toContain("Payment received");
    expect(await markPaid(prisma, { settlementId: s.id, shopId: "another-shop" })).toBe("NOT_FOUND");
  });

  it("finishes quietly when the usage cap is reached", async () => {
    const { shop, world, sold, settlements, endWindow } = await setup();
    await prisma.shop.update({ where: { id: shop.id }, data: { usageLineItemId: "gid://line" } });
    world.problems.usage = new ShopifyUserError("Total price exceeds balance remaining");
    await sold([20_000, 12_350]);
    await world.run();
    await endWindow();
    const [s] = await settlements();
    await markPaid(prisma, { settlementId: s.id, shopId: shop.id, orderId: "gid://shopify/Order/78" });
    await world.run();
    expect((await settlements())[0].usageNote).toContain("cap reached");
  });

  it("removes the invoice when the merchant takes cash", async () => {
    const { shop, world, sold, settlements } = await setup({});
    await sold([9_000, 5_000]);
    await world.run();
    await markPaid(prisma, { settlementId: (await settlements())[0].id, shopId: shop.id });
    await world.run();
    expect(world.drafts.size).toBe(0);
    expect((await settlements())[0].status).toBe("PAID");
  });
});

describe("unpaid winners", () => {
  it("gives a strike and offers the lot to the runner-up, who can buy it", async () => {
    const { shop, world, bidders, sold, settlements, endWindow, passDeadline, auction, bidder, offer } = await setup();
    const lot = await sold([20_000, 12_000, 8_000]);
    await world.run();
    await endWindow();
    await passDeadline();
    expect(world.drafts.size).toBe(0);
    expect((await settlements())[0]).toMatchObject({ status: "LAPSED", items: [{ active: false }] });
    expect(await bidder(0)).toMatchObject({ strikeCount: 1, status: "ACTIVE" });
    const first = (await offer(lot.id))!;
    expect(first).toMatchObject({ bidderId: bidders[1].id, price: 12_000 });
    expect(world.states.get(lot.productId)).toMatchObject({ status: "ENDED", winnerCustomerId: null });
    expect(world.subjects("merchant")[0]).toMatch(/^Unpaid auction invoice/);

    const token = linkToken("offer", first.id);
    expect(world.emails.find((e) => e.subject.includes("can be yours"))!.text).toContain(token);
    expect(await answerOffer(prisma, token, bidders[2].id, true)).toEqual({ ok: false, reason: "NOT_FOUND" });
    const answers = await Promise.all([1, 2].map(() => answerOffer(prisma, token, bidders[1].id, true)));
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    await world.run();
    const second = (await settlements())[1];
    expect(second).toMatchObject({ status: "INVOICED", bidderId: bidders[1].id, subtotal: 12_000 });
    expect(world.states.get(lot.productId)).toMatchObject({ winnerCustomerId: bidders[1].customerId });
    await markPaid(prisma, { settlementId: second.id, shopId: shop.id, orderId: "gid://shopify/Order/79" });
    expect(await auction(lot.id)).toMatchObject({ outcome: "SOLD", hammerPrice: 12_000, winnerBidderId: bidders[1].id });
  });

  it("moves on when an offer is declined or expires, then releases the lot", async () => {
    const { world, bidders, sold, endWindow, passDeadline, auction, offer } = await setup();
    const lot = await sold([20_000, 12_000, 8_000]);
    await world.run();
    await endWindow();
    await passDeadline();
    const first = (await offer(lot.id))!;
    await answerOffer(prisma, linkToken("offer", first.id), bidders[1].id, false);
    const second = (await offer(lot.id))!;
    expect(second).toMatchObject({ bidderId: bidders[2].id, price: 8_000 });
    await prisma.secondChanceOffer.update({ where: { id: second.id }, data: { expiresAt: new Date(0) } });
    expect(await answerOffer(prisma, linkToken("offer", second.id), bidders[2].id, true)).toMatchObject({ reason: "EXPIRED" });
    await Promise.all([expireOffers(prisma), expireOffers(prisma)]);
    await world.run();
    expect(await auction(lot.id)).toMatchObject({ outcome: "UNSOLD", winnerBidderId: null });
    expect(world.states.get(lot.productId)).toBeNull();
    expect(world.subjects("merchant")).toContain("Relist 1999 Charizard?");
  });

  it("skips bidders under the reserve or blocked, and follows the shop's offer limit", async () => {
    const { bidders, world, sold, endWindow, passDeadline, offer, auction } = await setup({
      plan: "STARTER", settings: { maxSecondChanceOffers: 1 },
    });
    await prisma.bidder.update({ where: { id: bidders[1].id }, data: { status: "BLOCKED" } });
    const a = await sold([20_000, 12_000, 8_000], { reservePrice: 7_000 });
    const b = await sold([20_000, 12_000, 8_000], { reservePrice: 9_000 });
    await world.run();
    await endWindow();
    await passDeadline();
    expect(await offer(a.id)).toMatchObject({ bidderId: bidders[2].id });
    expect(await offer(b.id)).toBeNull();
    expect(await auction(b.id)).toMatchObject({ outcome: "UNSOLD" });
    await answerOffer(prisma, linkToken("offer", (await offer(a.id))!.id), bidders[2].id, false);
    expect(await auction(a.id)).toMatchObject({ outcome: "UNSOLD" });
  });

  it("blocks at the threshold, and a cleared strike no longer counts", async () => {
    const { shop, world, sold, endWindow, passDeadline, bidder, bidders } = await setup();
    for (const n of [1, 2]) {
      await sold([20_000]);
      await world.run();
      await endWindow();
      await passDeadline();
      expect(await bidder(0)).toMatchObject({ strikeCount: n, status: n === 2 ? "BLOCKED" : "ACTIVE" });
    }
    const strike = await prisma.strike.findFirstOrThrow({ where: { bidderId: bidders[0].id } });
    expect(await clearStrike(prisma, shop.id, strike.id)).toMatchObject({ strikeCount: 1, status: "BLOCKED" });
  });

  it("only alerts the merchant on the Free plan", async () => {
    const { world, sold, passDeadline, bidder, offer, auction } = await setup({});
    const lot = await sold([20_000, 12_000]);
    await world.run();
    await passDeadline();
    expect(await bidder(0)).toMatchObject({ strikeCount: 0 });
    expect(await offer(lot.id)).toBeNull();
    expect(await auction(lot.id)).toMatchObject({ outcome: "UNSOLD" });
    expect(world.subjects("merchant")).toHaveLength(1);
  });

  it("never punishes a payment made just before the deadline", async () => {
    const { world, sold, settlements, passDeadline, bidder } = await setup({ plan: "STARTER", settings: { combineWindowHours: 0 } });
    await sold([20_000, 12_000]);
    await world.run();
    Object.assign([...world.drafts.values()][0], { status: "COMPLETED", orderId: "gid://shopify/Order/80" });
    await passDeadline();
    expect((await settlements())[0]).toMatchObject({ status: "PAID", orderId: "gid://shopify/Order/80" });
    expect(await bidder(0)).toMatchObject({ strikeCount: 0 });
  });

  it("handles a payment that arrives after the lapse", async () => {
    const { shop, world, bidders, sold, settlements, endWindow, passDeadline, bidder, offer, auction } = await setup();
    const free = await sold([20_000, 12_000]);
    await world.run();
    await endWindow();
    await passDeadline();
    const [s] = await settlements();
    const pay = (id: string) => markPaid(prisma, { settlementId: id, shopId: shop.id, orderId: "gid://shopify/Order/81" });
    expect(await pay(s.id)).toBe("PAID"); // nobody took the offer yet
    expect(await offer(free.id)).toBeNull();
    expect(await bidder(0)).toMatchObject({ strikeCount: 0 });
    expect(await auction(free.id)).toMatchObject({ winnerBidderId: bidders[0].id, hammerPrice: 12_000 });

    const taken = await sold([20_000, 12_000]);
    await world.run();
    await endWindow();
    await passDeadline();
    await answerOffer(prisma, linkToken("offer", (await offer(taken.id))!.id), bidders[1].id, true);
    const lapsed = (await settlements()).find((x) => x.status === "LAPSED")!;
    expect(await pay(lapsed.id)).toBe("CONFLICT");
    await world.run();
    expect(world.subjects("merchant")).toContain("A late payment needs your decision");
    expect(await auction(taken.id)).toMatchObject({ winnerBidderId: bidders[1].id });
  });

  it("cancels an invoice and frees the lots", async () => {
    const { shop, world, sold, settlements, auction } = await setup({});
    const lot = await sold([20_000]);
    await world.run();
    await cancelSettlement(prisma, shop.id, (await settlements())[0].id);
    await world.run();
    expect(world.drafts.size).toBe(0);
    expect(await auction(lot.id)).toMatchObject({ outcome: "UNSOLD" });
  });
});

describe("other messages", () => {
  it("posts sales to the shop's own Discord channel", async () => {
    process.env.ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
    const url = "https://discord.com/api/webhooks/1/abc";
    const { world, sold } = await setup({ plan: "PRO", settings: { discordWebhookUrl: encrypt(url) } });
    await sold([9_000, 5_000]);
    await world.run();
    expect(world.posts).toMatchObject([{ url, embed: { title: "Sold: 1999 Charizard", description: "Sold at $50.00." } }]);
  });

  it("sends one summary a day at the shop's own hour", async () => {
    const { shop, world, sold } = await setup();
    await prisma.shop.update({ where: { id: shop.id }, data: { timezone: "Asia/Dhaka" } });
    await sold([9_000, 5_000]);
    await world.run();
    const summaries = () => world.subjects("merchant").filter((x) => x.includes("sold"));
    const at = (hourUtc: number) => new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 + (24 + hourUtc) * HOUR);
    await queueDailySummaries(prisma, at(8));
    await world.run();
    expect(summaries()).toHaveLength(0);
    await queueDailySummaries(prisma, at(2)); // 08:00 in Dhaka
    await queueDailySummaries(prisma, at(2));
    await world.run();
    expect(summaries().length).toBeLessThanOrEqual(1);
    expect(await prisma.outboxJob.count({ where: { shopId: shop.id, type: "EMAIL_MERCHANT_SUMMARY" } })).toBe(1);
  });
});
