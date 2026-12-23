import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useActionData, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { toDecimal, toZoned } from "@card-auctions/core";
import { dbNow, inTransaction, prisma, scheduleAuction, updateAuction } from "@card-auctions/db";
import { AuctionForm } from "../components/AuctionForm";
import type { AuctionFormValues } from "../components/AuctionForm";
import { act, brand, failed, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";
import { readAuctionForm } from "../lib/auctionForm";
import { loadVariant } from "../lib/products.server";

const find = (shopId: string, id: string | undefined) => prisma.auction.findFirst({
  where: { id: id ?? "", shopId, status: { in: ["DRAFT", "SCHEDULED"] } }, include: { details: true },
});

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const a = await find(shop.id, params.id);
  if (!a) throw redirect(`/app/auctions/${params.id}`);
  const starts = toZoned(a.startsAt.getTime(), shop.timezone);
  const ends = toZoned(a.endsAt.getTime(), shop.timezone);
  const amount = (n: number | null) => (n === null ? "" : toDecimal(n, shop.currency));
  const values: AuctionFormValues = {
    format: a.format, dropAmount: amount(a.dropAmount), dropEveryMin: a.dropEverySec ? String(a.dropEverySec / 60) : "",
    variantId: a.variantId, title: a.title, imageUrl: a.imageUrl,
    startsDate: starts.date, startsTime: starts.time, endsDate: ends.date, endsTime: ends.time,
    startPrice: amount(a.startPrice), reservePrice: amount(a.reservePrice), buyNowPrice: amount(a.buyNowPrice),
    buyNowUntilReserve: a.buyNowUntilReserve, softCloseWindowSec: a.softCloseWindowSec,
    softCloseExtendSec: a.softCloseExtendSec, maxExtensions: a.maxExtensions, incrementTableId: a.incrementTableId,
    requiresApproval: a.requiresApproval, isTest: a.isTest, details: { ...a.details },
  };
  const tables = await prisma.incrementTable.findMany({ where: { shopId: shop.id }, select: { id: true, name: true } });
  return { brand: brand(ctx), values, tables, id: a.id, title: a.title, scheduled: a.status === "SCHEDULED", inEvent: !!a.eventId };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { ctx, shop, graphql } = await requireAdmin(request);
  const form = await request.formData();
  const existing = await find(shop.id, params.id);
  if (!existing) return { error: "This auction can no longer be changed." };
  form.set("format", existing.format); // chosen once, when the auction is made
  if (existing.eventId) {
    // The event sets its lots' times; the form leaves them out.
    const starts = toZoned(existing.startsAt.getTime(), shop.timezone);
    const ends = toZoned(existing.endsAt.getTime(), shop.timezone);
    for (const [k, v] of Object.entries({
      startsDate: starts.date, startsTime: starts.time, endsDate: ends.date, endsTime: ends.time,
    })) form.set(k, v);
  }
  const { input, errors } = readAuctionForm(form, shop, ctx.settings, (await dbNow(prisma)).getTime());
  if (Object.keys(errors).length) return failed(errors);
  return act(async () => {
    const product = await loadVariant(graphql, input.variantId);
    const times = existing.eventId ? { startsAt: existing.startsAt, endsAt: existing.endsAt } : {};
    const updated = await updateAuction(prisma, shop.id, existing.id, { ...input, ...product, ...times });
    if (form.get("intent") === "schedule" && !updated.eventId) {
      await inTransaction(prisma, (tx) => scheduleAuction(tx, updated));
    }
    return redirect(updated.eventId ? `/app/events/${updated.eventId}` : `/app/auctions/${updated.id}`);
  });
};

export default function EditAuction() {
  const { brand, values, tables, id, title, scheduled, inEvent } = useLoaderData<typeof loader>();
  return (
    <s-page heading={`Edit ${title}`}>
      <s-link slot="breadcrumb-actions" href={`/app/auctions/${id}`}>{title}</s-link>
      <AuctionForm
        values={values} tables={tables} brand={brand} result={useActionData<ActionResult>()}
        scheduled={scheduled} inEvent={inEvent}
      />
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
