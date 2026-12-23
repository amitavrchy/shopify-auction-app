import { enqueue } from "./outbox.ts";
import { cancelAuction } from "./repositories/auctions.ts";
import { cancelSettlement } from "./settlements.ts";
import { inTransaction } from "./tx.ts";
import type { Db } from "./types.ts";
import { RuleError } from "./errors.ts";

/** products/delete: a product that is gone cannot be sold. */
export async function cancelProductAuctions(db: Db, shopId: string, productId: string): Promise<number> {
  const open = await db.auction.findMany({
    where: { shopId, productId, status: { in: ["DRAFT", "SCHEDULED", "LIVE"] } }, select: { id: true },
  });
  for (const { id } of open) {
    await cancelAuction(db, shopId, id).catch((error) => {
      if (!(error instanceof RuleError)) throw error; // it closed in the meantime
    });
  }
  return open.length;
}

/** orders/cancelled: frees the lots and tells the merchant. */
export async function cancelPaidOrder(db: Db, shopId: string, orderId: string): Promise<boolean> {
  const settlement = await db.settlement.findFirst({ where: { shopId, orderId, status: { not: "CANCELLED" } } });
  if (!settlement) return false;
  await cancelSettlement(db, shopId, settlement.id);
  await inTransaction(db, async (tx) => {
    const id = `order-cancelled-${settlement.id}`;
    if (await tx.incident.findUnique({ where: { id } })) return;
    await tx.incident.create({ data: {
      id, shopId, kind: "ORDER_CANCELLED",
      detail: `The order for auction invoice ${settlement.draftOrderName ?? settlement.id} was cancelled in Shopify. Its lots can be relisted.`,
    } });
    await enqueue(tx, [{ shopId, type: "EMAIL_MERCHANT_INCIDENT", payload: { incidentId: id }, key: id }]);
  });
  return true;
}

/**
 * A lot sold in an order that is not its auction invoice: a winner can still put their own
 * product in a normal cart, at the catalog price. The merchant decides what to do.
 */
export async function reportOutsideSale(
  db: Db, shopId: string, order: { id: string; name: string; productIds: string[] },
): Promise<boolean> {
  if (!order.productIds.length) return false;
  const lots = await db.auction.findMany({
    where: {
      shopId, productId: { in: order.productIds },
      OR: [
        { status: { in: ["SCHEDULED", "LIVE"] } },
        { settlementItems: { some: { active: true, settlement: { status: { in: ["COLLECTING", "INVOICING", "INVOICED"] } } } } },
      ],
    },
    select: { title: true },
  });
  if (!lots.length) return false;
  const id = `outside-sale-${shopId}-${order.id.split("/").pop()}`;
  await inTransaction(db, async (tx) => {
    const { count } = await tx.incident.createMany({ skipDuplicates: true, data: [{
      id, shopId, kind: "OUTSIDE_SALE",
      detail: `Order ${order.name} paid for ${lots.map((l) => `"${l.title}"`).join(", ")} outside the auction invoice, so maybe not at the winning price. Refund the order, or mark the invoice paid and cancel the auction if it is still open.`,
    }] });
    if (count) await enqueue(tx, [{ shopId, type: "EMAIL_MERCHANT_INCIDENT", payload: { incidentId: id }, key: id }]);
  });
  return true;
}

/** app/uninstalled: our access is gone, so nothing may be left waiting on Shopify. */
export function uninstallShop(db: Db, domain: string): Promise<void> {
  return inTransaction(db, async (tx) => {
    await tx.session.deleteMany({ where: { shop: domain } });
    const shop = await tx.shop.findUnique({ where: { domain } });
    if (!shop) return;
    const shopId = shop.id;
    const now = new Date();
    await tx.auction.updateMany({
      where: { shopId, status: { in: ["SCHEDULED", "LIVE"] } },
      data: { status: "CANCELLED", closedAt: now, version: { increment: 1 } },
    });
    await tx.event.updateMany({ where: { shopId, status: { in: ["SCHEDULED", "LIVE"] } }, data: { status: "CANCELLED" } });
    const open = { shopId, status: { in: ["COLLECTING" as const, "INVOICING" as const, "INVOICED" as const] } };
    await tx.settlementItem.updateMany({ where: { settlement: open }, data: { active: false } });
    await tx.settlement.updateMany({ where: open, data: { status: "CANCELLED" } });
    await tx.secondChanceOffer.updateMany({ where: { shopId, status: "OFFERED" }, data: { status: "EXPIRED" } });
    await tx.outboxJob.deleteMany({ where: { shopId, status: "PENDING" } });
    await tx.apiKey.deleteMany({ where: { shopId } });
    await tx.webhookEndpoint.updateMany({ where: { shopId }, data: { active: false } });
    await tx.shop.update({ where: { id: shopId }, data: {
      uninstalledAt: now, plan: "FREE", subscriptionId: null, usageLineItemId: null, agreedFeeBps: null, setupDone: [],
    } });
  });
}
