import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getShopContext, prisma } from "@card-auctions/db";
import { authenticate } from "../shopify.server";
import { myBidsPage } from "../lib/myBids.server";

/** For the "My bids" page inside customer accounts. Shopify signs the token, which names the shop and the customer. */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { sessionToken, cors } = await authenticate.public.customerAccount(request);
  const answer = (body: object, status = 200) => cors(Response.json(body, { status, headers: { "Cache-Control": "no-store" } }));
  const shop = await prisma.shop.findUnique({ where: { domain: sessionToken.dest.replace(/^https:\/\//, "") } });
  if (!shop || shop.uninstalledAt) return answer({ error: "SHOP_NOT_FOUND" }, 404);
  // Without access to protected customer data Shopify leaves the customer out.
  if (!sessionToken.sub?.startsWith("gid://shopify/Customer/")) return answer({ error: "CUSTOMER_UNKNOWN" }, 403);
  const bidder = await prisma.bidder.findUnique({ where: { shopId_customerId: { shopId: shop.id, customerId: sessionToken.sub } } });
  return answer(await myBidsPage(await getShopContext(prisma, shop.id), bidder));
};
/** Browsers ask permission with an OPTIONS request first; the library answers it. */
export const action = ({ request }: ActionFunctionArgs) => authenticate.public.customerAccount(request);
