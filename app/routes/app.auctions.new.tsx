import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { redirect, useActionData, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { toZoned } from "@card-auctions/core";
import { createAuction, dbNow, inTransaction, prisma } from "@card-auctions/db";
import { AuctionForm } from "../components/AuctionForm";
import type { AuctionFormValues } from "../components/AuctionForm";
import { act, brand, failed, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";
import { readAuctionForm, readFormat } from "../lib/auctionForm";
import { loadVariant } from "../lib/products.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const { settings } = ctx;
  const now = (await dbNow(prisma)).getTime();
  const starts = toZoned(now, shop.timezone);
  const ends = toZoned(now + 7 * 86_400_000, shop.timezone);
  const params = new URL(request.url).searchParams;
  const canFormats = ctx.can("FORMATS");
  const values: AuctionFormValues = {
    format: canFormats ? readFormat(params.get("format")) : "ENGLISH", dropAmount: "", dropEveryMin: "60",
    startsDate: starts.date, startsTime: starts.time, endsDate: ends.date, endsTime: ends.time,
    startPrice: "", reservePrice: "", buyNowPrice: "", buyNowUntilReserve: false,
    softCloseWindowSec: settings.softCloseWindowSec, softCloseExtendSec: settings.softCloseExtendSec,
    maxExtensions: settings.defaultMaxExtensions, incrementTableId: settings.defaultIncrementTableId,
    requiresApproval: false, isTest: params.has("test"), details: {},
  };
  const tables = await prisma.incrementTable.findMany({ where: { shopId: shop.id }, select: { id: true, name: true } });
  return { brand: brand(ctx), values, tables, canFormats };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { ctx, shop, graphql } = await requireAdmin(request);
  const form = await request.formData();
  const { input, errors } = readAuctionForm(form, shop, ctx.settings, (await dbNow(prisma)).getTime());
  if (Object.keys(errors).length) return failed(errors);
  return act(async () => {
    const product = await loadVariant(graphql, input.variantId);
    const auction = await inTransaction(prisma, (tx) =>
      createAuction(tx, shop.id, { ...input, ...product }, { schedule: form.get("intent") !== "draft" }));
    return redirect(`/app/auctions/${auction.id}`);
  });
};

export default function NewAuction() {
  const { brand, values, tables, canFormats } = useLoaderData<typeof loader>();
  return (
    <s-page heading="New auction">
      <s-link slot="breadcrumb-actions" href="/app/auctions">Auctions</s-link>
      <AuctionForm key={values.format} canFormats={canFormats} values={values} tables={tables} brand={brand} result={useActionData<ActionResult>()} />
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
