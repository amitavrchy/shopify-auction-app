# Bidding API and webhooks

For your own server, for example behind a headless storefront. Your plan must include "Bidding API and webhooks".
Create keys and webhooks in the app under **Developers**.

**Keep the key on your server.** Whoever has it can bid as any of your customers.

## Requests

Base address: the one shown under Developers, such as `https://engine.example.com/api/v1`. Send `Authorization: Bearer <key>`.
Amounts are whole numbers in the smallest unit of your currency: `2500` is $25.00, and ¥2,500. Times are UTC.

| Request | Answer |
| --- | --- |
| `GET /auctions?status=live&limit=50&after=<id>` | `auctions`, and `next` to pass as `after`. Status: `scheduled`, `live`, `ended`, `cancelled`. Up to 100 at a time. |
| `GET /auctions/{id}` | `auction` |
| `POST /auctions/{id}/bids` | `state` of the lot and `you: { leading, maxAmount }` |
| `POST /auctions/{id}/buy-now` | the same |
| `GET /customers/{customerId}/bids` | `bids` on open lots, `invoices`, and whether the bidder is `blocked` |

```bash
curl -X POST https://engine.example.com/api/v1/auctions/<id>/bids \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"customerId":"7012345","maxAmount":2500,"idempotencyKey":"0f8c1c1e-…","termsAccepted":true}'
```

- `maxAmount` is the bidder's secret maximum. We bid only as high as needed.
- `idempotencyKey` (8 to 100 letters, digits, `-` or `_`): make a new one per bid, and send the same one when you try
  again after a network error. The bid counts once.
- `termsAccepted: true` only after the customer agreed to your auction terms. Without it a new bidder gets `TERMS_REQUIRED`
  and the `termsText` to show.
- `firstName` (optional) makes the public name, such as `k***n`.
- For sealed bids and offers, `leading` is always `false` and says nothing about the others.

Errors look like `{ "ok": false, "error": "BID_TOO_LOW", "minNextBid": 2600 }`.

| Status | `error` |
| --- | --- |
| 400 | `BID_TOO_LOW`, `BID_NOT_HIGHER`, `INVALID_AMOUNT`, `INVALID_CUSTOMER`, `INVALID_REQUEST`, `INVALID_STATUS`, `INVALID_AFTER` |
| 401 | `INVALID_KEY` |
| 403 | `PLAN_FEATURE`, `TERMS_REQUIRED`, `BLOCKED`, `APPROVAL_REQUIRED` |
| 404 | `NOT_FOUND` |
| 409 | `AUCTION_NOT_LIVE`, `AUCTION_ENDED`, `BUY_NOW_UNAVAILABLE` |
| 429 | `RATE_LIMITED`: wait the seconds in `Retry-After` |

## Live prices in the browser

These need no key and are safe for browsers. `<shop>` is your `.myshopify.com` name.

- `GET https://<engine>/public/<shop>/lots?ids=a,b` (or `handles=`), up to 50
- `GET https://<engine>/public/<shop>/live`
- `EventSource("https://<engine>/sse/<shop>/lots?ids=a,b")` sends a `lot` event with the whole state at once and after each change

## Webhooks

We POST JSON to your https address: `{ "id", "shop", "event", "createdAt", "data" }`.

`auction.live`, `bid.placed`, `auction.ended`, `auction.cancelled`, `invoice.sent`, `invoice.paid`, `invoice.lapsed`, `invoice.cancelled`

Answer with any 2xx status within 5 seconds. Otherwise we try again with growing pauses. After more than an hour of failures the
webhook is turned off and you get an email. Events can come twice or out of order: skip an `id` you have seen, and compare
`data.version` for auctions. Secret maximum bids are never included.

Check the signature before you trust an event:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

// header: request.headers["card-auctions-signature"]; rawBody: the body exactly as received
export function isGenuine(header, rawBody, secret) {
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "") ?? [];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  return timingSafeEqual(expected, Buffer.from(v1, "hex"));
}
```
