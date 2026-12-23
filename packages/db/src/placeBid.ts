import { applyBid, hidesBids } from "@card-auctions/core";
import type { BidError } from "@card-auctions/core";
import { finishAuction } from "./closing.ts";
import { emitAuction } from "./integrations.ts";
import { enqueue, enqueueOutbidEmail } from "./outbox.ts";
import { checkEligibility } from "./repositories/bidders.ts";
import type { EligibilityError } from "./repositories/bidders.ts";
import { getIncrementTable, getShopContext } from "./repositories/shops.ts";
import { dbNow, inTransaction, lockAuction, notifyAuction, stateColumns, toState } from "./tx.ts";
import type { Auction, Db } from "./types.ts";

export type BidFailure =
  | { ok: false; error: BidError | { code: EligibilityError | "NOT_FOUND" }; auction: Auction | null };
export type BidSuccess = {
  ok: true;
  auction: Auction;
  /** True when this key was already used and nothing new was recorded. */
  replayed: boolean;
  you: { leading: boolean; maxAmount: number };
};

/** Postgres INTEGER limit, rounded down. */
export const MAX_AMOUNT = 2_000_000_000;

export type PlaceBidInput = {
  shopId: string;
  auctionId: string;
  bidderId: string;
  maxAmount: number;
  idempotencyKey: string;
};

/** BUILD_SPEC 9.3: one transaction, serialized per lot by a row lock. */
export function placeBid(db: Db, input: PlaceBidInput): Promise<BidSuccess | BidFailure> {
  if (!Number.isInteger(input.maxAmount) || input.maxAmount < 0 || input.maxAmount > MAX_AMOUNT) {
    throw new RangeError("maxAmount is out of range");
  }
  // Scoped to the bidder, so nobody can replay another bidder's key.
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
    const hidden = hidesBids(auction.format);
    if (saved) {
      const leading = !hidden && auction.leaderBidderId === bidder.id;
      return { ok: true, auction, replayed: true, you: { leading, maxAmount: saved.maxAmount } };
    }

    const { settings } = await getShopContext(tx, input.shopId);
    const refused = checkEligibility(bidder, auction, settings);
    if (refused) return { ok: false, error: { code: refused }, auction };

    const table = await getIncrementTable(tx, input.shopId, auction.incrementTableId);
    const own = hidden ? await tx.bid.aggregate({
      where: { auctionId: auction.id, bidderId: bidder.id, retractedAt: null }, _max: { maxAmount: true },
    }) : null;
    const result = applyBid(
      toState(auction), { bidderId: bidder.id, maxAmount: input.maxAmount, ownMax: own?._max.maxAmount ?? null },
      table, now.getTime(),
    );
    if (!result.ok) return { ok: false, error: result.error, auction };

    await tx.bid.createMany({
      data: result.bidRows.map((row) => ({
        ...row,
        auctionId: auction.id,
        createdAt: now,
        idempotencyKey: row.kind === "AUTO" ? null : idempotencyKey,
      })),
    });
    const updated = await tx.auction.update({
      where: { id: auction.id },
      data: stateColumns(result.newState),
    });
    await emitAuction(tx, "bid.placed", updated);
    if (result.sale) {
      const sold = await finishAuction(tx, updated, result.sale, now);
      return { ok: true, auction: sold, replayed: false, you: { leading: true, maxAmount: result.sale.hammerPrice } };
    }
    if (auction.format === "OFFER") {
      // At most one email per hour, lot and bidder, however often they raise their offer.
      await enqueue(tx, [{
        shopId: input.shopId, type: "EMAIL_MERCHANT_OFFER", payload: { auctionId: auction.id, bidderId: bidder.id },
        key: `${auction.id}:${bidder.id}:${Math.floor(now.getTime() / 3_600_000)}`,
      }]);
    }
    for (const event of result.events) {
      // A challenger who loses at once is told in the response, not by email.
      if (event.type === "OUTBID" && event.bidderId !== bidder.id) {
        await enqueueOutbidEmail(tx, {
          shopId: input.shopId, auctionId: auction.id, bidderId: event.bidderId,
          version: updated.version, now, cooldownSec: settings.outbidEmailCooldownSec,
        });
      }
    }
    await notifyAuction(tx, updated);
    // Nobody is told whether a hidden bid is ahead.
    const leading = !hidden && updated.leaderBidderId === bidder.id;
    return { ok: true, auction: updated, replayed: false, you: { leading, maxAmount: input.maxAmount } };
  });
}
