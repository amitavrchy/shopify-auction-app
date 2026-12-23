import { createPublicKey, verify } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { hidesBids, parseDecimal, priceNow, toDecimal } from "@card-auctions/core";
import { answerBid, connectDiscordServer, dbNow, getDiscordBot, getShopContext, linkDiscordUser } from "@card-auctions/db";
import type { Db, ShopContext } from "@card-auctions/db";

type Option = { name: string; value?: string | number | boolean; focused?: boolean };
type Interaction = {
  id: string; type: number; guild_id?: string; member?: { user: { id: string }; permissions: string }; user?: { id: string };
  data?: { name?: string; custom_id?: string; options?: Option[] };
};
const PING = 1, COMMAND = 2, BUTTON = 3, AUTOCOMPLETE = 4;
const MANAGE_SERVER = 0x20n, ADMINISTRATOR = 0x8n;

/** Raw Ed25519 public keys need this header before Node reads them. */
const DER = Buffer.from("302a300506032b6570032100", "hex");
export function isFromDiscord(publicKey: string, signature: string, timestamp: string, body: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.concat([DER, Buffer.from(publicKey, "hex")]), format: "der", type: "spki" });
    return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

/** Only the person who typed the command sees the answer. Titles come from products, so nothing in them may ping anybody. */
const say = (content: string, components: object[] = []) =>
  ({ type: 4, data: { content: content.slice(0, 2_000), flags: 64, allowed_mentions: { parse: [] }, components } });
const plain = (text: string) => text.replace(/([\\*_~`|>[\]()#])/g, "\\$1").replace(/\s+/g, " ");

const REASONS: Record<string, string> = {
  AUCTION_ENDED: "This auction has ended.", AUCTION_NOT_LIVE: "This auction is not open for bids.",
  BLOCKED: "You can't bid in this shop. Contact the shop if you think that is a mistake.",
  APPROVAL_REQUIRED: "The shop must approve you before you can bid on this lot. Contact the shop.",
  NOT_FOUND: "I can't find that lot. Choose one from the list.", INVALID_AMOUNT: "Write an amount such as 25.00.",
};

export async function answerInteraction(db: Db, i: Interaction): Promise<object> {
  if (i.type === PING) return { type: 1 };
  const userId = i.member?.user.id ?? i.user?.id;
  const nothing = i.type === AUTOCOMPLETE ? { type: 8, data: { choices: [] } } : null;
  const option = (name: string) => String(i.data?.options?.find((o) => o.name === name)?.value ?? "").trim();
  if (!i.guild_id || !userId) return nothing ?? say("Use this in the shop's Discord server.");

  if (i.type === COMMAND && i.data?.name === "connect") {
    if ((BigInt(i.member?.permissions ?? 0) & (MANAGE_SERVER | ADMINISTRATOR)) === 0n) return say("Only people who manage this server can connect it.");
    return say(await connectDiscordServer(db, i.guild_id, option("code"))
      ? "This server is connected. Members can now use /auctions, /link and /bid."
      : "That code is wrong or older than 15 minutes. Reload the Settings page of the app for a new one.");
  }

  const server = await db.discordServer.findUnique({ where: { id: i.guild_id } });
  const ctx = server && await getShopContext(db, server.shopId);
  if (!ctx || ctx.shop.uninstalledAt || !ctx.can("DISCORD")) return nothing ?? say("This server is not connected to a shop.");
  const { currency, domain } = ctx.shop;
  const money = (minor: number) => `${toDecimal(minor, currency)} ${currency}`;

  if (i.type === AUTOCOMPLETE) {
    const typed = String(i.data?.options?.find((o) => o.focused)?.value ?? "").trim();
    const lots = await db.auction.findMany({
      where: { shopId: ctx.shop.id, status: "LIVE", title: { contains: typed, mode: "insensitive" } }, orderBy: { endsAt: "asc" }, take: 25,
    });
    return { type: 8, data: { choices: lots.map((l) => ({ name: l.title.slice(0, 100), value: l.id })) } };
  }
  if (i.type === COMMAND && i.data?.name === "auctions") {
    const lots = await db.auction.findMany({ where: { shopId: ctx.shop.id, status: "LIVE" }, orderBy: { endsAt: "asc" }, take: 10 });
    if (!lots.length) return say("No auction is open right now.");
    const now = (await dbNow(db)).getTime();
    return say(lots.map((l) => `[${plain(l.title).slice(0, 80)}](<https://${domain}/products/${encodeURIComponent(l.productHandle)}>) · ${
      hidesBids(l.format) ? `from ${money(l.startPrice)}` : money(priceNow(l, now))} · ends <t:${Math.floor(l.endsAt.getTime() / 1000)}:R>`).join("\n"));
  }
  if (i.type === COMMAND && i.data?.name === "link") {
    return say(await linkDiscordUser(db, userId, ctx.shop.id, option("code"))
      ? "Your Discord account is connected. Use /bid to bid."
      : `That code is wrong or older than 15 minutes. Get a new one from <https://${domain}/apps/auction/me>.`);
  }
  if (i.type === COMMAND && i.data?.name === "bid") {
    const amount = parseDecimal(option("amount").replace(/^\$/, ""), currency);
    return amount === null ? say(REASONS.INVALID_AMOUNT) : bid(db, ctx, i, userId, option("lot"), amount, false);
  }
  const [, lot, amount] = /^accept:([\w-]+):(\d+)$/.exec(i.data?.custom_id ?? "") ?? [];
  if (i.type === BUTTON && lot) return bid(db, ctx, i, userId, lot, Number(amount), true);
  return say("I don't know that command.");
}

async function bid(db: Db, ctx: ShopContext, i: Interaction, userId: string, auctionId: string, maxAmount: number, accept: boolean) {
  const { currency, domain } = ctx.shop;
  const money = (minor: unknown) => `${toDecimal(Number(minor), currency)} ${currency}`;
  const link = await db.discordLink.findUnique({ where: { userId_shopId: { userId, shopId: ctx.shop.id } } });
  let bidder = link && await db.bidder.findUnique({ where: { id: link.bidderId } });
  if (!bidder) return say(`First connect your account: log in at <https://${domain}/apps/auction/me> and copy the /link command from there.`);
  if (accept && !bidder.termsAcceptedAt) {
    bidder = await db.bidder.update({ where: { id: bidder.id }, data: { termsAcceptedAt: new Date() } });
  }
  // Discord repeats a request that got no answer: the interaction's ID keeps it one bid.
  const { body } = await answerBid(db, ctx, bidder, { auctionId, maxAmount, idempotencyKey: `discord-${i.id}` }, "bid");
  if (!body.ok) {
    if (body.error === "TERMS_REQUIRED") {
      return say(`**The shop's auction terms**\n${ctx.settings.termsText.slice(0, 1_800)}`, [{ type: 1, components: [
        { type: 2, style: 1, label: `Accept and bid ${money(maxAmount)}`, custom_id: `accept:${auctionId}:${maxAmount}` },
      ] }]);
    }
    if (body.error === "BID_TOO_LOW") return say(`Bid ${money(body.minNextBid)} or more.`);
    if (body.error === "BID_NOT_HIGHER") return say(`Your maximum is already ${money(body.yourMax)}. Bid more than that.`);
    if (body.error === "RATE_LIMITED") return say(`Too many bids. Try again in ${body.retryAfterSec} seconds.`);
    return say(REASONS[body.error ?? ""] ?? "That did not work. Try again.");
  }
  const state = body.state as { title: string; format: string; status: string; currentPrice: number };
  const you = body.you as { leading: boolean | null };
  const title = plain(state.title);
  if (state.status === "ENDED") return say(`You won ${title} for ${money(state.currentPrice)}.`);
  if (state.format === "SEALED" || state.format === "OFFER") {
    return say(`The shop has your ${state.format === "OFFER" ? "offer" : "sealed bid"} of ${money(maxAmount)} for ${title}.`);
  }
  return say(you.leading
    ? `You're the highest bidder on ${title} at ${money(state.currentPrice)}. Your maximum: ${money(maxAmount)}.`
    : `Somebody else's maximum is higher. ${title} is now at ${money(state.currentPrice)}.`);
}

export function registerDiscordBot(app: FastifyInstance, db: Db) {
  app.register(async (scope) => {
    // The signature covers the exact bytes, so the body stays text here.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "string" }, (_request, body, done) => done(null, body));
    scope.post<{ Body: string }>("/discord/interactions", async (request, reply) => {
      const header = (name: string) => String(request.headers[name] ?? "");
      const bot = await getDiscordBot(db);
      const body = typeof request.body === "string" ? request.body : "";
      if (!bot || !isFromDiscord(bot.publicKey, header("x-signature-ed25519"), header("x-signature-timestamp"), body)) {
        return reply.code(401).send({ error: "INVALID_SIGNATURE" });
      }
      return answerInteraction(db, JSON.parse(body) as Interaction);
    });
  });
}
