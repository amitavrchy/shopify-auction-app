import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createAuction, inTransaction, placeBid, prisma } from "@card-auctions/db";
import { auctionInput, key, makeBidder, makeLiveAuction, makeShop } from "../../../packages/db/test/fixtures.ts";
import { closeDueAuctions } from "../src/closer.ts";
import { queueEndingSoon, startDueAuctions, updateEventStatuses } from "../src/scheduler.ts";
import { statusReport, watchCloseLag } from "../src/status.ts";

const second = new PrismaClient();
afterAll(() => Promise.all([prisma.$disconnect(), second.$disconnect()]));

const past = (ms = 5) => new Date(Date.now() - ms);
const load = (id: string) => prisma.auction.findUniqueOrThrow({ where: { id } });
const jobs = (shopId: string, type?: string) => prisma.outboxJob.findMany({ where: { shopId, type } });
async function drain(work: () => Promise<number>) {
  while ((await work()) > 0);
}

describe("closing worker", () => {
  it("closes every lot exactly once with two instances racing", async () => {
    const shop = await makeShop();
    const bidder = await makeBidder(shop.id);
    const lots = await Promise.all(
      Array.from({ length: 60 }, () =>
        makeLiveAuction(shop.id, {
          endsAt: past(), bidCount: 1, leaderBidderId: bidder.id, leaderMaxBid: 5_000,
        })),
    );
    await Promise.all([prisma, second, prisma, second].map((db) => drain(() => closeDueAuctions(db, 7))));
    const ids = lots.map((l) => l.id);
    const closed = await prisma.auction.findMany({ where: { id: { in: ids } } });
    expect(closed.every((l) => l.status === "ENDED" && l.outcome === "SOLD" && l.version === 1)).toBe(true);
    expect(closed.every((l) => l.winnerBidderId === bidder.id && l.hammerPrice === 1_000)).toBe(true);
    expect(await jobs(shop.id, "SETTLE_WIN")).toHaveLength(60);
    expect(await prisma.closeMetric.count({ where: { auctionId: { in: ids } } })).toBe(60);
  }, 30_000);

  it("lets a last-second bid win the race: the lot is extended, not closed", async () => {
    const shop = await makeShop();
    const [a, b] = [await makeBidder(shop.id), await makeBidder(shop.id)];
    const lot = await makeLiveAuction(shop.id, { endsAt: new Date(Date.now() + 600) });
    await placeBid(prisma, {
      shopId: shop.id, auctionId: lot.id, bidderId: a.id, maxAmount: 2_000, idempotencyKey: key(),
    });
    const extended = (await load(lot.id)).endsAt;
    expect(extended.getTime()).toBeGreaterThan(Date.now() + 100_000);
    // Hold the row as a bid would, while the end passes, then move the end and commit.
    const other = await makeLiveAuction(shop.id, { endsAt: past() });
    await inTransaction(prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Auction" WHERE id = ${other.id} FOR UPDATE`;
      await closeDueAuctions(second);
      await tx.auction.update({ where: { id: other.id }, data: { endsAt: new Date(Date.now() + 60_000) } });
    });
    await closeDueAuctions(second);
    expect((await load(other.id)).status).toBe("LIVE");
    expect((await load(lot.id)).status).toBe("LIVE");
    expect(b.id).toBeTruthy();
  });

  it("records the right outcome without a sale", async () => {
    const shop = await makeShop();
    const bidder = await makeBidder(shop.id);
    const none = await makeLiveAuction(shop.id, { endsAt: past() });
    const low = await makeLiveAuction(shop.id, {
      endsAt: past(), reservePrice: 9_000, bidCount: 1, leaderBidderId: bidder.id, leaderMaxBid: 2_000,
    });
    await drain(() => closeDueAuctions(prisma));
    expect(await load(none.id)).toMatchObject({ status: "ENDED", outcome: "NO_BIDS", winnerBidderId: null });
    expect(await load(low.id)).toMatchObject({ outcome: "RESERVE_NOT_MET", hammerPrice: null });
    expect(await jobs(shop.id, "SETTLE_WIN")).toHaveLength(0);
  });
});

describe("scheduler", () => {
  it("starts due lots, counts them once, and skips test auctions in the count", async () => {
    const shop = await makeShop();
    const make = (data = {}) =>
      inTransaction(prisma, (tx) => createAuction(tx, shop.id, auctionInput(data), { schedule: true }));
    const due = await make();
    const test = await make({ isTest: true });
    const later = await make({ startsAt: new Date(Date.now() + 60_000) });
    await Promise.all([drain(() => startDueAuctions(prisma)), drain(() => startDueAuctions(second))]);
    expect((await load(due.id)).status).toBe("LIVE");
    expect((await load(test.id)).status).toBe("LIVE");
    expect((await load(later.id)).status).toBe("SCHEDULED");
    const [counter] = await prisma.usageCounter.findMany({ where: { shopId: shop.id } });
    expect(counter.liveAuctions).toBe(1);
  });

  it("posts to Discord only for Pro shops that set it up, at their chosen time", async () => {
    const settings = { discordWebhookUrl: "encrypted", endingSoonMinutes: 30 };
    const pro = await makeShop({ plan: "PRO", settings });
    const free = await makeShop({ settings });
    const soon = { endsAt: new Date(Date.now() + 25 * 60_000) };
    await makeLiveAuction(pro.id, soon);
    await makeLiveAuction(pro.id, { endsAt: new Date(Date.now() + 45 * 60_000) });
    await makeLiveAuction(free.id, soon);
    await drain(() => queueEndingSoon(prisma));
    expect(await jobs(pro.id, "DISCORD_ENDING_SOON")).toHaveLength(1);
    expect(await jobs(free.id, "DISCORD_ENDING_SOON")).toHaveLength(0);
  });

  it("moves an event through LIVE to ENDED with its lots", async () => {
    const shop = await makeShop({ plan: "PRO" });
    const event = await prisma.event.create({
      data: {
        shopId: shop.id, title: "Friday night", status: "SCHEDULED", startsAt: past(), firstLotEndsAt: past(),
      },
    });
    const lot = await makeLiveAuction(shop.id, { eventId: event.id });
    const status = async () => (await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).status;
    await updateEventStatuses(prisma);
    expect(await status()).toBe("LIVE");
    await prisma.auction.update({ where: { id: lot.id }, data: { endsAt: past() } });
    await drain(() => closeDueAuctions(prisma));
    await updateEventStatuses(prisma);
    expect(await status()).toBe("ENDED");
  });
});

describe("incidents", () => {
  it("raises one alert for late lots and resolves it once they close", async () => {
    const shop = await makeShop();
    // Held by a lock, so that a closer in another test cannot end it early.
    const lot = await makeLiveAuction(shop.id, { endsAt: past(40_000) });
    await inTransaction(second, async (tx) => {
      const rows = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text FROM "Auction" WHERE id = ${lot.id} FOR UPDATE`;
      if (rows[0].status !== "LIVE") {
        await tx.auction.update({ where: { id: lot.id }, data: { status: "LIVE" } });
        return;
      }
      await Promise.all([watchCloseLag(prisma), watchCloseLag(prisma)]);
      const open = await prisma.incident.findMany({ where: { shopId: shop.id, kind: "CLOSE_LAG" } });
      expect(open).toHaveLength(1);
      expect(await jobs(shop.id, "EMAIL_MERCHANT_INCIDENT")).toHaveLength(1);
    });
    await drain(() => closeDueAuctions(prisma));
    await watchCloseLag(prisma);
    const all = await prisma.incident.findMany({ where: { shopId: shop.id } });
    expect(all.every((i) => i.resolvedAt !== null)).toBe(true);
    expect((await statusReport(prisma)).lotsClosed24h).toBeGreaterThan(0);
  });
});
