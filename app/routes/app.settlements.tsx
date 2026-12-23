import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { fromZoned, toZoned } from "@card-auctions/core";
import { cancelSettlement, extendDeadline, markPaid, prisma, RuleError } from "@card-auctions/db";
import { ActionForm, money, Status, when } from "../components/ui";
import { act, brand, requireAdmin } from "../lib/admin.server";

const TABS = {
  open: ["Awaiting payment", ["COLLECTING", "INVOICING", "INVOICED"]],
  paid: ["Paid", ["PAID"]],
  lapsed: ["Payment missed", ["LAPSED"]],
  cancelled: ["Cancelled", ["CANCELLED"]],
} as const;
const PAGE = 50;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const params = new URL(request.url).searchParams;
  const show = (params.get("show") ?? "open") as keyof typeof TABS;
  const page = Math.max(1, Number(params.get("page")) || 1);
  const [, statuses] = TABS[show] ?? TABS.open;
  const rows = await prisma.settlement.findMany({
    where: { shopId: shop.id, status: { in: [...statuses] } }, orderBy: { createdAt: "desc" },
    skip: (page - 1) * PAGE, take: PAGE + 1,
    include: {
      bidder: { select: { handle: true, customerId: true } },
      items: { include: { auction: { select: { id: true, title: true } } } },
    },
  });
  return {
    brand: brand(ctx), show, page, more: rows.length > PAGE,
    rows: rows.slice(0, PAGE).map((s) => ({
      id: s.id, status: s.status, handle: s.bidder.handle, isTest: s.isTest, collectUntil: s.collectUntil, dueAt: s.dueAt,
      paidAt: s.paidAt, name: s.draftOrderName, invoiceUrl: s.invoiceUrl, currency: s.currency,
      total: s.total || s.items.reduce((sum, i) => sum + i.price, 0), exact: s.total > 0,
      orderNumber: s.orderId?.split("/").pop() ?? null, feeMinor: s.usageFeeMinor, note: s.usageNote,
      due: s.dueAt ? toZoned(s.dueAt.getTime(), shop.timezone) : null,
      lots: s.items.map((i) => ({ id: i.auction.id, title: i.auction.title, price: i.price })),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const form = await request.formData();
  const settlementId = String(form.get("settlementId") ?? "");
  return act(async () => {
    switch (form.get("intent")) {
      case "paid": {
        const result = await markPaid(prisma, { settlementId, shopId: shop.id });
        if (result === "CONFLICT") throw new RuleError("CONFLICT", "These lots were already offered to somebody else.");
        if (result === "NOT_FOUND") throw new RuleError("NOT_FOUND", "Invoice not found.");
        return "Marked as paid";
      }
      case "extend": {
        const at = fromZoned(String(form.get("date") ?? ""), String(form.get("time") ?? "").trim(), shop.timezone);
        if (at === null) throw new RuleError("INVALID", "Enter a date, and a time such as 18:30.");
        await extendDeadline(prisma, shop.id, settlementId, new Date(at));
        return "Deadline changed";
      }
      case "cancel":
        await cancelSettlement(prisma, shop.id, settlementId);
        return "Invoice cancelled";
      default:
        throw new RuleError("INVALID", "Unknown action.");
    }
  });
};

export default function Settlements() {
  const { rows, brand, show, page, more } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Payments">
      <s-stack gap="base">
        <s-stack direction="inline" gap="small-300">
          {Object.entries(TABS).map(([key, [label]]) => (
            <s-button key={key} variant={key === show ? "secondary" : "tertiary"} href={`/app/settlements?show=${key}`}>{label}</s-button>
          ))}
        </s-stack>
        {rows.length ? rows.map((s) => {
          const own = { ...brand, currency: s.currency };
          return (
            <s-section key={s.id} heading={`${s.handle}${s.name ? `, ${s.name}` : ""}`}>
              <s-stack gap="small">
                <s-stack direction="inline" gap="small-300">
                  <Status value={s.status} />
                  {s.isTest ? <s-badge>Test</s-badge> : null}
                  <s-text>
                    {s.status === "COLLECTING" ? `Invoice goes out ${when(s.collectUntil, brand)}`
                      : s.status === "PAID" ? `Paid ${when(s.paidAt, brand)}`
                      : s.dueAt ? `Due ${when(s.dueAt, brand)}` : ""}
                  </s-text>
                </s-stack>
                {s.lots.map((l) => (
                  <s-stack key={l.id} direction="inline" justifyContent="space-between">
                    <s-link href={`/app/auctions/${l.id}`}>{l.title}</s-link><s-text>{money(l.price, own)}</s-text>
                  </s-stack>
                ))}
                <s-stack direction="inline" justifyContent="space-between">
                  <s-text type="strong">{s.exact ? "Total before tax" : "Total before shipping and tax"}</s-text>
                  <s-text type="strong">{money(s.total, own)}</s-text>
                </s-stack>
                {s.feeMinor ? <s-text color="subdued">App fee: {money(s.feeMinor, { ...brand, currency: "USD" })}</s-text> : null}
                {s.note ? <s-text color="subdued">{s.note}</s-text> : null}
                <s-stack direction="inline" gap="small">
                  {s.orderNumber ? <s-button href={`shopify://admin/orders/${s.orderNumber}`}>View order</s-button> : null}
                  {s.invoiceUrl && s.status === "INVOICED" ? <s-button href={s.invoiceUrl} target="_blank">Open invoice</s-button> : null}
                </s-stack>
                {s.status === "INVOICED" && s.due ? (
                  <ActionForm intent="extend" values={{ settlementId: s.id }} button="Change deadline" confirm="The bidder has until the new time to pay.">
                    <s-date-field name="date" label="New date" value={s.due.date} />
                    <s-text-field name="time" label="New time" value={s.due.time} />
                  </ActionForm>
                ) : null}
                {["COLLECTING", "INVOICING", "INVOICED", "LAPSED"].includes(s.status) ? (
                  <ActionForm intent="paid" values={{ settlementId: s.id }} button="Mark as paid"
                    confirm="Use this for money you got outside Shopify, such as cash. The Shopify invoice is removed, and no order is created." />
                ) : null}
                {["COLLECTING", "INVOICING", "INVOICED"].includes(s.status) ? (
                  <ActionForm intent="cancel" values={{ settlementId: s.id }} button="Cancel invoice" tone="critical"
                    confirm="The bidder no longer has to pay, gets no strike, and the lots are free again." />
                ) : null}
              </s-stack>
            </s-section>
          );
        }) : <s-section><s-paragraph>Nothing here.</s-paragraph></s-section>}
        {page > 1 || more ? (
          <s-stack direction="inline" gap="small">
            {page > 1 ? <s-button href={`/app/settlements?show=${show}&page=${page - 1}`}>Previous</s-button> : null}
            {more ? <s-button href={`/app/settlements?show=${show}&page=${page + 1}`}>Next</s-button> : null}
          </s-stack>
        ) : null}
      </s-stack>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
