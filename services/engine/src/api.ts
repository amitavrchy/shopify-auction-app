import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  answerBid, dbNow, ensureBidder, findApiKey, getShopContext, hitRateLimit, publicLots,
} from "@card-auctions/db";
import type { Db, ShopContext } from "@card-auctions/db";

const STATUSES = ["SCHEDULED", "LIVE", "ENDED", "CANCELLED"] as const;
const customerGid = (value: unknown): string | null => {
  const number = /^(?:gid:\/\/shopify\/Customer\/)?(\d{1,20})$/.exec(String(value ?? ""))?.[1];
  return number ? `gid://shopify/Customer/${number}` : null;
};

/**
 * For a shop's own server (headless stores). The key says which shop; the shop vouches for
 * its customers, so keys must never reach a browser. No CORS headers, on purpose.
 */
export function registerApi(app: FastifyInstance, db: Db) {
  async function enter(request: FastifyRequest, reply: FastifyReply): Promise<ShopContext | null> {
    const key = await findApiKey(db, /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "");
    const no = (code: number, error: string) => { reply.code(code).send({ ok: false, error }); return null; };
    if (!key) return no(401, "INVALID_KEY");
    const ctx = await getShopContext(db, key.shopId);
    if (ctx.shop.uninstalledAt || !ctx.can("API")) return no(403, "PLAN_FEATURE");
    const allowed = await hitRateLimit(db, `api:${key.id}`, ctx.platform.apiPerMinute, 60);
    if (!allowed.ok) {
      reply.header("Retry-After", allowed.retryAfterSec);
      return no(429, "RATE_LIMITED");
    }
    return ctx;
  }

  app.get<{ Querystring: { status?: string; after?: string; limit?: string } }>("/api/v1/auctions", async (request, reply) => {
    const ctx = await enter(request, reply);
    if (!ctx) return reply;
    const status = STATUSES.find((s) => s === (request.query.status ?? "live").toUpperCase());
    if (!status) return reply.code(400).send({ ok: false, error: "INVALID_STATUS" });
    const limit = Math.min(100, Math.max(1, Number(request.query.limit) || 50));
    const { after } = request.query;
    if (after && !(await db.auction.count({ where: { id: after, shopId: ctx.shop.id } }))) {
      return reply.code(400).send({ ok: false, error: "INVALID_AFTER" });
    }
    const rows = await db.auction.findMany({
      where: { shopId: ctx.shop.id, status }, orderBy: [{ endsAt: status === "ENDED" ? "desc" : "asc" }, { id: "asc" }],
      take: limit + 1, ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      ok: true, auctions: await publicLots(db, ctx.shop, page, await dbNow(db)),
      next: rows.length > limit ? page[page.length - 1].id : null,
    };
  });

  app.get<{ Params: { id: string } }>("/api/v1/auctions/:id", async (request, reply) => {
    const ctx = await enter(request, reply);
    if (!ctx) return reply;
    const row = await db.auction.findFirst({ where: { id: request.params.id, shopId: ctx.shop.id, status: { not: "DRAFT" } } });
    if (!row) return reply.code(404).send({ ok: false, error: "NOT_FOUND" });
    const [auction] = await publicLots(db, ctx.shop, [row], await dbNow(db));
    return { ok: true, auction: { ...auction, productId: row.productId, variantId: row.variantId } };
  });

  for (const kind of ["bid", "buy-now"] as const) {
    app.post<{ Params: { id: string }; Body: Record<string, unknown> | null }>(
      `/api/v1/auctions/:id/${kind === "bid" ? "bids" : "buy-now"}`,
      async (request, reply) => {
        const ctx = await enter(request, reply);
        if (!ctx) return reply;
        const body = request.body ?? {};
        const customerId = customerGid(body.customerId);
        if (!customerId) return reply.code(400).send({ ok: false, error: "INVALID_CUSTOMER" });
        let bidder = await ensureBidder(db, {
          shopId: ctx.shop.id, customerId, firstName: typeof body.firstName === "string" ? body.firstName : null,
        });
        if (body.termsAccepted === true && !bidder.termsAcceptedAt) {
          bidder = await db.bidder.update({ where: { id: bidder.id }, data: { termsAcceptedAt: new Date() } });
        }
        const answer = await answerBid(db, ctx, bidder, { ...body, auctionId: request.params.id }, kind);
        return reply.code(answer.status).send(answer.body);
      },
    );
  }

  /** What "My bids" shows, for one customer. */
  app.get<{ Params: { id: string } }>("/api/v1/customers/:id/bids", async (request, reply) => {
    const ctx = await enter(request, reply);
    if (!ctx) return reply;
    const customerId = customerGid(request.params.id);
    const bidder = customerId && await db.bidder.findUnique({ where: { shopId_customerId: { shopId: ctx.shop.id, customerId } } });
    if (!bidder) return { ok: true, blocked: false, bids: [], invoices: [] };
    const [rows, invoices] = await Promise.all([
      db.auction.findMany({
        where: { shopId: ctx.shop.id, status: "LIVE", bids: { some: { bidderId: bidder.id, retractedAt: null } } },
        orderBy: { endsAt: "asc" }, take: 100,
        include: { bids: { where: { bidderId: bidder.id, retractedAt: null }, orderBy: { maxAmount: "desc" }, take: 1 } },
      }),
      db.settlement.findMany({
        where: { bidderId: bidder.id, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 50, include: { items: true },
      }),
    ]);
    const states = await publicLots(db, ctx.shop, rows, await dbNow(db));
    return {
      ok: true, blocked: bidder.status === "BLOCKED",
      bids: rows.map((r, i) => ({
        auction: states[i], maxAmount: r.bids[0].maxAmount,
        // Null for sealed lots: nobody may know before the end.
        leading: r.format === "ENGLISH" ? r.leaderBidderId === bidder.id : null,
      })),
      invoices: invoices.map((s) => ({
        id: s.id, status: s.status, currency: s.currency, total: s.total, invoiceUrl: s.status === "INVOICED" ? s.invoiceUrl : null,
        dueAt: s.dueAt?.toISOString() ?? null, lots: s.items.map((i) => ({ auctionId: i.auctionId, price: i.price })),
      })),
    };
  });
}
