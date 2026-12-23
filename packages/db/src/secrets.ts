import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

function masterKey(): Buffer {
  const key = Buffer.from(process.env.ENCRYPTION_KEY ?? "", "base64");
  if (key.length !== 32) throw new Error("ENCRYPTION_KEY must be 32 bytes, base64 encoded");
  return key;
}

/** AES-256-GCM. Used for Discord webhook URLs, which are secrets. */
export function encrypt(text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey(), iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), body]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

export function decrypt(sealed: string): string {
  const [version, iv, tag, body] = sealed.split(".");
  if (version !== "v1") throw new Error("Unknown encryption format");
  const decipher = createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A link token that only we can produce for this purpose and ID, so none is ever stored. */
export function linkToken(purpose: "offer" | "unsubscribe", id: string): string {
  return createHmac("sha256", masterKey()).update(`${purpose}:${id}`).digest("base64url");
}

export function verifyLinkToken(purpose: "offer" | "unsubscribe", id: string, token: string): boolean {
  const expected = Buffer.from(linkToken(purpose, id));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** A code somebody carries from one place to another by hand. It stops working after 15 minutes. */
export function shortCode(purpose: "discord-shop" | "discord-bidder", id: string, now = Date.now()): string {
  const body = `${id}.${Math.floor(now / 1000) + 900}`;
  return `${body}.${codeSignature(purpose, body)}`;
}
export function readShortCode(purpose: "discord-shop" | "discord-bidder", code: string, now = Date.now()): string | null {
  const [, body, id, until, signature] = /^(([\w-]+)\.(\d+))\.([\w-]+)$/.exec(code.trim()) ?? [];
  if (!body || Number(until) * 1000 < now) return null;
  const expected = Buffer.from(codeSignature(purpose, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given) ? id : null;
}
const codeSignature = (purpose: string, body: string) =>
  createHmac("sha256", masterKey()).update(`${purpose}:${body}`).digest("base64url").slice(0, 32);
