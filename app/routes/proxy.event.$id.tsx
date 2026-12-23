import type { LoaderFunctionArgs } from "react-router";
import { prisma } from "@card-auctions/db";
import { card, esc, formatter, grid, link, page, video } from "../lib/pages.server";
import { requireShopper } from "../lib/shopper.server";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { ctx, shop, liquid } = await requireShopper(request);
  const event = await prisma.event.findFirst({
    where: { id: params.id, shopId: shop.id, status: { not: "DRAFT" } },
    include: { lots: { where: { status: { in: ["SCHEDULED", "LIVE", "ENDED"] } }, orderBy: { lotNumber: "asc" } } },
  });
  if (!event) return liquid(page(ctx, "Event not found", `<p>${link("All auctions", "/apps/auction")}</p>`), 404);
  const { when } = formatter(ctx);
  const open = event.lots.filter((l) => l.status !== "ENDED");
  const over = event.lots.filter((l) => l.status === "ENDED");
  const facts = event.status === "CANCELLED" ? "This event was cancelled." : event.status === "ENDED" ? "This event is over."
    : `Bidding ${event.status === "LIVE" ? "is open" : `opens ${when(event.startsAt)}`}. The first lot ends ${when(event.firstLotEndsAt)}${
      event.staggerSeconds ? `, then one every ${event.staggerSeconds} seconds` : ""}.`;
  const premium = event.buyersPremiumBps ? ` A buyer's premium of ${event.buyersPremiumBps / 100}% is added to the winning bid.` : "";
  return liquid(page(ctx, event.title, [
    event.videoUrl && ctx.can("LIVE_VIDEO") ? video(event.videoUrl) : "",
    event.description ? `<p>${esc(event.description).replace(/\n/g, "<br>")}</p>` : "",
    `<p>${esc(facts + premium)}</p>`,
    open.length ? `<h2>Lots</h2>${grid(open.map((l) => card(ctx, l)))}` : "",
    over.length ? `<h2>Closed lots</h2>${grid(over.map((l) => card(ctx, l)))}` : "",
  ].join("")));
};
