import type { ActionFunctionArgs } from "react-router";
import { enqueue, prisma, reportOutsideSale } from "@card-auctions/db";
import { authenticate } from "../shopify.server";

type Order = {
  admin_graphql_api_id: string; name?: string;
  note_attributes?: { name: string; value: string }[]; line_items?: { product_id: number | null }[];
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const order = payload as Order;
  const row = await prisma.shop.findUnique({ where: { domain: shop }, select: { id: true } });
  if (!row) return new Response();
  const orderId = order.admin_graphql_api_id;
  const orderName = order.name ?? orderId;
  const productIds = [...new Set((order.line_items ?? []).flatMap((l) => (l.product_id ? `gid://shopify/Product/${l.product_id}` : [])))];
  const settlementId = order.note_attributes?.find((a) => a.name === "_auction_settlement")?.value;
  const settlement = settlementId
    ? await prisma.settlement.findUnique({ where: { id: settlementId }, select: { shopId: true } }) : null;
  if (settlementId && settlement?.shopId === row.id) {
    // The engine confirms with Shopify that this order came from our draft order.
    await enqueue(prisma, [{
      shopId: row.id, type: "ORDER_PAID", payload: { settlementId, orderId, orderName, productIds },
      key: `${settlementId}:${orderId}`,
    }]);
  } else await reportOutsideSale(prisma, row.id, { id: orderId, name: orderName, productIds });
  return new Response();
};
