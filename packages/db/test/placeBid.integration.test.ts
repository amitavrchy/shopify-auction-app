import { afterAll, describe, expect, it } from "vitest";
import { buyNow, placeBid, prisma } from "../src/index.ts";
import { key, makeBidder, makeLiveAuction, makeShop } from "./fixtures.ts";

afterAll(() => prisma.$disconnect());

async function setup(shopData = {}, auctionData = {}) {
  const shop = await makeShop(shopData);
  const auction = await makeLiveAuction(shop.id, auctionData);
  const [a, b] = [await makeBidder(shop.id), await makeBidder(shop.id)];
  const bid = (bidderId: string, maxAmount: number, idempotencyKey = key()) =>
    placeBid(prisma, { shopId: shop.id, auctionId: auction.id, bidderId, maxAmount, idempotencyKey });
  const buy = (bidderId: string, idempotencyKey = key()) =>
    buyNow(prisma, { shopId: shop.id, auctionId: auction.id, bidderId, idempotencyKey });
  const reload = () => prisma.auction.findUniqueOrThrow({ where: { id: auction.id } });
  const jobs = (type: string) =>
    prisma.outboxJob.findMany({ where: { shopId: shop.id, type }, orderBy: { createdAt: "asc" } });
  return { shop, auction, a, b, bid, buy, reload, jobs };
}

describe("placeBid", () => {
  it("loses and duplicates nothing when 200 bids arrive at once", async () => {
    const { shop, auction, bid, reload } = await setup();
    const bidders = await Promise.all(Array.from({ length: 20 }, () => makeBidder(shop.id)));
    const results = await Promise.all(
      Array.from({ length: 200 }, (_, i) => bid(bidders[i % 20].id, 1_000 + ((i * 7_919) % 200) * 100)),
    );
    const won = results.filter((r) => r.ok);
    const codes = new Set(results.flatMap((r) => (r.ok ? [] : [r.error.code])));
    expect([...codes].filter((c) => c !== "BID_TOO_LOW" && c !== "BID_NOT_HIGHER")).toEqual([]);

    const rows = await prisma.bid.findMany({ where: { auctionId: auction.id } });
    const manual = rows.filter((r) => r.kind === "MANUAL");
    const final = await reload();
    expect(manual).toHaveLength(won.length);
    expect(final.bidCount).toBe(rows.length);
    expect(final.version).toBe(won.length);
    const top = Math.max(...manual.map((r) => r.maxAmount));
    expect(final.leaderMaxBid).toBe(top);
    expect(manual.find((r) => r.maxAmount === top)!.bidderId).toBe(final.leaderBidderId);
    expect(final.currentPrice).toBeLessThanOrEqual(top);
  }, 60_000);

  it("records one bid when the same key is sent many times at once", async () => {
    const { auction, a, bid } = await setup();
    const same = key();
    const results = await Promise.all(Array.from({ length: 10 }, () => bid(a.id, 5_000, same)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(await prisma.bid.count({ where: { auctionId: auction.id } })).toBe(1);
  });

  it("does not let one bidder replay another bidder's key", async () => {
    const { a, b, bid } = await setup();
    const same = key();
    await bid(a.id, 5_000, same);
    expect(await bid(b.id, 9_000, same)).toMatchObject({ ok: true, replayed: false });
  });

  it("goes by the database clock: a bid after the end is refused", async () => {
    const { a, bid } = await setup({}, { endsAt: new Date(Date.now() - 5) });
    expect(await bid(a.id, 5_000)).toMatchObject({ ok: false, error: { code: "AUCTION_ENDED" } });
  });

  it("extends a lot that gets a late bid", async () => {
    const { auction, a, bid } = await setup({}, { endsAt: new Date(Date.now() + 10_000) });
    const result = await bid(a.id, 5_000);
    expect(result.auction!.endsAt.getTime()).toBeGreaterThan(auction.endsAt.getTime() + 100_000);
    expect(result.auction!.extensionCount).toBe(1);
  });

  it("emails a bidder who loses the lead, at most once per cooldown", async () => {
    const { a, b, bid, jobs } = await setup();
    await bid(a.id, 5_000);
    await bid(b.id, 2_000); // loses at once: told in the response only
    expect(await jobs("EMAIL_OUTBID")).toHaveLength(0);
    await bid(b.id, 9_000);
    await bid(a.id, 12_000);
    await bid(b.id, 15_000);
    const emails = (await jobs("EMAIL_OUTBID")).map((j) => (j.payload as { bidderId: string }).bidderId);
    expect(emails.sort()).toEqual([a.id, b.id].sort());
  });

  it("checks who may bid", async () => {
    const { shop, auction, bid } = await setup({ settings: { highValueThresholdMinor: 1_000 } });
    const code = async (data: object) => {
      const result = await bid((await makeBidder(shop.id, data)).id, 5_000);
      return result.ok ? "OK" : result.error.code;
    };
    expect(await code({ status: "BLOCKED" })).toBe("BLOCKED");
    expect(await code({ termsAcceptedAt: null })).toBe("TERMS_REQUIRED");
    expect(await code({ status: "PENDING_APPROVAL" })).toBe("APPROVAL_REQUIRED");
    expect(await code({})).toBe("APPROVAL_REQUIRED");
    expect(await code({ approvedHighValue: true })).toBe("OK");
    const stranger = await makeBidder((await makeShop()).id);
    expect(await bid(stranger.id, 50_000)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(auction.requiresApproval).toBe(false);
  });

  it("uses the shop's own increment table", async () => {
    const { shop, auction, a, b, bid } = await setup();
    const table = await prisma.incrementTable.create({
      data: { shopId: shop.id, name: "Big steps", steps: [{ fromMinor: 0, incrementMinor: 700 }] },
    });
    await prisma.auction.update({ where: { id: auction.id }, data: { incrementTableId: table.id } });
    await bid(a.id, 5_000);
    expect(await bid(b.id, 1_699)).toMatchObject({ error: { code: "BID_TOO_LOW", minNextBid: 1_700 } });
  });
});

describe("buyNow", () => {
  it("sells once however many people press the button", async () => {
    const { a, b, buy, reload, jobs } = await setup({}, { buyNowPrice: 20_000 });
    const results = await Promise.all([a, b, a, b].map((x) => buy(x.id)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await reload()).toMatchObject({
      status: "ENDED", outcome: "BOUGHT_NOW", hammerPrice: 20_000, currentPrice: 20_000,
    });
    expect(await jobs("SETTLE_WIN")).toHaveLength(1);
    expect(await jobs("EMAIL_YOU_WON")).toHaveLength(1);
  });
  it("is unavailable once somebody has bid", async () => {
    const { a, b, bid, buy } = await setup({}, { buyNowPrice: 20_000 });
    await bid(a.id, 1_000);
    expect(await buy(b.id)).toMatchObject({ ok: false, error: { code: "BUY_NOW_UNAVAILABLE" } });
  });
});
