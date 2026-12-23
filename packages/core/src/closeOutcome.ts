import type { AuctionState } from "./auction.ts";

export type CloseResult =
  | { outcome: "NO_BIDS" | "RESERVE_NOT_MET"; winnerBidderId: null; hammerPrice: null }
  | { outcome: "SOLD"; winnerBidderId: string; hammerPrice: number };

export function closeOutcome(
  state: Pick<AuctionState, "bidCount" | "leaderBidderId" | "reservePrice" | "currentPrice">,
): CloseResult {
  if (state.bidCount === 0 || state.leaderBidderId === null) {
    return { outcome: "NO_BIDS", winnerBidderId: null, hammerPrice: null };
  }
  if (state.reservePrice !== null && state.currentPrice < state.reservePrice) {
    return { outcome: "RESERVE_NOT_MET", winnerBidderId: null, hammerPrice: null };
  }
  return { outcome: "SOLD", winnerBidderId: state.leaderBidderId, hammerPrice: state.currentPrice };
}
