import { useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { fromZoned, toZoned } from "@card-auctions/core";
import {
  addEventLots, assertPlanLimit, createAuction, dbNow, inTransaction, prisma, RuleError,
} from "@card-auctions/db";
import { Upgrade } from "../components/Upgrade";
import { flag, money, Result } from "../components/ui";
import { act, brand, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";
import { CSV_COLUMNS, MAX_CSV_ROWS, readCsvLots } from "../lib/csv";
import { createProduct } from "../lib/products.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const events = await prisma.event.findMany({
    where: { shopId: shop.id, status: "DRAFT" }, orderBy: { createdAt: "desc" }, select: { id: true, title: true },
  });
  const end = toZoned(Date.now() + 7 * 86_400_000, shop.timezone);
  return {
    brand: brand(ctx), allowed: ctx.can("CSV_IMPORT"), events, end,
    eventId: new URL(request.url).searchParams.get("event") ?? "",
  };
};

type Row = { title: string; startPrice: number; reservePrice: number | null; grade: string };
type ImportResult = ActionResult & {
  rows?: Row[]; problems?: { row: number; message: string }[]; done?: { count: number; eventId: string | null };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { ctx, shop, graphql } = await requireAdmin(request);
  const form = await request.formData();
  return act(async (): Promise<ImportResult> => {
    if (!ctx.can("CSV_IMPORT")) throw new RuleError("PLAN_FEATURE", "Your plan does not include CSV import.");
    const { lots, errors } = readCsvLots(String(form.get("csv") ?? ""), shop.currency);
    if (errors.length) return { problems: errors.slice(0, 100) };
    if (form.get("intent") !== "import") {
      return { rows: lots.map((l) => ({
        title: l.title, startPrice: l.startPrice, reservePrice: l.reservePrice,
        grade: [l.details.grader, l.details.grade].filter(Boolean).join(" "),
      })) };
    }

    // Everything that can be refused is refused before the first product exists.
    const eventId = String(form.get("eventId") ?? "") || null;
    const isTest = form.has("isTest");
    const now = await dbNow(prisma);
    const endsAt = eventId ? null : fromZoned(String(form.get("endsDate") ?? ""), String(form.get("endsTime") ?? "").trim(), shop.timezone);
    if (eventId) {
      const event = await prisma.event.findFirst({ where: { id: eventId, shopId: shop.id, status: "DRAFT" } });
      if (!event) throw new RuleError("INVALID", "Choose a draft event.");
    } else {
      if (endsAt === null || endsAt <= now.getTime()) throw new RuleError("INVALID", "Choose an end time in the future.");
      await inTransaction(prisma, (tx) => assertPlanLimit(tx, shop.id, isTest ? 0 : lots.length, now));
    }

    const { settings } = ctx;
    const products: Awaited<ReturnType<typeof createProduct>>[] = new Array(lots.length);
    const problems: { row: number; message: string }[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: 5 }, async () => {
      while (next < lots.length) {
        const i = next++;
        try {
          products[i] = await createProduct(graphql, lots[i], shop.currency);
        } catch (error) {
          problems.push({ row: i + 2, message: error instanceof Error ? error.message : "Shopify refused this product." });
        }
      }
    }));
    const ready = lots.flatMap((lot, i) => (products[i] ? [{
      ...products[i], startPrice: lot.startPrice, reservePrice: lot.reservePrice, buyNowPrice: lot.buyNowPrice,
      details: lot.details, publishProduct: true, softCloseWindowSec: settings.softCloseWindowSec,
      softCloseExtendSec: settings.softCloseExtendSec, maxExtensions: settings.defaultMaxExtensions,
      incrementTableId: settings.defaultIncrementTableId,
    }] : []));
    if (ready.length && eventId) await addEventLots(prisma, shop.id, eventId, ready);
    else if (ready.length) {
      await prisma.$transaction(async (tx) => {
        for (const lot of ready) {
          await createAuction(tx, shop.id, { ...lot, startsAt: now, endsAt: new Date(endsAt!), isTest }, { schedule: true });
        }
      }, { maxWait: 10_000, timeout: 60_000 });
    }
    return { done: { count: ready.length, eventId }, problems: problems.sort((a, b) => a.row - b.row) };
  });
};

export default function Import() {
  const { brand, allowed, events, eventId, end } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<ImportResult>();
  const [csv, setCsv] = useState("");
  const result = fetcher.data;
  const busy = fetcher.state !== "idle";
  if (!allowed) return <s-page heading="Import lots"><Upgrade feature="CSV import" /></s-page>;
  const template = `data:text/csv;charset=utf-8,${encodeURIComponent(`${CSV_COLUMNS.join(",")}\n`)}`;
  return (
    <s-page heading="Import lots">
      <s-section heading="1. Choose a file">
        <s-stack gap="base">
          <s-paragraph>
            Each row becomes a product and an auction, up to {MAX_CSV_ROWS} rows. Only title and start_price are required.
          </s-paragraph>
          <a href={template} download="card-auctions.csv">Download an empty file with the right columns</a>
          <label>
            CSV file{" "}
            <input type="file" accept=".csv,text/csv" onChange={async (event) => {
              const file = event.currentTarget.files?.[0];
              if (!file) return;
              const text = await file.text();
              setCsv(text);
              fetcher.submit({ intent: "check", csv: text }, { method: "post" });
            }} />
          </label>
          <Result result={result} />
          {result?.done ? (
            <s-banner tone="success" heading={`${result.done.count} lot(s) imported`}>
              <s-link href={result.done.eventId ? `/app/events/${result.done.eventId}` : "/app/auctions?show=scheduled"}>See them</s-link>
            </s-banner>
          ) : null}
          {result?.problems?.length ? (
            <s-banner tone="critical" heading={result.done ? "Some rows were not imported" : "Fix these rows, then choose the file again"}>
              <s-unordered-list>
                {result.problems.map((p, i) => <s-list-item key={i}>Row {p.row}: {p.message}</s-list-item>)}
              </s-unordered-list>
            </s-banner>
          ) : null}
        </s-stack>
      </s-section>
      {result?.rows ? (
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="import" />
          <input type="hidden" name="csv" value={csv} />
          <s-section heading={`2. Check ${result.rows.length} lot(s)`}>
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Title</s-table-header>
                <s-table-header>Grade</s-table-header>
                <s-table-header format="currency">Starting bid</s-table-header>
                <s-table-header format="currency">Reserve</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {result.rows.map((r, i) => (
                  <s-table-row key={i}>
                    <s-table-cell>{r.title}</s-table-cell><s-table-cell>{r.grade || "–"}</s-table-cell>
                    <s-table-cell>{money(r.startPrice, brand)}</s-table-cell>
                    <s-table-cell>{money(r.reservePrice, brand)}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          </s-section>
          <s-section heading="3. Import">
            <s-stack gap="base">
              <s-select name="eventId" label="Add to" value={eventId}>
                <s-option value="">Single auctions that start now</s-option>
                {events.map((e) => <s-option key={e.id} value={e.id}>{e.title}</s-option>)}
              </s-select>
              <s-paragraph>For single auctions, set when they end ({brand.timezone}). An event sets its own times.</s-paragraph>
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-date-field name="endsDate" label="End date" value={end.date} />
                <s-text-field name="endsTime" label="End time" value={end.time} />
              </s-grid>
              <s-checkbox name="isTest" value="on" label="Test auctions" details="Events use their own test setting." />
              <s-stack direction="inline">
                <s-button type="submit" variant="primary" loading={flag(busy)}>Import {result.rows.length} lot(s)</s-button>
              </s-stack>
            </s-stack>
          </s-section>
        </fetcher.Form>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
