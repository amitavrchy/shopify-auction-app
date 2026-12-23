import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { formatMoney, fromZoned, hidesBids, priceNow, toZoned } from "@card-auctions/core";
import {
  acceptOffer, cancelAuction, changeBidder, createAuction, dbNow, extendAuction, getShopContext, inTransaction, monthlyAuctionsUsed, prisma,
  relistAuction, retractBid, RuleError, saveShopSettings, scheduleAuction,
} from "@card-auctions/db";
import { FORMATS, readAuctionForm } from "../lib/auctionForm";
import { fieldValue, readSettingsForm, SETTINGS_FORM } from "../lib/fields";
import { formatter } from "../lib/pages.server";
import { requireWooKey, wooId } from "../lib/woo.server";

/** Everything the plugin's admin pages show, already in words. The plugin only draws it. */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shopId } = await requireWooKey(request);
  const ctx = await getShopContext(prisma, shopId);
  const { shop, settings } = ctx;
  const { money, when } = formatter(ctx);
  const now = await dbNow(prisma);
  const [auctions, bidders, invoices, offers, used] = await Promise.all([
    prisma.auction.findMany({ where: { shopId }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.bidder.findMany({ where: { shopId }, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.settlement.findMany({
      where: { shopId }, orderBy: { createdAt: "desc" }, take: 100,
      include: { bidder: true, items: { include: { auction: { select: { title: true } } } } },
    }),
    prisma.bid.findMany({
      where: { retractedAt: null, kind: "MANUAL", auction: { shopId, format: "OFFER", status: "LIVE" } }, orderBy: { maxAmount: "desc" }, take: 100,
      include: { bidder: true, auction: { select: { title: true } } },
    }),
    monthlyAuctionsUsed(prisma, shopId, shop.timezone, now),
  ]);
  const number = (id: string) => (id.startsWith("gid://") ? Number(id.split("/").pop()) : null);
  const outcome = { SOLD: "Sold", BOUGHT_NOW: "Bought now", RESERVE_NOT_MET: "Reserve not met", NO_BIDS: "No bids", UNSOLD: "Not sold" };
  return Response.json({
    ok: true, engineUrl: (process.env.ENGINE_PUBLIC_URL ?? "").replace(/\/$/, ""),
    shop: { domain: shop.domain, currency: shop.currency, timezone: shop.timezone, plan: shop.plan },
    usage: { used, limit: ctx.platform.plans[shop.plan].monthlyAuctionLimit },
    formats: Object.entries(FORMATS).filter(([f]) => f === "ENGLISH" || ctx.can("FORMATS")).map(([value, f]) => ({ value, label: f.label, about: f.about })),
    defaults: { starts: toZoned(now.getTime(), shop.timezone), ends: toZoned(now.getTime() + 7 * 86_400_000, shop.timezone) },
    settings: SETTINGS_FORM.map((g) => ({
      ...g, fields: g.fields.filter((f) => !f.path.startsWith("discord")).map((f) => ({ ...f, value: fieldValue(settings, f, shop.currency) })),
    })),
    auctions: auctions.map((a) => {
      const open = a.status === "LIVE" || a.status === "SCHEDULED";
      const unsold = a.status === "CANCELLED" || (a.status === "ENDED" && a.outcome !== "SOLD" && a.outcome !== "BOUGHT_NOW");
      return {
        id: a.id, title: a.title, productId: number(a.productId), format: FORMATS[a.format].label,
        status: a.outcome ? outcome[a.outcome] : a.status.charAt(0) + a.status.slice(1).toLowerCase(),
        price: hidesBids(a.format) && a.hammerPrice === null ? `From ${money(a.startPrice)}` : money(a.hammerPrice ?? priceNow(a, now.getTime())),
        bids: a.bidCount, starts: when(a.startsAt), ends: when(a.endsAt), test: a.isTest,
        actions: [...(open ? ["cancel", "extend"] : []), ...(unsold ? ["relist"] : [])],
      };
    }),
    offers: offers.map((b) => ({ id: b.id, title: b.auction.title, amount: money(b.maxAmount), bidder: b.bidder.handle, at: when(b.createdAt) })),
    bidders: bidders.map((b) => ({
      id: b.id, handle: b.handle, customerId: number(b.customerId), status: b.status, strikes: b.strikeCount, highValue: b.approvedHighValue,
    })),
    invoices: invoices.map((s) => ({
      id: s.id, orderId: s.draftOrderId ? number(s.draftOrderId) : null, bidder: s.bidder.handle, lots: s.items.map((i) => i.auction.title).join(", "),
      total: formatMoney(s.total || s.items.reduce((sum, i) => sum + i.price, 0), s.currency), status: s.status, due: s.dueAt ? when(s.dueAt) : null,
    })),
  }, { headers: { "Cache-Control": "no-store" } });
};

const isTimezone = (value: string) => {
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: value }));
  } catch {
    return false;
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shopId } = await requireWooKey(request);
  const { shop, settings } = await getShopContext(prisma, shopId);
  const form = await request.formData();
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const done = (message: string) => Response.json({ ok: true, message });
  const refuse = (message: string, fields: Record<string, string> = {}) => Response.json({ ok: false, message, fields }, { status: 422 });
  const id = text("id");
  try {
    switch (form.get("intent")) {
      case "connect": {
        if (!/^[A-Z]{3}$/.test(text("currency"))) return refuse("The store has no valid currency.");
        const timezone = isTimezone(text("timezone")) ? text("timezone") : "UTC";
        await prisma.shop.update({ where: { id: shopId }, data: { currency: text("currency"), timezone } });
        return done("Connected");
      }
      case "settings": {
        const { errors } = await saveShopSettings(prisma, shopId, {
          ...readSettingsForm(form, settings, shop.currency), discordEvents: settings.discordEvents,
        });
        return Object.keys(errors).length ? refuse("Check the marked fields.", errors) : done("Settings saved");
      }
      case "create": {
        const productNumber = text("productId"), variantNumber = text("variantId") || productNumber;
        if (![productNumber, variantNumber].every((n) => /^[1-9]\d*$/.test(n)) || !text("title") || !text("handle")) return refuse("Choose a product.");
        // The reader checks the shape of a Shopify ID; the stored one says where it is really from.
        form.set("variantId", `gid://shopify/ProductVariant/${variantNumber}`);
        const { input, errors } = readAuctionForm(form, shop, settings, (await dbNow(prisma)).getTime());
        if (Object.keys(errors).length) return refuse(Object.values(errors)[0], errors);
        await inTransaction(prisma, (tx) => createAuction(tx, shopId, {
          ...input, variantId: wooId("ProductVariant", variantNumber), productId: wooId("Product", productNumber), productHandle: text("handle"),
          title: text("title").slice(0, 255), imageUrl: /^https?:\/\//.test(text("imageUrl")) ? text("imageUrl") : null,
        }, { schedule: true }));
        return done("Auction scheduled");
      }
      case "cancel":
        await cancelAuction(prisma, shopId, id);
        return done("Auction cancelled");
      case "extend": {
        const at = fromZoned(text("endsDate"), text("endsTime"), shop.timezone);
        if (at === null) return refuse("Enter a date, and a time such as 18:30.");
        await extendAuction(prisma, shopId, id, new Date(at));
        return done("End time changed");
      }
      case "relist":
        await inTransaction(prisma, async (tx) => scheduleAuction(tx, await relistAuction(tx, shopId, id)));
        return done("Listed again for the same length of time");
      case "accept":
        await acceptOffer(prisma, shopId, id);
        return done("Offer accepted");
      case "decline":
        await retractBid(prisma, shopId, id, "Offer declined");
        return done("Offer declined");
      case "block":
      case "unblock":
        await changeBidder(prisma, shopId, id, { status: form.get("intent") === "block" ? "BLOCKED" : "ACTIVE" });
        return done(form.get("intent") === "block" ? "Bidder blocked" : "Bidder can bid again");
      case "approve":
        await changeBidder(prisma, shopId, id, { approvedHighValue: true });
        return done("Bidder approved for high-value lots");
      default:
        return refuse("Unknown action.");
    }
  } catch (error) {
    if (error instanceof RuleError) return refuse(error.message);
    throw error;
  }
};
