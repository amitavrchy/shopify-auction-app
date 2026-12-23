import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { DEFAULT_INCREMENTS, isDiscordWebhook, parseDecimal, toDecimal } from "@card-auctions/core";
import type { IncrementTable } from "@card-auctions/core";
import {
  decrypt, deleteIncrementTable, encrypt, prisma, RuleError, saveIncrementTable, saveShopSettings,
} from "@card-auctions/db";
import { ActionForm, FieldGroups, flag, Result } from "../components/ui";
import { act, brand, failed, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";
import { readSettingsForm, SETTINGS_FORM } from "../lib/fields";

const stepsText = (steps: IncrementTable, currency: string) =>
  steps.map((s) => `${toDecimal(s.fromMinor, currency)}, ${toDecimal(s.incrementMinor, currency)}`).join("\n");

function readSteps(text: string, currency: string): IncrementTable {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).map((line, i) => {
    const parts = line.split(",").map((p) => parseDecimal(p, currency));
    if (parts.length !== 2 || parts[0] === null || parts[1] === null) {
      throw new RuleError("INVALID", `Line ${i + 1}: write a price, a comma and an increment, such as "25.00, 1.00".`);
    }
    return { fromMinor: parts[0], incrementMinor: parts[1] };
  });
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const { discordWebhookUrl, ...settings } = ctx.settings;
  const tables = await prisma.incrementTable.findMany({ where: { shopId: shop.id }, orderBy: { name: "asc" } });
  return {
    brand: brand(ctx), settings,
    // The address is a secret: the page only learns whether there is one.
    discord: { allowed: ctx.can("DISCORD"), connected: discordWebhookUrl !== null },
    standard: stepsText(DEFAULT_INCREMENTS, shop.currency),
    tables: tables.map((t) => ({ id: t.id, name: t.name, steps: stepsText(t.steps as unknown as IncrementTable, shop.currency) })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { ctx, shop } = await requireAdmin(request);
  const form = await request.formData();
  const text = (name: string) => String(form.get(name) ?? "").trim();
  return act(async () => {
    const save = async (change: object) => saveShopSettings(prisma, shop.id, { ...ctx.settings, ...change });
    switch (form.get("intent")) {
      case "settings": {
        const { errors } = await saveShopSettings(prisma, shop.id, readSettingsForm(form, ctx.settings, shop.currency));
        return Object.keys(errors).length ? failed(errors) : "Settings saved";
      }
      case "table":
        await saveIncrementTable(prisma, shop.id, {
          id: text("id") || undefined, name: text("name"), steps: readSteps(text("steps"), shop.currency),
        });
        return "Increments saved";
      case "deleteTable":
        await deleteIncrementTable(prisma, shop.id, text("id"));
        if (ctx.settings.defaultIncrementTableId === text("id")) await save({ defaultIncrementTableId: null });
        return "Increments deleted";
      case "defaultTable": {
        const id = text("id") || null;
        if (id && !(await prisma.incrementTable.count({ where: { id, shopId: shop.id } }))) {
          throw new RuleError("NOT_FOUND", "Increment table not found.");
        }
        await save({ defaultIncrementTableId: id });
        return "Default changed";
      }
      case "discord": {
        if (!ctx.can("DISCORD")) throw new RuleError("PLAN_FEATURE", "Your plan does not include Discord alerts.");
        if (!isDiscordWebhook(text("url"))) {
          throw new RuleError("INVALID", "Paste a webhook address that starts with https://discord.com/api/webhooks/.");
        }
        await save({ discordWebhookUrl: encrypt(text("url")) });
        return "Discord connected";
      }
      case "discordTest": {
        if (!ctx.settings.discordWebhookUrl) throw new RuleError("INVALID", "Connect a Discord channel first.");
        const response = await fetch(decrypt(ctx.settings.discordWebhookUrl), {
          method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
          body: JSON.stringify({ content: "Card Auctions is connected to this channel.", allowed_mentions: { parse: [] } }),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        if (!response?.ok) throw new RuleError("DISCORD", "Discord did not accept the message. Check that the webhook still exists.");
        return "Test message sent";
      }
      case "discordRemove":
        await save({ discordWebhookUrl: null });
        return "Discord disconnected";
      default:
        throw new RuleError("INVALID", "Unknown action.");
    }
  });
};

export default function Settings() {
  const { settings, brand, tables, standard, discord } = useLoaderData<typeof loader>();
  const result = useActionData<ActionResult>();
  const busy = useNavigation().state !== "idle";
  const stepsHelp = `One step per line: from this price, bids go up by this amount (${brand.currency}). The first line starts at 0.`;
  return (
    <s-page heading="Settings">
      <s-stack gap="base">
        <Form method="post">
          <input type="hidden" name="intent" value="settings" />
          <s-stack gap="base">
            <Result result={result} />
            <FieldGroups groups={SETTINGS_FORM} source={settings} brand={brand} errors={result?.fields} />
            <s-stack direction="inline"><s-button type="submit" variant="primary" loading={flag(busy)}>Save settings</s-button></s-stack>
          </s-stack>
        </Form>

        <s-section heading="Bid increments">
          <s-stack gap="large">
            <ActionForm intent="defaultTable" button="Save default">
              <s-select name="id" label="Use for new auctions" value={settings.defaultIncrementTableId ?? ""}>
                <s-option value="">Standard increments</s-option>
                {tables.map((t) => <s-option key={t.id} value={t.id}>{t.name}</s-option>)}
              </s-select>
            </ActionForm>
            {tables.map((t) => (
              <s-stack key={t.id} gap="small">
                <ActionForm intent="table" values={{ id: t.id }} button="Save increments">
                  <s-text-field name="name" label="Name" value={t.name} />
                  <s-text-area name="steps" label="Steps" rows={6} value={t.steps} details={stepsHelp} />
                </ActionForm>
                <ActionForm intent="deleteTable" values={{ id: t.id }} button={`Delete ${t.name}`} tone="critical"
                  confirm="This cannot be undone." />
              </s-stack>
            ))}
            <ActionForm key={tables.length} intent="table" button="Add increments">
              <s-text-field name="name" label="New table name" />
              <s-text-area name="steps" label="Steps" rows={10} value={standard} details={stepsHelp} />
            </ActionForm>
          </s-stack>
        </s-section>

        <s-section heading="Discord alerts">
          {discord.allowed ? (
            <s-stack gap="base">
              <s-paragraph>
                {discord.connected ? "A Discord channel is connected." : "In Discord: channel settings, Integrations, Webhooks, copy the webhook URL."}
              </s-paragraph>
              <ActionForm intent="discord" button={discord.connected ? "Replace" : "Connect"}>
                <s-text-field name="url" label="Webhook URL" placeholder="https://discord.com/api/webhooks/..." />
              </ActionForm>
              {discord.connected ? <ActionForm intent="discordTest" button="Send test" /> : null}
              {discord.connected ? <ActionForm intent="discordRemove" button="Disconnect" tone="critical" confirm="Alerts stop." /> : null}
            </s-stack>
          ) : <s-link href="/app/billing">See which plan includes Discord alerts</s-link>}
        </s-section>
      </s-stack>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
