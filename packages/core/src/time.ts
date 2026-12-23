/** Wall-clock date and time in an IANA time zone, for form fields. */
export function toZoned(at: number, timezone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/**
 * The instant at which clocks in `timezone` show this date and time, or null when the
 * text is not a real date. A time skipped by daylight saving moves forward by the gap;
 * one that happens twice is read as the first.
 */
export function fromZoned(date: string, time: string, timezone: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(asUtc) || new Date(asUtc).toISOString().slice(0, 10) !== date) return null;
  const offsetAt = (at: number) => {
    const z = toZoned(at, timezone);
    return Date.parse(`${z.date}T${z.time}:00Z`) - Math.floor(at / 60_000) * 60_000;
  };
  // The offset a day before and a day after covers any change close to this time.
  const offsets = [offsetAt(asUtc - 86_400_000), offsetAt(asUtc + 86_400_000)];
  const candidates = offsets.map((o) => asUtc - o);
  const exact = candidates.filter((c) => {
    const z = toZoned(c, timezone);
    return z.date === date && z.time === time;
  });
  return exact.length ? Math.min(...exact) : candidates[0];
}
