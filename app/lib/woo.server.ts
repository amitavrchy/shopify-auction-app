import { findApiKey, prisma } from "@card-auctions/db";

/** Customer, Product, ... numbers of a WooCommerce store, in the same shape as Shopify's IDs. */
export const wooId = (kind: "Customer" | "Product" | "ProductVariant" | "Order", number: unknown) => `gid://woo/${kind}/${String(number)}`;

/** The key of a WooCommerce plugin. Keys of Shopify stores do not work here. */
export async function requireWooKey(request: Request): Promise<{ shopId: string }> {
  const key = await findApiKey(prisma, /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "");
  const store = key && await prisma.wooStore.findUnique({ where: { shopId: key.shopId }, select: { shopId: true } });
  if (!store) throw Response.json({ ok: false, error: "INVALID_KEY" }, { status: 401 });
  return store;
}
