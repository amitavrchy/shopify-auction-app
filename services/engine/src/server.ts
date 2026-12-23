import Fastify from "fastify";
import type { FastifyReply } from "fastify";
import { hidesBids } from "@card-auctions/core";
import type { Db } from "@card-auctions/db";
import { registerApi } from "./api.ts";
import { registerDiscordBot } from "./discordBot.ts";
import { LotReader } from "./lots.ts";
import type { SseHub } from "./sse.ts";
import { isHealthy, statusHtml, statusReport } from "./status.ts";

/** A myshopify.com name, or the host of a WooCommerce store. */
const SHOP = /^[a-z0-9][a-z0-9.-]{0,250}(:\d{1,5})?$/;
const MAX_IDS = 50;

function list(value: unknown): string[] {
  return typeof value === "string" ? [...new Set(value.split(",").filter(Boolean))] : [];
}
const bad = (reply: FastifyReply, error: string) => reply.code(400).send({ error });

/** BUILD_SPEC 11.2: public, read-only, nothing secret in any answer. */
export function buildServer(deps: {
  db: Db; reader: LotReader; hub: SseHub; statusTitle: string; logger?: boolean;
}) {
  const { db, reader, hub } = deps;
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: true });

  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/api/")) reply.header("Access-Control-Allow-Origin", "*");
    const { shop } = (request.params ?? {}) as { shop?: string };
    if (shop !== undefined && !SHOP.test(shop)) return bad(reply, "INVALID_SHOP");
  });

  app.get<{ Params: { shop: string }; Querystring: { ids?: string; handles?: string } }>(
    "/public/:shop/lots",
    async (request, reply) => {
      const ids = list(request.query.ids);
      const handles = list(request.query.handles);
      if (ids.length + handles.length === 0) return bad(reply, "IDS_OR_HANDLES_REQUIRED");
      if (ids.length > MAX_IDS || handles.length > MAX_IDS) return bad(reply, "TOO_MANY_LOTS");
      const lots = ids.length
        ? await reader.byIds(request.params.shop, ids)
        : await reader.byHandles(request.params.shop, handles);
      reply.header("Cache-Control", "public, max-age=1");
      return { serverTime: new Date().toISOString(), convert: await reader.convert(request.params.shop), lots };
    },
  );

  app.get<{ Params: { shop: string } }>("/public/:shop/live", async (request) => {
    const rows = await db.auction.findMany({
      where: { shop: { domain: request.params.shop }, status: "LIVE" },
      orderBy: { endsAt: "asc" }, take: MAX_IDS, select: { id: true },
    });
    const lots = await reader.byIds(request.params.shop, rows.map((r) => r.id));
    return { serverTime: new Date().toISOString(), convert: await reader.convert(request.params.shop), lots };
  });

  app.get<{ Params: { shop: string; id: string } }>("/public/:shop/lots/:id", async (request, reply) => {
    const [lot] = await reader.byIds(request.params.shop, [request.params.id]);
    if (!lot) return reply.code(404).send({ error: "NOT_FOUND" });
    const bids = hidesBids(lot.format) ? [] : await db.bid.findMany({
      where: { auctionId: lot.id, retractedAt: null },
      orderBy: [{ createdAt: "desc" }, { visiblePrice: "desc" }, { id: "desc" }], take: 10,
      select: { visiblePrice: true, createdAt: true, bidder: { select: { handle: true } } },
    });
    return {
      serverTime: lot.serverTime, lot,
      recentBids: bids.map((b) => ({
        handle: b.bidder.handle, amount: b.visiblePrice, at: b.createdAt.toISOString(),
      })),
    };
  });

  app.get<{ Params: { shop: string; id: string } }>("/public/:shop/events/:id", async (request, reply) => {
    const event = await db.event.findFirst({
      where: { id: request.params.id, shop: { domain: request.params.shop }, status: { not: "DRAFT" } },
      include: { lots: { orderBy: { lotNumber: "asc" }, select: { id: true } } },
    });
    if (!event) return reply.code(404).send({ error: "NOT_FOUND" });
    const lots = await reader.byIds(request.params.shop, event.lots.map((l) => l.id));
    return {
      serverTime: new Date().toISOString(),
      event: {
        id: event.id, title: event.title, description: event.description, status: event.status,
        startsAt: event.startsAt.toISOString(), firstLotEndsAt: event.firstLotEndsAt.toISOString(),
        staggerSeconds: event.staggerSeconds, buyersPremiumBps: event.buyersPremiumBps,
      },
      lots,
    };
  });

  app.get<{ Params: { shop: string }; Querystring: { ids?: string } }>(
    "/sse/:shop/lots",
    async (request, reply) => {
      const ids = list(request.query.ids);
      if (!ids.length) return bad(reply, "IDS_REQUIRED");
      if (ids.length > MAX_IDS) return bad(reply, "TOO_MANY_LOTS");
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive", "X-Accel-Buffering": "no", "Access-Control-Allow-Origin": "*",
      });
      reply.raw.write("retry: 2000\n\n");
      hub.add(request.params.shop, ids, reply.raw).catch((error: Error) => {
        request.log.error(error);
        reply.raw.end();
      });
    },
  );

  registerApi(app, db);
  registerDiscordBot(app, db);

  app.get("/health", async (_request, reply) => {
    const ok = await isHealthy(db).catch(() => false);
    return reply.code(ok ? 200 : 503).send({ ok });
  });

  app.get("/status", async (request, reply) => {
    const report = await statusReport(db);
    if (request.headers.accept?.includes("application/json")) return report;
    return reply.type("text/html").send(statusHtml(report, deps.statusTitle));
  });

  return app;
}
