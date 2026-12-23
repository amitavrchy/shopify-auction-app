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
