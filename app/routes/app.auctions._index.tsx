import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { priceNow } from "@card-auctions/core";
import { prisma } from "@card-auctions/db";
import { money, Status, when } from "../components/ui";
import { brand, requireAdmin } from "../lib/admin.server";
import { FORMATS } from "../lib/auctionForm";

const FILTERS = {
  all: ["All", {}],
  live: ["Live", { status: "LIVE" }],
  scheduled: ["Scheduled", { status: "SCHEDULED" }],
  draft: ["Drafts", { status: "DRAFT" }],
  sold: ["Sold", { outcome: { in: ["SOLD", "BOUGHT_NOW"] } }],
  unsold: ["Not sold", { outcome: { in: ["NO_BIDS", "RESERVE_NOT_MET", "UNSOLD"] } }],
  cancelled: ["Cancelled", { status: "CANCELLED" }],
} as const;
const PAGE = 50;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const params = new URL(request.url).searchParams;
  const filter = (params.get("show") ?? "all") as keyof typeof FILTERS;
  const page = Math.max(1, Number(params.get("page")) || 1);
  const [, where] = FILTERS[filter] ?? FILTERS.all;
  const rows = await prisma.auction.findMany({
    where: { shopId: shop.id, ...(where as object) },
    // Open lots by their end; everything else newest first.
    orderBy: filter === "live" || filter === "scheduled" ? { endsAt: "asc" } : { createdAt: "desc" },
    skip: (page - 1) * PAGE, take: PAGE + 1,
    select: {
      format: true, startPrice: true, reservePrice: true, dropAmount: true, dropEverySec: true,
      id: true, title: true, status: true, outcome: true, currentPrice: true, bidCount: true,
      startsAt: true, endsAt: true, isTest: true, event: { select: { title: true } },
    },
  });
  return {
    brand: brand(ctx), filter, page, more: rows.length > PAGE, rows: rows.slice(0, PAGE).map((a) => ({ ...a, currentPrice: priceNow(a) })),
    filters: Object.entries(FILTERS).map(([key, [label]]) => ({ key, label })),
  };
};

export default function Auctions() {
  const { rows, brand, filter, filters, page, more } = useLoaderData<typeof loader>();
  const pageUrl = (n: number) => `/app/auctions?show=${filter}&page=${n}`;
  return (
    <s-page heading="Auctions" inlineSize="large">
      <s-button slot="primary-action" variant="primary" href="/app/auctions/new">New auction</s-button>
      <s-section padding="none">
        <s-box padding="base">
          <s-stack direction="inline" gap="small-300">
            {filters.map((f) => (
              <s-button key={f.key} variant={f.key === filter ? "secondary" : "tertiary"} href={`/app/auctions?show=${f.key}`}>
                {f.label}
              </s-button>
            ))}
          </s-stack>
        </s-box>
        {rows.length ? (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Lot</s-table-header>
              <s-table-header listSlot="secondary">Status</s-table-header>
              <s-table-header format="currency">Price</s-table-header>
              <s-table-header format="numeric">Bids</s-table-header>
              <s-table-header>Starts</s-table-header>
              <s-table-header>Ends</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {rows.map((a) => (
                <s-table-row key={a.id}>
                  <s-table-cell>
                    <s-link href={`/app/auctions/${a.id}`}>{a.title}</s-link>
                    {a.format === "ENGLISH" ? null : <> <s-badge>{FORMATS[a.format].label}</s-badge></>}
                    {a.isTest ? <> <s-badge>Test</s-badge></> : null}
                    {a.event ? <s-text color="subdued"> {a.event.title}</s-text> : null}
                  </s-table-cell>
                  <s-table-cell><Status value={a.outcome ?? a.status} /></s-table-cell>
                  <s-table-cell>{money(a.currentPrice, brand)}</s-table-cell>
                  <s-table-cell>{a.bidCount}</s-table-cell>
                  <s-table-cell>{when(a.startsAt, brand)}</s-table-cell>
                  <s-table-cell>{when(a.endsAt, brand)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : (
          <s-box padding="base"><s-paragraph>No auctions here yet.</s-paragraph></s-box>
        )}
        {page > 1 || more ? (
          <s-box padding="base">
            <s-stack direction="inline" gap="small">
              {page > 1 ? <s-button href={pageUrl(page - 1)}>Previous</s-button> : null}
              {more ? <s-button href={pageUrl(page + 1)}>Next</s-button> : null}
            </s-stack>
          </s-box>
        ) : null}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
