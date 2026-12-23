import { createHmac } from "node:crypto";
import { lookup } from "node:dns";
import type { LookupAddress } from "node:dns";
import { request } from "node:https";
import { request as plainRequest } from "node:http";
import { BlockList, isIP } from "node:net";

/** Resolves with the answer's body; anything but 2xx rejects. */
export type PostSigned = (url: string, secret: string, body: string) => Promise<string>;
export type SendWebhook = (url: string, secret: string, body: string) => Promise<unknown>;
const MAX_ANSWER = 1_000_000;

/** Addresses inside a network. A shop must not be able to make our server call them. */
const inside = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) inside.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 96], ["64:ff9b::", 96], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) {
  inside.addSubnet(net, bits, "ipv6");
}
export function isPublicAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;
  const version = isIP(ip);
  return version !== 0 && !inside.check(ip, version === 4 ? "ipv4" : "ipv6");
}

/** `t` in the signature lets the receiver refuse old deliveries. */
export function signature(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** `allowPrivate` (plain http and local addresses) is for development only. */
export function createWebhookSender({ allowPrivate = false, timeoutMs = 5_000 } = {}): PostSigned {
  return (address, secret, body) => new Promise((resolve, reject) => {
    const url = new URL(address);
    const plain = url.protocol === "http:";
    if (plain && !allowPrivate) return reject(new Error("The address must use https"));
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (!allowPrivate && isIP(literal) && !isPublicAddress(literal)) return reject(new Error("The address is not public"));
    // Redirects are not followed, and the address is checked at the moment of connecting.
    const call = (plain ? plainRequest : request)(url, {
      method: "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "User-Agent": "CardAuctions/1",
        "Card-Auctions-Signature": signature(secret, body),
      },
      lookup: (host, options, done) => lookup(host, { ...options, all: true }, (error, found) => {
        const all = (found ?? []) as LookupAddress[];
        if (error) return done(error, "", 0);
        if (!allowPrivate && !all.every((a) => isPublicAddress(a.address))) return done(new Error("The address is not public"), "", 0);
        if (options.all) return (done as unknown as (e: null, a: LookupAddress[]) => void)(null, all);
        done(null, all[0].address, all[0].family);
      }),
    }, (response) => {
      const code = response.statusCode ?? 0;
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (part: string) => {
        text += part;
        if (text.length > MAX_ANSWER) call.destroy(new Error("The answer is too long"));
      });
      response.on("end", () => {
        if (code >= 200 && code < 300) resolve(text);
        else reject(new Error(`The server answered HTTP ${code}`));
      });
      response.on("error", reject);
    });
    call.on("error", (error) => reject(error.name === "TimeoutError" || error.name === "AbortError" ? new Error(`No answer within ${timeoutMs / 1000} seconds`) : error));
    call.end(body);
  });
}
