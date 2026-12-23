import { fromZoned, parseDecimal } from "@card-auctions/core";

export function readEventForm(form: FormData, timezone: string, now: number) {
  const errors: Record<string, string> = {};
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const at = (name: string) => {
    const value = fromZoned(text(`${name}Date`), text(`${name}Time`), timezone);
    if (value === null) errors[`${name}Time`] = "Enter a date, and a time such as 18:30.";
    return new Date(value ?? now);
  };
  const stagger = text("staggerSeconds") || "60";
  if (!/^\d{1,4}$/.test(stagger)) errors.staggerSeconds = "Enter 0 to 3600 seconds.";
  const premium = text("premium") ? parseDecimal(text("premium"), "USD") : 0;
  if (premium === null) errors.premium = "Enter a percentage such as 10 or 12.5.";
  const title = text("title").slice(0, 200);
  if (!title) errors.title = "Give the event a title.";
  const input = {
    title, description: text("description").slice(0, 5_000) || null,
    startsAt: at("starts"), firstLotEndsAt: at("ends"),
    staggerSeconds: Number(stagger) || 0, buyersPremiumBps: premium ?? 0, isTest: form.has("isTest"),
  };
  return { input, errors };
}
