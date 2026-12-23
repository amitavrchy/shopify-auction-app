/** What the bot answers to. The app owner's page registers these with Discord. */
export const DISCORD_COMMANDS = [
  { name: "auctions", description: "See the auctions that are open for bids", contexts: [0] },
  { name: "bid", description: "Bid on a lot", contexts: [0], options: [
    { type: 3, name: "lot", description: "The lot", required: true, autocomplete: true },
    { type: 3, name: "amount", description: "Your maximum, such as 25.00", required: true },
  ] },
  { name: "link", description: "Connect your account in the shop", contexts: [0], options: [
    { type: 3, name: "code", description: "The code from My bids in the shop", required: true },
  ] },
  { name: "connect", description: "Connect this server to a shop", contexts: [0], default_member_permissions: "32", options: [
    { type: 3, name: "code", description: "The code from the app's Settings page", required: true },
  ] },
];

/** Only real Discord webhooks: anything else could make a server call an address of the user's choosing. */
export function isDiscordWebhook(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "discord.com" && !url.port && !url.username &&
      /^\/api\/webhooks\/\d+\/[\w-]+$/.test(url.pathname);
  } catch {
    return false;
  }
}
