import type { ShopSettings } from "@card-auctions/core";
import type { Auction, Bidder, Tx } from "../types.ts";

/** "John" -> "j***n". Without a usable name, a stable label from the customer ID. */
export function maskHandle(firstName: string | null | undefined, customerId: string): string {
  const letters = [...(firstName ?? "").trim().toLowerCase()].filter((c) => /\p{L}/u.test(c));
  if (letters.length >= 2) return `${letters[0]}***${letters[letters.length - 1]}`;
  return `bidder ***${customerId.slice(-3)}`;
}

export async function ensureBidder(
  tx: Tx,
  input: { shopId: string; customerId: string; firstName?: string | null },
): Promise<Bidder> {
  const { shopId, customerId } = input;
  return tx.bidder.upsert({
    where: { shopId_customerId: { shopId, customerId } },
    create: { shopId, customerId, handle: maskHandle(input.firstName, customerId) },
    update: {},
  });
}

export type EligibilityError = "TERMS_REQUIRED" | "BLOCKED" | "APPROVAL_REQUIRED";

export function checkEligibility(
  bidder: Bidder,
  auction: Pick<Auction, "requiresApproval" | "startPrice" | "currentPrice">,
  settings: Pick<ShopSettings, "highValueThresholdMinor">,
  price = 0,
): EligibilityError | null {
  if (bidder.status === "BLOCKED") return "BLOCKED";
  if (bidder.status === "PENDING_APPROVAL") return "APPROVAL_REQUIRED";
  if (!bidder.termsAcceptedAt) return "TERMS_REQUIRED";
  const threshold = settings.highValueThresholdMinor;
  const highValue =
    threshold !== null && Math.max(auction.startPrice, auction.currentPrice, price) >= threshold;
  if ((auction.requiresApproval || highValue) && !bidder.approvedHighValue) return "APPROVAL_REQUIRED";
  return null;
}

export type BidderChange = { status: "ACTIVE" | "BLOCKED" } | { approvedHighValue: boolean };

export async function changeBidder(tx: Tx, shopId: string, bidderId: string, change: BidderChange): Promise<boolean> {
  const { count } = await tx.bidder.updateMany({ where: { id: bidderId, shopId }, data: change });
  return count > 0;
}
