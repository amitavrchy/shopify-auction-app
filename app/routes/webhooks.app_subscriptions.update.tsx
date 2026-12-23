import type { ActionFunctionArgs } from "react-router";
import { graphqlOf, setUpShop } from "../lib/admin.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin } = await authenticate.webhook(request);
  // Updates can arrive out of order, so ask Shopify what is active now.
  if (admin) await setUpShop(shop, graphqlOf(admin), true);
  return new Response();
};
