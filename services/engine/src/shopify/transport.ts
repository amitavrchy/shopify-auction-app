import { inTransaction } from "@card-auctions/db";
import type { Db } from "@card-auctions/db";
import { PermanentError, RetryLater } from "../outbox.ts";

export type GraphQL = <T>(shopDomain: string, query: string, variables?: object) => Promise<T>;
type Config = { db: Db; apiVersion: string; apiKey: string; apiSecret: string; fetch?: typeof fetch };

const REFRESH_EARLY_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;

/** A small Admin API client that uses, and renews, the shop's stored offline token. */
export function createGraphQL(config: Config): GraphQL {
  const doFetch = config.fetch ?? fetch;

  async function refresh(shop: string): Promise<string> {
    const id = `offline_${shop}`;
    return inTransaction(config.db, async (tx) => {
      // The row lock keeps two workers from spending the same refresh token.
      await tx.$queryRaw`SELECT id FROM "Session" WHERE id = ${id} FOR UPDATE`;
      const session = await tx.session.findUnique({ where: { id } });
      if (!session) throw new PermanentError(`${shop} has no offline session; it may have uninstalled the app`);
      const fresh = !session.expires || session.expires.getTime() - Date.now() > REFRESH_EARLY_MS;
      if (fresh || !session.refreshToken) return session.accessToken;
      const response = await doFetch(`https://${shop}/admin/oauth/access_token`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          client_id: config.apiKey, client_secret: config.apiSecret,
          grant_type: "refresh_token", refresh_token: session.refreshToken,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Token refresh for ${shop} failed with HTTP ${response.status}`);
      const body = (await response.json()) as {
        access_token: string; scope?: string; expires_in?: number;
        refresh_token?: string; refresh_token_expires_in?: number;
      };
      const after = (seconds?: number) => (seconds ? new Date(Date.now() + seconds * 1000) : null);
      await tx.session.update({
        where: { id },
        data: {
          accessToken: body.access_token, expires: after(body.expires_in),
          ...(body.scope ? { scope: body.scope } : {}),
          ...(body.refresh_token
            ? { refreshToken: body.refresh_token, refreshTokenExpires: after(body.refresh_token_expires_in) } : {}),
        },
      });
      return body.access_token;
    });
  }

  async function token(shop: string): Promise<string> {
    const session = await config.db.session.findUnique({ where: { id: `offline_${shop}` } });
    const valid = session && (!session.expires || session.expires.getTime() - Date.now() > REFRESH_EARLY_MS);
    return valid ? session.accessToken : refresh(shop);
  }

  return async <T>(shop: string, query: string, variables: object = {}): Promise<T> => {
    const response = await doFetch(`https://${shop}/admin/api/${config.apiVersion}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": await token(shop) },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 429) {
      throw new RetryLater(1000 * (Number(response.headers.get("Retry-After")) || 2), "Shopify rate limit");
    }
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}`);
    const body = (await response.json()) as {
      data?: T; errors?: { message: string; extensions?: { code?: string } }[];
    };
    if (body.errors?.length) {
      if (body.errors.some((e) => e.extensions?.code === "THROTTLED")) throw new RetryLater(2_000, "Shopify throttled");
      throw new Error(body.errors.map((e) => e.message).join("; "));
    }
    return body.data as T;
  };
}
