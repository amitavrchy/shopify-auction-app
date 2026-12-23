import { describe, expect, it } from "vitest";
import { fromZoned, toZoned } from "../src/index.ts";

const iso = (n: number | null) => (n === null ? null : new Date(n).toISOString());

describe("shop time zone", () => {
  it.each([
    ["2026-12-25", "18:30", "Asia/Dhaka", "2026-12-25T12:30:00.000Z"],
    ["2026-07-01", "09:00", "America/New_York", "2026-07-01T13:00:00.000Z"],
    ["2026-01-01", "00:00", "UTC", "2026-01-01T00:00:00.000Z"],
    // 01:30 happens twice when clocks go back: the first one.
    ["2026-11-01", "01:30", "America/New_York", "2026-11-01T05:30:00.000Z"],
    // 02:30 is skipped when clocks go forward: 03:30.
    ["2026-03-08", "02:30", "America/New_York", "2026-03-08T07:30:00.000Z"],
    ["2026-03-08", "03:00", "America/New_York", "2026-03-08T07:00:00.000Z"],
  ])("%s %s in %s", (date, time, zone, expected) => {
    expect(iso(fromZoned(date, time, zone))).toBe(expected);
  });
  it("refuses text that is not a date or time", () => {
    expect(fromZoned("2026-02-30", "10:00", "UTC")).toBeNull();
    expect(fromZoned("2026-02-20", "24:00", "UTC")).toBeNull();
    expect(fromZoned("", "", "UTC")).toBeNull();
  });
  it("reads back what it wrote", () => {
    const at = fromZoned("2026-10-05", "23:45", "Australia/Lord_Howe")!;
    expect(toZoned(at, "Australia/Lord_Howe")).toEqual({ date: "2026-10-05", time: "23:45" });
  });
});
