import { ensureBidder, getShopContext, prisma, publicLots } from "@card-auctions/db";
import type { Auction, Bidder, ShopContext } from "@card-auctions/db";
import { authenticate } from "../shopify.server";
import { graphqlOf } from "./admin.server";
import { QUERIES } from "./queries";
import { requireWooKey, wooId } from "./woo.server";

/**
 * Every storefront route starts here. Shopify signs the request, including who is logged
 * in, so the customer ID can be trusted; anything in the body cannot. A WooCommerce store's
 * plugin proves itself with its key instead, and says who is logged in there.
 */
export async function requireShopper(request: Request) {
  const { shopWhere, customerId, readName, liquid } = request.headers.has("Authorization") ? await fromWoo(request) : await fromShopify(request);
  const row = await prisma.shop.findUnique({ where: shopWhere });
  if (!row || row.uninstalledAt) throw Response.json({ ok: false, error: "SHOP_NOT_FOUND" }, { status: 404 });
  const ctx = await getShopContext(prisma, row.id);
  const bidder = customerId
    ? await prisma.bidder.findUnique({ where: { shopId_customerId: { shopId: row.id, customerId } } }) : null;

  /** The bidder row is made the first time a customer does something. */
  async function register(): Promise<Bidder | null> {
    if (bidder || !customerId) return bidder;
    // Without a name, the public name comes from the ID.
    return ensureBidder(prisma, { shopId: row!.id, customerId, firstName: await readName(customerId).catch(() => null) });
  }
  return { ctx, shop: ctx.shop, customerId, bidder, register, liquid };
}

async function fromShopify(request: Request) {
  const { admin, liquid } = await authenticate.public.appProxy(request);
  const params = new URL(request.url).searchParams;
  const number = params.get("logged_in_customer_id");
  return {
    shopWhere: { domain: params.get("shop") ?? "" }, liquid: liquid as (html: string, status?: number) => Response,
    customerId: number && /^\d+$/.test(number) ? `gid://shopify/Customer/${number}` : null,
    readName: async (id: string) => admin
      ? (await graphqlOf(admin)<{ customer: { firstName: string | null } | null }>(QUERIES.customer, { id })).customer?.firstName ?? null : null,
  };
}

async function fromWoo(request: Request) {
  const { shopId } = await requireWooKey(request);
  const number = request.headers.get("X-Customer-Id");
  return {
    shopWhere: { id: shopId },
    customerId: number && /^[1-9]\d*$/.test(number) ? wooId("Customer", number) : null,
    readName: async () => decodeURIComponent(request.headers.get("X-Customer-Name") ?? "") || null,
    // WordPress does not run Liquid.
    liquid: (html: string, status = 200) => new Response(html.replace(/\{% (end)?raw %\}/g, ""), {
      status, headers: { "Content-Type": "text/html; charset=utf-8" },
    }),
  };
}

export const json = (body: object, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
export const loginRequired = (path = "/") =>
  json({ ok: false, error: "LOGIN_REQUIRED", loginUrl: `/account/login?return_url=${encodeURIComponent(path)}` }, 401);

/** A JSON body from the shop's own pages. Forms on other sites cannot send this content type. */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (request.method !== "POST") throw json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
  if (!request.headers.get("Content-Type")?.includes("application/json")) {
    throw json({ ok: false, error: "JSON_REQUIRED" }, 415);
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw json({ ok: false, error: "INVALID_JSON" }, 400);
  return body as Record<string, unknown>;
}

export async function publicState(ctx: ShopContext, auction: Auction) {
  const [state] = await publicLots(prisma, ctx.shop, [auction], new Date());
  return state;
}
