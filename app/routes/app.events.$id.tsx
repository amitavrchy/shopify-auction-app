import { useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { parseDecimal, staggerEndTimes, toZoned } from "@card-auctions/core";
import {
  addEventLots, cancelEvent, moveEventLot, prisma, publishEvent, removeEventLot, RuleError, setEventVideo, updateEvent,
} from "@card-auctions/db";
import { EventFields } from "../components/EventFields";
import { ActionForm, flag, money, Result, Status, when } from "../components/ui";
import { act, brand, failed, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";
import { readEventForm } from "../lib/eventForm";
import { loadVariants } from "../lib/products.server";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const event = await prisma.event.findFirst({
    where: { id: params.id, shopId: shop.id },
    include: { lots: {
      orderBy: { lotNumber: "asc" },
      select: { id: true, title: true, lotNumber: true, status: true, outcome: true, startPrice: true, currentPrice: true, bidCount: true, endsAt: true },
    } },
  });
  if (!event) throw data("Event not found", { status: 404 });
  const { lots, ...e } = event;
  // The preview uses the same function that sets the real times when the event is published.
  const ends = staggerEndTimes(e.firstLotEndsAt.getTime(), e.staggerSeconds, lots.length);
  const starts = toZoned(e.startsAt.getTime(), shop.timezone);
  const first = toZoned(e.firstLotEndsAt.getTime(), shop.timezone);
  return {
    brand: brand(ctx), event: e, canPremium: ctx.can("BUYERS_PREMIUM"), canImport: ctx.can("CSV_IMPORT"), canVideo: ctx.can("LIVE_VIDEO"),
    lots: lots.map((l, i) => ({ ...l, endsAt: e.status === "DRAFT" ? new Date(ends[i]) : l.endsAt })),
    values: {
      title: e.title, description: e.description ?? "", startsDate: starts.date, startsTime: starts.time,
      endsDate: first.date, endsTime: first.time, staggerSeconds: e.staggerSeconds,
      premium: String(e.buyersPremiumBps / 100), isTest: e.isTest,
    },
  };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { ctx, shop, graphql } = await requireAdmin(request);
  const form = await request.formData();
  const id = params.id!;
  const auctionId = String(form.get("auctionId") ?? "");
  const intent = form.get("intent");
  if (intent === "save") {
    const { input, errors } = readEventForm(form, shop.timezone, Date.now());
    if (Object.keys(errors).length) return failed(errors);
    return act(async () => {
      await updateEvent(prisma, shop.id, id, input);
      return "Event saved";
    });
  }
  return act(async () => {
    switch (intent) {
      case "add": {
        const ids = [...new Set(form.getAll("variantId").map(String))].slice(0, 100);
        const startPrice = parseDecimal(String(form.get("startPrice") ?? ""), shop.currency);
        if (startPrice === null) throw new RuleError("INVALID", "Enter a starting bid such as 1.00.");
        if (!ids.length) throw new RuleError("INVALID", "Choose at least one product.");
        const { settings } = ctx;
        const products = await loadVariants(graphql, ids);
        await addEventLots(prisma, shop.id, id, products.map((p) => ({
          ...p, startPrice, softCloseWindowSec: settings.softCloseWindowSec, softCloseExtendSec: settings.softCloseExtendSec,
          maxExtensions: settings.defaultMaxExtensions, incrementTableId: settings.defaultIncrementTableId,
        })));
        return products.length === 1 ? "Lot added" : `${products.length} lots added`;
      }
      case "remove":
        await removeEventLot(prisma, shop.id, id, auctionId);
        return "Lot removed";
      case "up":
      case "down":
        await moveEventLot(prisma, shop.id, id, auctionId, intent === "up" ? -1 : 1);
        return {};
      case "video":
        await setEventVideo(prisma, shop.id, id, String(form.get("videoUrl") ?? "").trim());
        return "Video saved";
      case "publish":
        await publishEvent(prisma, shop.id, id);
        return "Event published";
      case "cancel":
        await cancelEvent(prisma, shop.id, id);
        return "Event cancelled";
      default:
        throw new RuleError("INVALID", "Unknown action.");
    }
  });
};

export default function EventPage() {
  const { event: e, lots, brand, values, canPremium, canImport, canVideo } = useLoaderData<typeof loader>();
  const draft = e.status === "DRAFT";
  const over = e.status === "ENDED" || e.status === "CANCELLED";
  const details = useFetcher<ActionResult>();
  return (
    <s-page heading={e.title}>
      <s-link slot="breadcrumb-actions" href="/app/events">Events</s-link>
      <s-section heading={draft ? "Lots and closing times" : "Lots"}>
        <s-stack gap="base">
          {lots.length ? (
            <s-table>
              <s-table-header-row>
                <s-table-header format="numeric">Lot</s-table-header>
                <s-table-header listSlot="primary">Item</s-table-header>
                <s-table-header format="currency">{draft ? "Starting bid" : "Price"}</s-table-header>
                <s-table-header>Ends</s-table-header>
                <s-table-header>{draft ? "Order" : "Status"}</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {lots.map((l, i) => (
                  <s-table-row key={l.id}>
                    <s-table-cell>{draft ? i + 1 : l.lotNumber}</s-table-cell>
                    <s-table-cell>
                      <s-link href={draft ? `/app/auctions/${l.id}/edit` : `/app/auctions/${l.id}`}>{l.title}</s-link>
                    </s-table-cell>
                    <s-table-cell>{money(draft ? l.startPrice : l.currentPrice, brand)}</s-table-cell>
                    <s-table-cell>{when(l.endsAt, brand)}</s-table-cell>
                    <s-table-cell>
                      {draft ? (
                        <s-stack direction="inline" gap="small-300">
                          {i > 0 ? <ActionForm intent="up" values={{ auctionId: l.id }} button="Up" variant="tertiary" /> : null}
                          {i < lots.length - 1 ? <ActionForm intent="down" values={{ auctionId: l.id }} button="Down" variant="tertiary" /> : null}
                          <ActionForm intent="remove" values={{ auctionId: l.id }} button="Remove" variant="tertiary" />
                        </s-stack>
                      ) : <Status value={l.outcome ?? l.status} />}
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          ) : <s-paragraph>No lots yet.</s-paragraph>}
          {draft ? <AddLots currency={brand.currency} /> : null}
          {draft && canImport ? <s-link href={`/app/import?event=${e.id}`}>Import lots from a CSV file</s-link> : null}
        </s-stack>
      </s-section>

      {draft ? (
        <s-section heading="Event details">
          <details.Form method="post">
            <input type="hidden" name="intent" value="save" />
            <s-stack gap="base">
              <Result result={details.data} />
              <EventFields values={values} brand={brand} errors={details.data?.fields} canPremium={canPremium} />
              <s-stack direction="inline">
                <s-button type="submit" loading={flag(details.state !== "idle")}>Save details</s-button>
              </s-stack>
            </s-stack>
          </details.Form>
        </s-section>
      ) : null}

      {canVideo && !over ? (
        <s-section heading="Live video">
          <ActionForm intent="video" button="Save video">
            <s-text-field name="videoUrl" label="YouTube or Twitch address" value={e.videoUrl ?? ""}
              details="Plays at the top of the event page. You can change it until the event is over. Leave empty for no video." />
          </ActionForm>
        </s-section>
      ) : null}

      <s-section slot="aside" heading="Summary">
        <s-stack gap="base">
          <s-stack direction="inline" gap="small-300">
            <Status value={e.status} />{e.isTest ? <s-badge>Test</s-badge> : null}
          </s-stack>
          <s-text>Bidding opens {when(e.startsAt, brand)}</s-text>
          <s-text>First lot ends {when(e.firstLotEndsAt, brand)}</s-text>
          {lots.length ? <s-text>Last lot ends {when(lots[lots.length - 1].endsAt, brand)}</s-text> : null}
          {e.buyersPremiumBps ? <s-text>Buyer&apos;s premium {e.buyersPremiumBps / 100}%</s-text> : null}
          {draft && lots.length ? (
            <ActionForm intent="publish" button="Publish event" variant="primary"
              confirm="After this, lots can't be added, removed or reordered." />
          ) : null}
          {over ? null : (
            <ActionForm intent="cancel" button="Cancel event" tone="critical"
              confirm="All open lots are cancelled, and everyone who bid gets an email." />
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

function AddLots({ currency }: { currency: string }) {
  const shopify = useAppBridge();
  const fetcher = useFetcher<ActionResult>();
  const [picked, setPicked] = useState<{ id: string; title: string }[]>([]);
  async function pick() {
    const products = await shopify.resourcePicker({
      type: "product", action: "add", multiple: true, filter: { variants: true, draft: false, archived: false },
    });
    // One lot per product: the checkout guard works on whole products.
    if (products) setPicked(products.flatMap((p) => (p.variants[0]?.id ? [{ id: p.variants[0].id, title: p.title }] : [])));
  }
  return (
    <fetcher.Form method="post" onSubmit={() => setPicked([])}>
      <input type="hidden" name="intent" value="add" />
      {picked.map((p) => <input key={p.id} type="hidden" name="variantId" value={p.id} />)}
      <s-stack gap="small">
        <Result result={fetcher.data} />
        {picked.length ? (
          <>
            <s-text>{picked.map((p) => p.title).join(", ")}</s-text>
            <s-text-field name="startPrice" label="Starting bid for each" suffix={currency} value="1" />
          </>
        ) : null}
        <s-stack direction="inline" gap="small">
          <s-button onClick={pick}>{picked.length ? "Choose again" : "Add products"}</s-button>
          {picked.length ? <s-button type="submit" variant="primary">Add {picked.length} lot(s)</s-button> : null}
        </s-stack>
      </s-stack>
    </fetcher.Form>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
