import { checkLive, hidesBids } from "./auction.ts";
import type { Accepted, AuctionEvent, AuctionState, BidRow, Rejected } from "./auction.ts";
import { applyHiddenBid, takeFalling } from "./formats.ts";
import { DEFAULT_INCREMENTS, increment } from "./increments.ts";
import type { IncrementTable } from "./increments.ts";
import { assertMinor } from "./money.ts";
import type { Minor } from "./money.ts";

export function minNextBid(
  state: Pick<AuctionState, "format" | "bidCount" | "startPrice" | "currentPrice">,
  table: IncrementTable = DEFAULT_INCREMENTS,
): Minor {
  if (hidesBids(state.format)) return state.startPrice;
  return state.bidCount === 0
    ? state.startPrice
    : state.currentPrice + increment(state.currentPrice, table);
}

/** ENGLISH: proxy bidding with reserve and soft close (BUILD_SPEC 9.2). Other formats: formats.ts. */
export function applyBid<S extends AuctionState>(
  state: S,
  /** `ownMax`: what this bidder already bid; only SEALED and OFFER need it. */
  bid: { bidderId: string; maxAmount: Minor; ownMax?: Minor | null },
  table: IncrementTable,
  now: number,
): Accepted<S> | Rejected {
  assertMinor(bid.maxAmount, "maxAmount");
  const invalid = checkLive(state, now);
  if (invalid) return { ok: false, error: invalid };

  if (state.format === "FALLING") return takeFalling(state, bid, now);
  if (hidesBids(state.format)) return applyHiddenBid(state, { ...bid, ownMax: bid.ownMax ?? null });

  const max = bid.maxAmount;
  const hasLeader = state.leaderBidderId !== null && state.leaderMaxBid !== null;
  const isLeader = hasLeader && state.leaderBidderId === bid.bidderId;
  if (!isLeader) {
    const minimum = minNextBid(state, table);
    if (max < minimum) return { ok: false, error: { code: "BID_TOO_LOW", minNextBid: minimum } };
  }

  const events: AuctionEvent[] = [];
  let leaderId = bid.bidderId;
  let leaderMax = max;
  let price = state.currentPrice;
  let auto: { bidderId: string; maxAmount: Minor } | null = null;

  if (!hasLeader) {
    // The first bid opens at the start price. After a retraction removed every
    // bidder the price also restarts from there (currentPrice is reset too).
    price = Math.max(state.startPrice, state.currentPrice);
  } else {
    const oldLeader = state.leaderBidderId as string;
    const oldMax = state.leaderMaxBid as Minor;
    if (isLeader) {
      if (max <= oldMax) return { ok: false, error: { code: "BID_NOT_HIGHER", yourMax: oldMax } };
    } else if (max > oldMax) {
      price = Math.min(max, oldMax + increment(oldMax, table));
      events.push({ type: "OUTBID", bidderId: oldLeader });
    } else {
      price = Math.min(oldMax, max + increment(max, table));
      leaderId = oldLeader;
      leaderMax = oldMax;
      auto = { bidderId: oldLeader, maxAmount: oldMax };
      events.push({ type: "OUTBID", bidderId: bid.bidderId });
    }
  }

  if (state.reservePrice !== null && price < state.reservePrice && leaderMax >= state.reservePrice) {
    price = state.reservePrice;
  }

  let { endsAt, extensionCount } = state;
  const inWindow = endsAt - now <= state.softCloseWindowSec * 1000;
  const mayExtend = state.maxExtensions === null || extensionCount < state.maxExtensions;
  const extendedEnd = now + state.softCloseExtendSec * 1000;
  // Only a real move uses up one of the merchant's allowed extensions.
  if (inWindow && mayExtend && extendedEnd > endsAt) {
    endsAt = extendedEnd;
    extensionCount += 1;
    events.push({ type: "EXTENDED", endsAt });
  }

  const bidRows: BidRow[] = [
    { bidderId: bid.bidderId, maxAmount: max, visiblePrice: price, kind: "MANUAL" },
  ];
  if (auto) bidRows.push({ ...auto, visiblePrice: price, kind: "AUTO" });

  return {
    ok: true,
    newState: {
      ...state,
      currentPrice: price,
      leaderBidderId: leaderId,
      leaderMaxBid: leaderMax,
      bidCount: state.bidCount + bidRows.length,
      endsAt,
      extensionCount,
      version: state.version + 1,
    },
    bidRows,
    events,
  };
}
