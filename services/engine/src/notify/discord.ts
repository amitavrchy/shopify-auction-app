import { PermanentError, RetryLater } from "../outbox.ts";

export type Embed = {
  title: string; url: string; description: string; color: number; image?: { url: string };
};
export type PostDiscord = (webhookUrl: string, embed: Embed) => Promise<void>;

/** Only real Discord webhooks: anything else could make the server call an address of the user's choosing. */
export function isDiscordWebhook(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "discord.com" && !url.port && !url.username &&
      /^\/api\/webhooks\/\d+\/[\w-]+$/.test(url.pathname);
  } catch {
    return false;
  }
}

export const postDiscord: PostDiscord = async (webhookUrl, embed) => {
  if (!isDiscordWebhook(webhookUrl)) throw new PermanentError("The Discord webhook address is not valid");
  const response = await fetch(webhookUrl, {
    method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
    // Titles come from products: a lot named "@everyone" must not ping the channel.
    body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 429) {
    const { retry_after } = (await response.json()) as { retry_after?: number };
    throw new RetryLater(Math.ceil((retry_after ?? 1) * 1000), "Discord rate limit");
  }
  if (response.status === 404 || response.status === 401) {
    throw new PermanentError("Discord says this webhook no longer exists");
  }
  if (!response.ok) throw new Error(`Discord answered HTTP ${response.status}`);
};
