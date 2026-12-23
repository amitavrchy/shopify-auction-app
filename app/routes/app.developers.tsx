import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { WEBHOOK_EVENTS } from "@card-auctions/core";
import { addWebhookEndpoint, createApiKey, deleteApiKey, prisma, RuleError } from "@card-auctions/db";
import { Upgrade } from "../components/Upgrade";
import { ActionForm, Result, when } from "../components/ui";
import { act, brand, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const [keys, endpoints] = await Promise.all([
    prisma.apiKey.findMany({
      where: { shopId: shop.id }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, hint: true, lastUsedAt: true },
    }),
    prisma.webhookEndpoint.findMany({
      where: { shopId: shop.id }, orderBy: { createdAt: "asc" },
      select: { id: true, url: true, events: true, active: true, lastError: true, lastOkAt: true },
    }),
  ]);
  return {
    brand: brand(ctx), allowed: ctx.can("API"), keys, endpoints, perMinute: ctx.platform.apiPerMinute,
    api: `${(process.env.ENGINE_PUBLIC_URL ?? "").replace(/\/$/, "")}/api/v1`,
  };
};

type Created = ActionResult & { secret?: { label: string; value: string } };

export const action = async ({ request }: ActionFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const form = await request.formData();
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const id = text("id");
  return act(async (): Promise<Created | string> => {
    const intent = form.get("intent");
    if (!ctx.can("API") && (intent === "key" || intent === "webhook" || intent === "on")) {
      throw new RuleError("PLAN_FEATURE", "Your plan does not include the bidding API and webhooks.");
    }
    switch (intent) {
      case "key":
        return { ok: "Key created", secret: { label: "Your new API key", value: await createApiKey(prisma, shop.id, text("name")) } };
      case "deleteKey":
        await deleteApiKey(prisma, shop.id, id);
        return "Key deleted";
      case "webhook":
        return { ok: "Webhook added", secret: { label: "This webhook's signing secret", value:
          await addWebhookEndpoint(prisma, shop.id, { url: text("url"), events: form.getAll("events").map(String) }) } };
      case "on":
        await prisma.webhookEndpoint.updateMany({ where: { id, shopId: shop.id }, data: { active: true, lastError: null } });
        return "Webhook turned on";
      case "deleteWebhook":
        await prisma.webhookEndpoint.deleteMany({ where: { id, shopId: shop.id } });
        return "Webhook deleted";
      default:
        throw new RuleError("INVALID", "Unknown action.");
    }
  });
};

export default function Developers() {
  const { brand, allowed, keys, endpoints, api, perMinute } = useLoaderData<typeof loader>();
  const newKey = useFetcher<Created>();
  const newHook = useFetcher<Created>();
  if (!allowed) return <s-page heading="Developers"><Upgrade feature="The bidding API" /></s-page>;
  return (
    <s-page heading="Developers">
      <s-section heading="API keys">
        <s-stack gap="base">
          <s-paragraph>
            Let your own website or app show auctions and place bids for your customers. Use a key on your server only: whoever
            has it can bid as any of your customers.
          </s-paragraph>
          <s-text>Address: {api} · up to {perMinute} calls a minute per key</s-text>
          {keys.map((k) => (
            <s-stack key={k.id} direction="inline" gap="base" alignItems="center">
              <s-text type="strong">{k.name}</s-text><s-text color="subdued">ends in {k.hint}</s-text>
              <s-text color="subdued">{k.lastUsedAt ? `Last used ${when(k.lastUsedAt, brand)}` : "Never used"}</s-text>
              <ActionForm intent="deleteKey" values={{ id: k.id }} button="Delete" tone="critical" variant="tertiary"
                confirm="Everything that uses this key stops working at once." />
            </s-stack>
          ))}
          <newKey.Form method="post">
            <input type="hidden" name="intent" value="key" />
            <s-stack gap="small">
              <Result result={newKey.data} /><Secret of={newKey.data} />
              <s-text-field name="name" label="Name for a new key" placeholder="Website" />
              <s-stack direction="inline"><s-button type="submit">Create key</s-button></s-stack>
            </s-stack>
          </newKey.Form>
        </s-stack>
      </s-section>
      <s-section heading="Webhooks">
        <s-stack gap="base">
          <s-paragraph>We send these events to your server as they happen, signed with the webhook&apos;s secret.</s-paragraph>
          {endpoints.map((e) => (
            <s-stack key={e.id} gap="small-300">
              <s-stack direction="inline" gap="small-300">
                <s-text type="strong">{e.url}</s-text>
                <s-badge tone={e.active ? "success" : "critical"}>{e.active ? "On" : "Off"}</s-badge>
              </s-stack>
              <s-text color="subdued">{e.events.join(", ")}</s-text>
              {e.lastError ? <s-text tone="critical">Last delivery failed: {e.lastError}</s-text>
                : e.lastOkAt ? <s-text color="subdued">Last delivery {when(e.lastOkAt, brand)}</s-text> : null}
              <s-stack direction="inline" gap="small">
                {e.active ? null : <ActionForm intent="on" values={{ id: e.id }} button="Turn on" />}
                <ActionForm intent="deleteWebhook" values={{ id: e.id }} button="Delete" tone="critical" variant="tertiary" confirm="Events are no longer sent there." />
              </s-stack>
            </s-stack>
          ))}
          <newHook.Form method="post">
            <input type="hidden" name="intent" value="webhook" />
            <s-stack gap="small">
              <Result result={newHook.data} /><Secret of={newHook.data} />
              <s-text-field name="url" label="Address of a new webhook" placeholder="https://" />
              {Object.entries(WEBHOOK_EVENTS).map(([event, about]) => (
                <s-checkbox key={event} name="events" value={event} label={about} details={event} checked />
              ))}
              <s-stack direction="inline"><s-button type="submit">Add webhook</s-button></s-stack>
            </s-stack>
          </newHook.Form>
        </s-stack>
      </s-section>
    </s-page>
  );
}

function Secret({ of }: { of: Created | undefined }) {
  return of?.secret ? (
    <s-banner tone="warning" heading={`${of.secret.label}: copy it now, it is not shown again`}><s-text>{of.secret.value}</s-text></s-banner>
  ) : null;
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
