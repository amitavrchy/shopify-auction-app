import type { LoaderFunctionArgs } from "react-router";
import { hidesBids } from "@card-auctions/core";
import { prisma } from "@card-auctions/db";
import { json, requireShopper } from "../lib/shopper.server";

/** What the logged-in customer may know about their own position on one lot. */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop, customerId, bidder } = await requireShopper(request);
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const lot = await prisma.auction.findFirst({
    where: { id, shopId: shop.id, status: { not: "DRAFT" } }, select: { format: true, leaderBidderId: true, winnerBidderId: true, status: true },
  });
  if (!lot) return json({ ok: false, error: "NOT_FOUND" }, 404);
  const [mine, watching] = bidder ? await Promise.all([
    prisma.bid.findFirst({
      where: { auctionId: id, bidderId: bidder.id, retractedAt: null }, orderBy: { maxAmount: "desc" }, select: { maxAmount: true },
    }),
    prisma.watch.count({ where: { bidderId: bidder.id, auctionId: id } }),
  ]) : [null, 0];
  const accepted = !!bidder?.termsAcceptedAt;
  return json({
    ok: true, loggedIn: !!customerId, termsAccepted: accepted, blocked: bidder?.status === "BLOCKED",
    leading: !!bidder && !hidesBids(lot.format) && lot.leaderBidderId === bidder.id, won: !!bidder && lot.winnerBidderId === bidder.id,
    maxAmount: mine?.maxAmount ?? null, watching: watching > 0,
    ...(accepted ? {} : { termsText: ctx.settings.termsText }),
  });
};
