import { buyNow as applyBuyNow } from "@card-auctions/core";
import { finishAuction } from "./closing.ts";
import { enqueueOutbidEmail } from "./outbox.ts";
import type { BidFailure, BidSuccess, PlaceBidInput } from "./placeBid.ts";
import { checkEligibility } from "./repositories/bidders.ts";
import { getShopContext } from "./repositories/shops.ts";
import { dbNow, inTransaction, lockAuction, toState } from "./tx.ts";
import type { Db } from "./types.ts";

export function buyNow(
  db: Db,
  input: Omit<PlaceBidInput, "maxAmount">,
): Promise<BidSuccess | BidFailure> {
  const idempotencyKey = `${input.bidderId}:${input.idempotencyKey}`;
  return inTransaction(db, async (tx) => {
    const auction = await lockAuction(tx, input.auctionId);
    const bidder = await tx.bidder.findFirst({ where: { id: input.bidderId, shopId: input.shopId } });
    if (!auction || auction.shopId !== input.shopId || !bidder) {
      return { ok: false, error: { code: "NOT_FOUND" }, auction: null };
    }
    const now = await dbNow(tx);
    const saved = await tx.bid.findUnique({
      where: { auctionId_idempotencyKey: { auctionId: auction.id, idempotencyKey } },
    });
    if (saved) {
      const leading = auction.winnerBidderId === bidder.id;
      return { ok: true, auction, replayed: true, you: { leading, maxAmount: saved.maxAmount } };
    }
    const { settings } = await getShopContext(tx, input.shopId);
    const refused = checkEligibility(bidder, auction, settings, auction.buyNowPrice ?? 0);
    if (refused) return { ok: false, error: { code: refused }, auction };

    const result = applyBuyNow(toState(auction), bidder.id, now.getTime());
    if (!result.ok) return { ok: false, error: result.error, auction };

    await tx.bid.createMany({
      data: result.bidRows.map((row) => ({ ...row, auctionId: auction.id, createdAt: now, idempotencyKey })),
    });
    const { currentPrice, bidCount, leaderBidderId, leaderMaxBid } = result.newState;
    const sold = await tx.auction.update({
      where: { id: auction.id },
      data: { currentPrice, bidCount, leaderBidderId, leaderMaxBid },
    });
    const ended = await finishAuction(
      tx, sold,
      { outcome: result.outcome, winnerBidderId: bidder.id, hammerPrice: result.hammerPrice },
      now,
    );
    for (const event of result.events) {
      if (event.type === "OUTBID") {
        await enqueueOutbidEmail(tx, {
          shopId: input.shopId, auctionId: auction.id, bidderId: event.bidderId,
          version: ended.version, now, cooldownSec: settings.outbidEmailCooldownSec,
        });
      }
    }
    return {
      ok: true, auction: ended, replayed: false,
      you: { leading: true, maxAmount: result.hammerPrice },
    };
  });
}
