import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyBid, DEFAULT_INCREMENTS, increment } from "../src/index.ts";
import type { BidRow } from "../src/index.ts";
import { auction, T0 } from "./helpers.ts";

describe("any sequence of bids", () => {
  it("keeps the proxy bidding promises", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 20_000 }),
        fc.option(fc.integer({ min: 1, max: 60_000 }), { nil: null }),
        fc.array(
          fc.record({
            bidder: fc.constantFrom("A", "B", "C", "D"),
            max: fc.integer({ min: 0, max: 80_000 }),
            wait: fc.integer({ min: 0, max: 200_000 }),
          }),
          { maxLength: 40 },
        ),
        (startPrice, reservePrice, bids) => {
          let state = auction({ startPrice, currentPrice: startPrice, reservePrice });
          let now = T0;
          const rows: BidRow[] = [];
          const best = new Map<string, { max: number; order: number }>();
          bids.forEach(({ bidder, max, wait }, order) => {
            now += wait;
            const before = state;
            const result = applyBid(state, { bidderId: bidder, maxAmount: max }, DEFAULT_INCREMENTS, now);
            if (!result.ok) return;
            state = result.newState;
            rows.push(...result.bidRows);
            best.set(bidder, { max, order });

            expect(state.currentPrice).toBeGreaterThanOrEqual(before.currentPrice);
            expect(state.endsAt).toBeGreaterThanOrEqual(before.endsAt);
            expect(state.currentPrice).toBeLessThanOrEqual(state.leaderMaxBid!);
            expect(state.bidCount).toBe(rows.length);
            expect(state.version).toBe(before.version + 1);

            const ranked = [...best].sort((a, b) => b[1].max - a[1].max || a[1].order - b[1].order);
            expect(state.leaderBidderId).toBe(ranked[0][0]);
            expect(state.leaderMaxBid).toBe(ranked[0][1].max);
            const second = ranked[1]?.[1].max;
            const ceiling = Math.max(
              startPrice,
              second === undefined ? 0 : second + increment(second),
              reservePrice !== null && state.leaderMaxBid! >= reservePrice ? reservePrice : 0,
            );
            expect(state.currentPrice).toBeLessThanOrEqual(ceiling);
          });
        },
      ),
      { numRuns: 2_000 },
    );
  });
});
