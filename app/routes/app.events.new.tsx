import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { toZoned } from "@card-auctions/core";
import { createEvent, dbNow, prisma } from "@card-auctions/db";
import { EventFields } from "../components/EventFields";
import { flag, Result } from "../components/ui";
import { act, brand, failed, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";
import { readEventForm } from "../lib/eventForm";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const now = (await dbNow(prisma)).getTime();
  const starts = toZoned(now + 86_400_000, shop.timezone);
  const ends = toZoned(now + 8 * 86_400_000, shop.timezone);
  return {
    brand: brand(ctx), canPremium: ctx.can("BUYERS_PREMIUM"),
    values: {
      title: "", description: "", startsDate: starts.date, startsTime: "18:00", endsDate: ends.date, endsTime: "18:00",
      staggerSeconds: 60, premium: "0", isTest: false,
    },
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const { input, errors } = readEventForm(await request.formData(), shop.timezone, Date.now());
  if (Object.keys(errors).length) return failed(errors);
  return act(async () => redirect(`/app/events/${(await createEvent(prisma, shop.id, input)).id}`));
};

export default function NewEvent() {
  const { values, brand, canPremium } = useLoaderData<typeof loader>();
  const result = useActionData<ActionResult>();
  const busy = useNavigation().state !== "idle";
  return (
    <s-page heading="New event">
      <s-link slot="breadcrumb-actions" href="/app/events">Events</s-link>
      <Form method="post">
        <s-section>
          <s-stack gap="base">
            <Result result={result} />
            <EventFields values={values} brand={brand} errors={result?.fields} canPremium={canPremium} />
            <s-stack direction="inline">
              <s-button type="submit" variant="primary" loading={flag(busy)}>Continue to lots</s-button>
            </s-stack>
          </s-stack>
        </s-section>
      </Form>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
