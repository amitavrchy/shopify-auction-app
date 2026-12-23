import type { ActionFunctionArgs } from "react-router";
import { payNow, prisma } from "@card-auctions/db";
import { json, loginRequired, readJson, requireShopper } from "../lib/shopper.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { customerId, bidder } = await requireShopper(request);
  await readJson(request);
  if (!customerId) return loginRequired("/apps/auction/me");
  if (!bidder) return json({ ok: false, error: "NOTHING_TO_PAY" }, 404);
  const { invoiceUrl, started } = await payNow(prisma, bidder.id);
  return json({ ok: true, started, ...(invoiceUrl ? { invoiceUrl } : {}) });
};
