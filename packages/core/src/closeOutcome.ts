import type { AuctionState } from "./auction.ts";

export type CloseResult =
  | { outcome: "NO_BIDS" | "RESERVE_NOT_MET" | "UNSOLD"; winnerBidderId: null; hammerPrice: null }
  | { outcome: "SOLD"; winnerBidderId: string; hammerPrice: number };

export function closeOutcome(
  state: Pick<AuctionState, "format" | "bidCount" | "leaderBidderId" | "leaderMaxBid" | "reservePrice" | "currentPrice">,
): CloseResult {
  if (state.bidCount === 0 || state.leaderBidderId === null) {
    return { outcome: "NO_BIDS", winnerBidderId: null, hammerPrice: null };
  }
  // Offers nobody accepted in time are simply over.
  if (state.format === "OFFER") return { outcome: "UNSOLD", winnerBidderId: null, hammerPrice: null };
  const price = state.format === "SEALED" ? (state.leaderMaxBid ?? 0) : state.currentPrice;
  if (state.reservePrice !== null && price < state.reservePrice) {
    return { outcome: "RESERVE_NOT_MET", winnerBidderId: null, hammerPrice: null };
  }
  return { outcome: "SOLD", winnerBidderId: state.leaderBidderId, hammerPrice: price };
}
