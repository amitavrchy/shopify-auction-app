import { RuleError } from "./errors.ts";
import { createApiKey } from "./integrations.ts";
import { ensureShop } from "./repositories/shops.ts";
import { encrypt } from "./secrets.ts";
import { inTransaction } from "./tx.ts";
import type { Db } from "./types.ts";

/** Adds a WooCommerce store and returns the key its plugin needs. Only the app owner does this. */
export async function addWooStore(db: Db, address: string): Promise<string> {
  const allowPlain = process.env.ALLOW_PRIVATE_WEBHOOKS === "true"; // development
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url || (url.protocol !== "https:" && !(allowPlain && url.protocol === "http:")) || url.username || url.search || url.hash) {
    throw new RuleError("INVALID", "Enter an address that starts with https://");
  }
  if (url.pathname !== "/") throw new RuleError("INVALID", "The store must be at the top of its domain, not in a folder.");
  const domain = url.host;
  if (domain.endsWith(".myshopify.com")) throw new RuleError("INVALID", "Shopify stores install the app from Shopify.");
  return inTransaction(db, async (tx) => {
    const known = await tx.shop.findUnique({ where: { domain }, include: { woo: true } });
    if (known && !known.woo) throw new RuleError("INVALID", "This address belongs to a Shopify store.");
    const shop = await ensureShop(tx, domain);
    await tx.apiKey.deleteMany({ where: { shopId: shop.id } });
    const key = await createApiKey(tx, shop.id, "WooCommerce plugin");
    const row = { url: url.origin, key: encrypt(key) };
    await tx.wooStore.upsert({ where: { shopId: shop.id }, create: { shopId: shop.id, ...row }, update: row });
    return key;
  });
}
