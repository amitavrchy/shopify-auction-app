import { formatMoney, parseVideo, priceNow } from "@card-auctions/core";
import type { Auction, ShopContext } from "@card-auctions/db";

/** For text inside HTML that Shopify also runs as Liquid: braces must not start a tag. */
export const esc = (text: unknown) => String(text ?? "").replace(/[&<>"'{}%]/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `<style>
.ca-page{max-width:1100px;margin:0 auto;padding:32px 20px 64px}
.ca-page h1{margin:0 0 8px}.ca-page h2{margin:40px 0 16px}
.ca-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,210px),1fr));gap:24px 20px;list-style:none;margin:0;padding:0}
.ca-card a{color:inherit;text-decoration:none;display:block}
.ca-card img,.ca-noimg{display:block;width:100%;aspect-ratio:3/4;object-fit:contain;background:rgba(128,128,128,.1);border-radius:6px}
.ca-card strong,.ca-card span{display:block;margin-top:6px;overflow-wrap:anywhere}
.ca-num{font-variant-numeric:tabular-nums}
.ca-rows{list-style:none;margin:0;padding:0}
.ca-rows li{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;justify-content:space-between;padding:14px 0;border-top:1px solid rgba(128,128,128,.3)}
.ca-rows li>div{min-width:0;flex:1 1 240px}
.ca-btn{font:inherit;cursor:pointer;display:inline-block;padding:10px 18px;border-radius:6px;border:1px solid currentColor;background:none;color:inherit;text-decoration:none}
.ca-btn[disabled]{opacity:.5;cursor:default}
.ca-note{padding:12px 16px;border:1px solid currentColor;border-radius:6px}
.ca-foot{margin-top:56px;font-size:13px;opacity:.7}
.ca-video{position:relative;aspect-ratio:16/9;margin:24px 0}.ca-video iframe{position:absolute;inset:0;width:100%;height:100%;border:0;border-radius:6px}
</style>`;

/** Buttons with data-post send JSON to one of our own routes and follow the answer. */
const SCRIPT = `<script>
document.addEventListener("click", async function (event) {
  var button = event.target.closest("[data-post]");
  if (!button) return;
  button.disabled = true;
  var note = document.getElementById("ca-message");
  try {
    var response = await fetch(button.dataset.post, { method: "POST", headers: { "Content-Type": "application/json" }, body: button.dataset.body || "{}" });
    var result = await response.json();
    if (result.invoiceUrl) { location.href = result.invoiceUrl; return; }
    if (result.ok && button.dataset.reload) { location.reload(); return; }
    note.textContent = result.message || (result.ok ? button.dataset.done : button.dataset.failed) || "Something went wrong. Try again.";
    if (!result.ok) button.disabled = false;
  } catch (error) {
    note.textContent = "Something went wrong. Check your connection and try again.";
    button.disabled = false;
  }
  note.hidden = false;
  note.focus();
});
</script>`;

export function page(ctx: ShopContext, title: string, body: string): string {
  const brand = ctx.can("NO_BRANDING") ? "" : `<p class="ca-foot">Auctions powered by Card Auctions</p>`;
  return `${STYLE}<div class="ca-page"><h1>${esc(title)}</h1>
<p id="ca-message" class="ca-note" role="status" tabindex="-1" hidden></p>${body}${brand}</div>{% raw %}${SCRIPT}{% endraw %}`;
}

export const button = (label: string, path: string, options: { body?: object; done?: string; reload?: boolean; failed?: string } = {}) =>
  `<button type="button" class="ca-btn" data-post="${esc(path)}"${options.body ? ` data-body="${esc(JSON.stringify(options.body))}"` : ""}${
    options.done ? ` data-done="${esc(options.done)}"` : ""}${options.failed ? ` data-failed="${esc(options.failed)}"` : ""}${
    options.reload ? ` data-reload="1"` : ""}>${esc(label)}</button>`;
/** The class comes last: the library adds a slash to links that end with their address. */
export const link = (label: string, href: string) => `<a href="${esc(href)}" class="ca-btn">${esc(label)}</a>`;

/** Twitch only plays inside a page whose address it is told; Liquid knows the shop's own. */
export function video(address: string): string {
  const v = parseVideo(address);
  if (!v) return "";
  const src = v.kind === "youtube" ? `https://www.youtube-nocookie.com/embed/${v.id}`
    : `https://player.twitch.tv/?${v.kind === "twitch-channel" ? "channel" : "video"}=${v.id}&amp;autoplay=false&amp;parent={{ request.host }}`;
  return `<div class="ca-video"><iframe src="${src}" title="Live video" allow="fullscreen; picture-in-picture; encrypted-media" allowfullscreen loading="lazy"></iframe></div>`;
}

export const formatter = (ctx: ShopContext) => ({
  money: (n: number, currency = ctx.shop.currency) => formatMoney(n, currency),
  when: (at: Date) => new Intl.DateTimeFormat("en-US", {
    timeZone: ctx.shop.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(at),
});

/** The same words as the theme extension's script uses. */
export const priceLabel = (lot: Pick<Auction, "format" | "status" | "bidCount">) =>
  lot.format === "OFFER" ? "Offers from" : lot.format === "SEALED" ? "Sealed bids from" : lot.format === "FALLING" ? "Price now"
    : lot.status === "SCHEDULED" ? "Starts at" : lot.bidCount ? "Current bid" : "Starting bid";
/** The theme extension's script finds data-ca-lot and keeps price and time current. */
export function card(ctx: ShopContext, lot: Auction): string {
  const { money, when } = formatter(ctx);
  const upcoming = lot.status === "SCHEDULED";
  return `<li class="ca-card" data-ca-lot="${esc(lot.id)}"><a href="/products/${esc(lot.productHandle)}" class="ca-link">
${lot.imageUrl ? `<img src="${esc(lot.imageUrl)}" alt="" loading="lazy">` : `<span class="ca-noimg"></span>`}
<strong>${lot.lotNumber ? `Lot ${lot.lotNumber}: ` : ""}${esc(lot.title)}</strong>
<span class="ca-num" data-ca="price">${priceLabel(lot)} ${esc(money(priceNow(lot)))}</span>
<span class="ca-num" data-ca="time">${upcoming ? "Opens" : "Ends"} ${esc(when(upcoming ? lot.startsAt : lot.endsAt))}</span></a></li>`;
}
export const grid = (cards: string[]) => `<ul class="ca-grid">${cards.join("")}</ul>`;
