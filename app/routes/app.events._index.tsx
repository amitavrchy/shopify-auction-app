import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { prisma } from "@card-auctions/db";
import { Upgrade } from "../components/Upgrade";
import { Status, when } from "../components/ui";
import { brand, requireAdmin } from "../lib/admin.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const rows = await prisma.event.findMany({
    where: { shopId: shop.id }, orderBy: { startsAt: "desc" }, take: 100, include: { _count: { select: { lots: true } } },
  });
  return { brand: brand(ctx), rows, allowed: ctx.can("EVENTS") };
};

export default function Events() {
  const { rows, brand, allowed } = useLoaderData<typeof loader>();
  return (
    <s-page heading="Events">
      {allowed ? <s-button slot="primary-action" variant="primary" href="/app/events/new">New event</s-button> : null}
      {allowed ? null : <Upgrade feature="Events with lots that close one after another" />}
      {rows.length ? (
        <s-section padding="none">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Event</s-table-header>
              <s-table-header listSlot="secondary">Status</s-table-header>
              <s-table-header format="numeric">Lots</s-table-header>
              <s-table-header>Bidding opens</s-table-header>
              <s-table-header>First lot ends</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {rows.map((e) => (
                <s-table-row key={e.id}>
                  <s-table-cell>
                    <s-link href={`/app/events/${e.id}`}>{e.title}</s-link>{e.isTest ? <> <s-badge>Test</s-badge></> : null}
                  </s-table-cell>
                  <s-table-cell><Status value={e.status} /></s-table-cell>
                  <s-table-cell>{e._count.lots}</s-table-cell>
                  <s-table-cell>{when(e.startsAt, brand)}</s-table-cell>
                  <s-table-cell>{when(e.firstLotEndsAt, brand)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      ) : allowed ? (
        <s-section><s-paragraph>An event groups lots that open together and close one after another.</s-paragraph></s-section>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
