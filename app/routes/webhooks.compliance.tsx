import type { ActionFunctionArgs } from "react-router";
import { enqueue, prisma, redactCustomer, redactShop } from "@card-auctions/db";
import { authenticate } from "../shopify.server";

type Payload = { customer?: { id: number }; data_request?: { id: number } };

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  if (topic === "SHOP_REDACT") {
    await redactShop(prisma, shop);
    return new Response();
  }
  const { customer, data_request } = payload as Payload;
  const row = await prisma.shop.findUnique({ where: { domain: shop }, select: { id: true } });
  if (!row || !customer) return new Response();
  const customerId = `gid://shopify/Customer/${customer.id}`;
  if (topic === "CUSTOMERS_REDACT") await redactCustomer(prisma, row.id, customerId);
  else if (topic === "CUSTOMERS_DATA_REQUEST") {
    await enqueue(prisma, [{
      shopId: row.id, type: "EMAIL_MERCHANT_DATA_REQUEST", payload: { customerId }, key: `${customerId}:${data_request?.id ?? Date.now()}`,
    }]);
  }
  return new Response();
};
