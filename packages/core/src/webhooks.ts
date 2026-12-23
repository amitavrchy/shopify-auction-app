/** What a shop's own systems can be told about. */
export const WEBHOOK_EVENTS = {
  "auction.live": "An auction opens",
  "bid.placed": "A bid is placed",
  "auction.ended": "An auction ends",
  "auction.cancelled": "An auction is cancelled",
  "invoice.sent": "A winner gets an invoice",
  "invoice.paid": "An invoice is paid",
  "invoice.lapsed": "An invoice is not paid in time",
  "invoice.cancelled": "An invoice is cancelled",
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
