import { formatMoney } from "@card-auctions/core";

export type Lot = { title: string; imageUrl: string | null; url: string; price?: number };
export type Content = {
  subject: string;
  heading: string;
  lines: string[];
  lots?: Lot[];
  rows?: [string, string][];
  button?: { label: string; url: string };
  /** Shown as written, in a fixed-width font. */
  pre?: string;
  unsubscribeUrl?: string;
};
export type Brand = { shopName: string; showPoweredBy: boolean; currency: string; timezone: string };

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function render(content: Content, brand: Brand): { subject: string; html: string; text: string } {
  const money = (amount: number) => formatMoney(amount, brand.currency);
  const lots = content.lots ?? [];
  const rows = content.rows ?? [];
  const cell = "padding:12px 0;border-top:1px solid #e3e3e3;vertical-align:middle";
  const html = `<!doctype html><html><body style="margin:0;background:#fff;color:#1f1f1f;font:16px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%"><tr><td align="center" style="padding:32px 20px"><table role="presentation" width="100%" style="max-width:520px;text-align:left">
<tr><td style="font-weight:600;padding-bottom:24px">${esc(brand.shopName)}</td></tr>
<tr><td><h1 style="font-size:24px;line-height:1.25;margin:0 0 12px">${esc(content.heading)}</h1>
${content.lines.map((l) => `<p style="margin:0 0 12px">${esc(l)}</p>`).join("")}</td></tr>
${lots.length ? `<tr><td><table role="presentation" width="100%" style="border-collapse:collapse;margin:12px 0">${lots.map((l) => `<tr>
<td width="64" style="${cell}">${l.imageUrl ? `<img src="${esc(l.imageUrl)}" width="52" alt="" style="display:block;border-radius:4px">` : ""}</td>
<td style="${cell}"><a href="${esc(l.url)}" style="color:#1f1f1f">${esc(l.title)}</a></td>
<td align="right" style="${cell};white-space:nowrap">${l.price === undefined ? "" : esc(money(l.price))}</td></tr>`).join("")}</table></td></tr>` : ""}
${rows.length ? `<tr><td><table role="presentation" width="100%" style="margin:0 0 12px">${rows.map(([k, v]) => `<tr><td style="padding:4px 0">${esc(k)}</td><td align="right" style="padding:4px 0">${esc(v)}</td></tr>`).join("")}</table></td></tr>` : ""}
${content.pre ? `<tr><td><pre style="white-space:pre-wrap;font-size:13px">${esc(content.pre)}</pre></td></tr>` : ""}
${content.button ? `<tr><td style="padding:12px 0"><a href="${esc(content.button.url)}" style="display:inline-block;background:#1f1f1f;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:600">${esc(content.button.label)}</a></td></tr>` : ""}
<tr><td style="padding-top:28px;font-size:13px;color:#6b6b6b">${brand.showPoweredBy ? "Auctions powered by Card Auctions" : ""}
${content.unsubscribeUrl ? ` <a href="${esc(content.unsubscribeUrl)}" style="color:#6b6b6b">Stop outbid and ending-soon emails from this shop</a>` : ""}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    content.heading, "", ...content.lines, "",
    ...lots.map((l) => `- ${l.title}${l.price === undefined ? "" : `: ${money(l.price)}`} ${l.url}`),
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(content.pre ? ["", content.pre] : []),
    ...(content.button ? ["", `${content.button.label}: ${content.button.url}`] : []),
    "", brand.shopName, ...(brand.showPoweredBy ? ["Auctions powered by Card Auctions"] : []),
    ...(content.unsubscribeUrl ? [`Stop outbid and ending-soon emails: ${content.unsubscribeUrl}`] : []),
  ].join("\n");
  return { subject: content.subject, html, text };
}

export function formatTime(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}
