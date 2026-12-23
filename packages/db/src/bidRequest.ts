import { buyNow } from "./buyNow.ts";
import { MAX_AMOUNT, placeBid } from "./placeBid.ts";
import { hitRateLimit } from "./rateLimit.ts";
import { publicLots } from "./repositories/publicState.ts";
import type { ShopContext } from "./repositories/shops.ts";
import type { Auction, Bidder, Db } from "./types.ts";

const STATUS: Record<string, number> = {
  BID_TOO_LOW: 400, BID_NOT_HIGHER: 400, TERMS_REQUIRED: 403, BLOCKED: 403, APPROVAL_REQUIRED: 403, NOT_FOUND: 404,
  AUCTION_NOT_LIVE: 409, AUCTION_ENDED: 409, BUY_NOW_UNAVAILABLE: 409,
};
export type BidAnswer = { status: number; body: { ok: boolean; error?: string } & Record<string, unknown> };

/** Checks a bid or Buy it now from any channel and gives the answer of BUILD_SPEC 11.1. */
export async function answerBid(
  db: Db, ctx: ShopContext, bidder: Bidder, body: Record<string, unknown>, kind: "bid" | "buy-now",
): Promise<BidAnswer> {
  const no = (status: number, error: string, extra: object = {}): BidAnswer => ({ status, body: { ok: false, error, ...extra } });
  const state = async (auction: Auction) => (await publicLots(db, ctx.shop, [auction], new Date()))[0];
  const { auctionId, maxAmount, idempotencyKey } = body;
  if (typeof auctionId !== "string" || typeof idempotencyKey !== "string" || !/^[\w-]{8,100}$/.test(idempotencyKey)) {
    return no(400, "INVALID_REQUEST");
  }
  if (kind === "bid" && (!Number.isInteger(maxAmount) || (maxAmount as number) <= 0 || (maxAmount as number) > MAX_AMOUNT)) {
    return no(400, "INVALID_AMOUNT");
  }
  const { bids, perSeconds } = ctx.settings.bidRateLimit;
  const allowed = await hitRateLimit(db, `bid:${bidder.id}`, bids, perSeconds);
  if (!allowed.ok) return no(429, "RATE_LIMITED", { retryAfterSec: allowed.retryAfterSec });
  const input = { shopId: ctx.shop.id, auctionId, bidderId: bidder.id, idempotencyKey };
  const result = kind === "bid" ? await placeBid(db, { ...input, maxAmount: maxAmount as number }) : await buyNow(db, input);
  if (result.ok) return { status: 200, body: { ok: true, state: await state(result.auction), you: result.you } };
  const { code, ...extra } = result.error as { code: string };
  return no(STATUS[code] ?? 400, code, {
    ...extra,
    ...(code === "TERMS_REQUIRED" ? { termsText: ctx.settings.termsText } : {}),
    ...(result.auction && STATUS[code] === 409 ? { state: await state(result.auction) } : {}),
  });
}
