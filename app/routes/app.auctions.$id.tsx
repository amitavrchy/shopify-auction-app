import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, redirect, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { fromZoned, hidesBids, priceNow, toZoned } from "@card-auctions/core";
import {
  acceptOffer, cancelAuction, changeBidder, extendAuction, inTransaction, prisma, relistAuction, retractBid, RuleError, scheduleAuction,
} from "@card-auctions/db";
import { ActionForm, money, Status, when } from "../components/ui";
import { act, brand, requireAdmin } from "../lib/admin.server";
import { FORMATS } from "../lib/auctionForm";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const a = await prisma.auction.findFirst({
    where: { id: params.id, shopId: shop.id },
    include: {
      details: true, event: { select: { id: true, title: true } },
      bids: {
        orderBy: [{ createdAt: "desc" }, { visiblePrice: "desc" }, { id: "desc" }], take: 200,
        include: { bidder: { select: { id: true, handle: true, customerId: true, status: true } } },
      },
      settlementItems: { include: { settlement: { select: { id: true, status: true, draftOrderName: true } } } },
    },
  });
  if (!a) throw data("Auction not found", { status: 404 });
  const { bids, ...auction } = a;
  return {
    brand: brand(ctx), auction: { ...auction, currentPrice: priceNow(a) }, productNumber: a.productId.split("/").pop(), endParts: toZoned(a.endsAt.getTime(), shop.timezone),
    bids: bids.map((b) => ({
      id: b.id, kind: b.kind, visiblePrice: b.visiblePrice, maxAmount: b.maxAmount, createdAt: b.createdAt,
      retractedAt: b.retractedAt, retractReason: b.retractReason, bidder: b.bidder,
      customerNumber: b.bidder.customerId.startsWith("gid://") ? b.bidder.customerId.split("/").pop() : null,
    })),
  };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const form = await request.formData();
  const id = params.id!;
  const text = (name: string) => String(form.get(name) ?? "").trim();
  return act(async () => {
    switch (form.get("intent")) {
      case "schedule":
        await inTransaction(prisma, async (tx) => {
          const draft = await tx.auction.findFirst({ where: { id, shopId: shop.id } });
          if (!draft) throw new RuleError("NOT_FOUND", "Auction not found.");
          if (draft.eventId) throw new RuleError("INVALID", "Publish the event to schedule its lots.");
          await scheduleAuction(tx, draft);
        });
        return "Auction scheduled";
      case "cancel":
        await cancelAuction(prisma, shop.id, id);
        return "Auction cancelled";
      case "extend": {
        const at = fromZoned(text("date"), text("time"), shop.timezone);
        if (at === null) throw new RuleError("INVALID", "Enter a date, and a time such as 18:30.");
        await extendAuction(prisma, shop.id, id, new Date(at));
        return "End time changed";
      }
      case "retract":
        await retractBid(prisma, shop.id, text("bidId"), text("reason"));
        return "Bid retracted";
      case "accept":
        await acceptOffer(prisma, shop.id, text("bidId"));
        return "Offer accepted";
      case "block":
        await changeBidder(prisma, shop.id, text("bidderId"), { status: "BLOCKED" });
        return "Bidder blocked";
      case "relist": {
        const copy = await inTransaction(prisma, (tx) => relistAuction(tx, shop.id, id));
        return redirect(`/app/auctions/${copy.id}/edit`);
      }
      default:
        throw new RuleError("INVALID", "Unknown action.");
    }
  });
};

export default function AuctionPage() {
  const { auction: a, bids, brand, productNumber, endParts } = useLoaderData<typeof loader>();
  const open = a.status === "LIVE" || a.status === "SCHEDULED";
  const editable = a.status === "DRAFT" || a.status === "SCHEDULED";
  const relistable = (a.status === "ENDED" || a.status === "CANCELLED") && a.outcome !== "SOLD" && a.outcome !== "BOUGHT_NOW";
  const hidden = hidesBids(a.format);
  const offers = a.format === "OFFER";
  const falling = a.format === "FALLING";
  const minutes = (a.dropEverySec ?? 0) / 60;
  const facts: [string, string][] = [
    ["Kind", FORMATS[a.format].label],
    ...(hidden && a.hammerPrice === null ? [] : [[a.status === "ENDED" ? "Final price" : "Current price", money(a.hammerPrice ?? a.currentPrice, brand)] as [string, string]]),
    [offers ? "Offers" : "Bids", String(a.bidCount)],
    ["Starts", when(a.startsAt, brand)],
    ["Ends", when(a.endsAt, brand) + (a.extensionCount ? ` (extended ${a.extensionCount} times)` : "")],
    [offers ? "Lowest offer allowed" : falling ? "Starting price" : "Starting bid", money(a.startPrice, brand)],
    ...(falling ? [["Drops", `${money(a.dropAmount, brand)} every ${minutes} min`] as [string, string]] : []),
    [offers ? "Accept automatically from" : falling ? "Lowest price" : "Reserve", a.reservePrice === null ? "None" : money(a.reservePrice, brand)],
    ...(falling || a.format === "SEALED" ? [] : [["Buy it now", a.buyNowPrice === null ? "None" : money(a.buyNowPrice, brand)] as [string, string]]),
  ];
  return (
    <s-page heading={a.title}>
      <s-link slot="breadcrumb-actions" href="/app/auctions">Auctions</s-link>
      {editable ? <s-button slot="secondary-actions" href={`/app/auctions/${a.id}/edit`}>Edit</s-button> : null}
      <s-button slot="secondary-actions" href={`shopify://admin/products/${productNumber}`}>View product</s-button>

      <s-section heading={offers ? "Offers" : "Bids"}>
        {bids.length ? (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Bidder</s-table-header>
              <s-table-header format="currency">{hidden ? "Amount" : "Price"}</s-table-header>
              {hidden ? null : <s-table-header format="currency">Max bid</s-table-header>}
              <s-table-header>Time</s-table-header>
              <s-table-header>Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {bids.map((b) => (
                <s-table-row key={b.id}>
                  <s-table-cell>
                    {b.customerNumber
                      ? <s-link href={`shopify://admin/customers/${b.customerNumber}`}>{b.bidder.handle}</s-link>
                      : b.bidder.handle}
                    {b.kind === "MANUAL" ? null : <> <s-badge>{b.kind === "AUTO" ? "Automatic" : falling ? "Took the price" : "Buy it now"}</s-badge></>}
                    {b.bidder.id === a.leaderBidderId && !b.retractedAt ? <> <s-badge tone="success">{hidden ? "Highest" : "Leading"}</s-badge></> : null}
                  </s-table-cell>
                  <s-table-cell>{money(b.visiblePrice, brand)}</s-table-cell>
                  {hidden ? null : <s-table-cell>{money(b.maxAmount, brand)}</s-table-cell>}
                  <s-table-cell>{when(b.createdAt, brand)}</s-table-cell>
                  <s-table-cell>
                    {b.retractedAt ? <s-text color="subdued">Retracted: {b.retractReason}</s-text> : (
                      <s-stack gap="small-300">
                        {offers && a.status === "LIVE" && b.kind === "MANUAL" ? (
                          <ActionForm intent="accept" values={{ bidId: b.id }} button="Accept" variant="primary"
                            confirm={`Sells the lot for ${money(b.maxAmount, brand)} and ends it. The buyer gets an invoice.`} />
                        ) : null}
                        {a.status === "LIVE" && b.kind === "MANUAL" ? (
                          <ActionForm intent="retract" values={{ bidId: b.id }} button={offers ? "Decline" : "Retract"} variant="tertiary"
                            confirm={offers ? "The bidder gets an email and can make another offer." : "The price is worked out again without this bid."}>
                            <s-text-field name="reason" label={offers ? "Reason (only you see it)" : "Reason"} required />
                          </ActionForm>
                        ) : null}
                        {b.kind !== "AUTO" && b.bidder.status !== "BLOCKED" ? (
                          <ActionForm intent="block" values={{ bidderId: b.bidder.id }} button="Block bidder" variant="tertiary"
                            tone="critical" confirm="This bidder can no longer bid in your shop. Earlier bids stay." />
                        ) : null}
                      </s-stack>
                    )}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : <s-paragraph>{offers ? "No offers yet." : "No bids yet."}</s-paragraph>}
      </s-section>

      <s-section slot="aside" heading="Summary">
        <s-stack gap="small">
          <s-stack direction="inline" gap="small-300">
            <Status value={a.outcome ?? a.status} />
            {a.isTest ? <s-badge>Test</s-badge> : null}
          </s-stack>
          {a.event ? <s-link href={`/app/events/${a.event.id}`}>{a.event.title}, lot {a.lotNumber}</s-link> : null}
          {facts.map(([label, value]) => (
            <s-stack key={label} direction="inline" justifyContent="space-between">
              <s-text color="subdued">{label}</s-text><s-text>{value}</s-text>
            </s-stack>
          ))}
          {a.settlementItems.map((i) => (
            <s-stack key={i.id} direction="inline" justifyContent="space-between">
              <s-link href="/app/settlements">Invoice {i.settlement.draftOrderName ?? ""}</s-link>
              <Status value={i.settlement.status} />
            </s-stack>
          ))}
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Actions">
        <s-stack gap="base">
          {a.status === "DRAFT" && !a.event ? <ActionForm intent="schedule" button="Schedule auction" variant="primary" /> : null}
          {open ? (
            <ActionForm intent="extend" button="Move the end later">
              <s-date-field name="date" label="New end date" value={endParts.date} />
              <s-text-field name="time" label="New end time" value={endParts.time} />
            </ActionForm>
          ) : null}
          {open || a.status === "DRAFT" ? (
            <ActionForm intent="cancel" button="Cancel auction" tone="critical"
              confirm="Everyone who bid gets an email. This cannot be undone." />
          ) : null}
          {relistable ? <ActionForm intent="relist" button="Relist as a new draft" /> : null}
          {!open && a.status !== "DRAFT" && !relistable ? <s-paragraph>This auction is over.</s-paragraph> : null}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
