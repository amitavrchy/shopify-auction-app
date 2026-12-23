import type { ActionFunctionArgs } from "react-router";
import { cancelProductAuctions, prisma } from "@card-auctions/db";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const row = await prisma.shop.findUnique({ where: { domain: shop }, select: { id: true } });
  if (row) await cancelProductAuctions(prisma, row.id, `gid://shopify/Product/${payload.id}`);
  return new Response();
};
