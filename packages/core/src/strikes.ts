/** Subtracts calendar months in UTC, clamping to the last day of the month. */
export function monthsBefore(now: number, months: number): number {
  const date = new Date(now);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.getTime();
}

export function activeStrikes(
  strikes: { createdAt: number; clearedAt: number | null }[],
  windowMonths: number,
  now: number,
): number {
  const since = monthsBefore(now, windowMonths);
  return strikes.filter((s) => s.clearedAt === null && s.createdAt >= since).length;
}

export function shouldBlock(
  strikes: { createdAt: number; clearedAt: number | null }[],
  settings: { strikeThreshold: number; strikeWindowMonths: number },
  now: number,
): boolean {
  return activeStrikes(strikes, settings.strikeWindowMonths, now) >= settings.strikeThreshold;
}
