import { randomUUID } from "node:crypto";
import { prisma } from "../src/index.ts";
import type { NewAuction } from "../src/index.ts";

/** Each test gets its own shop, so test files can run side by side. */
export async function makeShop(data: { plan?: "FREE" | "STARTER" | "PRO"; settings?: object } = {}) {
  return prisma.shop.create({
    data: { domain: `test-${randomUUID()}.myshopify.com`, settings: {}, ...data },
  });
}

export async function makeBidder(shopId: string, data: object = {}) {
  const n = randomUUID();
  return prisma.bidder.create({
    data: {
      shopId, customerId: `gid://shopify/Customer/${n}`, handle: `b***${n.slice(0, 3)}`,
      termsAcceptedAt: new Date(), ...data,
    },
  });
}

export function auctionInput(data: Partial<NewAuction> = {}): NewAuction {
  const n = randomUUID();
  return {
    productId: `gid://shopify/Product/${n}`, variantId: `gid://shopify/ProductVariant/${n}`,
    productHandle: `card-${n}`, title: "1999 Charizard", startPrice: 1_000,
    startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 3_600_000), ...data,
  };
}

export async function makeLiveAuction(shopId: string, data: object = {}) {
  const input = { ...auctionInput(), ...data, details: undefined };
  return prisma.auction.create({
    data: { ...input, shopId, status: "LIVE", currentPrice: input.startPrice, originalEndsAt: input.endsAt },
  });
}

export const key = () => randomUUID();
