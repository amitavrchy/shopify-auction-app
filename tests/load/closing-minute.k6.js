// 500 bidders on 50 lots that end in the same minute (BUILD_SPEC 15). Started by run.ts, which prepares and checks the data.
import crypto from "k6/crypto";
import http from "k6/http";
import { Counter } from "k6/metrics";
import { sleep } from "k6";

/* global __ENV, __VU */
const data = JSON.parse(open(__ENV.DATA));
const unexpected = new Counter("unexpected_answers");
export const options = {
  scenarios: { bidders: { executor: "constant-vus", vus: data.customers.length, duration: `${data.seconds}s`, gracefulStop: "5s" } },
  thresholds: { "http_req_duration{name:bid}": ["p(95)<300"], unexpected_answers: ["count==0"] },
  summaryTrendStats: ["med", "p(95)", "p(99)", "max"],
};

/** The query Shopify would send with this customer logged in, signed the way Shopify signs it. */
function signedQuery(customer) {
  const query = { logged_in_customer_id: customer, path_prefix: "/apps/auction", shop: data.shop, timestamp: String(Math.floor(Date.now() / 1000)) };
  const text = Object.keys(query).sort().map((k) => `${k}=${query[k]}`).join("");
  const signature = crypto.hmac("sha256", __ENV.SHOPIFY_API_SECRET, text, "hex");
  return `${Object.entries(query).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}&signature=${signature}`;
}
const known = {}; // lowest bid each lot takes, as last seen by this bidder
const EXPECTED = ["BID_TOO_LOW", "BID_NOT_HIGHER", "AUCTION_ENDED", "RATE_LIMITED"];
let waited = false;

export default function bidder() {
  if (!waited) sleep(Math.random() * 4); // people do not all click in the same instant
  waited = true;
  // Most look at the lot that ends next.
  const running = data.lots.filter((l) => l.endsAt > Date.now() - 1000);
  if (!running.length) return void sleep(1);
  const lot = running[Math.floor(Math.random() ** 2 * running.length)];
  const customer = data.customers[__VU - 1];
  const idempotencyKey = `${__VU}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  const maxAmount = (known[lot.id] || 1000) + Math.floor(Math.random() * 20) * 100;
  const send = () => http.post(`${__ENV.APP_URL}/proxy/bid?${signedQuery(customer)}`, JSON.stringify({ auctionId: lot.id, maxAmount, idempotencyKey }), {
    headers: { "Content-Type": "application/json" }, tags: { name: "bid" }, responseCallback: http.expectedStatuses(200, 400, 409, 429),
  });
  let body = {};
  // Sometimes twice: a double click, or a retry on a bad connection.
  for (let n = Math.random() < 0.1 ? 2 : 1; n > 0; n--) {
    const answer = send();
    try { body = answer.json(); } catch { body = {}; }
    if (body.ok) console.log(`ACCEPTED ${lot.id} ${customer} ${idempotencyKey} ${maxAmount}`);
    else if (!EXPECTED.includes(body.error)) {
      unexpected.add(1);
      console.log(`UNEXPECTED ${answer.status} ${String(answer.body).slice(0, 200)}`);
    }
  }
  if (body.state && body.state.minNextBid) known[lot.id] = body.state.minNextBid;
  else if (body.minNextBid) known[lot.id] = body.minNextBid;
  sleep(2 + Math.random() * 4);
}
