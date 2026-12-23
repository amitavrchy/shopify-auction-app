import { prisma } from "@card-auctions/db";
import { createHandlers } from "../src/handlers/index.ts";
import type { Embed } from "../src/notify/discord.ts";
import type { Email } from "../src/notify/email.ts";
import type { DraftOrderRequest, LotMetafield, ShopifyApi } from "../src/shopify/api.ts";

process.env.ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");

/** One shop's Shopify, email provider and Discord, all in memory. */
export function makeWorld(shopId: string) {
  const drafts = new Map<string, { request: DraftOrderRequest; status: string; orderId: string | null }>();
  const states = new Map<string, LotMetafield | null>();
  const details = new Map<string, Record<string, string>>();
  const published: string[] = [];
  const emails: Email[] = [];
  const posts: { url: string; embed: Embed }[] = [];
  const usage: { usdMinor: number; key: string; description: string }[] = [];
  const hooks: { url: string; secret: string; body: { id: string; event: string; data: Record<string, unknown> } }[] = [];
  const problems: { webhook?: Error; usage?: Error; afterCreate?: boolean } = {};
  const asDraft = (id: string) => ({ id, name: `#D${id}`, invoiceUrl: `https://pay.example/${id}` });

  const shopify: ShopifyApi = {
    shopInfo: async () => ({ name: "Test Cards", email: "merchant@example.com", url: "https://x" }),
    customer: async (_shop, id) => ({ firstName: "Test", email: `${id.split("/").pop()}@example.com` }),
    setLotState: async (_shop, productId, state, facts = {}) => {
      states.set(productId, state);
      details.set(productId, { ...details.get(productId), ...facts });
    },
    publishToOnlineStore: async (_shop, productId) => void published.push(productId),
    findDraftOrder: async (_shop, settlementId) => {
      const found = [...drafts].find(([, d]) => d.request.settlementId === settlementId);
      return found ? asDraft(found[0]) : null;
    },
    createDraftOrder: async (_shop, request) => {
      const id = String(drafts.size + 1);
      drafts.set(id, { request, status: "OPEN", orderId: null });
      if (problems.afterCreate) {
        problems.afterCreate = false;
        throw new Error("Connection lost after the draft order was created");
      }
      return asDraft(id);
    },
    draftOrderStatus: async (_shop, id) => drafts.get(id) ?? null,
    sendInvoice: async (_shop, id) => {
      drafts.get(id)!.status = "INVOICE_SENT";
      return asDraft(id).invoiceUrl;
    },
    deleteDraftOrder: async (_shop, id) => void drafts.delete(id),
    createUsageRecord: async (_shop, input) => {
      if (problems.usage) throw problems.usage;
      usage.push(input);
      return `usage-${usage.length}`;
    },
  };
  const handlers = createHandlers({
    db: prisma, shopify, sendEmail: async (e) => void emails.push(e),
    postDiscord: async (url, embed) => void posts.push({ url, embed }), usdRate: async (c) => (c === "EUR" ? 1.1 : 1),
    sendWebhook: async (url, secret, body) => {
      if (problems.webhook) throw problems.webhook;
      hooks.push({ url, secret, body: JSON.parse(body) });
    },
  });
  const done = new Set<string>();
  /** Runs this shop's jobs directly: other test files share the real queue. */
  async function run(): Promise<void> {
    for (;;) {
      const jobs = (await prisma.outboxJob.findMany({ where: { shopId }, orderBy: { createdAt: "asc" } }))
        .filter((j) => !done.has(j.id));
      if (!jobs.length) return;
      // Wins are settled before the emails about them, as retries would arrange.
      jobs.sort((a, b) => Number(b.type === "SETTLE_WIN") - Number(a.type === "SETTLE_WIN"));
      for (const job of jobs) {
        await handlers[job.type as keyof typeof handlers]!(job);
        done.add(job.id);
      }
    }
  }
  const subjects = (to?: string) => emails.filter((e) => !to || e.to.startsWith(to)).map((e) => e.subject);
  return { shopify, drafts, states, details, published, emails, posts, usage, hooks, problems, run, subjects, handlers };
}
