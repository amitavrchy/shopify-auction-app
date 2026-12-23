import type { ActionFunctionArgs } from "react-router";
import { cancelPaidOrder, prisma } from "@card-auctions/db";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const row = await prisma.shop.findUnique({ where: { domain: shop }, select: { id: true } });
  if (row) await cancelPaidOrder(prisma, row.id, String(payload.admin_graphql_api_id));
  return new Response();
};
