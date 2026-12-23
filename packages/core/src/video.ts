export type Video = { kind: "youtube" | "twitch-channel" | "twitch-video"; id: string };

/** Reads the address of a YouTube or Twitch stream. Nothing else is ever put in a frame. */
export function parseVideo(address: string): Video | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.replace(/^(www|m)\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  if (host === "youtube.com" || host === "youtu.be") {
    const id = host === "youtu.be" ? parts[0]
      : parts[0] === "watch" ? url.searchParams.get("v") : ["live", "embed", "shorts"].includes(parts[0]) ? parts[1] : null;
    return id && /^[\w-]{11}$/.test(id) ? { kind: "youtube", id } : null;
  }
  if (host === "twitch.tv") {
    if (parts[0] === "videos") return /^\d{1,20}$/.test(parts[1] ?? "") ? { kind: "twitch-video", id: parts[1] } : null;
    return parts.length === 1 && /^\w{3,25}$/.test(parts[0]) ? { kind: "twitch-channel", id: parts[0] } : null;
  }
  return null;
}
