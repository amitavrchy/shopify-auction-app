import type { ActionFunctionArgs } from "react-router";
import { prisma, uninstallShop } from "@card-auctions/db";
import { forgetSetup } from "../lib/admin.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await authenticate.webhook(request);
  forgetSetup(shop);
  await uninstallShop(prisma, shop); // safe to repeat: Shopify can send this more than once
  return new Response();
};
