import { data } from "react-router";
import { ensureShop, getShopContext, prisma, RuleError } from "@card-auctions/db";
import type { ShopContext } from "@card-auctions/db";
import { authenticate } from "../shopify.server";
import { syncSubscription } from "./billing.server";
import { QUERIES } from "./queries";

export type AdminGraphQL = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
type AdminClient = { graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response> };

export function graphqlOf(admin: AdminClient): AdminGraphQL {
  return async <T>(query: string, variables: Record<string, unknown> = {}) => {
    const response = await admin.graphql(query, { variables });
    const body = (await response.json()) as { data?: T };
    if (!body.data) throw new Error("Shopify did not return data");
    return body.data;
  };
}

/** Throws the first user error a mutation reports, in Shopify's own words. */
export function check(result: { userErrors: { message: string }[] } | null | undefined) {
  if (!result) throw new RuleError("SHOPIFY", "Shopify did not accept the change.");
  if (result.userErrors.length) throw new RuleError("SHOPIFY", result.userErrors.map((e) => e.message).join(" "));
}

export type ShopInfo = {
  shop: { currencyCode: string; ianaTimezone: string; plan: { partnerDevelopment: boolean } };
  currentAppInstallation: {
    id: string;
    activeSubscriptions: {
      id: string; name: string; status: string; test: boolean; currentPeriodEnd: string | null;
      lineItems: { id: string; plan: { pricingDetails: {
        __typename: string; terms?: string; cappedAmount?: { amount: string }; balanceUsed?: { amount: string };
      } } }[];
    }[];
  };
};

const SETUP_TTL_MS = 10 * 60_000;
const setUp = new Map<string, number>();

/** Copies currency, time zone and plan from Shopify and tells the theme where the engine is. */
export async function setUpShop(domain: string, graphql: AdminGraphQL, force = false) {
  if (!force && Date.now() - (setUp.get(domain) ?? 0) < SETUP_TTL_MS) return;
  const info = await graphql<ShopInfo>(QUERIES.shop);
  const shop = await ensureShop(prisma, domain, {
    currency: info.shop.currencyCode, timezone: info.shop.ianaTimezone,
  });
  await syncSubscription(shop.id, info.currentAppInstallation.activeSubscriptions);
  const engineUrl = process.env.ENGINE_PUBLIC_URL;
  if (engineUrl) {
    check((await graphql<{ metafieldsSet: { userErrors: { message: string }[] } }>(QUERIES.metafieldsSet, {
      metafields: [{
        ownerId: info.currentAppInstallation.id, namespace: "engine", key: "url",
        type: "single_line_text_field", value: engineUrl.replace(/\/$/, ""),
      }],
    })).metafieldsSet);
  }
  setUp.set(domain, Date.now());
}
export const forgetSetup = (domain: string) => void setUp.delete(domain);

/** Every admin route starts here. */
export async function requireAdmin(request: Request) {
  const { admin, session, redirect } = await authenticate.admin(request);
  const graphql = graphqlOf(admin);
  await setUpShop(session.shop, graphql).catch((error) => {
    // Shopify being slow must not lock the merchant out of a shop we already know.
    if (error instanceof Response) throw error;
    console.error(`Setup of ${session.shop} failed:`, error);
  });
  const shop = await ensureShop(prisma, session.shop);
  const ctx = await getShopContext(prisma, shop.id);
  return { ctx, shop: ctx.shop, graphql, leaveApp: (url: string) => redirect(url, { target: "_top" }), isPlatformAdmin: isPlatformAdmin(session.shop) };
}

/** The app owner's own store(s): the only ones that may edit plan prices, fees, caps and limits. */
export function isPlatformAdmin(domain: string): boolean {
  return (process.env.PLATFORM_ADMIN_SHOPS ?? "").split(",").map((s) => s.trim()).filter(Boolean).includes(domain);
}

/** What the browser needs to show money and times. */
export const brand = (ctx: ShopContext) => ({ currency: ctx.shop.currency, timezone: ctx.shop.timezone, plan: ctx.shop.plan });

export type ActionResult = { ok?: string; error?: string; fields?: Record<string, string> };

/** Runs an action and turns a broken rule into a message on the page. */
export async function act(work: () => Promise<ActionResult | Response | string | ReturnType<typeof failed>>) {
  try {
    const result = await work();
    return typeof result === "string" ? { ok: result } : result;
  } catch (error) {
    if (error instanceof RuleError) return data({ error: error.message } as ActionResult, { status: 422 });
    throw error;
  }
}
export const failed = (fields: Record<string, string>) =>
  data({ error: "Check the marked fields.", fields } as ActionResult, { status: 422 });
