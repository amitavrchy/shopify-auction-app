import { ensureBidder, getShopContext, prisma, publicLots } from "@card-auctions/db";
import type { Auction, Bidder, ShopContext } from "@card-auctions/db";
import { authenticate } from "../shopify.server";
import { graphqlOf } from "./admin.server";
import { QUERIES } from "./queries";

/**
 * Every storefront route starts here. Shopify signs the request, including who is logged
 * in, so the customer ID can be trusted; anything in the body cannot.
 */
export async function requireShopper(request: Request) {
  const { admin, liquid } = await authenticate.public.appProxy(request);
  const params = new URL(request.url).searchParams;
  const row = await prisma.shop.findUnique({ where: { domain: params.get("shop") ?? "" } });
  if (!row || row.uninstalledAt) throw Response.json({ ok: false, error: "SHOP_NOT_FOUND" }, { status: 404 });
  const ctx = await getShopContext(prisma, row.id);
  const number = params.get("logged_in_customer_id");
  const customerId = number && /^\d+$/.test(number) ? `gid://shopify/Customer/${number}` : null;
  const bidder = customerId
    ? await prisma.bidder.findUnique({ where: { shopId_customerId: { shopId: row.id, customerId } } }) : null;

  /** The bidder row is made the first time a customer does something. */
  async function register(): Promise<Bidder | null> {
    if (bidder || !customerId) return bidder;
    let firstName: string | null = null;
    if (admin) {
      firstName = await graphqlOf(admin)<{ customer: { firstName: string | null } | null }>(QUERIES.customer, { id: customerId })
        .then((r) => r.customer?.firstName ?? null, () => null); // the public name then comes from the ID
    }
    return ensureBidder(prisma, { shopId: row!.id, customerId, firstName });
  }
  return { ctx, shop: ctx.shop, customerId, bidder, register, liquid };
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
