import type { ActionFunctionArgs } from "react-router";
import { prisma } from "@card-auctions/db";
import { json, loginRequired, readJson, requireShopper } from "../lib/shopper.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { register } = await requireShopper(request);
  await readJson(request);
  const bidder = await register();
  if (!bidder) return loginRequired();
  if (!bidder.termsAcceptedAt) {
    await prisma.bidder.update({ where: { id: bidder.id }, data: { termsAcceptedAt: new Date() } });
  }
  return json({ ok: true });
};
