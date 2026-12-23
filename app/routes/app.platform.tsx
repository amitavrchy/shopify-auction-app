import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, Form, useActionData, useFetcher, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { DISCORD_COMMANDS, PLANS } from "@card-auctions/core";
import { addWooStore, getDiscordBot, prisma, redactShop, uninstallShop, readDiscordBot, removeDiscordBot, RuleError, saveDiscordBot, savePlatformConfig } from "@card-auctions/db";
import { ActionForm, FieldGroups, flag, Result } from "../components/ui";
import { act, failed, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";
import { PLATFORM_FORM, platformFormValues, readPlatformForm } from "../lib/fields";

async function requireOwner(request: Request) {
  const admin = await requireAdmin(request);
  if (!admin.isPlatformAdmin) throw data("Not found", { status: 404 });
  return admin;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx } = await requireOwner(request);
  const bot = await getDiscordBot(prisma);
  const woo = await prisma.wooStore.findMany({
    orderBy: { createdAt: "asc" }, select: { url: true, shop: { select: { id: true, plan: true, uninstalledAt: true, timezone: true } } },
  });
  const byPlan = await prisma.shop.groupBy({ by: ["plan"], where: { uninstalledAt: null }, _count: true });
  return {
    woo: woo.map((w) => ({ id: w.shop.id, url: w.url, plan: w.shop.plan, removed: w.shop.uninstalledAt !== null })),
    // The token never leaves the server.
    bot: bot && { applicationId: bot.applicationId, publicKey: bot.publicKey },
    interactionsUrl: `${(process.env.ENGINE_PUBLIC_URL ?? "").replace(/\/$/, "")}/discord/interactions`,
    values: platformFormValues(ctx.platform), shops: byPlan.map((r) => ({ plan: r.plan, count: r._count })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await requireOwner(request);
  const form = await request.formData();
  return act(async () => {
    if (form.get("intent") === "discordBot") {
      const text = (name: string) => String(form.get(name) ?? "").trim();
      const bot = await readDiscordBot(prisma, { applicationId: text("applicationId"), publicKey: text("publicKey"), token: text("token") });
      const response = await fetch(`https://discord.com/api/v10/applications/${bot.applicationId}/commands`, {
        method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bot ${bot.token}` }, redirect: "error",
        body: JSON.stringify(DISCORD_COMMANDS), signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (!response?.ok) throw new RuleError("DISCORD", "Discord did not accept the bot. Check the application ID and the token.");
      await saveDiscordBot(prisma, bot, shop.domain);
      return "Discord bot saved, and its commands are registered";
    }
    const wooShop = () => prisma.shop.findFirstOrThrow({ where: { id: String(form.get("id")), woo: { isNot: null } } });
    if (form.get("intent") === "wooAdd") {
      const key = await addWooStore(prisma, String(form.get("url") ?? "").trim());
      return { ok: "Store added", secret: key };
    }
    if (form.get("intent") === "wooPlan") {
      const plan = PLANS.find((p) => p === form.get("plan"));
      if (!plan) throw new RuleError("INVALID", "Choose a plan.");
      await prisma.shop.update({ where: { id: (await wooShop()).id }, data: { plan } });
      return "Plan changed";
    }
    if (form.get("intent") === "wooDelete") {
      const { domain } = await wooShop();
      await uninstallShop(prisma, domain);
      await redactShop(prisma, domain);
      return "Store deleted";
    }
    if (form.get("intent") === "removeDiscordBot") {
      await removeDiscordBot(prisma);
      return "Discord bot removed";
    }
    const { errors } = await savePlatformConfig(prisma, readPlatformForm(form), shop.domain);
    return Object.keys(errors).length ? failed(errors) : "Plans saved";
  });
};

export default function Platform() {
  const { values, shops, bot, interactionsUrl, woo } = useLoaderData<typeof loader>();
  const result = useActionData<ActionResult>();
  const newStore = useFetcher<ActionResult & { secret?: string }>();
  const busy = useNavigation().state !== "idle";
  return (
    <s-page heading="Plans, fees and limits">
      <Form method="post">
        <s-stack gap="base">
          <Result result={result} />
          <s-banner tone="info">
            Limits and features apply to every shop at once. Prices, trials, fees and caps apply to shops that subscribe from
            now on: each shop keeps what it agreed to with Shopify, and can accept a higher cap on its Plan page.
          </s-banner>
          <s-text>Installed shops: {shops.map((s) => `${s.plan.toLowerCase()} ${s.count}`).join(", ") || "none"}</s-text>
          <FieldGroups groups={PLATFORM_FORM} source={values} brand={{ currency: "USD", timezone: "UTC" }} errors={result?.fields} />
          <s-stack direction="inline"><s-button type="submit" variant="primary" loading={flag(busy)}>Save plans</s-button></s-stack>
        </s-stack>
      </Form>
      <s-section heading="Discord bot">
        <s-stack gap="base">
          <s-paragraph>
            One bot serves every shop. Make an application in the Discord developer portal and copy these three values from it. After you save
            here, enter this address there as the interactions endpoint URL: {interactionsUrl}
          </s-paragraph>
          <ActionForm intent="discordBot" button={bot ? "Save bot" : "Add bot"}>
            <s-text-field name="applicationId" label="Application ID" value={bot?.applicationId ?? ""} />
            <s-text-field name="publicKey" label="Public key" value={bot?.publicKey ?? ""} />
            <s-password-field name="token" label="Bot token" details={bot ? "Leave empty to keep the stored token." : undefined} />
          </ActionForm>
          {bot ? <ActionForm intent="removeDiscordBot" button="Remove bot" tone="critical" confirm="Nobody can bid from Discord any more." /> : null}
        </s-stack>
      </s-section>
      <s-section heading="WooCommerce stores">
        <s-stack gap="base">
          <s-paragraph>
            Stores on WooCommerce connect with our plugin. You choose each store&apos;s plan here and bill it yourself: Shopify only
            charges Shopify stores.
          </s-paragraph>
          {woo.map((w) => (
            <s-stack key={w.id} gap="small">
              <s-text type="strong">{w.url}{w.removed ? " (disconnected)" : ""}</s-text>
              <ActionForm intent="wooPlan" values={{ id: w.id }} button="Save plan">
                <s-select name="plan" label="Plan" value={w.plan}>
                  {PLANS.map((p) => <s-option key={p} value={p}>{p.charAt(0) + p.slice(1).toLowerCase()}</s-option>)}
                </s-select>
              </ActionForm>
              <ActionForm intent="wooDelete" values={{ id: w.id }} button="Delete store" tone="critical"
                confirm="This ends its auctions and deletes all of its data. It cannot be undone." />
            </s-stack>
          ))}
          <newStore.Form method="post">
            <input type="hidden" name="intent" value="wooAdd" />
            <s-stack gap="small">
              <Result result={newStore.data} />
              {newStore.data?.secret ? (
                <s-banner tone="warning" heading="Connection key: copy it now, it is not shown again"><s-text>{newStore.data.secret}</s-text></s-banner>
              ) : null}
              <s-text-field name="url" label="Store address" placeholder="https://cards.example.com"
                details="Adding a store again gives it a new key and stops the old one." />
              <s-stack direction="inline"><s-button type="submit">Add store</s-button></s-stack>
            </s-stack>
          </newStore.Form>
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
