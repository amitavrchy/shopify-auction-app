import type { LoaderFunctionArgs } from "react-router";
import { prisma } from "@card-auctions/db";
import { card, esc, formatter, grid, link, page } from "../lib/pages.server";
import { requireShopper } from "../lib/shopper.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx, shop, liquid } = await requireShopper(request);
  const { when } = formatter(ctx);
  const shopId = shop.id;
  const [events, live, upcoming] = await Promise.all([
    prisma.event.findMany({
      where: { shopId, status: { in: ["SCHEDULED", "LIVE"] } }, orderBy: { startsAt: "asc" }, take: 20,
      include: { _count: { select: { lots: true } } },
    }),
    prisma.auction.findMany({ where: { shopId, status: "LIVE" }, orderBy: { endsAt: "asc" }, take: 100 }),
    prisma.auction.findMany({ where: { shopId, status: "SCHEDULED" }, orderBy: { startsAt: "asc" }, take: 50 }),
  ]);
  const section = (title: string, body: string) => `<h2>${title}</h2>${body}`;
  return liquid(page(ctx, "Auctions", [
    `<p>${link("My bids", "/apps/auction/me")}</p>`,
    events.length ? section("Events", `<ul class="ca-rows">${events.map((e) => `<li><div><strong>${esc(e.title)}</strong><br>${
      e._count.lots} lots. ${e.status === "LIVE" ? "Open now, first lot ends" : "Opens"} ${esc(when(e.status === "LIVE" ? e.firstLotEndsAt : e.startsAt))}</div>${
      link("See lots", `/apps/auction/event/${e.id}`)}</li>`).join("")}</ul>`) : "",
    live.length ? section("Open for bids", grid(live.map((l) => card(ctx, l)))) : "",
    upcoming.length ? section("Coming up", grid(upcoming.map((l) => card(ctx, l)))) : "",
    live.length + upcoming.length + events.length ? "" : "<p>There are no auctions right now. Check back soon.</p>",
  ].join("")));
};
