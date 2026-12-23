import type { Minor } from "./money.ts";

export type AuctionStatus = "DRAFT" | "SCHEDULED" | "LIVE" | "ENDED" | "CANCELLED";
export type AuctionOutcome = "SOLD" | "BOUGHT_NOW" | "RESERVE_NOT_MET" | "NO_BIDS" | "UNSOLD";
export type BidKind = "MANUAL" | "AUTO" | "BUY_NOW";

/** All times are epoch milliseconds (UTC). */
export type AuctionState = {
  status: AuctionStatus;
  startsAt: number;
  endsAt: number;
  startPrice: Minor;
  reservePrice: Minor | null;
  buyNowPrice: Minor | null;
  buyNowUntilReserve: boolean;
  currentPrice: Minor;
  bidCount: number;
  leaderBidderId: string | null;
  leaderMaxBid: Minor | null;
  softCloseWindowSec: number;
  softCloseExtendSec: number;
  extensionCount: number;
  maxExtensions: number | null;
  version: number;
};

export type BidRow = {
  bidderId: string;
  maxAmount: Minor;
  visiblePrice: Minor;
  kind: BidKind;
};

export type AuctionEvent =
  | { type: "OUTBID"; bidderId: string }
  | { type: "EXTENDED"; endsAt: number };

export type BidError =
  | { code: "AUCTION_NOT_LIVE" }
  | { code: "AUCTION_ENDED" }
  | { code: "BID_TOO_LOW"; minNextBid: Minor }
  | { code: "BID_NOT_HIGHER"; yourMax: Minor }
  | { code: "BUY_NOW_UNAVAILABLE" };

export type Accepted<S> = { ok: true; newState: S; bidRows: BidRow[]; events: AuctionEvent[] };
export type Rejected = { ok: false; error: BidError };

/** Shared validity check: rule 1 of BUILD_SPEC 9.2. */
export function checkLive(
  state: Pick<AuctionState, "status" | "startsAt" | "endsAt">,
  now: number,
): BidError | null {
  if (state.status === "ENDED") return { code: "AUCTION_ENDED" };
  if (state.status !== "LIVE" || now < state.startsAt) return { code: "AUCTION_NOT_LIVE" };
  if (now >= state.endsAt) return { code: "AUCTION_ENDED" };
  return null;
}
