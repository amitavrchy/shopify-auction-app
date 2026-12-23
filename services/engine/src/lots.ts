import { parseShopSettings } from "@card-auctions/core";
import { publicLots } from "@card-auctions/db";
import type { Auction, Db, PublicLotState } from "@card-auctions/db";

type Entry = { lot: PublicLotState; shopDomain: string; at: number };
const FRESH_MS = 1_000;
const MAX_ENTRIES = 5_000;

/** Public lot state, cached for a second so many viewers cost one query. */
export class LotReader {
  #db: Db;
  #cache = new Map<string, Entry>();
  constructor(db: Db) {
    this.#db = db;
  }

  async #load(shopDomain: string, auctions: Auction[]): Promise<PublicLotState[]> {
    const shop = await this.#db.shop.findUnique({ where: { domain: shopDomain } });
    if (!shop) return [];
    const lots = await publicLots(this.#db, shop, auctions, new Date());
    if (this.#cache.size > MAX_ENTRIES) this.#cache.clear();
    for (const lot of lots) this.#cache.set(lot.id, { lot, shopDomain, at: Date.now() });
    return lots;
  }

  #convert = new Map<string, { on: boolean; at: number }>();
  /** Whether this shop's pages also show amounts in the shopper's currency. */
  async convert(shopDomain: string): Promise<boolean> {
    const hit = this.#convert.get(shopDomain);
    if (hit && Date.now() - hit.at < 10_000) return hit.on;
    const shop = await this.#db.shop.findUnique({ where: { domain: shopDomain }, select: { settings: true } });
    if (!shop) return false;
    if (this.#convert.size > MAX_ENTRIES) this.#convert.clear();
    const on = parseShopSettings(shop.settings).value.shopperCurrency;
    this.#convert.set(shopDomain, { on, at: Date.now() });
    return on;
  }

  async byIds(shopDomain: string, ids: string[]): Promise<PublicLotState[]> {
    const found = new Map<string, PublicLotState>();
    const missing: string[] = [];
    for (const id of ids) {
      const hit = this.#cache.get(id);
      if (hit && hit.shopDomain === shopDomain && Date.now() - hit.at < FRESH_MS) found.set(id, hit.lot);
      else missing.push(id);
    }
    if (missing.length) {
      const rows = await this.#db.auction.findMany({
        where: { id: { in: missing }, shop: { domain: shopDomain } },
      });
      for (const lot of await this.#load(shopDomain, rows)) found.set(lot.id, lot);
    }
    const serverTime = new Date().toISOString();
    return ids.flatMap((id) => found.get(id) ?? []).map((lot) => ({ ...lot, serverTime }));
  }

  /** The open lot for each product, or else the one that ended last. */
  async byHandles(shopDomain: string, handles: string[]): Promise<PublicLotState[]> {
    const rows = await this.#db.auction.findMany({
      where: {
        productHandle: { in: handles }, shop: { domain: shopDomain },
        status: { in: ["SCHEDULED", "LIVE", "ENDED"] },
      },
      orderBy: { endsAt: "desc" },
      distinct: ["productHandle", "status"],
    });
    const rank = { LIVE: 0, SCHEDULED: 1, ENDED: 2, DRAFT: 3, CANCELLED: 3 };
    const best = new Map<string, Auction>();
    for (const row of rows) {
      const current = best.get(row.productHandle);
      if (!current || rank[row.status] < rank[current.status]) best.set(row.productHandle, row);
    }
    return this.#load(shopDomain, [...best.values()]);
  }

  async fresh(id: string): Promise<{ shopDomain: string; lot: PublicLotState } | null> {
    const row = await this.#db.auction.findUnique({ where: { id }, include: { shop: true } });
    if (!row) return null;
    const [lot] = await this.#load(row.shop.domain, [row]);
    return lot ? { shopDomain: row.shop.domain, lot } : null;
  }
}
