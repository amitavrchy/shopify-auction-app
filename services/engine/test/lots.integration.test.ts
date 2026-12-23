import { afterAll, describe, expect, it } from "vitest";
import { inTransaction, prisma, syncLot } from "@card-auctions/db";
import { makeBidder, makeLiveAuction, makeShop } from "../../../packages/db/test/fixtures.ts";
import { queueEndingSoon } from "../src/scheduler.ts";
import { makeWorld } from "./fakes.ts";

afterAll(() => prisma.$disconnect());
const soon = () => new Date(Date.now() + 5 * 60_000);

describe("ending-soon emails", () => {
  async function watched(data: object = {}) {
    const shop = await makeShop({ plan: "PRO" });
    const world = makeWorld(shop.id);
    const [leader, watcher, silent] = [await makeBidder(shop.id), await makeBidder(shop.id), await makeBidder(shop.id, { outbidEmails: false })];
    const lot = await makeLiveAuction(shop.id, { endsAt: soon(), leaderBidderId: leader.id, leaderMaxBid: 77_700, bidCount: 1, ...data });
    await prisma.watch.createMany({ data: [leader, watcher, silent].map((b) => ({ auctionId: lot.id, bidderId: b.id })) });
    // The queue is shared with other test files, which may pick this lot up first; either way it is queued once.
    const queue = async () => {
      for (let i = 0; i < 50; i++) {
        await queueEndingSoon(prisma);
        if ((await prisma.auction.findUniqueOrThrow({ where: { id: lot.id } })).endingSoonQueued) return;
      }
      throw new Error("Never queued");
    };
    const mailed = () => world.emails.map((e) => e.to.split("@")[0]).sort();
    const id = (b: { customerId: string }) => b.customerId.split("/").pop()!;
    return { shop, world, lot, queue, mailed, leader: id(leader), watcher: id(watcher) };
  }

  it("go once to watchers who are not leading and still want emails", async () => {
    const { world, queue, mailed, watcher } = await watched();
    await Promise.all([queue(), queue()]);
    await world.run();
    expect(mailed()).toEqual([watcher]);
    expect(world.emails[0]).toMatchObject({ subject: "Ending soon: 1999 Charizard", unsubscribeUrl: expect.stringContaining("/unsubscribe?") });
  });

  it("of a sealed lot go to every watcher and say nothing about bids", async () => {
    const { world, queue, mailed, watcher, leader } = await watched({ format: "SEALED" });
    await queue();
    await world.run();
    expect(mailed()).toEqual([leader, watcher].sort());
    for (const email of world.emails) {
      expect(`${email.subject}\n${email.html}\n${email.text}`).not.toMatch(/leaderMaxBid|maxAmount|77,?700/);
    }
  });

  it("wait for the shop's own number of minutes, and are dropped when the lot is over", async () => {
    const { shop, world, lot, queue } = await watched({ endsAt: new Date(Date.now() + 30 * 60_000) });
    await queueEndingSoon(prisma);
    expect((await prisma.auction.findUniqueOrThrow({ where: { id: lot.id } })).endingSoonQueued).toBe(false);
    await prisma.shop.update({ where: { id: shop.id }, data: { settings: { endingSoonMinutes: 45 } } });
    await queue();
    await prisma.auction.update({ where: { id: lot.id }, data: { status: "CANCELLED" } });
    await world.run();
    expect(world.emails).toEqual([]);
  });
});

describe("the product in the shop", () => {
  it("gets its card facts, and is published only once the checkout guard is on it", async () => {
    const shop = await makeShop();
    const world = makeWorld(shop.id);
    const lot = await makeLiveAuction(shop.id, { publishProduct: true });
    await prisma.lotDetails.create({ data: { auctionId: lot.id, grader: "PSA", grade: "10", certNumber: "123", year: "1999" } });
    await inTransaction(prisma, (tx) => syncLot(tx, lot));
    const { setLotState } = world.shopify;
    world.shopify.setLotState = async () => { throw new Error("Shopify is down"); };
    await expect(world.run()).rejects.toThrow("Shopify is down");
    expect(world.published).toEqual([]);
    world.shopify.setLotState = setLotState;
    await world.run();
    expect(world.states.get(lot.productId)).toMatchObject({ auctionId: lot.id, status: "LIVE", winnerCustomerId: null });
    expect(world.details.get(lot.productId)).toEqual({ grader: "PSA", grade: "10", cert_number: "123", year: "1999" });
    expect(world.published).toEqual([lot.productId]);
    expect((await prisma.auction.findUniqueOrThrow({ where: { id: lot.id } })).publishProduct).toBe(false);
  });
});
