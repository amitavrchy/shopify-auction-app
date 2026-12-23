/** End time of each lot, in lot order. Lot i ends at first + i * stagger. */
export function staggerEndTimes(firstLotEndsAt: number, staggerSeconds: number, lots: number): number[] {
  if (!Number.isInteger(staggerSeconds) || staggerSeconds < 0) {
    throw new RangeError("staggerSeconds must be a non-negative integer");
  }
  return Array.from({ length: lots }, (_, i) => firstLotEndsAt + i * staggerSeconds * 1000);
}
