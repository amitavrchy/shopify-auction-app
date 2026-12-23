import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { changeBidder, clearStrike, prisma, RuleError } from "@card-auctions/db";
import { ActionForm, Status, when } from "../components/ui";
import { act, brand, requireAdmin } from "../lib/admin.server";

const PAGE = 50;
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const params = new URL(request.url).searchParams;
  const show = params.get("show") ?? "all";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const where = show === "blocked" ? { status: "BLOCKED" as const } : show === "strikes" ? { strikeCount: { gt: 0 } } : {};
  const rows = await prisma.bidder.findMany({
    where: { shopId: shop.id, ...where }, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE + 1,
    include: { strikes: { where: { clearedAt: null }, orderBy: { createdAt: "desc" } }, _count: { select: { bids: true } } },
  });
  return {
    brand: brand(ctx), show, page, more: rows.length > PAGE,
    rows: rows.slice(0, PAGE).map((b) => ({
      id: b.id, handle: b.handle, status: b.status, approved: b.approvedHighValue, bids: b._count.bids, createdAt: b.createdAt,
      customerNumber: b.customerId.startsWith("gid://") ? b.customerId.split("/").pop() : null,
      strikes: b.strikes.map((s) => ({ id: s.id, reason: s.reason, createdAt: s.createdAt })),
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const form = await request.formData();
  const bidderId = String(form.get("bidderId") ?? "");
  const changes = {
    block: [{ status: "BLOCKED" }, "Bidder blocked"], unblock: [{ status: "ACTIVE" }, "Bidder can bid again"],
    approve: [{ approvedHighValue: true }, "Bidder approved"], unapprove: [{ approvedHighValue: false }, "Approval removed"],
  } as const;
  return act(async () => {
    const intent = String(form.get("intent"));
    if (intent === "clear") {
      await clearStrike(prisma, shop.id, String(form.get("strikeId")));
      return "Strike cleared";
    }
    if (!(intent in changes)) throw new RuleError("INVALID", "Unknown action.");
    const [change, message] = changes[intent as keyof typeof changes];
    if (!(await changeBidder(prisma, shop.id, bidderId, change))) throw new RuleError("NOT_FOUND", "Bidder not found.");
    return message;
  });
};

export default function Bidders() {
  const { rows, brand, show, page, more } = useLoaderData<typeof loader>();
  const tabs = [["all", "All"], ["strikes", "With strikes"], ["blocked", "Blocked"]];
  return (
    <s-page heading="Bidders" inlineSize="large">
      <s-section padding="none">
        <s-box padding="base">
          <s-stack direction="inline" gap="small-300">
            {tabs.map(([key, label]) => (
              <s-button key={key} variant={key === show ? "secondary" : "tertiary"} href={`/app/bidders?show=${key}`}>{label}</s-button>
            ))}
          </s-stack>
        </s-box>
        {rows.length ? (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Bidder</s-table-header>
              <s-table-header listSlot="secondary">Status</s-table-header>
              <s-table-header format="numeric">Bids</s-table-header>
              <s-table-header>Strikes</s-table-header>
              <s-table-header>Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {rows.map((b) => (
                <s-table-row key={b.id}>
                  <s-table-cell>
                    {b.customerNumber
                      ? <s-link href={`shopify://admin/customers/${b.customerNumber}`}>{b.handle}</s-link> : b.handle}
                    {b.approved ? <> <s-badge tone="info">Approved</s-badge></> : null}
                  </s-table-cell>
                  <s-table-cell><Status value={b.status} /></s-table-cell>
                  <s-table-cell>{b.bids}</s-table-cell>
                  <s-table-cell>
                    {b.strikes.length ? b.strikes.map((s) => (
                      <s-stack key={s.id} gap="small-300">
                        <s-text>{when(s.createdAt, brand)}: {s.reason}</s-text>
                        <ActionForm intent="clear" values={{ strikeId: s.id }} button="Clear strike" variant="tertiary" />
                      </s-stack>
                    )) : "None"}
                  </s-table-cell>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-300">
                      {b.status === "BLOCKED"
                        ? <ActionForm intent="unblock" values={{ bidderId: b.id }} button="Unblock" />
                        : <ActionForm intent="block" values={{ bidderId: b.id }} button="Block" tone="critical"
                            confirm="This bidder can no longer bid in your shop." />}
                      <ActionForm intent={b.approved ? "unapprove" : "approve"} values={{ bidderId: b.id }}
                        button={b.approved ? "Remove approval" : "Approve for high-value lots"} />
                    </s-stack>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        ) : <s-box padding="base"><s-paragraph>No bidders here yet. Customers appear when they accept your terms.</s-paragraph></s-box>}
        {page > 1 || more ? (
          <s-box padding="base">
            <s-stack direction="inline" gap="small">
              {page > 1 ? <s-button href={`/app/bidders?show=${show}&page=${page - 1}`}>Previous</s-button> : null}
              {more ? <s-button href={`/app/bidders?show=${show}&page=${page + 1}`}>Next</s-button> : null}
            </s-stack>
          </s-box>
        ) : null}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
