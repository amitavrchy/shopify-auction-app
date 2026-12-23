import type { LoaderFunctionArgs } from "react-router";
import { hidesBids, priceNow } from "@card-auctions/core";
import { linkToken, prisma } from "@card-auctions/db";
import { button, esc, formatter, link, page, priceLabel } from "../lib/pages.server";
import { requireShopper } from "../lib/shopper.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop, customerId, bidder, liquid } = await requireShopper(request);
  if (!customerId) {
    return liquid(page(ctx, "My bids", `<p>Log in to see your bids.</p><p>${link("Log in", "/account/login?return_url=%2Fapps%2Fauction%2Fme")}</p>`));
  }
  const { money, when } = formatter(ctx);
  const none = `<p>You have not bid on anything yet.</p><p>${link("See auctions", "/apps/auction")}</p>`;
  if (!bidder) return liquid(page(ctx, "My bids", none));

  const bidderId = bidder.id;
  const [active, watched, invoices, offers, strikes] = await Promise.all([
    prisma.auction.findMany({
      where: { shopId: shop.id, status: "LIVE", bids: { some: { bidderId, retractedAt: null } } }, orderBy: { endsAt: "asc" }, take: 100,
      include: { bids: { where: { bidderId, retractedAt: null }, orderBy: { maxAmount: "desc" }, take: 1 } },
    }),
    prisma.auction.findMany({
      where: { shopId: shop.id, status: { in: ["SCHEDULED", "LIVE"] }, watches: { some: { bidderId } } }, orderBy: { endsAt: "asc" }, take: 100,
    }),
    prisma.settlement.findMany({
      where: { bidderId, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 50,
      include: { items: { include: { auction: { select: { title: true, productHandle: true } } } } },
    }),
    prisma.secondChanceOffer.findMany({
      where: { bidderId, status: "OFFERED", expiresAt: { gt: new Date() } }, include: { auction: { select: { title: true } } },
    }),
    prisma.strike.findMany({ where: { bidderId, clearedAt: null }, orderBy: { createdAt: "desc" } }),
  ]);
  const rows = (items: string[]) => `<ul class="ca-rows">${items.join("")}</ul>`;
  const lot = (l: { title: string; productHandle: string }) => `<a href="/products/${esc(l.productHandle)}" class="ca-link">${esc(l.title)}</a>`;
  const hidden = active.filter((a) => hidesBids(a.format));
  const open = active.filter((a) => !hidesBids(a.format));
  const leading = open.filter((a) => a.leaderBidderId === bidderId);
  const outbid = open.filter((a) => a.leaderBidderId !== bidderId);
  const hiddenRow = (a: (typeof active)[number]) => `<li data-ca-lot="${a.id}"><div>${lot(a)}<br>${a.format === "OFFER" ? "Your offer" : "Your sealed bid"} ${
    esc(money(a.bids[0].maxAmount))}<br><span class="ca-num" data-ca="time">Ends ${esc(when(a.endsAt))}</span></div>${link("Change", `/products/${a.productHandle}`)}</li>`;
  const bidRow = (a: (typeof active)[number]) => `<li data-ca-lot="${a.id}"><div>${lot(a)}<br><span class="ca-num" data-ca="price">Current bid ${
    esc(money(a.currentPrice))}</span>, your max ${esc(money(a.bids[0].maxAmount))}<br><span class="ca-num" data-ca="time">Ends ${esc(when(a.endsAt))}</span></div>${
    link(a.leaderBidderId === bidderId ? "View" : "Bid again", `/products/${a.productHandle}`)}</li>`;
  const invoiceRow = (s: (typeof invoices)[number]) => {
    const total = s.total || s.items.reduce((sum, i) => sum + i.price, 0);
    const state = {
      COLLECTING: `Invoice comes ${when(s.collectUntil)}. Lots you win before then are added, so you pay shipping once.`,
      INVOICING: "Your invoice is being made. Reload in a minute.",
      INVOICED: s.dueAt ? `Pay by ${when(s.dueAt)}` : "Waiting for payment",
      PAID: s.paidAt ? `Paid ${when(s.paidAt)}` : "Paid", LAPSED: "Not paid in time", CANCELLED: "",
    }[s.status];
    const action = s.status === "COLLECTING"
      ? button("Pay now", "/apps/auction/pay-now", { done: "Your invoice is being made. You get it by email in a minute." })
      : s.status === "INVOICED" && s.invoiceUrl ? link("Pay invoice", s.invoiceUrl) : "";
    return `<li><div>${s.items.map((i) => `${lot(i.auction)}${s.items.length > 1 ? ` ${esc(money(i.price, s.currency))}` : ""}`).join("<br>")}<br>${esc(state)}</div><span class="ca-num">${
      esc(money(total, s.currency))}${s.total ? "" : " plus shipping"}</span>${action}</li>`;
  };
  const toPay = invoices.filter((s) => ["COLLECTING", "INVOICING", "INVOICED"].includes(s.status));
  const past = invoices.filter((s) => s.status === "PAID" || s.status === "LAPSED");
  const body = [
    bidder.status === "BLOCKED" ? `<p class="ca-note">You can't bid in this shop. Contact the shop if you think that is a mistake.</p>` : "",
    offers.length ? `<h2>Offers for you</h2>${rows(offers.map((o) => `<li><div>${esc(o.auction.title)}<br>${esc(money(o.price))}, open until ${
      esc(when(o.expiresAt))}</div>${link("See offer", `/apps/auction/offer/${linkToken("offer", o.id)}`)}</li>`))}` : "",
    toPay.length ? `<h2>To pay</h2>${rows(toPay.map(invoiceRow))}` : "",
    outbid.length ? `<h2>Outbid</h2>${rows(outbid.map(bidRow))}` : "",
    hidden.length ? `<h2>Sealed bids and offers</h2>${rows(hidden.map(hiddenRow))}` : "",
    leading.length ? `<h2>Leading</h2>${rows(leading.map(bidRow))}` : "",
    watched.length ? `<h2>Watching</h2>${rows(watched.map((a) => `<li data-ca-lot="${a.id}"><div>${lot(a)}<br><span class="ca-num" data-ca="price">${
      priceLabel(a)} ${esc(money(priceNow(a)))}</span><br><span class="ca-num" data-ca="time">${a.status === "LIVE" ? "Ends" : "Opens"} ${
      esc(when(a.status === "LIVE" ? a.endsAt : a.startsAt))}</span></div>${
      button("Stop watching", "/apps/auction/watch", { body: { auctionId: a.id, on: false }, reload: true })}</li>`))}` : "",
    past.length ? `<h2>Past wins</h2>${rows(past.map(invoiceRow))}` : "",
    strikes.length ? `<h2>Strikes</h2><p>Unpaid wins add a strike. ${ctx.settings.strikeThreshold} strikes in ${
      ctx.settings.strikeWindowMonths} months stop you from bidding.</p>${rows(strikes.map((s) => `<li><div>${esc(s.reason)}</div><span>${
      esc(when(s.createdAt))}</span></li>`))}` : "",
  ].join("");
  return liquid(page(ctx, "My bids", body || none));
};
