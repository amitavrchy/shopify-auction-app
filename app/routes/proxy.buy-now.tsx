import type { ActionFunctionArgs } from "react-router";
import { handleBid } from "../lib/bidding.server";
import { loginRequired, readJson, requireShopper } from "../lib/shopper.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { ctx, register } = await requireShopper(request);
  const body = await readJson(request);
  const bidder = await register();
  return bidder ? handleBid(ctx, bidder, body, "buy-now") : loginRequired();
};
