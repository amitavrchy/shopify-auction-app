import { currencyDigits, feeBps, formatMoney, hidesBids, priceNow, settlementTotals, usageFee } from "@card-auctions/core";
import {
  customerData, decrypt, enqueue, getShopContext, lapseSettlement, linkToken, markInvoiced, markPaid, reportOutsideSale, settleWin,
} from "@card-auctions/db";
import type { Db, JobType, OutboxJob, ShopContext } from "@card-auctions/db";
import type { UsdRate } from "../fx.ts";
import type { PostDiscord } from "../notify/discord.ts";
import type { SendWebhook } from "../notify/webhook.ts";
import type { SendEmail } from "../notify/email.ts";
import { formatTime, render } from "../notify/templates.ts";
import type { Content, Lot } from "../notify/templates.ts";
import type { Handler, Handlers } from "../outbox.ts";
import { ShopifyUserError } from "../shopify/api.ts";
import type { LotMetafield, ShopifyApi } from "../shopify/api.ts";

export type HandlerDeps = {
  db: Db; shopify: ShopifyApi; sendEmail: SendEmail; postDiscord: PostDiscord; usdRate: UsdRate;
  sendWebhook: SendWebhook;
};
const WEBHOOK_TRIES = 6;
type Payload = Record<string, string | boolean | string[] | undefined>;

export function createHandlers({ db, shopify, sendEmail, postDiscord, usdRate, sendWebhook }: HandlerDeps): Handlers {
  const payloadOf = (job: OutboxJob) => job.payload as Payload;
  const lotUrl = (ctx: ShopContext, handle: string) => `https://${ctx.shop.domain}/products/${handle}`;
  const pageUrl = (ctx: ShopContext, path: string) => `https://${ctx.shop.domain}/apps/auction${path}`;
  const asLot = (ctx: ShopContext, a: { title: string; imageUrl: string | null; productHandle: string }, price?: number): Lot =>
    ({ title: a.title, imageUrl: a.imageUrl, url: lotUrl(ctx, a.productHandle), price });

  async function mail(ctx: ShopContext, to: string, shopName: string, replyTo: string, content: Content) {
    const brand = {
      shopName, currency: ctx.shop.currency, timezone: ctx.shop.timezone, showPoweredBy: !ctx.can("NO_BRANDING"),
    };
    await sendEmail({
      to, replyTo, fromName: ctx.settings.senderName || shopName, unsubscribeUrl: content.unsubscribeUrl,
      ...render(content, brand),
    });
  }
  /** Bidder emails are read from Shopify when needed and never stored here. */
  async function mailBidder(ctx: ShopContext, bidderId: string, content: Content) {
    const bidder = await db.bidder.findUnique({ where: { id: bidderId } });
    if (!bidder?.customerId.startsWith("gid://")) return; // erased at the customer's request
    const [info, customer] = await Promise.all([
      shopify.shopInfo(ctx.shop.domain), shopify.customer(ctx.shop.domain, bidder.customerId),
    ]);
    if (customer?.email) await mail(ctx, customer.email, info.name, info.email, content);
  }
  async function mailMerchant(ctx: ShopContext, content: Content) {
    const info = await shopify.shopInfo(ctx.shop.domain);
    await mail(ctx, info.email, info.name, info.email, content);
  }

  const settlementOf = (job: OutboxJob) => db.settlement.findUnique({
    where: { id: String(payloadOf(job).settlementId) }, include: { bidder: true, items: { include: { auction: true } } },
  });
  type FullSettlement = NonNullable<Awaited<ReturnType<typeof settlementOf>>>;
  const lotsOf = (ctx: ShopContext, s: FullSettlement) => s.items.map((i) => asLot(ctx, i.auction, i.price));
  function totalsRows(s: FullSettlement): [string, string][] {
    const money = (n: number) => formatMoney(n, s.currency);
    return [
      ...(s.buyersPremium ? [["Buyer's premium", money(s.buyersPremium)] as [string, string]] : []),
      ["Shipping", money(s.shipping)], ["Total before tax", money(s.total)],
    ];
  }

  const withAuction = (run: (ctx: ShopContext, a: NonNullable<Awaited<ReturnType<typeof findAuction>>>, p: Payload) => Promise<void>): Handler =>
    async (job) => {
      const auction = await findAuction(String(payloadOf(job).auctionId));
      if (auction) await run(await getShopContext(db, job.shopId), auction, payloadOf(job));
    };
  const findAuction = (id: string) => db.auction.findUnique({ where: { id } });
  const withSettlement = (run: (ctx: ShopContext, s: FullSettlement, p: Payload) => Promise<void>): Handler =>
    async (job) => {
      const settlement = await settlementOf(job);
      if (settlement) await run(await getShopContext(db, job.shopId), settlement, payloadOf(job));
    };

  /**
   * The metafield always follows the database, whatever order jobs run in: an open
   * lot first, else a sold lot that is not paid yet, else nothing.
   */
  async function lotState(shopId: string, productId: string): Promise<LotMetafield | null> {
    const open = await db.auction.findFirst({ where: { shopId, productId, status: { in: ["SCHEDULED", "LIVE"] } } });
    if (open) {
      return { auctionId: open.id, status: open.status, endsAt: open.endsAt.toISOString(), winnerCustomerId: null };
    }
    const sold = await db.auction.findFirst({
      where: { shopId, productId, status: "ENDED", outcome: { in: ["SOLD", "BOUGHT_NOW"] } },
      orderBy: { closedAt: "desc" }, include: { settlementItems: { where: { active: true }, include: { settlement: true } } },
    });
    if (!sold || sold.settlementItems.some((i) => i.settlement.status === "PAID")) return null;
    const winner = sold.winnerBidderId
      ? await db.bidder.findUnique({ where: { id: sold.winnerBidderId } }) : null;
    return {
      auctionId: sold.id, status: "ENDED", endsAt: sold.endsAt.toISOString(),
      // Null while a second-chance offer is open: reserved, but for nobody yet.
      winnerCustomerId: winner?.customerId ?? null,
    };
  }

  const discord = (color: number, title: (money: string) => string, describe: (ctx: ShopContext, a: NonNullable<Awaited<ReturnType<typeof findAuction>>>) => string) =>
    withAuction(async (ctx, a) => {
      if (!ctx.can("DISCORD") || !ctx.settings.discordWebhookUrl) return;
      await postDiscord(decrypt(ctx.settings.discordWebhookUrl), {
        title: title(a.title).slice(0, 256), url: lotUrl(ctx, a.productHandle), description: describe(ctx, a), color,
        ...(a.imageUrl ? { image: { url: a.imageUrl } } : {}),
      });
    });

  const handlers: Record<JobType, Handler> = {
    SET_LOT_METAFIELD: withAuction(async (ctx, a) => {
      const state = await lotState(a.shopId, a.productId);
      const details = state && state.status !== "ENDED"
        ? await db.lotDetails.findUnique({ where: { auctionId: state.auctionId } }) : null;
      await shopify.setLotState(ctx.shop.domain, a.productId, state, Object.fromEntries(
        Object.entries({
          grader: details?.grader, grade: details?.grade, cert_number: details?.certNumber, condition: details?.condition,
          year: details?.year, set_name: details?.setName, card_number: details?.cardNumber,
        }).filter((e): e is [string, string] => !!e[1]),
      ));
      // Only now, with the checkout guard in place, may shoppers see an imported product.
      if (state && a.publishProduct) {
        await shopify.publishToOnlineStore(ctx.shop.domain, a.productId);
        await db.auction.update({ where: { id: a.id }, data: { publishProduct: false } });
      }
    }),
    SETTLE_WIN: (job) => settleWin(db, String(payloadOf(job).auctionId)),

    CREATE_INVOICE: withSettlement(async (ctx, s) => {
      if (s.status !== "INVOICING") return;
      const { shop, settings } = ctx;
      const totals = settlementTotals(s.items, settings.shipping);
      if (!s.draftOrderId) {
        // A crash after creating the draft order must not create a second one.
        const draft = (await shopify.findDraftOrder(shop.domain, s.id)) ??
          (await shopify.createDraftOrder(shop.domain, {
            settlementId: s.id, customerId: s.bidder.customerId, currency: s.currency,
            lots: s.items.map((i) => ({ variantId: i.auction.variantId, price: i.price })),
            premiums: totals.premiumLines.map((p) => ({
              title: `Buyer's premium (${p.bps / 100}%)`, amount: p.amount, taxable: settings.premiumTaxable,
            })),
            shipping: { title: settings.shipping.title, amount: totals.shipping },
            reserveInventoryUntil: new Date(Date.now() + settings.paymentDeadlineHours * 3_600_000),
          }));
        await db.settlement.update({
          where: { id: s.id },
          data: {
            draftOrderId: draft.id, draftOrderName: draft.name, invoiceUrl: draft.invoiceUrl,
            subtotal: totals.subtotal, buyersPremium: totals.buyersPremium, shipping: totals.shipping, total: totals.total,
          },
        });
      }
      await db.outboxJob.createMany({
        data: [{ shopId: s.shopId, type: "SEND_INVOICE", payload: { settlementId: s.id }, dedupeKey: `SEND_INVOICE:${s.id}` }],
        skipDuplicates: true,
      });
    }),
    SEND_INVOICE: withSettlement(async ({ shop, settings }, s) => {
      if (s.status !== "INVOICING" || !s.draftOrderId) return;
      const due = new Date(Date.now() + settings.paymentDeadlineHours * 3_600_000);
      const url = await shopify.sendInvoice(
        shop.domain, s.draftOrderId, `Thank you for bidding. Please pay by ${formatTime(due, shop.timezone)}.`,
      );
      await markInvoiced(db, s.id, url ?? s.invoiceUrl);
    }),
    DELETE_DRAFT_ORDER: withSettlement(async (ctx, s, p) => {
      const { domain } = ctx.shop;
      if (p.lapse && (s.status !== "INVOICED" || !s.dueAt || s.dueAt > new Date())) return;
      const draft = s.draftOrderId ? await shopify.draftOrderStatus(domain, s.draftOrderId) : null;
      if (draft?.status === "COMPLETED") {
        if (p.lapse) await markPaid(db, { settlementId: s.id, shopId: s.shopId, orderId: draft.orderId ?? undefined });
        return;
      }
      if (draft && s.draftOrderId) await shopify.deleteDraftOrder(domain, s.draftOrderId);
      if (p.lapse) await lapseSettlement(db, s.id);
    }),
    /**
     * From the orders/paid webhook. A shopper can write any note on an order, so the order
     * only counts when it is the one Shopify made from this settlement's draft order.
     */
    ORDER_PAID: withSettlement(async (ctx, s, p) => {
      const draft = s.draftOrderId ? await shopify.draftOrderStatus(ctx.shop.domain, s.draftOrderId) : null;
      if (draft && !draft.orderId) throw new Error("Shopify has not linked the order to its draft yet");
      if (draft?.orderId !== p.orderId) {
        console.warn(`Order ${p.orderId} names settlement ${s.id} but does not belong to it`);
        await reportOutsideSale(db, s.shopId, {
          id: String(p.orderId), name: String(p.orderName ?? p.orderId), productIds: Array.isArray(p.productIds) ? p.productIds : [],
        });
        return;
      }
      await markPaid(db, { settlementId: s.id, shopId: s.shopId, orderId: String(p.orderId) });
    }),
    USAGE_RECORD: withSettlement(async (ctx, s) => {
      const { shop, platform } = ctx;
      if (s.usageRecordId || !shop.usageLineItemId) return;
      const fee = usageFee(shop.plan, s.items.reduce((sum, i) => sum + i.price, 0), platform, shop.agreedFeeBps);
      const rate = await usdRate(s.currency);
      const usdMinor = Math.round((fee / 10 ** currencyDigits(s.currency)) * rate * 100);
      if (usdMinor === 0) return;
      const percent = feeBps(shop.plan, platform, shop.agreedFeeBps) / 100;
      try {
        const usageRecordId = await shopify.createUsageRecord(shop.domain, {
          lineItemId: shop.usageLineItemId, usdMinor, key: s.id,
          description: `${percent}% of ${s.items.length} auction lot(s), order ${s.orderId?.split("/").pop() ?? ""}` +
            (s.currency === "USD" ? "" : ` (1 ${s.currency} = ${rate.toFixed(6)} USD)`),
        });
        await db.settlement.update({ where: { id: s.id }, data: { usageRecordId, usageFeeMinor: usdMinor, usageFxRate: rate } });
      } catch (error) {
        // Over the cap there is nothing more to charge in this billing period.
        if (error instanceof ShopifyUserError && /capped|balance|exceed/i.test(error.message)) {
          await db.settlement.update({ where: { id: s.id }, data: { usageNote: "Usage cap reached; no fee charged" } });
          return;
        }
        throw error;
      }
    }),

    EMAIL_OUTBID: withAuction(async (ctx, a, p) => {
      const bidderId = String(p.bidderId);
      const bidder = await db.bidder.findUnique({ where: { id: bidderId } });
      // Out of date by now if they lead again or the lot is over.
      if (!bidder?.outbidEmails || a.status !== "LIVE" || a.leaderBidderId === bidderId) return;
      await mailBidder(ctx, bidderId, {
        subject: `You've been outbid on ${a.title}`, heading: "You've been outbid",
        lines: [`The auction ends ${formatTime(a.endsAt, ctx.shop.timezone)}.`],
        lots: [asLot(ctx, a, a.currentPrice)], button: { label: "Bid again", url: lotUrl(ctx, a.productHandle) },
        unsubscribeUrl: pageUrl(ctx, `/unsubscribe?b=${bidderId}&t=${linkToken("unsubscribe", bidderId)}`),
      });
    }),
    EMAIL_ENDING_SOON: withAuction(async (ctx, a, p) => {
      const bidderId = String(p.bidderId);
      const bidder = await db.bidder.findUnique({ where: { id: bidderId } });
      if (!bidder?.outbidEmails || a.status !== "LIVE" || (!hidesBids(a.format) && a.leaderBidderId === bidderId)) return; // skipping the leader of a sealed lot would tell them
      await mailBidder(ctx, bidderId, {
        subject: `Ending soon: ${a.title}`, heading: "A lot you watch is ending soon",
        lines: [`The auction ends ${formatTime(a.endsAt, ctx.shop.timezone)}.`],
        lots: [asLot(ctx, a, priceNow(a))], button: { label: "See the lot", url: lotUrl(ctx, a.productHandle) },
        unsubscribeUrl: pageUrl(ctx, `/unsubscribe?b=${bidderId}&t=${linkToken("unsubscribe", bidderId)}`),
      });
    }),
    EMAIL_YOU_WON: withAuction(async (ctx, a) => {
      if (!a.winnerBidderId || a.hammerPrice === null) return;
      const item = await db.settlementItem.findFirst({ where: { auctionId: a.id, active: true }, include: { settlement: true } });
      if (!item) throw new Error("Waiting for the win to be settled");
      const until = item.settlement.collectUntil;
      const waiting = item.settlement.status === "COLLECTING" && until > new Date();
      await mailBidder(ctx, a.winnerBidderId, {
        subject: `You won ${a.title}`, heading: "You won",
        lines: [
          waiting
            ? `Your invoice arrives by ${formatTime(until, ctx.shop.timezone)}. Other lots you win before then are added to it, so you pay shipping once.`
            : "Your invoice is on its way in a separate email.",
        ],
        lots: [asLot(ctx, a, a.hammerPrice)],
        button: { label: waiting ? "Pay now" : "See your wins", url: pageUrl(ctx, "/me") },
      });
    }),
    EMAIL_REMINDER: withSettlement(async (ctx, s) => {
      if (s.status !== "INVOICED" || !s.dueAt) return;
      await mailBidder(ctx, s.bidderId, {
        subject: `Payment due ${formatTime(s.dueAt, ctx.shop.timezone)}`, heading: "Your invoice is waiting",
        lines: [`Pay by ${formatTime(s.dueAt, ctx.shop.timezone)} to keep what you won.`],
        lots: lotsOf(ctx, s), rows: totalsRows(s),
        button: { label: "Pay invoice", url: s.invoiceUrl ?? pageUrl(ctx, "/me") },
      });
    }),
    EMAIL_RECEIPT: withSettlement(async (ctx, s) => mailBidder(ctx, s.bidderId, {
      subject: "Payment received", heading: "Payment received", lines: ["Thank you. The shop will ship your order."],
      lots: lotsOf(ctx, s), rows: totalsRows(s),
    })),
    EMAIL_STRIKE: withSettlement(async (ctx, s) => {
      const blocked = s.bidder.status === "BLOCKED";
      await mailBidder(ctx, s.bidderId, {
        subject: "Your auction invoice was not paid", heading: "Your invoice was not paid in time",
        lines: [
          "The items below are no longer reserved for you, and a strike was added to your account.",
          blocked
            ? "You can no longer bid in this shop. Reply to this email if you think that is a mistake."
            : "Another unpaid invoice can stop you from bidding in this shop.",
        ],
        lots: lotsOf(ctx, s),
      });
    }),
    EMAIL_OFFER: async (job) => {
      const offer = await db.secondChanceOffer.findUnique({
        where: { id: String(payloadOf(job).offerId) }, include: { auction: true },
      });
      if (offer?.status !== "OFFERED") return;
      const ctx = await getShopContext(db, job.shopId);
      await mailBidder(ctx, offer.bidderId, {
        subject: `${offer.auction.title} can be yours`, heading: "The winner didn't pay. It's your turn.",
        lines: [
          "You can buy this lot at your own highest bid.",
          `The offer ends ${formatTime(offer.expiresAt, ctx.shop.timezone)}.`,
        ],
        lots: [asLot(ctx, offer.auction, offer.price)],
        button: { label: "See the offer", url: pageUrl(ctx, `/offer/${linkToken("offer", offer.id)}`) },
      });
    },
    EMAIL_MERCHANT_OFFER: withAuction(async (ctx, a, p) => {
      const best = await db.bid.findFirst({
        where: { auctionId: a.id, bidderId: String(p.bidderId), retractedAt: null }, orderBy: { maxAmount: "desc" },
        include: { bidder: true },
      });
      if (!best || a.status !== "LIVE") return;
      await mailMerchant(ctx, {
        subject: `New offer on ${a.title}: ${formatMoney(best.maxAmount, ctx.shop.currency)}`, heading: "You have a new offer",
        lines: [`Bidder ${best.bidder.handle} made this offer. Accept or decline it on the auction's page in Card Auctions.`],
        lots: [asLot(ctx, a, best.maxAmount)],
      });
    }),
    EMAIL_OFFER_DECLINED: withAuction(async (ctx, a, p) => {
      const bid = await db.bid.findUnique({ where: { id: String(p.bidId) } });
      if (!bid) return;
      await mailBidder(ctx, bid.bidderId, {
        subject: `Your offer on ${a.title} was declined`, heading: "Your offer was declined",
        lines: a.status === "LIVE" ? ["You can make another offer while the lot is open."] : [],
        lots: [asLot(ctx, a, bid.maxAmount)],
        ...(a.status === "LIVE" ? { button: { label: "Make another offer", url: lotUrl(ctx, a.productHandle) } } : {}),
      });
    }),
    EMAIL_CANCELLED: withAuction(async (ctx, a, p) => mailBidder(ctx, String(p.bidderId), {
      subject: `Auction cancelled: ${a.title}`, heading: "This auction was cancelled",
      lines: ["The shop cancelled the auction. Your bid no longer counts and you owe nothing."], lots: [asLot(ctx, a)],
    })),
    EMAIL_MERCHANT_UNPAID: withSettlement(async (ctx, s) => mailMerchant(ctx, {
      subject: `Unpaid auction invoice ${s.draftOrderName ?? ""}`.trim(), heading: "A winner did not pay",
      lines: [
        `Bidder ${s.bidder.handle} missed the payment deadline.`,
        ctx.can("UNPAID_AUTOMATION")
          ? "The bidder got a strike, and the lots are being offered to the next-highest bidders."
          : "The lots are free again. You can relist them from the Auctions page.",
      ],
      lots: lotsOf(ctx, s),
    })),
    EMAIL_MERCHANT_UNSOLD: withAuction(async (ctx, a) => mailMerchant(ctx, {
      subject: `Relist ${a.title}?`, heading: "No bidder took the second-chance offer",
      lines: ["The lot is free again. Open it in Card Auctions to relist it."], lots: [asLot(ctx, a)],
    })),
    EMAIL_MERCHANT_SUMMARY: async (job) => {
      const ctx = await getShopContext(db, job.shopId);
      const to = new Date(String(payloadOf(job).to));
      const since = { gte: new Date(to.getTime() - 86_400_000), lt: to };
      const where = { shopId: job.shopId };
      const [sold, unsold, paid, awaiting, lapsed] = await Promise.all([
        db.auction.findMany({ where: { ...where, closedAt: since, outcome: { in: ["SOLD", "BOUGHT_NOW"] } } }),
        db.auction.findMany({ where: { ...where, closedAt: since, outcome: { in: ["NO_BIDS", "RESERVE_NOT_MET", "UNSOLD"] } } }),
        db.settlement.count({ where: { ...where, paidAt: since } }),
        db.settlement.count({ where: { ...where, status: "INVOICED" } }),
        db.settlement.count({ where: { ...where, status: "LAPSED", dueAt: since } }),
      ]);
      if (sold.length + unsold.length + paid + awaiting + lapsed === 0) return;
      const total = sold.reduce((sum, a) => sum + (a.hammerPrice ?? 0), 0);
      await mailMerchant(ctx, {
        subject: `Yesterday's auctions: ${sold.length} sold`, heading: "Your auctions in the last 24 hours", lines: [],
        rows: [
          ["Sold", `${sold.length} (${formatMoney(total, ctx.shop.currency)})`], ["Not sold", String(unsold.length)],
          ["Invoices paid", String(paid)], ["Awaiting payment", String(awaiting)], ["Payment missed", String(lapsed)],
        ],
      });
    },
    EMAIL_MERCHANT_INCIDENT: async (job) => {
      const incident = await db.incident.findUnique({ where: { id: String(payloadOf(job).incidentId) } });
      if (!incident) return;
      const heading = {
        CLOSE_LAG: "Some of your auctions closed late", PAID_AFTER_LAPSE: "A late payment needs your decision",
        ORDER_CANCELLED: "An auction order was cancelled", WEBHOOK_OFF: "A webhook was turned off", OUTSIDE_SALE: "An auction item was bought without its invoice",
      }[incident.kind] ?? "Something needs your attention";
      await mailMerchant(await getShopContext(db, job.shopId), { subject: heading, heading, lines: [incident.detail] });
    },

    EMAIL_MERCHANT_DATA_REQUEST: async (job) => {
      const ctx = await getShopContext(db, job.shopId);
      const customerId = String(payloadOf(job).customerId);
      const found = await customerData(db, job.shopId, customerId);
      await mailMerchant(ctx, {
        subject: "A customer asked for their data", heading: "Customer data request",
        lines: [
          `Customer ${customerId.split("/").pop()} asked for the data your store holds about them.`,
          found ? "This is everything Card Auctions has. Pass it on to the customer." : "Card Auctions has no data about this customer.",
        ],
        ...(found ? { pre: JSON.stringify(found, null, 2) } : {}),
      });
    },

    WEBHOOK: async (job) => {
      const { endpointId, ...body } = job.payload as { endpointId: string };
      const endpoint = await db.webhookEndpoint.findUnique({ where: { id: endpointId } });
      if (!endpoint?.active) return;
      const shop = await db.shop.findUniqueOrThrow({ where: { id: job.shopId } });
      try {
        await sendWebhook(endpoint.url, decrypt(endpoint.secret), JSON.stringify({ id: job.id, shop: shop.domain, ...body }));
        await db.webhookEndpoint.updateMany({ where: { id: endpointId }, data: { lastOkAt: new Date(), lastError: null } });
      } catch (error) {
        const lastError = (error instanceof Error ? error.message : String(error)).slice(0, 300);
        // One delivery failed for over an hour: stop, instead of raising an alert for every event.
        const giveUp = job.attempts >= WEBHOOK_TRIES - 1;
        const { count } = await db.webhookEndpoint.updateMany({
          where: { id: endpointId, active: true }, data: { lastError, ...(giveUp ? { active: false } : {}) },
        });
        if (!giveUp) throw error;
        if (!count) return;
        const incident = await db.incident.create({ data: {
          shopId: job.shopId, kind: "WEBHOOK_OFF",
          detail: `${endpoint.url} did not accept events for over an hour (${lastError}). Fix it, then turn the webhook on again under Developers.`,
        } });
        await enqueue(db, [{
          shopId: job.shopId, type: "EMAIL_MERCHANT_INCIDENT", payload: { incidentId: incident.id }, key: incident.id,
        }]);
      }
    },

    DISCORD_LIVE: discord(0x2e7d5b, (t) => t, (ctx, a) =>
      `${a.format === "OFFER" ? "Open for offers" : a.format === "FALLING" ? "The price starts at" : "Bidding is open"}${a.format === "FALLING" ? "" : " from"} ${formatMoney(a.startPrice, ctx.shop.currency)}. Ends <t:${Math.floor(a.endsAt.getTime() / 1000)}:R>.`),
    DISCORD_ENDING_SOON: discord(0xc2570c, (t) => `Ending soon: ${t}`, (ctx, a) =>
      `${hidesBids(a.format) ? "From" : "At"} ${formatMoney(priceNow(a), ctx.shop.currency)}. Ends <t:${Math.floor(a.endsAt.getTime() / 1000)}:R>.`),
    DISCORD_SOLD: discord(0x1f3a8a, (t) => `Sold: ${t}`, (ctx, a) =>
      `Sold at ${formatMoney(a.hammerPrice ?? a.currentPrice, ctx.shop.currency)}.`),
  };
  return handlers;
}
