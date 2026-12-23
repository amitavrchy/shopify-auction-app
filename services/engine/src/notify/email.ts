import { PermanentError } from "../outbox.ts";

export type Email = {
  to: string; fromName: string; subject: string; html: string; text: string; replyTo?: string;
  unsubscribeUrl?: string;
};
export type SendEmail = (email: Email) => Promise<void>;

async function post(url: string, headers: Record<string, string>, body: object): Promise<void> {
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  if (response.ok) return;
  const message = `Email provider answered HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`;
  // 422 means the message itself was refused, so sending it again cannot help.
  throw response.status === 422 ? new PermanentError(message) : new Error(message);
}

/** The sender name comes from merchants, so it must not be able to break the header. */
const from = (name: string, address: string) => `"${name.replace(/["\\\r\n<>]/g, "")}" <${address}>`;

export function createEmailSender(env: NodeJS.ProcessEnv): SendEmail {
  const provider = env.EMAIL_PROVIDER || "console";
  if (provider === "console") {
    return async (e) => console.log(`[email] to=${e.to} subject=${JSON.stringify(e.subject)}`);
  }
  const address = env.EMAIL_FROM;
  if (!address) throw new Error("EMAIL_FROM is required to send email");
  const list = (e: Email) => (e.unsubscribeUrl ? { "List-Unsubscribe": `<${e.unsubscribeUrl}>` } : {});
  if (provider === "postmark" && env.POSTMARK_TOKEN) {
    const headers = { "X-Postmark-Server-Token": env.POSTMARK_TOKEN };
    return (e) => post("https://api.postmarkapp.com/email", headers, {
      From: from(e.fromName, address), To: e.to, Subject: e.subject, HtmlBody: e.html, TextBody: e.text,
      ReplyTo: e.replyTo, Headers: Object.entries(list(e)).map(([Name, Value]) => ({ Name, Value })),
    });
  }
  if (provider === "resend" && env.RESEND_API_KEY) {
    const headers = { Authorization: `Bearer ${env.RESEND_API_KEY}` };
    return (e) => post("https://api.resend.com/emails", headers, {
      from: from(e.fromName, address), to: [e.to], subject: e.subject, html: e.html, text: e.text,
      reply_to: e.replyTo, headers: list(e),
    });
  }
  throw new Error(`EMAIL_PROVIDER "${provider}" is unknown or its API key is missing`);
}
