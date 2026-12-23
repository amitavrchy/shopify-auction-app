import { RuleError } from "./errors.ts";
import { decrypt, encrypt, readShortCode } from "./secrets.ts";
import type { Db } from "./types.ts";

const ROW = "discord";
export type DiscordBot = { applicationId: string; publicKey: string; token: string };

export async function getDiscordBot(db: Db): Promise<DiscordBot | null> {
  const row = await db.platformSetting.findUnique({ where: { id: ROW } });
  if (!row) return null;
  const { applicationId, publicKey, token } = row.value as DiscordBot;
  return { applicationId, publicKey, token: decrypt(token) };
}

/** The app owner's bot, one for all shops. An empty token keeps the stored one. */
export async function readDiscordBot(db: Db, input: DiscordBot): Promise<DiscordBot> {
  const token = input.token || (await getDiscordBot(db))?.token || "";
  if (!/^\d{15,22}$/.test(input.applicationId)) throw new RuleError("INVALID", "The application ID is a long number.");
  if (!/^[0-9a-f]{64}$/i.test(input.publicKey)) throw new RuleError("INVALID", "The public key has 64 letters and digits.");
  if (!/^[\w.-]{30,200}$/.test(token)) throw new RuleError("INVALID", "Paste the bot token.");
  return { applicationId: input.applicationId, publicKey: input.publicKey.toLowerCase(), token };
}
export async function saveDiscordBot(db: Db, bot: DiscordBot, updatedBy: string) {
  const value = { ...bot, token: encrypt(bot.token) };
  await db.platformSetting.upsert({ where: { id: ROW }, create: { id: ROW, value, updatedBy }, update: { value, updatedBy } });
}
export async function removeDiscordBot(db: Db) {
  await db.platformSetting.deleteMany({ where: { id: ROW } });
}

/** Both return the shop's ID, or null when the code is wrong or too old. */
export async function connectDiscordServer(db: Db, guildId: string, code: string): Promise<string | null> {
  const shopId = readShortCode("discord-shop", code);
  if (!shopId || !(await db.shop.count({ where: { id: shopId, uninstalledAt: null } }))) return null;
  await db.discordServer.upsert({ where: { id: guildId }, create: { id: guildId, shopId }, update: { shopId } });
  return shopId;
}
export async function linkDiscordUser(db: Db, userId: string, shopId: string, code: string): Promise<boolean> {
  const bidderId = readShortCode("discord-bidder", code);
  const bidder = bidderId && await db.bidder.findFirst({ where: { id: bidderId, shopId } });
  if (!bidder) return false;
  await db.$transaction([
    // One Discord account per customer: the newest one counts.
    db.discordLink.deleteMany({ where: { OR: [{ bidderId: bidder.id }, { userId, shopId }] } }),
    db.discordLink.create({ data: { userId, shopId, bidderId: bidder.id } }),
  ]);
  return true;
}
