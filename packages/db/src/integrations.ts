import { randomBytes } from "node:crypto";
import { hidesBids, WEBHOOK_EVENTS } from "@card-auctions/core";
import type { WebhookEvent } from "@card-auctions/core";
import type { Prisma } from "@prisma/client";
import { enqueue } from "./outbox.ts";
import { RuleError } from "./errors.ts";
import { getShopContext } from "./repositories/shops.ts";
import { encrypt, sha256 } from "./secrets.ts";
import type { Auction, Settlement, Tx } from "./types.ts";

const MAX_KEYS = 10;
const MAX_ENDPOINTS = 5;

/** The key is returned once; only its hash is kept. */
export async function createApiKey(tx: Tx, shopId: string, name: string): Promise<string> {
  if (!name.trim() || name.length > 60) throw new RuleError("INVALID", "Give the key a name of at most 60 characters.");
  if ((await tx.apiKey.count({ where: { shopId } })) >= MAX_KEYS) {
    throw new RuleError("LIMIT", `A shop can have ${MAX_KEYS} keys. Delete one first.`);
  }
  const key = `ca_${randomBytes(32).toString("base64url")}`;
  await tx.apiKey.create({ data: { shopId, name: name.trim(), hash: sha256(key), hint: key.slice(-4) } });
  return key;
}
export const deleteApiKey = (tx: Tx, shopId: string, id: string) => tx.apiKey.deleteMany({ where: { id, shopId } });

export async function findApiKey(tx: Tx, key: string): Promise<{ id: string; shopId: string } | null> {
  if (!/^ca_[\w-]{43}$/.test(key)) return null;
  const found = await tx.apiKey.findUnique({ where: { hash: sha256(key) } });
  if (!found) return null;
  if (!found.lastUsedAt || Date.now() - found.lastUsedAt.getTime() > 60_000) {
    await tx.apiKey.updateMany({ where: { id: found.id }, data: { lastUsedAt: new Date() } });
  }
  return found;
}

export async function addWebhookEndpoint(tx: Tx, shopId: string, input: { url: string; events: string[] }): Promise<string> {
  let url: URL | null = null;
  try {
    url = new URL(input.url);
  } catch { /* reported below */ }
  if (!url || url.protocol !== "https:" || url.username || input.url.length > 500) {
    throw new RuleError("INVALID", "Enter an address that starts with https://");
  }
  const events = Object.keys(WEBHOOK_EVENTS).filter((e) => input.events.includes(e));
  if (!events.length) throw new RuleError("INVALID", "Choose at least one event.");
  if ((await tx.webhookEndpoint.count({ where: { shopId } })) >= MAX_ENDPOINTS) {
    throw new RuleError("LIMIT", `A shop can have ${MAX_ENDPOINTS} webhooks. Delete one first.`);
  }
  const secret = `whsec_${randomBytes(24).toString("base64url")}`;
  await tx.webhookEndpoint.create({ data: { shopId, url: url.href, events, secret: encrypt(secret) } });
  return secret;
}

/** Queues one delivery per endpoint that asked for this event. `key` makes a repeat harmless. */
export async function emit(tx: Tx, shopId: string, event: WebhookEvent, key: string, data: () => Promise<object> | object) {
  const endpoints = await tx.webhookEndpoint.findMany({ where: { shopId, active: true, events: { has: event } }, select: { id: true } });
  if (!endpoints.length || !(await getShopContext(tx, shopId)).can("API")) return;
  const payload = { event, createdAt: new Date().toISOString(), data: (await data()) as Prisma.InputJsonObject };
  await enqueue(tx, endpoints.map((e) => ({
    shopId, type: "WEBHOOK" as const, payload: { endpointId: e.id, ...payload }, key: `${e.id}:${event}:${key}`,
  })));
}

/** For the shop's own systems. Maximum bids stay out, and so does who leads a sealed lot. */
async function auctionData(tx: Tx, a: Auction) {
  const secret = hidesBids(a.format) && a.status !== "ENDED";
  const personId = a.winnerBidderId ?? (secret ? null : a.leaderBidderId);
  const person = personId ? await tx.bidder.findUnique({ where: { id: personId } }) : null;
  return {
    auctionId: a.id, productId: a.productId, variantId: a.variantId, title: a.title, format: a.format, status: a.status,
    outcome: a.outcome, currentPrice: a.currentPrice, hammerPrice: a.hammerPrice, bidCount: a.bidCount,
    startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString(), version: a.version,
    [a.winnerBidderId ? "winnerCustomerId" : "leaderCustomerId"]: person?.customerId ?? null,
  };
}
export const emitAuction = (tx: Tx, event: WebhookEvent, a: Auction) =>
  emit(tx, a.shopId, event, `${a.id}:v${a.version}`, () => auctionData(tx, a));

export const emitInvoice = (tx: Tx, event: WebhookEvent, s: Settlement) =>
  emit(tx, s.shopId, event, `${s.id}:${s.dueAt?.getTime() ?? ""}`, async () => {
    const [bidder, items] = await Promise.all([
      tx.bidder.findUnique({ where: { id: s.bidderId } }), tx.settlementItem.findMany({ where: { settlementId: s.id } }),
    ]);
    return {
      invoiceId: s.id, status: s.status, customerId: bidder?.customerId ?? null, currency: s.currency, total: s.total,
      invoiceUrl: s.invoiceUrl, dueAt: s.dueAt?.toISOString() ?? null, orderId: s.orderId,
      lots: items.map((i) => ({ auctionId: i.auctionId, price: i.price })),
    };
  });
