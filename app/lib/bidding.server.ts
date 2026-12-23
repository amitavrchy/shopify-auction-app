import { hitRateLimit, MAX_AMOUNT, placeBid, buyNow, prisma } from "@card-auctions/db";
import type { Bidder, ShopContext } from "@card-auctions/db";
import { json, publicState } from "./shopper.server";

const STATUS: Record<string, number> = {
  BID_TOO_LOW: 400, BID_NOT_HIGHER: 400, TERMS_REQUIRED: 403, BLOCKED: 403, APPROVAL_REQUIRED: 403, NOT_FOUND: 404,
  AUCTION_NOT_LIVE: 409, AUCTION_ENDED: 409, BUY_NOW_UNAVAILABLE: 409,
};

/** Checks a bid or Buy it now request and turns the result into the answer of BUILD_SPEC 11.1. */
export async function handleBid(ctx: ShopContext, bidder: Bidder, body: Record<string, unknown>, kind: "bid" | "buy-now") {
  const { auctionId, maxAmount, idempotencyKey } = body;
  if (typeof auctionId !== "string" || typeof idempotencyKey !== "string" || !/^[\w-]{8,100}$/.test(idempotencyKey)) {
    return json({ ok: false, error: "INVALID_REQUEST" }, 400);
  }
  if (kind === "bid" && (!Number.isInteger(maxAmount) || (maxAmount as number) <= 0 || (maxAmount as number) > MAX_AMOUNT)) {
    return json({ ok: false, error: "INVALID_AMOUNT" }, 400);
  }
  const { bids, perSeconds } = ctx.settings.bidRateLimit;
  const allowed = await hitRateLimit(prisma, `bid:${bidder.id}`, bids, perSeconds);
  if (!allowed.ok) {
    return json({ ok: false, error: "RATE_LIMITED", retryAfterSec: allowed.retryAfterSec }, 429, { "Retry-After": String(allowed.retryAfterSec) });
  }
  const input = { shopId: ctx.shop.id, auctionId, bidderId: bidder.id, idempotencyKey };
  const result = kind === "bid"
    ? await placeBid(prisma, { ...input, maxAmount: maxAmount as number }) : await buyNow(prisma, input);
  if (result.ok) return json({ ok: true, state: await publicState(ctx, result.auction), you: result.you });
  const { code, ...extra } = result.error as { code: string };
  return json({
    ok: false, error: code, ...extra,
    ...(code === "TERMS_REQUIRED" ? { termsText: ctx.settings.termsText } : {}),
    ...(result.auction && STATUS[code] === 409 ? { state: await publicState(ctx, result.auction) } : {}),
  }, STATUS[code] ?? 400);
}
