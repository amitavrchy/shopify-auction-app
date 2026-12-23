import type { ActionFunctionArgs } from "react-router";
import {
  cancelPaidOrder, cancelProductAuctions, customerData, enqueue, prisma, redactCustomer, reportOutsideSale, uninstallShop,
} from "@card-auctions/db";
import { readJson } from "../lib/shopper.server";
import { requireWooKey, wooId } from "../lib/woo.server";

/** What Shopify tells us with webhooks, the WooCommerce plugin tells us here. Every event may come twice. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shopId } = await requireWooKey(request);
  const body = await readJson(request);
  const number = (value: unknown) => {
    if (!/^[1-9]\d*$/.test(String(value))) throw Response.json({ ok: false, error: "INVALID_REQUEST" }, { status: 400 });
    return String(value);
  };
  switch (body.event) {
    case "order.paid": {
      const orderId = wooId("Order", number(body.orderId));
      const orderName = `#${String(body.orderName ?? body.orderId).slice(0, 50)}`;
      const productIds = (Array.isArray(body.productIds) ? body.productIds : []).map((id) => wooId("Product", number(id)));
      const settlement = typeof body.settlementId === "string"
        ? await prisma.settlement.findFirst({ where: { id: body.settlementId, shopId }, select: { id: true } }) : null;
      if (settlement) {
        await enqueue(prisma, [{
          shopId, type: "ORDER_PAID", payload: { settlementId: settlement.id, orderId, orderName, productIds }, key: `${settlement.id}:${orderId}`,
        }]);
      } else await reportOutsideSale(prisma, shopId, { id: orderId, name: orderName, productIds });
      break;
    }
    case "order.cancelled":
      await cancelPaidOrder(prisma, shopId, wooId("Order", number(body.orderId)));
      break;
    case "product.deleted":
      await cancelProductAuctions(prisma, shopId, wooId("Product", number(body.productId)));
      break;
    case "customer.deleted":
      await redactCustomer(prisma, shopId, wooId("Customer", number(body.customerId)));
      break;
    case "customer.export":
      return Response.json({ ok: true, data: await customerData(prisma, shopId, wooId("Customer", number(body.customerId))) });
    case "uninstalled": {
      const { domain } = await prisma.shop.findUniqueOrThrow({ where: { id: shopId } });
      await uninstallShop(prisma, domain);
      break;
    }
    default:
      return Response.json({ ok: false, error: "UNKNOWN_EVENT" }, { status: 400 });
  }
  return Response.json({ ok: true });
};
