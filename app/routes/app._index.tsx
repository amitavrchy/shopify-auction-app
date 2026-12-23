import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { priceNow } from "@card-auctions/core";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { prisma, RuleError } from "@card-auctions/db";
import { ActionForm, money, when } from "../components/ui";
import { act, brand, check, requireAdmin } from "../lib/admin.server";
import type { AdminGraphQL } from "../lib/admin.server";
import { QUERIES } from "../lib/queries";

const GUARD = "checkout-guard";
type Validations = { validations: { nodes: { id: string; enabled: boolean; shopifyFunction: { handle: string } }[] } };
const findGuard = async (graphql: AdminGraphQL) =>
  (await graphql<Validations>(QUERIES.validations)).validations.nodes.find((v) => v.shopifyFunction.handle === GUARD);
const MANUAL_STEPS = ["embed", "block", "deadline"];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop, graphql } = await requireAdmin(request);
  const shopId = shop.id;
  const day = new Date(Date.now() - 86_400_000);
  const [live, scheduled, unpaid, sold, ending, incidents, anyAuction, guard] = await Promise.all([
    prisma.auction.count({ where: { shopId, status: "LIVE" } }),
    prisma.auction.count({ where: { shopId, status: "SCHEDULED" } }),
    prisma.settlement.aggregate({ where: { shopId, status: "INVOICED" }, _count: true, _sum: { total: true } }),
    prisma.auction.aggregate({
      where: { shopId, isTest: false, outcome: { in: ["SOLD", "BOUGHT_NOW"] }, closedAt: { gte: day } }, _count: true, _sum: { hammerPrice: true },
    }),
    prisma.auction.findMany({
      where: { shopId, status: "LIVE" }, orderBy: { endsAt: "asc" }, take: 5,
      select: {
        id: true, title: true, currentPrice: true, bidCount: true, endsAt: true, format: true, status: true,
        startsAt: true, startPrice: true, reservePrice: true, dropAmount: true, dropEverySec: true,
      },
    }),
    prisma.incident.findMany({
      where: { OR: [{ shopId }, { shopId: null }], resolvedAt: null }, orderBy: { startedAt: "desc" }, take: 5,
    }),
    prisma.auction.findFirst({ where: { shopId }, select: { id: true } }),
    findGuard(graphql).then((v) => v?.enabled ?? false, () => null),
  ]);
  const editor = `https://${shop.domain}/admin/themes/current/editor`;
  const key = process.env.SHOPIFY_API_KEY;
  return {
    brand: brand(ctx), live, scheduled, incidents, guard,
    ending: ending.map((a) => ({ id: a.id, title: a.title, bidCount: a.bidCount, endsAt: a.endsAt, currentPrice: priceNow(a) })), done: shop.setupDone, hasAuction: !!anyAuction,
    unpaid: { count: unpaid._count, total: unpaid._sum.total ?? 0 }, sold: { count: sold._count, total: sold._sum.hammerPrice ?? 0 },
    links: {
      embed: `${editor}?context=apps&template=product&activateAppId=${key}/auction-embed`,
      block: `${editor}?template=product&addAppBlockId=${key}/bid-panel&target=mainSection`,
    },
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, graphql } = await requireAdmin(request);
  const form = await request.formData();
  return act(async () => {
    switch (form.get("intent")) {
      case "guard": {
        const existing = await findGuard(graphql);
        const validation = { enable: true, blockOnFailure: false, title: "Auction checkout guard" };
        type Result = { userErrors: { message: string }[] };
        if (existing) {
          check((await graphql<{ validationUpdate: Result }>(QUERIES.validationEnable, { id: existing.id, validation })).validationUpdate);
        } else {
          check((await graphql<{ validationCreate: Result }>(
            QUERIES.validationCreate, { validation: { ...validation, functionHandle: GUARD } },
          )).validationCreate);
        }
        return "Checkout guard is on";
      }
      case "step": {
        const step = String(form.get("step"));
        if (!MANUAL_STEPS.includes(step)) throw new RuleError("INVALID", "Unknown step.");
        await prisma.shop.update({
          where: { id: shop.id }, data: { setupDone: { set: [...new Set([...shop.setupDone, step])] } },
        });
        return {};
      }
      case "dismiss":
        await prisma.incident.updateMany({
          where: { id: String(form.get("id")), shopId: shop.id }, data: { resolvedAt: new Date() },
        });
        return {};
      default:
        throw new RuleError("INVALID", "Unknown action.");
    }
  });
};

export default function Home() {
  const d = useLoaderData<typeof loader>();
  const { brand } = d;
  const steps = [
    { key: "embed", label: "Turn on the auction embed in your theme", done: d.done.includes("embed"), href: d.links.embed, open: "Open theme editor" },
    { key: "block", label: "Add the bid panel to your product page", done: d.done.includes("block"), href: d.links.block, open: "Add bid panel" },
    { key: "guard", label: "Turn on the checkout guard, so only winners can buy auction items", done: d.guard === true },
    { key: "deadline", label: "Check how long winners have to pay", done: d.done.includes("deadline"), href: "/app/settings", open: "Open settings" },
    { key: "test", label: "Create a test auction", done: d.hasAuction, href: "/app/auctions/new?test=1", open: "New test auction" },
  ];
  const left = steps.filter((s) => !s.done);
  const numbers = [
    ["Live", String(d.live), "/app/auctions?show=live"], ["Scheduled", String(d.scheduled), "/app/auctions?show=scheduled"],
    ["Awaiting payment", d.unpaid.count ? `${d.unpaid.count} (${money(d.unpaid.total, brand)})` : "0", "/app/settlements"],
    ["Sold in 24 hours", d.sold.count ? `${d.sold.count} (${money(d.sold.total, brand)})` : "0", "/app/auctions?show=sold"],
  ];
  return (
    <s-page heading="Card Auctions">
      <s-button slot="primary-action" variant="primary" href="/app/auctions/new">New auction</s-button>
      {d.incidents.map((i) => (
        <s-banner key={i.id} tone="critical" heading={i.kind === "CLOSE_LAG" ? "Some auctions are closing late" : "Something needs your attention"}>
          <s-paragraph>{i.detail}</s-paragraph>
          {i.shopId && i.kind !== "CLOSE_LAG" ? <ActionForm intent="dismiss" values={{ id: i.id }} button="Mark as handled" /> : null}
        </s-banner>
      ))}
      {left.length ? (
        <s-section heading={`Set up: ${steps.length - left.length} of ${steps.length} done`}>
          <s-stack gap="base">
            {steps.map((s) => (
              <s-stack key={s.key} direction="inline" gap="base" alignItems="center" justifyContent="space-between">
                <s-stack direction="inline" gap="small" alignItems="center">
                  <s-badge tone={s.done ? "success" : "neutral"}>{s.done ? "Done" : "To do"}</s-badge>
                  <s-text>{s.label}</s-text>
                </s-stack>
                {s.done ? null : s.key === "guard" ? <ActionForm intent="guard" button="Turn on" /> : (
                  <s-stack direction="inline" gap="small-300">
                    <s-button href={s.href} target={s.href?.startsWith("https") ? "_blank" : undefined}>{s.open}</s-button>
                    {MANUAL_STEPS.includes(s.key) ? <ActionForm intent="step" values={{ step: s.key }} button="Mark as done" variant="tertiary" /> : null}
                  </s-stack>
                )}
              </s-stack>
            ))}
            {d.guard === null ? <s-text tone="critical">Shopify did not say whether the checkout guard is on. Reload to try again.</s-text> : null}
          </s-stack>
        </s-section>
      ) : null}
      <s-section heading="Now">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(150px, 1fr))" gap="base">
          {numbers.map(([label, value, href]) => (
            <s-stack key={label} gap="small-300"><s-link href={href}>{label}</s-link><s-text type="strong">{value}</s-text></s-stack>
          ))}
        </s-grid>
      </s-section>
      <s-section heading="Ending next">
        {d.ending.length ? (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Lot</s-table-header>
              <s-table-header format="currency">Price</s-table-header>
              <s-table-header format="numeric">Bids</s-table-header>
              <s-table-header>Ends</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {d.ending.map((a) => (
                <s-table-row key={a.id}>
                  <s-table-cell><s-link href={`/app/auctions/${a.id}`}>{a.title}</s-link></s-table-cell>
                  <s-table-cell>{money(a.currentPrice, brand)}</s-table-cell>
                  <s-table-cell>{a.bidCount}</s-table-cell>
                  <s-table-cell>{when(a.endsAt, brand)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : <s-paragraph>No auction is live.</s-paragraph>}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
