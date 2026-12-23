import type { ActionFunctionArgs } from "react-router";
import { enqueue, prisma } from "@card-auctions/db";
import { authenticate } from "../shopify.server";

type Order = { admin_graphql_api_id: string; note_attributes?: { name: string; value: string }[] };

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const order = payload as Order;
  const settlementId = order.note_attributes?.find((a) => a.name === "_auction_settlement")?.value;
  if (!settlementId) return new Response();
  const settlement = await prisma.settlement.findUnique({ where: { id: settlementId }, select: { shopId: true } });
  const row = await prisma.shop.findUnique({ where: { domain: shop }, select: { id: true } });
  if (settlement && row && settlement.shopId === row.id) {
    // The engine confirms with Shopify that this order came from our draft order.
    await enqueue(prisma, [{
      shopId: row.id, type: "ORDER_PAID", payload: { settlementId, orderId: order.admin_graphql_api_id },
      key: `${settlementId}:${order.admin_graphql_api_id}`,
    }]);
  }
  return new Response();
};
