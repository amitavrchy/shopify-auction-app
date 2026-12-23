import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { prisma } from "@card-auctions/db";
import { createGraphQL } from "../src/shopify/transport.ts";

afterAll(() => prisma.$disconnect());

it("renews an expiring token once, however many requests need it", async () => {
  const shop = `token-${randomUUID()}.myshopify.com`;
  const id = `offline_${shop}`;
  await prisma.session.create({
    data: { id, shop, state: "", accessToken: "old", expires: new Date(Date.now() + 60_000), refreshToken: "r1" },
  });
  let refreshes = 0;
  const used: string[] = [];
  const graphql = createGraphQL({
    db: prisma, apiVersion: "2026-10", apiKey: "k", apiSecret: "s",
    fetch: async (url, init) => {
      if (String(url).endsWith("/oauth/access_token")) {
        refreshes += 1;
        expect(JSON.parse(String(init!.body))).toMatchObject({ grant_type: "refresh_token", refresh_token: "r1" });
        return Response.json({ access_token: "new", expires_in: 3_600, refresh_token: "r2", refresh_token_expires_in: 9_999 });
      }
      used.push((init!.headers as Record<string, string>)["X-Shopify-Access-Token"]);
      return Response.json({ data: {} });
    },
  });
  await Promise.all(Array.from({ length: 5 }, () => graphql(shop, "query")));
  expect(refreshes).toBe(1);
  expect(used).toEqual(Array(5).fill("new"));
  expect(await prisma.session.findUniqueOrThrow({ where: { id } })).toMatchObject({ accessToken: "new", refreshToken: "r2" });
  await prisma.session.delete({ where: { id } });
  await expect(graphql(shop, "query")).rejects.toThrow("no offline session");
});
