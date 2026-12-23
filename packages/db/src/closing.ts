import type { AuctionOutcome } from "@card-auctions/core";
import { emitAuction } from "./integrations.ts";
import { enqueue } from "./outbox.ts";
import type { NewJob } from "./outbox.ts";
import { getShopContext } from "./repositories/shops.ts";
import type { ShopContext } from "./repositories/shops.ts";
import { notifyAuction } from "./tx.ts";
import type { Auction, Tx } from "./types.ts";

export function discordEnabled(ctx: ShopContext, event: "live" | "endingSoon" | "sold"): boolean {
  return ctx.can("DISCORD") && !!ctx.settings.discordWebhookUrl && ctx.settings.discordEvents[event];
}

/**
 * Ends a lot the caller has already locked, and queues what follows. Used by the
 * closing worker and by Buy it now. Database only: it never waits on Shopify.
 */
export async function finishAuction(
  tx: Tx,
  auction: Auction,
  result: { outcome: AuctionOutcome; winnerBidderId: string | null; hammerPrice: number | null },
  now: Date,
): Promise<Auction> {
  const ended = await tx.auction.update({
    where: { id: auction.id },
    data: {
      ...result, ...(result.hammerPrice === null ? {} : { currentPrice: result.hammerPrice }), status: "ENDED", closedAt: now, version: { increment: 1 },
    },
  });
  const ctx = await getShopContext(tx, auction.shopId);
  const base = { shopId: auction.shopId, payload: { auctionId: auction.id }, key: auction.id };
  const jobs: NewJob[] = [
    { ...base, type: "SET_LOT_METAFIELD", key: `${auction.id}:v${ended.version}` },
  ];
  if (result.winnerBidderId) {
    jobs.push({ ...base, type: "SETTLE_WIN" }, { ...base, type: "EMAIL_YOU_WON" });
    if (discordEnabled(ctx, "sold")) jobs.push({ ...base, type: "DISCORD_SOLD" });
  }
  await enqueue(tx, jobs);
  await emitAuction(tx, "auction.ended", ended);
  await notifyAuction(tx, ended);
  return ended;
}
