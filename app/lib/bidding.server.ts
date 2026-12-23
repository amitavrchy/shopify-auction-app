import { answerBid, prisma } from "@card-auctions/db";
import type { Bidder, ShopContext } from "@card-auctions/db";
import { json } from "./shopper.server";

export async function handleBid(ctx: ShopContext, bidder: Bidder, body: Record<string, unknown>, kind: "bid" | "buy-now") {
  const answer = await answerBid(prisma, ctx, bidder, body, kind);
  const { retryAfterSec } = answer.body;
  return json(answer.body, answer.status, retryAfterSec ? { "Retry-After": String(retryAfterSec) } : {});
}
