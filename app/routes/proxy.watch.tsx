import type { ActionFunctionArgs } from "react-router";
import { prisma } from "@card-auctions/db";
import { json, loginRequired, readJson, requireShopper } from "../lib/shopper.server";

const MAX_WATCHED = 200;

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, register } = await requireShopper(request);
  const { auctionId, on } = await readJson(request);
  const bidder = await register();
  if (!bidder) return loginRequired();
  if (typeof auctionId !== "string") return json({ ok: false, error: "INVALID_REQUEST" }, 400);
  if (on === false) {
    await prisma.watch.deleteMany({ where: { bidderId: bidder.id, auctionId } });
    return json({ ok: true, watching: false });
  }
  const lot = await prisma.auction.findFirst({ where: { id: auctionId, shopId: shop.id, status: { in: ["SCHEDULED", "LIVE"] } } });
  if (!lot) return json({ ok: false, error: "NOT_FOUND" }, 404);
  if ((await prisma.watch.count({ where: { bidderId: bidder.id, auction: { status: { in: ["SCHEDULED", "LIVE"] } } } })) >= MAX_WATCHED) {
    return json({ ok: false, error: "TOO_MANY_WATCHED" }, 409);
  }
  await prisma.watch.upsert({
    where: { bidderId_auctionId: { bidderId: bidder.id, auctionId } }, create: { bidderId: bidder.id, auctionId }, update: {},
  });
  return json({ ok: true, watching: true });
};
