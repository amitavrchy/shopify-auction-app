import type { ServerResponse } from "node:http";
import { Client } from "pg";
import type { PublicLotState } from "@card-auctions/db";
import type { LotReader } from "./lots.ts";

type Viewer = { shop: string; ids: string[]; stream: ServerResponse; sent: Map<string, number> };
/** A viewer who stops reading is dropped; the widget reconnects or polls. */
const MAX_BUFFERED_BYTES = 256 * 1024;

/** BUILD_SPEC 9.6: one LISTEN connection per instance, fanned out to every viewer. */
export class SseHub {
  #reader: LotReader;
  #viewers = new Map<string, Set<Viewer>>();
  #client: Client | null = null;
  #ping: NodeJS.Timeout | null = null;
  #stopped = false;
  #loading = new Map<string, { again: boolean }>();
  #url: string;
  #log: (message: string) => void;

  constructor(reader: LotReader, databaseUrl: string, log: (message: string) => void = console.error) {
    this.#reader = reader;
    this.#url = databaseUrl;
    this.#log = log;
  }

  get viewerCount(): number {
    return new Set([...this.#viewers.values()].flatMap((set) => [...set])).size;
  }

  async start(): Promise<void> {
    await this.#listen();
    this.#ping = setInterval(() => {
      for (const viewer of new Set([...this.#viewers.values()].flatMap((s) => [...s]))) {
        this.#write(viewer, ": ping\n\n");
      }
    }, 15_000);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#ping) clearInterval(this.#ping);
    for (const set of this.#viewers.values()) for (const viewer of set) viewer.stream.end();
    this.#viewers.clear();
    await this.#client?.end().catch(() => {});
  }

  async #listen(): Promise<void> {
    const client = new Client({ connectionString: this.#url, keepAlive: true });
    let retried = false;
    const retry = (reason: string) => {
      if (this.#stopped || retried) return;
      retried = true;
      this.#log(`LISTEN connection lost (${reason}); reconnecting`);
      setTimeout(() => {
        this.#listen()
          // Notifications sent while disconnected are gone, so refresh every lot on screen.
          .then(() => Promise.all([...this.#viewers.keys()].map((id) => this.#refresh(id))))
          .catch((error: Error) => retry2(error.message));
      }, 1_000);
    };
    const retry2 = (reason: string) => {
      retried = false;
      retry(reason);
    };
    client.on("error", (error) => retry(error.message));
    client.on("end", () => retry("closed"));
    client.on("notification", ({ payload }) => {
      const { auctionId } = JSON.parse(payload ?? "{}") as { auctionId?: string };
      if (auctionId && this.#viewers.has(auctionId)) void this.#refresh(auctionId);
    });
    await client.connect();
    await client.query("LISTEN auction_events");
    this.#client = client;
  }

  /** Loads a lot once however many notifications arrive meanwhile, then once more. */
  async #refresh(id: string): Promise<void> {
    const running = this.#loading.get(id);
    if (running) {
      running.again = true;
      return;
    }
    const state = { again: false };
    this.#loading.set(id, state);
    try {
      do {
        state.again = false;
        const result = await this.#reader.fresh(id);
        if (!result) continue;
        for (const viewer of this.#viewers.get(id) ?? []) {
          if (viewer.shop === result.shopDomain) this.#send(viewer, result.lot);
        }
      } while (state.again);
    } catch (error) {
      this.#log(`Could not load lot ${id}: ${(error as Error).message}`);
    } finally {
      this.#loading.delete(id);
    }
  }

  #write(viewer: Viewer, text: string): void {
    if (viewer.stream.writableLength > MAX_BUFFERED_BYTES) viewer.stream.destroy();
    else viewer.stream.write(text);
  }

  #send(viewer: Viewer, lot: PublicLotState): void {
    if ((viewer.sent.get(lot.id) ?? -1) >= lot.version) return;
    viewer.sent.set(lot.id, lot.version);
    this.#write(viewer, `event: lot\nid: ${lot.id}:${lot.version}\ndata: ${JSON.stringify(lot)}\n\n`);
  }

  /** Subscribes first and reads second, so no change can slip in between. */
  async add(shop: string, ids: string[], stream: ServerResponse): Promise<void> {
    const viewer: Viewer = { shop, ids, stream, sent: new Map() };
    for (const id of ids) {
      const set = this.#viewers.get(id) ?? new Set();
      this.#viewers.set(id, set.add(viewer));
    }
    stream.on("close", () => {
      for (const id of ids) {
        const set = this.#viewers.get(id);
        set?.delete(viewer);
        if (set?.size === 0) this.#viewers.delete(id);
      }
    });
    for (const lot of await this.#reader.byIds(shop, ids)) this.#send(viewer, lot);
  }
}
