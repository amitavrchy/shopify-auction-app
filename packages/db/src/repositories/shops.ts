import {
  can, DEFAULT_INCREMENTS, parsePlatformConfig, parseShopSettings, validateIncrementTable,
} from "@card-auctions/core";
import type { Feature, IncrementTable, PlatformConfig, ShopSettings } from "@card-auctions/core";
import type { Shop, Tx } from "../types.ts";

const PLATFORM_ID = "platform";

export async function getPlatformConfig(tx: Tx): Promise<PlatformConfig> {
  const row = await tx.platformSetting.findUnique({ where: { id: PLATFORM_ID } });
  return parsePlatformConfig(row?.value).value;
}

export async function savePlatformConfig(tx: Tx, input: unknown, updatedBy: string) {
  const { value, errors } = parsePlatformConfig(input);
  if (Object.keys(errors).length === 0) {
    await tx.platformSetting.upsert({
      where: { id: PLATFORM_ID },
      create: { id: PLATFORM_ID, value, updatedBy },
      update: { value, updatedBy },
    });
  }
  return { value, errors };
}

export type ShopContext = {
  shop: Shop;
  settings: ShopSettings;
  platform: PlatformConfig;
  can: (feature: Feature) => boolean;
};

export async function getShopContext(tx: Tx, shopId: string): Promise<ShopContext> {
  const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId } });
  const platform = await getPlatformConfig(tx);
  return {
    shop,
    platform,
    settings: parseShopSettings(shop.settings).value,
    can: (feature) => can(shop.plan, feature, platform),
  };
}

/** Called on install and on each admin visit, so a shop row always exists. */
export async function ensureShop(
  tx: Tx,
  domain: string,
  details: { currency?: string; timezone?: string } = {},
): Promise<Shop> {
  return tx.shop.upsert({
    where: { domain },
    create: { domain, settings: {}, ...details },
    update: { uninstalledAt: null, ...details },
  });
}

export async function saveShopSettings(tx: Tx, shopId: string, input: unknown) {
  const parsed = parseShopSettings(input);
  if (Object.keys(parsed.errors).length === 0) {
    await tx.shop.update({ where: { id: shopId }, data: { settings: parsed.value } });
  }
  return parsed;
}

export async function getIncrementTable(
  tx: Tx,
  shopId: string,
  tableId: string | null,
): Promise<IncrementTable> {
  if (!tableId) return DEFAULT_INCREMENTS;
  const row = await tx.incrementTable.findFirst({ where: { id: tableId, shopId } });
  return row && validateIncrementTable(row.steps) === null
    ? (row.steps as unknown as IncrementTable)
    : DEFAULT_INCREMENTS;
}
