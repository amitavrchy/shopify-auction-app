import { hidesBids, priceNow } from "@card-auctions/core";
import { linkToken, myBids, prisma } from "@card-auctions/db";
import type { Bidder, Settlement, ShopContext } from "@card-auctions/db";
import type { MyBidsPage, Row } from "./myBids.types";
import { formatter, priceLabel } from "./pages.server";

export function invoiceText(s: Pick<Settlement, "status" | "collectUntil" | "dueAt" | "paidAt">, when: (at: Date) => string): string {
  return {
    COLLECTING: `Invoice comes ${when(s.collectUntil)}. Lots you win before then are added, so you pay shipping once.`,
    INVOICING: "Your invoice is being made. Reload in a minute.",
    INVOICED: s.dueAt ? `Pay by ${when(s.dueAt)}` : "Waiting for payment",
    PAID: s.paidAt ? `Paid ${when(s.paidAt)}` : "Paid", LAPSED: "Not paid in time", CANCELLED: "",
  }[s.status];
}

/** "My bids" as plain data, for the page inside customer accounts. */
export async function myBidsPage(ctx: ShopContext, bidder: Bidder | null): Promise<MyBidsPage> {
  const shopUrl = `https://${ctx.shop.domain}`;
  const page = { notice: null, sections: [], shopUrl: `${shopUrl}/apps/auction/me`, catalogUrl: `${shopUrl}/apps/auction` };
  if (!bidder) return page;
  const { money, when } = formatter(ctx);
  const { active, watched, invoices, offers, strikes } = await myBids(prisma, ctx.shop.id, bidder.id);
  const product = (a: { productHandle: string }) => `${shopUrl}/products/${encodeURIComponent(a.productHandle)}`;
  const bid = (a: (typeof active)[number]): Row => {
    const leading = a.leaderBidderId === bidder.id, hidden = hidesBids(a.format), mine = money(a.bids[0].maxAmount);
    return {
      id: a.id, title: a.title,
      text: `${hidden ? `${a.format === "OFFER" ? "Your offer" : "Your sealed bid"} ${mine}` : `Current bid ${money(a.currentPrice)}, your max ${mine}`}. Ends ${when(a.endsAt)}`,
      link: { label: hidden ? "Change" : leading ? "View" : "Bid again", href: product(a), main: !hidden && !leading },
    };
  };
  const invoice = (s: (typeof invoices)[number]): Row => {
    const total = s.total || s.items.reduce((sum, i) => sum + i.price, 0);
    return {
      id: s.id, title: s.items.map((i) => i.auction.title).join(", "),
      text: `${money(total, s.currency)}${s.total ? "" : " plus shipping"}. ${invoiceText(s, when)}`,
      ...(s.status === "INVOICED" && s.invoiceUrl ? { link: { label: "Pay invoice", href: s.invoiceUrl, main: true } } : {}),
    };
  };
  const open = active.filter((a) => !hidesBids(a.format));
  const sections = [
    { heading: "Offers for you", rows: offers.map((o): Row => ({
      id: o.id, title: o.auction.title, text: `${money(o.price)}, open until ${when(o.expiresAt)}`,
      link: { label: "See offer", href: `${shopUrl}/apps/auction/offer/${linkToken("offer", o.id)}`, main: true },
    })) },
    { heading: "To pay", rows: invoices.filter((s) => ["COLLECTING", "INVOICING", "INVOICED"].includes(s.status)).map(invoice) },
    { heading: "Outbid", rows: open.filter((a) => a.leaderBidderId !== bidder.id).map(bid) },
    { heading: "Sealed bids and offers", rows: active.filter((a) => hidesBids(a.format)).map(bid) },
    { heading: "Leading", rows: open.filter((a) => a.leaderBidderId === bidder.id).map(bid) },
    { heading: "Watching", rows: watched.map((a): Row => ({
      id: a.id, title: a.title, link: { label: "View", href: product(a) },
      text: `${priceLabel(a)} ${money(priceNow(a))}. ${a.status === "LIVE" ? `Ends ${when(a.endsAt)}` : `Opens ${when(a.startsAt)}`}`,
    })) },
    { heading: "Past wins", rows: invoices.filter((s) => s.status === "PAID" || s.status === "LAPSED").map(invoice) },
    { heading: "Strikes", rows: strikes.map((s): Row => ({ id: s.id, title: s.reason, text: when(s.createdAt) })) },
  ].filter((s) => s.rows.length);
  return {
    ...page, sections,
    notice: bidder.status === "BLOCKED" ? "You can't bid in this shop. Contact the shop if you think that is a mistake." : null,
  };
}
