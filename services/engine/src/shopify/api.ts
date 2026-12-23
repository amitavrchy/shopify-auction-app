import { toDecimal } from "@card-auctions/core";
import type { GraphQL } from "./transport.ts";
import { QUERIES } from "./queries.ts";

export type LotMetafield = {
  auctionId: string; status: string; endsAt: string; winnerCustomerId: string | null;
};
export type DraftOrder = { id: string; name: string; invoiceUrl: string | null };
export type DraftOrderRequest = {
  settlementId: string;
  customerId: string;
  currency: string;
  lots: { variantId: string; price: number }[];
  premiums: { title: string; amount: number; taxable: boolean }[];
  shipping: { title: string; amount: number };
  reserveInventoryUntil: Date;
};

/** What the engine needs from Shopify. Tests use an in-memory version. */
export interface ShopifyApi {
  shopInfo(shop: string): Promise<{ name: string; email: string; url: string }>;
  customer(shop: string, id: string): Promise<{ firstName: string | null; email: string | null } | null>;
  /** `details` are card facts (grader, grade, ...) shown by the theme; empty ones are left alone. */
  setLotState(
    shop: string, productId: string, state: LotMetafield | null, details?: Record<string, string>,
  ): Promise<void>;
  publishToOnlineStore(shop: string, productId: string): Promise<void>;
  findDraftOrder(shop: string, settlementId: string): Promise<DraftOrder | null>;
  createDraftOrder(shop: string, request: DraftOrderRequest): Promise<DraftOrder>;
  draftOrderStatus(shop: string, id: string): Promise<{ status: string; orderId: string | null } | null>;
  sendInvoice(shop: string, id: string, message: string): Promise<string | null>;
  deleteDraftOrder(shop: string, id: string): Promise<void>;
  createUsageRecord(
    shop: string, input: { lineItemId: string; usdMinor: number; description: string; key: string },
  ): Promise<string>;
}

type UserErrors = { userErrors: { message: string }[] };
export class ShopifyUserError extends Error {}
function check<T extends UserErrors>(payload: T): T {
  if (payload.userErrors.length) throw new ShopifyUserError(payload.userErrors.map((e) => e.message).join("; "));
  return payload;
}
const tagFor = (settlementId: string) => `auction-${settlementId}`;

export function createShopifyApi(graphql: GraphQL): ShopifyApi {
  return {
    async shopInfo(shop) {
      const { shop: s } = await graphql<{
        shop: { name: string; email: string; contactEmail: string; url: string };
      }>(shop, QUERIES.shopInfo);
      return { name: s.name, email: s.contactEmail || s.email, url: s.url };
    },
    async customer(shop, id) {
      const { customer } = await graphql<{
        customer: { firstName: string | null; defaultEmailAddress: { emailAddress: string } | null } | null;
      }>(shop, QUERIES.customer, { id });
      return customer && { firstName: customer.firstName, email: customer.defaultEmailAddress?.emailAddress ?? null };
    },
    async setLotState(shop, productId, state, details = {}) {
      const field = { ownerId: productId, namespace: "$app", key: "auction_state" };
      if (state) {
        const { metafieldsSet } = await graphql<{ metafieldsSet: UserErrors }>(shop, QUERIES.metafieldsSet, {
          metafields: [
            { ...field, type: "json", value: JSON.stringify(state) },
            ...Object.entries(details).map(([key, value]) => ({
              ...field, key, type: "single_line_text_field", value: value.replace(/\s+/g, " "),
            })),
          ],
        });
        check(metafieldsSet);
      } else {
        const { metafieldsDelete } = await graphql<{ metafieldsDelete: UserErrors }>(
          shop, QUERIES.metafieldsDelete, { metafields: [field] },
        );
        check(metafieldsDelete);
      }
    },
    async publishToOnlineStore(shop, productId) {
      const { publications } = await graphql<{ publications: { nodes: { id: string; name: string }[] } }>(
        shop, QUERIES.publications,
      );
      const store = publications.nodes.find((p) => p.name === "Online Store");
      if (!store) return;
      const { publishablePublish } = await graphql<{ publishablePublish: UserErrors }>(
        shop, QUERIES.publish, { id: productId, input: [{ publicationId: store.id }] },
      );
      check(publishablePublish);
    },
    async findDraftOrder(shop, settlementId) {
      const { draftOrders } = await graphql<{ draftOrders: { nodes: DraftOrder[] } }>(
        shop, QUERIES.draftOrderFind, { query: `tag:'${tagFor(settlementId)}'` },
      );
      return draftOrders.nodes[0] ?? null;
    },
    async createDraftOrder(shop, r) {
      const money = (amount: number) => ({ amount: toDecimal(amount, r.currency), currencyCode: r.currency });
      const input = {
        purchasingEntity: { customerId: r.customerId },
        useCustomerDefaultAddress: true,
        // Bids are the agreed price: automatic discounts must not lower it.
        acceptAutomaticDiscounts: false,
        allowDiscountCodesInCheckout: false,
        presentmentCurrencyCode: r.currency,
        lineItems: [
          ...r.lots.map((l) => ({ variantId: l.variantId, quantity: 1, priceOverride: money(l.price) })),
          ...r.premiums.map((p) => ({
            title: p.title, quantity: 1, requiresShipping: false, taxable: p.taxable,
            originalUnitPriceWithCurrency: money(p.amount),
          })),
        ],
        shippingLine: { title: r.shipping.title, priceWithCurrency: money(r.shipping.amount) },
        customAttributes: [{ key: "_auction_settlement", value: r.settlementId }],
        tags: ["auction", tagFor(r.settlementId)],
        reserveInventoryUntil: r.reserveInventoryUntil.toISOString(),
      };
      const { draftOrderCreate } = await graphql<{ draftOrderCreate: UserErrors & { draftOrder: DraftOrder } }>(
        shop, QUERIES.draftOrderCreate, { input },
      );
      return check(draftOrderCreate).draftOrder;
    },
    async draftOrderStatus(shop, id) {
      const { draftOrder } = await graphql<{
        draftOrder: { status: string; order: { id: string } | null } | null;
      }>(shop, QUERIES.draftOrder, { id });
      return draftOrder && { status: draftOrder.status, orderId: draftOrder.order?.id ?? null };
    },
    async sendInvoice(shop, id, message) {
      const { draftOrderInvoiceSend } = await graphql<{
        draftOrderInvoiceSend: UserErrors & { draftOrder: { invoiceUrl: string | null } | null };
      }>(shop, QUERIES.draftOrderInvoiceSend, { id, email: { customMessage: message } });
      return check(draftOrderInvoiceSend).draftOrder?.invoiceUrl ?? null;
    },
    async deleteDraftOrder(shop, id) {
      const { draftOrderDelete } = await graphql<{ draftOrderDelete: UserErrors }>(
        shop, QUERIES.draftOrderDelete, { input: { id } },
      );
      check(draftOrderDelete);
    },
    async createUsageRecord(shop, u) {
      const { appUsageRecordCreate } = await graphql<{
        appUsageRecordCreate: UserErrors & { appUsageRecord: { id: string } };
      }>(shop, QUERIES.usageRecordCreate, {
        lineItem: u.lineItemId, description: u.description, key: u.key,
        price: { amount: toDecimal(u.usdMinor, "USD"), currencyCode: "USD" },
      });
      return check(appUsageRecordCreate).appUsageRecord.id;
    },
  };
}
