import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { answerOffer, prisma, sha256 } from "@card-auctions/db";
import { button, esc, formatter, link, page } from "../lib/pages.server";
import { json, loginRequired, readJson, requireShopper } from "../lib/shopper.server";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { ctx, shop, customerId, bidder, liquid } = await requireShopper(request);
  const path = `/apps/auction/offer/${params.token}`;
  if (!customerId) {
    return liquid(page(ctx, "Your offer", `<p>Log in with the account you bid with to see this offer.</p><p>${
      link("Log in", `/account/login?return_url=${encodeURIComponent(path)}`)}</p>`));
  }
  const offer = await prisma.secondChanceOffer.findFirst({
    where: { tokenHash: sha256(params.token ?? ""), shopId: shop.id }, include: { auction: true },
  });
  // The same answer for a wrong link and another person's link.
  if (!offer || offer.bidderId !== bidder?.id) {
    return liquid(page(ctx, "Offer not found", "<p>Check that you are logged in with the account you bid with.</p>"), 404);
  }
  const { money, when } = formatter(ctx);
  const open = offer.status === "OFFERED" && offer.expiresAt > new Date();
  const closed = { ACCEPTED: "You accepted this offer. Your invoice comes by email.", DECLINED: "You declined this offer." }[offer.status as string]
    ?? "This offer has ended.";
  return liquid(page(ctx, offer.auction.title, `
${offer.auction.imageUrl ? `<img src="${esc(offer.auction.imageUrl)}" alt="" style="max-width:280px;width:100%;border-radius:6px">` : ""}
<p>The winner did not pay, so you can buy this lot at your own highest bid: <strong>${esc(money(offer.price))}</strong>${
  offer.auction.buyersPremiumBps ? ` plus a ${offer.auction.buyersPremiumBps / 100}% buyer's premium` : ""}, plus shipping.</p>
${open ? `<p>Open until ${esc(when(offer.expiresAt))}. If you accept, you agree to pay the invoice.</p>
<p>${button("Accept and get invoice", path, { body: { action: "accept" } })} ${button("Decline", path, { body: { action: "decline" } })}</p>`
    : `<p class="ca-note">${closed}</p>`}`));
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { customerId, bidder } = await requireShopper(request);
  const body = await readJson(request);
  if (!customerId) return loginRequired(`/apps/auction/offer/${params.token}`);
  if (body.action !== "accept" && body.action !== "decline") return json({ ok: false, error: "INVALID_REQUEST" }, 400);
  const accept = body.action === "accept";
  const result = bidder
    ? await answerOffer(prisma, params.token ?? "", bidder.id, accept) : ({ ok: false, reason: "NOT_FOUND" } as const);
  if (!result.ok) {
    return json({ ok: false, error: result.reason, message: "This offer is no longer open." }, result.reason === "NOT_FOUND" ? 404 : 409);
  }
  return json({ ok: true, message: accept ? "The lot is yours. Your invoice comes by email in a minute." : "You declined the offer." });
};
