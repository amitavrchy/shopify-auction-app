import { toDecimal } from "@card-auctions/core";
import { decrypt } from "@card-auctions/db";
import type { Db } from "@card-auctions/db";
import type { PostSigned } from "../notify/webhook.ts";
import type { DraftOrderRequest, ShopifyApi } from "../shopify/api.ts";

type Store = { url: string; key: string };

/** The same work as for Shopify, done by our plugin inside the WooCommerce store. A "draft order" is an unpaid order there. */
export function createWooApi(store: Store, post: PostSigned): ShopifyApi {
  async function call<T>(method: string, args: object = {}): Promise<T> {
    // This form of the address works whatever permalink setting the store has.
    const answer = await post(`${store.url}/?rest_route=/card-auctions/v1/call`, store.key, JSON.stringify({ method, args }));
    return (JSON.parse(answer) as { result: T }).result;
  }
  return {
    shopInfo: () => call("shopInfo"),
    customer: (_shop, id) => call("customer", { id }),
    setLotState: (_shop, productId, state, details = {}) => call("setLotState", { productId, state, details }),
    publishToOnlineStore: (_shop, productId) => call("publish", { productId }),
    findDraftOrder: (_shop, settlementId) => call("findOrder", { settlementId }),
    createDraftOrder: (_shop, r: DraftOrderRequest) => {
      const money = (amount: number) => toDecimal(amount, r.currency);
      return call("createOrder", {
        settlementId: r.settlementId, customerId: r.customerId, currency: r.currency,
        lots: r.lots.map((l) => ({ variantId: l.variantId, price: money(l.price) })),
        fees: r.premiums.map((p) => ({ title: p.title, amount: money(p.amount), taxable: p.taxable })),
        shipping: { title: r.shipping.title, amount: money(r.shipping.amount) },
      });
    },
    draftOrderStatus: (_shop, id) => call("orderStatus", { id }),
    sendInvoice: (_shop, id, message) => call("sendInvoice", { id, message }),
    deleteDraftOrder: (_shop, id) => call("cancelOrder", { id }),
    // These stores have no Shopify subscription, so nothing ever asks for this.
    createUsageRecord: async () => { throw new Error("WooCommerce stores have no usage records"); },
  };
}

/** Sends each call to the platform the shop is on. */
export function createStoreApi(db: Db, shopify: ShopifyApi, post: PostSigned): ShopifyApi {
  const pick = async (domain: string): Promise<ShopifyApi> => {
    const store = await db.wooStore.findFirst({ where: { shop: { domain } } });
    return store ? createWooApi({ url: store.url, key: decrypt(store.key) }, post) : shopify;
  };
  type AnyCall = (shop: string, ...rest: unknown[]) => Promise<unknown>;
  return Object.fromEntries((Object.keys(shopify) as (keyof ShopifyApi)[]).map((name) => [
    name, async (shop: string, ...rest: unknown[]) => ((await pick(shop))[name] as AnyCall)(shop, ...rest),
  ])) as unknown as ShopifyApi;
}
