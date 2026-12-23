import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { prisma, verifyLinkToken } from "@card-auctions/db";
import { button, page } from "../lib/pages.server";
import { json, requireShopper } from "../lib/shopper.server";

function readLink(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get("b") ?? "";
  return { id, token: params.get("t") ?? "", valid: verifyLinkToken("unsubscribe", id, params.get("t") ?? "") };
}

/** Only shows a button: mail scanners open links, and that must not unsubscribe anybody. */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, liquid } = await requireShopper(request);
  const { id, token, valid } = readLink(request);
  if (!valid) return liquid(page(ctx, "This link does not work", "<p>Use the link in the newest email from the shop.</p>"), 404);
  return liquid(page(ctx, "Stop these emails?", `<p>You will no longer hear when you are outbid or when a lot you watch is ending. Emails about lots you win still come.</p><p>${
    button("Stop emails", `/apps/auction/unsubscribe?b=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`, { done: "Done. You won't get these emails any more." })}</p>`));
};

/** Mail apps with one-click unsubscribe also post here, without JSON. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await requireShopper(request);
  const { id, valid } = readLink(request);
  if (!valid) return json({ ok: false, error: "NOT_FOUND" }, 404);
  await prisma.bidder.updateMany({ where: { id, shopId: shop.id }, data: { outbidEmails: false } });
  return json({ ok: true });
};
