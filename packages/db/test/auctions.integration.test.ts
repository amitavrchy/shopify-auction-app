import { afterAll, describe, expect, it } from "vitest";
import {
  cancelAuction, createAuction, ensureShop, extendAuction, getPlatformConfig, inTransaction, placeBid,
  prisma, publicLots, relistAuction, retractBid, saveShopSettings,
} from "../src/index.ts";
import { auctionInput, key, makeBidder, makeLiveAuction, makeShop } from "./fixtures.ts";

afterAll(() => prisma.$disconnect());

const schedule = (shopId: string, data = {}) =>
  inTransaction(prisma, (tx) => createAuction(tx, shopId, auctionInput(data), { schedule: true }));

describe("creating auctions", () => {
  it("stops the Free plan at its 11th auction, even when they are created together", async () => {
    const shop = await makeShop();
    const results = await Promise.allSettled(Array.from({ length: 14 }, () => schedule(shop.id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    await expect(schedule(shop.id)).rejects.toMatchObject({ code: "PLAN_LIMIT" });
    await expect(schedule(shop.id, { isTest: true })).resolves.toMatchObject({ status: "SCHEDULED" });
    const pro = await makeShop({ plan: "PRO" });
    await Promise.all(Array.from({ length: 12 }, () => schedule(pro.id)));
  }, 30_000);
  it("allows one open auction per product", async () => {
    const shop = await makeShop();
    const first = await schedule(shop.id);
    await expect(schedule(shop.id, { productId: first.productId })).rejects.toMatchObject({
      code: "PRODUCT_IN_USE",
    });
    await cancelAuction(prisma, shop.id, first.id);
    await expect(schedule(shop.id, { productId: first.productId })).resolves.toBeTruthy();
  });
  it.each([
    [{ endsAt: new Date(0) }], [{ reservePrice: 999 }], [{ buyNowPrice: 1_000 }], [{ startPrice: -1 }],
  ])("refuses bad input %#", async (data) => {
    await expect(schedule((await makeShop()).id, data)).rejects.toMatchObject({ code: "INVALID" });
  });
});

describe("managing a live auction", () => {
  async function live() {
    const shop = await makeShop();
    const auction = await makeLiveAuction(shop.id);
    const [a, b] = [await makeBidder(shop.id), await makeBidder(shop.id)];
    const bid = (bidderId: string, maxAmount: number) =>
      placeBid(prisma, { shopId: shop.id, auctionId: auction.id, bidderId, maxAmount, idempotencyKey: key() });
    const bidOf = (bidderId: string, maxAmount: number) =>
      prisma.bid.findFirstOrThrow({ where: { auctionId: auction.id, bidderId, maxAmount, kind: "MANUAL" } });
    return { shop, auction, a, b, bid, bidOf };
  }
  it("recalculates the price when a bid is retracted", async () => {
    const { shop, auction, a, b, bid, bidOf } = await live();
    await bid(a.id, 3_000);
    await bid(b.id, 9_000);
    const after = await retractBid(prisma, shop.id, (await bidOf(b.id, 9_000)).id, "Typed too many zeros");
    expect(after).toMatchObject({ currentPrice: 1_000, leaderBidderId: a.id, leaderMaxBid: 3_000, bidCount: 1 });
    const empty = await retractBid(prisma, shop.id, (await bidOf(a.id, 3_000)).id, "Asked to");
    expect(empty).toMatchObject({ currentPrice: 1_000, leaderBidderId: null, leaderMaxBid: null, bidCount: 0 });
    expect(await bid(b.id, 1_000)).toMatchObject({ ok: true, auction: { bidCount: 1 } });
    expect(await prisma.bid.count({ where: { auctionId: auction.id } })).toBe(3);
  });
  it("extends, but cannot shorten or touch another shop's auction", async () => {
    const { shop, auction } = await live();
    const later = new Date(auction.endsAt.getTime() + 60_000);
    expect((await extendAuction(prisma, shop.id, auction.id, later)).endsAt).toEqual(later);
    await expect(extendAuction(prisma, shop.id, auction.id, auction.endsAt)).rejects.toMatchObject({ code: "INVALID" });
    const other = await makeShop();
    await expect(cancelAuction(prisma, other.id, auction.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("tells every bidder about a cancellation, and can be relisted as a draft", async () => {
    const { shop, auction, a, b, bid } = await live();
    await bid(a.id, 3_000);
    await bid(b.id, 9_000);
    await cancelAuction(prisma, shop.id, auction.id);
    expect(await prisma.outboxJob.count({ where: { shopId: shop.id, type: "EMAIL_CANCELLED" } })).toBe(2);
    const copy = await inTransaction(prisma, (tx) => relistAuction(tx, shop.id, auction.id));
    expect(copy).toMatchObject({ status: "DRAFT", bidCount: 0, startPrice: 1_000, leaderBidderId: null });
  });
  it("never puts secrets in the public state", async () => {
    const { shop, auction, a, bid } = await live();
    await prisma.auction.update({ where: { id: auction.id }, data: { reservePrice: 777_123 } });
    await bid(a.id, 654_321);
    const row = await prisma.auction.findUniqueOrThrow({ where: { id: auction.id } });
    const [state] = await publicLots(prisma, shop, [row], new Date());
    expect(state).toMatchObject({ reserveSet: true, reserveMet: false, leaderHandle: a.handle, minNextBid: 1_050 });
    const text = JSON.stringify(state);
    for (const secret of ["654321", "777123", a.id, a.customerId]) expect(text).not.toContain(secret);
  });
});

describe("settings", () => {
  it("saves valid settings and leaves the old ones when something is wrong", async () => {
    const shop = await makeShop();
    expect((await saveShopSettings(prisma, shop.id, { paymentDeadlineHours: 72 })).errors).toEqual({});
    expect((await saveShopSettings(prisma, shop.id, { paymentDeadlineHours: 0 })).errors).not.toEqual({});
    const row = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(row.settings).toMatchObject({ paymentDeadlineHours: 72 });
  });
  it("keeps a shop's data across a reinstall", async () => {
    const shop = await makeShop();
    await prisma.shop.update({ where: { id: shop.id }, data: { uninstalledAt: new Date() } });
    expect(await ensureShop(prisma, shop.domain)).toMatchObject({ id: shop.id, uninstalledAt: null });
    expect((await getPlatformConfig(prisma)).plans.STARTER.usageCapMinor).toBeGreaterThan(0);
  });
});
