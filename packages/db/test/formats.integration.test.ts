import { afterAll, describe, expect, it } from "vitest";
import { acceptOffer, createAuction, placeBid, prisma, publicLots, retractBid } from "../src/index.ts";
import { auctionInput, key, makeBidder, makeLiveAuction, makeShop } from "./fixtures.ts";

afterAll(() => prisma.$disconnect());

async function setup(data: object, count = 2) {
  const shop = await makeShop({ plan: "PRO" });
  const lot = await makeLiveAuction(shop.id, data);
  const bidders = await Promise.all(Array.from({ length: count }, () => makeBidder(shop.id)));
  const bid = (i: number, maxAmount: number, idempotencyKey = key()) =>
    placeBid(prisma, { shopId: shop.id, auctionId: lot.id, bidderId: bidders[i].id, maxAmount, idempotencyKey });
  const row = () => prisma.auction.findUniqueOrThrow({ where: { id: lot.id } });
  const shown = async () => (await publicLots(prisma, shop, [await row()], new Date()))[0];
  const jobs = async () => (await prisma.outboxJob.findMany({ where: { shopId: shop.id } })).map((j) => j.type);
  return { shop, lot, bidders, bid, row, shown, jobs };
}

describe("falling price", () => {
  const data = {
    format: "FALLING", startPrice: 10_000, reservePrice: 5_000, dropAmount: 1_000, dropEverySec: 3_600,
    startsAt: new Date(Date.now() - 2.5 * 3_600_000),
  };
  it("sells once when 30 shoppers take it at the same moment", async () => {
    const { bid, row, shown, jobs } = await setup(data, 30);
    expect(await shown()).toMatchObject({ currentPrice: 8_000, minNextBid: 8_000, reserveSet: false, nextDropAt: expect.any(String) });
    const k = key();
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => bid(i, 8_000, i === 0 ? k : key())));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.error.code === "AUCTION_ENDED")).toHaveLength(29);
    expect(await row()).toMatchObject({ status: "ENDED", outcome: "BOUGHT_NOW", hammerPrice: 8_000, currentPrice: 8_000, bidCount: 1 });
    expect(await jobs()).toEqual(expect.arrayContaining(["SETTLE_WIN", "EMAIL_YOU_WON", "SET_LOT_METAFIELD"]));
    const winner = results.findIndex((r) => r.ok);
    if (winner === 0) expect(await bid(0, 8_000, k)).toMatchObject({ ok: true, replayed: true, you: { leading: true } });
  });
});

describe("sealed bids", () => {
  it("tells neither the public nor the bidder who is ahead", async () => {
    const { bid, shown, bidders, jobs, row } = await setup({ format: "SEALED" });
    const k = key();
    expect(await bid(0, 5_000, k)).toMatchObject({ ok: true, you: { leading: false, maxAmount: 5_000 } });
    expect(await bid(0, 5_000, k)).toMatchObject({ ok: true, replayed: true, you: { leading: false } });
    expect(await bid(1, 9_000)).toMatchObject({ ok: true, you: { leading: false } });
    expect(await bid(0, 4_000)).toMatchObject({ ok: false, error: { code: "BID_NOT_HIGHER", yourMax: 5_000 } });
    const state = await shown();
    expect(state).toMatchObject({ currentPrice: 1_000, minNextBid: 1_000, leaderHandle: null, bidCount: 2 });
    expect(JSON.stringify(state)).not.toMatch(/9000|5000/);
    expect((await row()).leaderBidderId).toBe(bidders[1].id);
    expect(await jobs()).not.toContain("EMAIL_OUTBID");
  });
  it("finds the next highest when the top bid is taken back", async () => {
    const { shop, bid, bidders, row } = await setup({ format: "SEALED" });
    await bid(0, 3_000);
    await bid(0, 5_000);
    await bid(1, 9_000);
    const top = await prisma.bid.findFirstOrThrow({ where: { bidderId: bidders[1].id } });
    await retractBid(prisma, shop.id, top.id, "Typo");
    expect(await row()).toMatchObject({ leaderBidderId: bidders[0].id, leaderMaxBid: 5_000, currentPrice: 1_000, bidCount: 2 });
  });
});

describe("offers", () => {
  it("lets the merchant decline one offer and accept another", async () => {
    const { shop, bid, bidders, row, jobs } = await setup({ format: "OFFER" });
    await bid(0, 5_000);
    await bid(1, 4_000);
    const offer = (i: number) => prisma.bid.findFirstOrThrow({ where: { bidderId: bidders[i].id }, orderBy: { createdAt: "desc" } });
    await retractBid(prisma, shop.id, (await offer(0)).id, "Too low");
    await expect(acceptOffer(prisma, shop.id, (await offer(0)).id)).rejects.toThrow("declined");
    await expect(acceptOffer(prisma, (await makeShop()).id, (await offer(1)).id)).rejects.toThrow("not found");
    expect(await bid(0, 4_500)).toMatchObject({ ok: true }); // a declined shopper may try again, also lower
    await acceptOffer(prisma, shop.id, (await offer(1)).id);
    expect(await row()).toMatchObject({ status: "ENDED", outcome: "SOLD", winnerBidderId: bidders[1].id, hammerPrice: 4_000 });
    await expect(acceptOffer(prisma, shop.id, (await offer(0)).id)).rejects.toThrow("no longer");
    expect(await jobs()).toEqual(expect.arrayContaining(["EMAIL_MERCHANT_OFFER", "EMAIL_OFFER_DECLINED", "SETTLE_WIN"]));
  });
  it("accepts an offer at the merchant's automatic amount", async () => {
    const { bid, row, bidders } = await setup({ format: "OFFER", reservePrice: 6_000 });
    expect(await bid(0, 6_500)).toMatchObject({ ok: true, you: { leading: true } });
    expect(await row()).toMatchObject({ outcome: "SOLD", winnerBidderId: bidders[0].id, hammerPrice: 6_500 });
  });
});

it("checks each format's own fields and the plan", async () => {
  const free = await makeShop();
  const make = (data: object, schedule = false) => createAuction(prisma, free.id, auctionInput(data), { schedule });
  await expect(make({ format: "FALLING", reservePrice: 1_000, dropAmount: 5, dropEverySec: 60 })).rejects.toThrow("lowest price");
  await expect(make({ format: "FALLING", reservePrice: 500, dropEverySec: 60 })).rejects.toThrow("how much");
  await expect(make({ format: "FALLING", reservePrice: 500, dropAmount: 5, dropEverySec: 1 })).rejects.toThrow("10 seconds");
  await expect(make({ format: "SEALED", buyNowPrice: 5_000 })).rejects.toThrow("Buy it now");
  await expect(make({ dropAmount: 5 })).rejects.toThrow("falling-price");
  await expect(make({ format: "SEALED" }, true)).rejects.toMatchObject({ code: "PLAN_FEATURE" });
});
