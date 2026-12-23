# BUILD_SPEC.md — Shopify Auction App for Card & Collectibles Shops

> **For the AI coding agent reading this (Claude Code, Cursor, Copilot, or any other):**
> This file is the complete specification. Build the app from it alone. Work through
> [Section 16: Build order](#16-build-order-with-checkpoints) one step at a time. At the end of each step, run the tests,
> show the result to the human, commit, and wait for an OK before the next step.
> Never create Shopify accounts, apps, stores, or hosting, and never deploy: the human does those
> (see [Section 18](#18-setup-steps-the-human-does)). Ask before installing any package not named here.
> Where this spec says **VERIFY**, check the current Shopify docs or the CLI scaffold before relying on it.

Spec date: 2026-12-23. Shopify Admin API target: `2026-10`.

---

## Table of contents

1. [Product goal](#1-product-goal)
2. [Glossary](#2-glossary)
3. [Feature list with acceptance criteria](#3-feature-list-with-acceptance-criteria)
4. [Later (phase 2) and out of scope](#4-later-phase-2-and-out-of-scope)
5. [Tech stack and versions](#5-tech-stack-and-versions)
6. [Architecture](#6-architecture)
7. [Folder structure](#7-folder-structure)
8. [Data model (Prisma schema)](#8-data-model-prisma-schema)
9. [Bid engine: rules, placement, closing](#9-bid-engine-rules-placement-closing)
10. [Shopify integration](#10-shopify-integration)
11. [HTTP API contracts](#11-http-api-contracts)
12. [Winner payment flow](#12-winner-payment-flow)
13. [Notifications](#13-notifications)
14. [Billing plans](#14-billing-plans)
15. [Reliability and status page](#15-reliability-and-status-page)
16. [Build order with checkpoints](#16-build-order-with-checkpoints)
17. [Testing plan](#17-testing-plan)
18. [Setup steps the human does](#18-setup-steps-the-human-does)
19. [Environment variables](#19-environment-variables)
20. [Open questions and risks](#20-open-questions-and-risks)

---

## 1. Product goal

Build a **Shopify public app** that lets **trading card, comic and collectibles shops** run timed auctions on
their own Shopify store.

**One promise:** every winner pays and every auction closes on time.

Why this niche and promise (from market research, Dec 2026):

- 17 Shopify auction apps already exist (8 launched in 2026). Basic bidding is table stakes.
- Trading cards are the biggest auction category (top two Whatnot US categories in 2025; Whatnot sales over $8B).
  Card shops pay eBay 13.25% or Whatnot about 11% and want to sell on their own store.
- The three biggest merchant complaints about existing apps:
  1. **Winners who don't pay** (bidders back out; most apps only send an invoice and hope).
  2. **Failures at closing time** (servers crashed on final-day auctions, timers ended early).
  3. **No combined checkout** (several wins = several orders and several shipping fees).
- No app offers **staggered lot closing** (lots ending 1 to 2 minutes apart like real auction houses).

**Marketing lines the product must make true:**

- "Winners pay or you don't" → invoice deadlines, reminders, strikes, second-chance offers.
- "Built for card shops" → grading fields (PSA, BGS, CGC, SGC), CSV import, combined shipping, Discord alerts.
- "Closes on time, every time" → server-side closing, public status page.

**Hard rules from Shopify (must not be broken):**

- One merchant selling its own items. No multi-seller marketplace.
- Winner payments go through Shopify checkout only. Never take payment through the app's own Stripe or other processor.
- All app charges go through Shopify's Billing API.
- No penny auctions and no pay-per-bid fees.

---

## 2. Glossary

| Term | Meaning |
| --- | --- |
| Auction / Lot | One item (one Shopify product variant) being auctioned. "Lot" is used inside events. |
| Event | A catalog of lots that close one after another (staggered). |
| Max bid | The highest amount a bidder is willing to pay. Kept secret. |
| Visible price / current price | The price everyone sees, set by proxy bidding. |
| Leader | The bidder currently winning. |
| Reserve | Secret minimum price; below it the lot does not sell. |
| Buy it now (BIN) | Fixed price that ends the auction immediately. |
| Soft close | A late bid extends the end time (anti-sniping). |
| Settlement | One combined invoice for one bidder, holding one or more won lots. |
| Second-chance offer | Offer to the next-highest bidder after the winner fails to pay. |
| Strike | A mark on a bidder for not paying. Too many strikes = blocked. |
| Outbox | Database table of pending side effects (Shopify calls, emails, Discord posts) processed with retries. |
| Engine | The separate always-on Node service that closes auctions and streams live prices. |
| Minor units | Money stored as integer cents (e.g. $12.50 = 1250). |

---

## 3. Feature list with acceptance criteria

Every feature below is **MVP**. "Plan" = the lowest billing plan that includes it (see [Section 14](#14-billing-plans)).

### F1. Timed auctions — Plan: Free
Merchant picks a product variant, start time, end time and start price.
- [ ] Auction moves SCHEDULED → LIVE at `startsAt` and LIVE → ENDED at `endsAt`, done by the engine, not the browser.
- [ ] Storefront countdown is corrected by the server time sent with every state update; it is display only.
- [ ] A bid arriving after `endsAt` (by database clock) is rejected with `AUCTION_ENDED`.

### F2. Proxy bidding with increments — Plan: Free
- [ ] Rules in [9.2](#92-proxy-bidding-rules) are implemented exactly, using the default increment table in [9.1](#91-default-bid-increments).
- [ ] Merchant can define a custom increment table and choose it per auction.
- [ ] Max bids are never sent to the storefront or to other bidders.

### F3. Soft close (anti-sniping) — Plan: Free
- [ ] A bid within `softCloseWindowSec` (default 120) of the end moves the end to `now + softCloseExtendSec` (default 120).
- [ ] Optional `maxExtensions` cap per auction; when reached, no more extensions.
- [ ] Every viewer sees the new end time within 1 second.

### F4. Reserve price and Buy it now — Plan: Free
- [ ] Reserve is secret; storefront shows only "Reserve met" / "Reserve not met".
- [ ] When the leader's max reaches the reserve and the price is below it, the price jumps to the reserve.
- [ ] BIN shows only while there are no bids (merchant option: "until reserve is met"). Using BIN ends the auction immediately with outcome `BOUGHT_NOW`.

### F5. Bidder emails — Plan: Free
- [ ] Outbid (max one per lot per bidder per 60 s), You won, Payment reminder (24 h and 4 h before due), Payment received.
- [ ] Outbid emails have an unsubscribe link; transactional emails (win, invoice, reminder, receipt) are always sent.

### F6. Winner invoice through a Shopify draft order — Plan: Free
- [ ] Each settlement becomes one Shopify draft order, invoiced with `draftOrderInvoiceSend`.
- [ ] Each won lot is a line with `variantId`, `quantity: 1` and `priceOverride` = hammer price.
- [ ] Payment deadline `dueAt` = invoice time + shop setting (default 48 h).
- [ ] When the order is paid (`orders/paid` webhook), the settlement becomes PAID.

### F7. Unpaid-winner automation — Plan: Starter
- [ ] At `dueAt` without payment: settlement LAPSED, draft order deleted, bidder gets one strike and an email.
- [ ] Each lapsed lot is offered to the next-highest distinct bidder whose max met the reserve, at **their own max bid**, valid 24 h, up to 2 offers per lot.
- [ ] Accepting creates a new settlement and invoice; declining or expiry moves to the next bidder; no taker → lot UNSOLD + merchant "relist?" alert.
- [ ] Strike threshold (default 2 strikes in 12 months) → bidder BLOCKED. Merchant can clear strikes and unblock.
- [ ] On the Free plan a lapse only alerts the merchant (no strikes, no offers).

### F8. Checkout guard Function — Plan: Free
- [ ] A cart and checkout validation Function blocks checkout of any product whose auction is SCHEDULED or LIVE.
- [ ] After the auction ends with a winner, only the winner (matched by customer ID) can check it out.
- [ ] Normal products are never affected.
- [ ] Onboarding turns it on with `validationCreate`.

### F9. Combined checkout — Plan: Starter
- [ ] All of a bidder's wins within a window go into one settlement → one draft order → one shipping charge.
- [ ] Window: event lots → until 15 min after the event's last lot closes; single auctions → shop setting (default 6 h).
- [ ] Bidder can press "Pay now" on My bids to invoice immediately. BIN wins skip the window.
- [ ] Shipping = shop rule: first item price + each additional item price, optional cap (e.g. $5 + $1 each, cap $15). $0 allowed.

### F10. Events with staggered closing — Plan: Pro
- [ ] Merchant creates an event with N lots, `firstLotEndsAt` and `staggerSeconds` (default 60).
- [ ] Lot i (0-based, by lot number) ends at `firstLotEndsAt + i × staggerSeconds`.
- [ ] Admin shows a schedule preview before publishing.
- [ ] Soft close applies to each lot on its own.

### F11. Buyer's premium on events — Plan: Pro
- [ ] Event setting `buyersPremiumBps` (e.g. 1000 = 10%). Added to the draft order as one custom line "Buyer's premium (10%)".
- [ ] Premium is excluded from the app's usage fee base.

### F12. Grading fields — Plan: Free
- [ ] Per lot: grader (PSA, BGS, CGC, SGC, Other), grade, cert number, condition, year, set name, card number.
- [ ] Stored as product metafields and shown in the lot details theme block.
- [ ] PSA cert numbers show a "Verify cert" link to PSA's public cert lookup (**VERIFY** the URL pattern).

### F13. CSV bulk import — Plan: Starter
- [ ] Merchant uploads CSV; app validates every row and shows errors before importing.
- [ ] Each row creates a Shopify product (title, image URL, price, grading metafields) with `productSet` and an auction (or a lot in a chosen event).
- [ ] Columns: `title, image_url, start_price, reserve_price, buy_now_price, grader, grade, cert_number, condition, year, set_name, card_number, sku`.
- [ ] A 30-row file imports in under 60 s.

### F14. Current-bid badges — Plan: Free
- [ ] App embed finds product links on any storefront page, requests their lot state in one batched call and shows "Current bid $X · ends in 2h".

### F15. Catalog and My bids pages — Plan: Free
- [ ] `/apps/auction` lists live and upcoming lots and events using the store's theme.
- [ ] `/apps/auction/me` shows leading, outbid, won, invoices to pay (with links) and strikes, for the logged-in customer only.

### F16. Bidder safety — Plan: Free
- [ ] Only logged-in customers can bid (identity from the app proxy's `logged_in_customer_id`).
- [ ] First-time bidders accept the shop's auction terms once (customer ticks the box themselves).
- [ ] Lots above the shop's high-value threshold require bidder approval by the merchant.
- [ ] Merchant can block bidders. Rate limit: 5 bids per 10 s per bidder.

### F17. Reliable closing and status page — Plan: Free
- [ ] Closing is database-only and never waits on Shopify (see [9.4](#94-closing-worker)).
- [ ] Public `/status` page with close lag p50/p95 for 24 h, lots closed in 24 h, last incident.
- [ ] Merchant gets an email and admin banner if any of their lots closes more than 30 s late or a side effect fails permanently.

### F18. No-code setup — Plan: Free
- [ ] Onboarding checklist in the admin: enable app embed, add bid panel block to product template, turn on checkout guard, set payment deadline, create first test auction.
- [ ] Deep links into the theme editor for the embed and block. No theme code edits required.

### F19. Discord alerts — Plan: Pro
- [ ] Merchant pastes a Discord channel webhook URL (must be on `discord.com`); "Send test" button.
- [ ] Posts with image, price and link: lot live, ending in 10 min, sold at $X.

---

## 4. Later (phase 2) and out of scope

**Phase 2 (do not build now; design so they can be added):**

| Feature | Why later |
| --- | --- |
| Watchlist + ending-soon emails | Not needed to prove the promise |
| Public bidding API + outgoing webhooks (Pro) | For headless stores |
| Card hold / saved card charged at close | Needs Shopify approval for payment mandate scopes (`orderCreateMandatePayment`); amounts need Plus |
| Live video auctions (YouTube/Twitch embed) | Bigger build |
| Customer account "My bids" UI extension | App proxy page covers it for now |
| Discord bot (bid from Discord) | Bigger than webhook alerts |
| eBay / Whatnot listing import | Not core |
| Make an offer, sealed bids, reverse auctions | Adjacent formats |
| Multi-currency bidding | MVP bids in the shop's currency only |
| WooCommerce plugin reusing `packages/core` | Second product |

**Never build:** penny auctions, pay-per-bid fees, multi-seller marketplace, payments outside Shopify checkout.

---

## 5. Tech stack and versions

| Layer | Choice | Version rule |
| --- | --- | --- |
| Runtime | Node.js | 22 LTS or newer (required by `@shopify/shopify-app-react-router` 4.x) |
| Language | TypeScript | Whatever the template pins |
| Shopify app | Official React Router app template (`shopify app init`, pick React Router) | `@shopify/shopify-app-react-router` 4.x, `react-router` **7.x** (its peer dependency is `^7.6.2`; do NOT upgrade to 8) |
| Admin UI | Polaris web components (`<s-page>`, `<s-section>`, …) + App Bridge, as in the template | Template versions |
| Session storage | `@shopify/shopify-app-session-storage-prisma` 11.x | Needs Prisma **6.x** (`^6.19.0`); do NOT upgrade Prisma to 7/8 |
| Shopify API lib | `@shopify/shopify-api` 15.x | `ApiVersion.October26` (`2026-10`) |
| Database | PostgreSQL 16+ | Docker locally, managed in production |
| ORM | Prisma 6.x, one schema shared by app and engine | |
| Engine HTTP | Fastify 5.x | |
| Postgres driver for LISTEN/NOTIFY | `pg` 8.x | Prisma can't LISTEN |
| Tests | Vitest, `fast-check` (property tests), Playwright (one smoke test), k6 (load) | |
| Function | JavaScript Shopify Function (`@shopify/shopify_function`), built by Shopify CLI | Template versions |
| Email | Postmark or Resend HTTP API via `fetch` (no SDK needed) | |
| Monorepo | npm workspaces | |
| CI | GitHub Actions with a Postgres service container | |

Use the template's lint/format setup. Money is always integer minor units + currency code. All times UTC in the database.

---

## 6. Architecture

```
                 +-----------------+   +----------------+   +------------------+   +-------------------+
                 |   Storefront    |   | Shopify admin  |   | Shopify checkout |   | Admin GraphQL API |
                 | theme app ext.  |   | embedded pages |   |  guard Function  |   | draft orders,     |
                 | bid panel,badges|   | Polaris        |   | (reads metafield)|   | metafields,billing|
                 +--+-----------^--+   +-------+--------+   +------------------+   +---------^---------+
     bids via app   |           | live prices  | admin pages                                 | invoices,
     proxy (signed) |           | (SSE)        |                                             | metafields
                 +--v-----------+--------------v---+        +--------------------------------+---------+
                 |  Shopify app (React Router)     |        |  Bid engine service (Fastify)            |
                 |  - app proxy: bid, buy now,     |        |  - closer + scheduler (every 500 ms)     |
                 |    terms, catalog, My bids      |        |  - outbox processor (retries)            |
                 |  - admin routes, billing        |        |  - SSE hub (LISTEN auction_events)       |
                 |  - webhooks -> outbox           |        |  - public read API, /health, /status     |
                 +---------------+-----------------+        +------+--------------------------+--------+
                                 | placeBid transaction            | close, outbox, LISTEN     | sends
                 +---------------v---------------------------------v----+        +------------v--------+
                 |  PostgreSQL                                          |        | Email (Postmark /   |
                 |  row lock per lot, SKIP LOCKED closing,              |        | Resend), Discord    |
                 |  LISTEN/NOTIFY, outbox, sessions                     |        | webhooks            |
                 +------------------------------------------------------+        +---------------------+
```

Key decisions:

1. **Two deployable Node services, one Postgres.** The Shopify app handles OAuth, admin, billing, webhooks and the app proxy.
   The engine handles everything time-based and real-time.
2. **Bid placement is a shared library** (`packages/db` → `placeBid`), called by the app proxy route. One source of truth for rules.
3. **No Redis in the MVP.** Postgres row locks serialize bids; `FOR UPDATE SKIP LOCKED` lets several engine instances share
   closing; `LISTEN/NOTIFY` fans out bid events to SSE connections.
4. **Writes go through the app proxy** (Shopify signs the request and passes the logged-in customer ID).
   **Live reads come from the engine's public URL** (SSE + JSON, CORS open, no secrets in the payload).
5. **Outbox pattern** for every external side effect, so Shopify or email outages never block closing.
6. **The engine reads the shop's offline access token** from the Prisma `Session` table (id `offline_<shop>`).

---

## 7. Folder structure

```
shopify-auction-app/
├── BUILD_SPEC.md                    # this file (also copy to docs/SPEC.md)
├── CLAUDE.md / AGENTS.md            # "Follow BUILD_SPEC.md; run npm test before every commit"
├── shopify.app.toml                 # scopes, webhooks, app proxy, metafield definitions
├── package.json                     # npm workspaces: packages/*, services/*, extensions/*
├── docker-compose.yml               # local Postgres 16
├── .env.example
├── .github/workflows/ci.yml
├── app/                             # React Router app (from the template)
│   ├── shopify.server.ts            # shopifyApp(): apiVersion, billing plans, afterAuth hook
│   ├── db.server.ts                 # re-export Prisma client from packages/db
│   ├── routes/
│   │   ├── app._index.tsx           # dashboard + onboarding checklist
│   │   ├── app.auctions._index.tsx  # list with filters
│   │   ├── app.auctions.new.tsx     # create (resource picker)
│   │   ├── app.auctions.$id.tsx     # detail: bids, actions
│   │   ├── app.events._index.tsx
│   │   ├── app.events.new.tsx       # create event + stagger preview
│   │   ├── app.events.$id.tsx
│   │   ├── app.import.tsx           # CSV import
│   │   ├── app.bidders.tsx          # strikes, block, approve
│   │   ├── app.settlements.tsx      # awaiting payment, lapsed, paid
│   │   ├── app.settings.tsx
│   │   ├── app.billing.tsx          # plans
│   │   ├── proxy.bid.tsx            # POST /apps/auction/bid
│   │   ├── proxy.buy-now.tsx
│   │   ├── proxy.terms.tsx
│   │   ├── proxy.pay-now.tsx
│   │   ├── proxy._index.tsx         # catalog page (Liquid)
│   │   ├── proxy.me.tsx             # My bids (Liquid)
│   │   ├── proxy.offer.$token.tsx   # second-chance accept/decline
│   │   ├── webhooks.orders.paid.tsx
│   │   ├── webhooks.orders.cancelled.tsx
│   │   ├── webhooks.products.delete.tsx
│   │   ├── webhooks.app_subscriptions.update.tsx
│   │   ├── webhooks.app.uninstalled.tsx
│   │   ├── webhooks.app.scopes_update.tsx
│   │   └── webhooks.compliance.tsx  # customers/data_request, customers/redact, shop/redact
│   └── lib/                         # admin helpers, plan gating UI, csv parser
├── packages/
│   ├── core/                        # PURE logic, no I/O, no dependencies
│   │   ├── src/increments.ts
│   │   ├── src/applyBid.ts          # proxy bidding, reserve, soft close
│   │   ├── src/buyNow.ts
│   │   ├── src/closeOutcome.ts
│   │   ├── src/stagger.ts
│   │   ├── src/settlement.ts        # grouping window, shipping rule, buyer's premium
│   │   ├── src/fees.ts              # usage fee per plan
│   │   ├── src/strikes.ts
│   │   ├── src/plans.ts             # can(plan, feature), limits
│   │   ├── src/money.ts
│   │   └── test/*.test.ts
│   └── db/
│       ├── prisma/schema.prisma
│       ├── prisma/migrations/
│       ├── src/client.ts
│       ├── src/placeBid.ts          # the transaction in 9.3
│       ├── src/buyNow.ts
│       ├── src/repositories/*.ts
│       └── test/*.test.ts           # real Postgres
├── services/
│   └── engine/
│       ├── src/index.ts             # starts Fastify + loops
│       ├── src/closer.ts            # 9.4
│       ├── src/scheduler.ts         # SCHEDULED->LIVE, ending soon, settlement invoicing, reminders, lapses, offer expiry
│       ├── src/outbox.ts            # 9.5
│       ├── src/handlers/*.ts        # one file per outbox job type
│       ├── src/shopify/client.ts    # minimal GraphQL client over fetch (interface + fake for tests)
│       ├── src/notify/email.ts      # adapter: postmark | resend | console
│       ├── src/notify/discord.ts
│       ├── src/notify/templates/*.ts
│       ├── src/sse.ts               # LISTEN + fan-out
│       ├── src/publicApi.ts
│       ├── src/status.ts            # /health, /status
│       └── test/*.test.ts
├── extensions/
│   ├── auction-theme/               # theme app extension
│   │   ├── blocks/bid-panel.liquid
│   │   ├── blocks/lot-details.liquid
│   │   ├── blocks/live-auctions.liquid
│   │   ├── blocks/auction-embed.liquid   # app embed (target: body)
│   │   ├── assets/bid-panel.js
│   │   ├── assets/auction-embed.js
│   │   ├── assets/auction.css
│   │   ├── locales/en.default.json
│   │   └── shopify.extension.toml
│   └── checkout-guard/              # Shopify Function (scaffold with: shopify app generate extension)
│       ├── src/cart_validations_generate_run.graphql
│       ├── src/cart_validations_generate_run.js
│       ├── test/*.test.js
│       └── shopify.extension.toml
└── tests/
    ├── load/closing-minute.k6.js
    └── e2e/checklist.md
```

---

## 8. Data model (Prisma schema)

Write this into `packages/db/prisma/schema.prisma` (adjust only if a test proves a need). Keep the template's `Session` model exactly as generated.

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// Session: copy the template's model unchanged.

enum Plan { FREE STARTER PRO }
enum AuctionStatus { DRAFT SCHEDULED LIVE ENDED CANCELLED }
enum AuctionOutcome { SOLD BOUGHT_NOW RESERVE_NOT_MET NO_BIDS UNSOLD }
enum EventStatus { DRAFT SCHEDULED LIVE ENDED CANCELLED }
enum BidderStatus { ACTIVE PENDING_APPROVAL BLOCKED }
enum BidKind { MANUAL AUTO BUY_NOW }
enum SettlementStatus { COLLECTING INVOICING INVOICED PAID LAPSED CANCELLED }
enum SettlementItemSource { WIN BUY_NOW SECOND_CHANCE }
enum OfferStatus { OFFERED ACCEPTED DECLINED EXPIRED }
enum JobStatus { PENDING RUNNING DONE DEAD }

model Shop {
  id               String    @id @default(cuid())
  domain           String    @unique            // example.myshopify.com
  plan             Plan      @default(FREE)
  subscriptionId   String?
  usageLineItemId  String?                      // AppSubscriptionLineItem GID for usage records
  currency         String    @default("USD")
  timezone         String    @default("UTC")    // IANA
  settings         Json                         // see ShopSettings type below
  installedAt      DateTime  @default(now())
  uninstalledAt    DateTime?
  auctions         Auction[]
  events           Event[]
  bidders          Bidder[]
}

model Event {
  id                String      @id @default(cuid())
  shopId            String
  shop              Shop        @relation(fields: [shopId], references: [id])
  title             String
  description       String?
  startsAt          DateTime
  firstLotEndsAt    DateTime
  staggerSeconds    Int         @default(60)
  buyersPremiumBps  Int         @default(0)
  status            EventStatus @default(DRAFT)
  isTest            Boolean     @default(false)
  createdAt         DateTime    @default(now())
  lots              Auction[]
  @@index([shopId, status])
}

model Auction {
  id                  String          @id @default(cuid())
  shopId              String
  shop                Shop            @relation(fields: [shopId], references: [id])
  eventId             String?
  event               Event?          @relation(fields: [eventId], references: [id])
  lotNumber           Int?
  productId           String          // gid://shopify/Product/..
  variantId           String          // gid://shopify/ProductVariant/..
  productHandle       String
  title               String          // snapshot
  imageUrl            String?
  status              AuctionStatus   @default(DRAFT)
  outcome             AuctionOutcome?
  startsAt            DateTime
  endsAt              DateTime        // current end (moves with soft close)
  originalEndsAt      DateTime
  extensionCount      Int             @default(0)
  maxExtensions       Int?
  softCloseWindowSec  Int             @default(120)
  softCloseExtendSec  Int             @default(120)
  startPrice          Int             // minor units
  reservePrice        Int?
  buyNowPrice         Int?
  buyNowUntilReserve  Boolean         @default(false)
  currentPrice        Int
  bidCount            Int             @default(0)
  leaderBidderId      String?
  leaderMaxBid        Int?            // SECRET: never send to storefront
  incrementTableId    String?
  requiresApproval    Boolean         @default(false)
  isTest              Boolean         @default(false)
  winnerBidderId      String?
  hammerPrice         Int?
  version             Int             @default(0)
  endingSoonQueued    Boolean         @default(false)
  closedAt            DateTime?
  createdAt           DateTime        @default(now())
  bids                Bid[]
  details             LotDetails?
  @@index([status, endsAt])
  @@index([status, startsAt])
  @@index([shopId, status])
  @@index([shopId, productHandle])
}

model LotDetails {
  auctionId   String  @id
  auction     Auction @relation(fields: [auctionId], references: [id], onDelete: Cascade)
  grader      String?   // PSA | BGS | CGC | SGC | Other
  grade       String?
  certNumber  String?
  condition   String?
  year        String?
  setName     String?
  cardNumber  String?
}

model Bidder {
  id                String       @id @default(cuid())
  shopId            String
  shop              Shop         @relation(fields: [shopId], references: [id])
  customerId        String       // gid://shopify/Customer/..
  handle            String       // masked public name, e.g. "j***n"
  status            BidderStatus @default(ACTIVE)
  approvedHighValue Boolean      @default(false)
  strikeCount       Int          @default(0)
  outbidEmails      Boolean      @default(true)
  termsAcceptedAt   DateTime?
  createdAt         DateTime     @default(now())
  bids              Bid[]
  @@unique([shopId, customerId])
}

model Bid {
  id              String    @id @default(cuid())
  auctionId       String
  auction         Auction   @relation(fields: [auctionId], references: [id])
  bidderId        String
  bidder          Bidder    @relation(fields: [bidderId], references: [id])
  maxAmount       Int
  visiblePrice    Int       // price after this bid was applied
  kind            BidKind
  idempotencyKey  String?   // null for AUTO bids
  createdAt       DateTime  @default(now()) // set from clock_timestamp() inside the transaction
  retractedAt     DateTime?
  retractReason   String?
  @@unique([auctionId, idempotencyKey])
  @@index([auctionId, createdAt])
}

model Settlement {
  id             String           @id @default(cuid())
  shopId         String
  bidderId       String
  status         SettlementStatus @default(COLLECTING)
  collectUntil   DateTime
  draftOrderId   String?
  invoiceUrl     String?
  orderId        String?
  subtotal       Int              @default(0)
  buyersPremium  Int              @default(0)
  shipping       Int              @default(0)
  total          Int              @default(0)
  currency       String
  invoicedAt     DateTime?
  dueAt          DateTime?
  paidAt         DateTime?
  remindersSent  Int              @default(0)
  usageRecordId  String?
  isTest         Boolean          @default(false)
  createdAt      DateTime         @default(now())
  items          SettlementItem[]
  @@index([status, collectUntil])
  @@index([status, dueAt])
  @@index([shopId, bidderId, status])
}

model SettlementItem {
  id            String               @id @default(cuid())
  settlementId  String
  settlement    Settlement           @relation(fields: [settlementId], references: [id])
  auctionId     String
  price         Int
  source        SettlementItemSource
  active        Boolean              @default(true) // false once its settlement lapses/cancels
  @@index([auctionId])
}
// Enforce "one ACTIVE item per auction" with a partial unique index in a SQL migration:
// CREATE UNIQUE INDEX settlement_item_one_active ON "SettlementItem"("auctionId") WHERE active;

model SecondChanceOffer {
  id         String      @id @default(cuid())
  shopId     String
  auctionId  String
  bidderId   String
  price      Int
  status     OfferStatus @default(OFFERED)
  tokenHash  String      @unique   // sha256 of a random 32-byte token sent by email
  expiresAt  DateTime
  createdAt  DateTime    @default(now())
  @@index([status, expiresAt])
}

model Strike {
  id            String    @id @default(cuid())
  shopId        String
  bidderId      String
  settlementId  String
  reason        String
  createdAt     DateTime  @default(now())
  clearedAt     DateTime?
  @@index([bidderId])
}

model OutboxJob {
  id         String    @id @default(cuid())
  shopId     String
  type       String    // see 9.5 job types
  payload    Json
  dedupeKey  String    @unique
  status     JobStatus @default(PENDING)
  attempts   Int       @default(0)
  runAt      DateTime  @default(now())
  lastError  String?
  createdAt  DateTime  @default(now())
  @@index([status, runAt])
}

model IncrementTable {
  id      String @id @default(cuid())
  shopId  String
  name    String
  steps   Json   // [{ fromMinor: 0, incrementMinor: 5 }, ...] sorted by fromMinor
}

model UsageCounter {
  shopId        String
  month         String  // "2026-12" in shop timezone
  liveAuctions  Int     @default(0)
  @@id([shopId, month])
}

model WorkerHeartbeat {
  workerId    String   @id
  lastBeatAt  DateTime
}

model CloseMetric {
  auctionId    String   @id
  scheduledAt  DateTime
  closedAt     DateTime
  lagMs        Int
  @@index([closedAt])
}

model Incident {
  id         String    @id @default(cuid())
  shopId     String?   // null = platform-wide
  kind       String    // CLOSE_LAG | JOB_DEAD | ENGINE_DOWN
  detail     String
  startedAt  DateTime  @default(now())
  resolvedAt DateTime?
}
```

`ShopSettings` (TypeScript type, validated with defaults on read):

```ts
type ShopSettings = {
  paymentDeadlineHours: number;      // 48
  reminderHoursBeforeDue: number[];  // [24, 4]
  strikeThreshold: number;           // 2
  strikeWindowMonths: number;        // 12
  combineWindowHours: number;        // 6
  shipping: { firstMinor: number; additionalMinor: number; capMinor: number | null; title: string }; // 500, 100, 1500, "Combined shipping"
  softCloseWindowSec: number;        // 120
  softCloseExtendSec: number;        // 120
  highValueThresholdMinor: number | null; // null = off
  defaultIncrementTableId: string | null;
  discordWebhookUrl: string | null;  // encrypted at rest (AES-256-GCM, key from env)
  discordEvents: { live: boolean; endingSoon: boolean; sold: boolean };
  termsText: string;                 // shown to first-time bidders
  senderName: string;                // email "from" name, defaults to shop name
};
```

---

## 9. Bid engine: rules, placement, closing

All rules live in `packages/core` as pure functions with unit tests. `packages/db` wraps them in transactions.

### 9.1 Default bid increments

| Current price (USD-like) | Increment |
| --- | --- |
| 0.00 – 0.99 | 0.05 |
| 1.00 – 4.99 | 0.25 |
| 5.00 – 24.99 | 0.50 |
| 25.00 – 99.99 | 1.00 |
| 100.00 – 249.99 | 2.50 |
| 250.00 – 499.99 | 5.00 |
| 500.00 – 999.99 | 10.00 |
| 1,000.00 – 2,499.99 | 25.00 |
| 2,500.00 – 4,999.99 | 50.00 |
| 5,000.00 and up | 100.00 |

`increment(priceMinor, table) → incrementMinor`. Same numbers in minor units for any currency.

### 9.2 Proxy bidding rules

Signature: `applyBid(state, bid, table, now) → { newState, bidRows[], events[] } | { error }`.

`state` = `{ status, startsAt, endsAt, startPrice, reservePrice, buyNowPrice, currentPrice, bidCount, leaderBidderId, leaderMaxBid, leaderSince, softCloseWindowSec, softCloseExtendSec, extensionCount, maxExtensions }`.

1. **Validity:** reject unless `status === LIVE` and `startsAt <= now < endsAt` → `AUCTION_NOT_LIVE` / `AUCTION_ENDED`.
2. **Minimum:** `minNext = bidCount === 0 ? startPrice : currentPrice + increment(currentPrice)`.
   If the bidder is not the leader and `max < minNext` → `BID_TOO_LOW` with `minNext`.
3. **First bid:** leader = bidder, `leaderMaxBid = max`, `currentPrice = startPrice`.
4. **Leader raises own max:** if bidder is leader: require `max > leaderMaxBid` else `BID_NOT_HIGHER`. Store new max; visible price unchanged (except rule 7).
5. **Challenger wins** (`max > leaderMaxBid`): new price = `min(max, leaderMaxBid + increment(leaderMaxBid))`; leader = challenger.
   Emit `OUTBID` for the old leader. Bid rows: challenger MANUAL.
6. **Challenger loses** (`max <= leaderMaxBid`): new price = `min(leaderMaxBid, max + increment(max))`; leader unchanged.
   Bid rows: challenger MANUAL + leader AUTO at the new price. Emit `OUTBID` for the challenger (instant).
   Tie (`max === leaderMaxBid`): earlier bid keeps the lead; price = `leaderMaxBid`.
7. **Reserve:** after steps 3–6, if `reservePrice` set and `currentPrice < reservePrice` and `leaderMaxBid >= reservePrice`,
   set `currentPrice = reservePrice`.
8. **Never** let `currentPrice` exceed `leaderMaxBid`, and never let it go down.
9. **Soft close:** if `endsAt - now <= softCloseWindowSec` and (`maxExtensions` null or `extensionCount < maxExtensions`):
   `endsAt = max(endsAt, now + softCloseExtendSec)`, `extensionCount++`, emit `EXTENDED`.
10. `bidCount += number of bid rows`; `version++`.

**Buy it now** (`buyNow(state, bidderId, now)`): allowed when LIVE and `buyNowPrice` set and (`bidCount === 0`, or
`buyNowUntilReserve && currentPrice < reservePrice`). Result: status ENDED, outcome BOUGHT_NOW, winner = buyer,
hammer = `buyNowPrice`, a BUY_NOW bid row; emit `OUTBID` to any previous leader.

**Close outcome** (`closeOutcome(state)`): no bids → NO_BIDS; reserve set and `currentPrice < reservePrice` → RESERVE_NOT_MET;
else SOLD with winner = leader, hammer = `currentPrice`.

**Bidder eligibility** (checked before `applyBid`): logged in; Bidder status ACTIVE; terms accepted; if lot
`requiresApproval` or `startPrice/currentPrice >= highValueThresholdMinor` then `approvedHighValue`; plan limits OK.
Errors: `LOGIN_REQUIRED`, `TERMS_REQUIRED`, `BLOCKED`, `APPROVAL_REQUIRED`.

### 9.3 `placeBid` transaction (packages/db)

```text
BEGIN (READ COMMITTED)
  SELECT * FROM "Auction" WHERE id = $auctionId FOR UPDATE;          -- serializes all bids on this lot
  SELECT clock_timestamp() AS now;                                   -- database clock only
  IF EXISTS bid with (auctionId, idempotencyKey) THEN RETURN saved result;  -- double tap / retry
  check bidder eligibility
  result := core.applyBid(state, bid, table, now)
  IF result.error THEN ROLLBACK; RETURN error
  INSERT bid rows (createdAt = now)
  UPDATE "Auction" SET currentPrice, leaderBidderId, leaderMaxBid, bidCount, endsAt,
                       extensionCount, version
  INSERT "OutboxJob" rows for events (OUTBID email, DISCORD) with dedupeKey "<type>:<auctionId>:<version>:<bidderId>"
  SELECT pg_notify('auction_events', json_build_object('shopId',..,'auctionId',..,'version',..)::text);
COMMIT
```

Use `prisma.$transaction(async (tx) => …)` with `tx.$queryRaw` for `FOR UPDATE` and `pg_notify`.
Target: p95 under 300 ms end to end. Rate limit before the transaction (5 bids / 10 s / bidder; in-memory token bucket per
instance is fine for MVP).

### 9.4 Closing worker

Runs in the engine every 500 ms. Safe with 2+ engine instances.

```text
BEGIN
  SELECT * FROM "Auction"
   WHERE status = 'LIVE' AND "endsAt" <= clock_timestamp()
   ORDER BY "endsAt" LIMIT 50
   FOR UPDATE SKIP LOCKED;
  FOR EACH lot:
    re-check endsAt <= now (a bid may have extended it before we locked)
    outcome := core.closeOutcome(lot)
    UPDATE status = 'ENDED', outcome, winnerBidderId, hammerPrice, closedAt = now, version++
    INSERT "CloseMetric"(scheduledAt = endsAt, closedAt = now, lagMs)
    INSERT outbox jobs:
      SET_LOT_METAFIELD (state ENDED + winnerCustomerId)
      SETTLE_WIN (SOLD only)          -> adds to settlement (12)
      EMAIL_YOU_WON (SOLD only)
      DISCORD_SOLD (Pro + enabled)
      MERCHANT_UNSOLD_ALERT (RESERVE_NOT_MET / NO_BIDS, batched daily)
    pg_notify('auction_events', ...)
COMMIT
```

The same engine loop (scheduler, every 1 s, also `SKIP LOCKED`) handles:

- SCHEDULED → LIVE when `startsAt <= now` (+ `SET_LOT_METAFIELD`, `DISCORD_LIVE`, increment `UsageCounter` unless `isTest`).
- `endsAt - 10 min <= now` and not `endingSoonQueued` → `DISCORD_ENDING_SOON`.
- Settlements COLLECTING with `collectUntil <= now` → status INVOICING + job `CREATE_INVOICE`.
- Settlements INVOICED: reminders at `dueAt - h` for each `reminderHoursBeforeDue`; at `dueAt` → lapse flow (12).
- Second-chance offers past `expiresAt` → EXPIRED → next offer.
- Write `WorkerHeartbeat` every 5 s.

**The close never calls Shopify.** Side effects happen afterwards from the outbox.

### 9.5 Outbox processor

- Every 250 ms: claim up to 20 jobs `WHERE status='PENDING' AND runAt <= now() FOR UPDATE SKIP LOCKED`, set RUNNING, commit, run.
- Success → DONE. Failure → PENDING with `attempts++` and `runAt = now + backoff[attempts]`, backoff `[5s, 30s, 2m, 10m, 1h, 3h, 6h, 12h]`.
  After 8 attempts → DEAD + `Incident(JOB_DEAD)` + merchant alert.
- Jobs stuck RUNNING > 5 min are reset to PENDING (crash recovery).
- **Handlers must be idempotent:** save every created Shopify ID immediately; before creating, look it up
  (e.g. draft order already exists on the settlement → skip create, go to send).

Job types: `SET_LOT_METAFIELD`, `SETTLE_WIN`, `CREATE_INVOICE`, `SEND_INVOICE`, `DELETE_DRAFT_ORDER`, `USAGE_RECORD`,
`EMAIL_*` (OUTBID, YOU_WON, REMINDER, RECEIPT, STRIKE, OFFER, MERCHANT_UNPAID, MERCHANT_SUMMARY, MERCHANT_INCIDENT),
`DISCORD_LIVE`, `DISCORD_ENDING_SOON`, `DISCORD_SOLD`.

### 9.6 Real-time stream (SSE)

- Engine opens one `pg` connection per instance and runs `LISTEN auction_events`.
- On notify: load the **public state** for that auction once per version (cache), push to all subscribers of that auction.
- `GET /sse/:shop/lots?ids=a,b,c` (max 50 ids). Send an initial `lot` event per id, then updates, plus `: ping` every 15 s.
- Widget falls back to polling `GET /public/:shop/lots?ids=` every 5 s if SSE fails.
- Public state never includes max bids, reserve amount, customer IDs or emails.

---

## 10. Shopify integration

### 10.1 Access scopes

```
read_products, write_products, write_draft_orders, read_orders, read_customers, write_validations
```

| Scope | Used for |
| --- | --- |
| read/write_products | Resource picker, `productSet` (CSV), app metafields |
| write_draft_orders | Invoices: create, send, delete |
| read_orders | Match paid orders to settlements |
| read_customers | Bidder first name + email at send time. **Protected customer data**: request access to name + email fields in the Partner Dashboard before App Store review. Dev stores work without it. |
| write_validations | `validationCreate` to turn on the checkout guard |

### 10.2 `shopify.app.toml` (skeleton — **VERIFY** field names against the CLI's generated file)

```toml
client_id = "<filled by shopify app config link>"
name = "Card Auctions"
application_url = "https://<app-host>"
embedded = true

[build]
automatically_update_urls_on_dev = true
include_config_on_deploy = true

[access_scopes]
scopes = "read_products,write_products,write_draft_orders,read_orders,read_customers,write_validations"

[auth]
redirect_urls = [ "https://<app-host>/auth/callback" ]

[webhooks]
api_version = "2026-10"

  [[webhooks.subscriptions]]
  topics = [ "app/uninstalled" ]
  uri = "/webhooks/app/uninstalled"

  [[webhooks.subscriptions]]
  topics = [ "app/scopes_update" ]
  uri = "/webhooks/app/scopes_update"

  [[webhooks.subscriptions]]
  topics = [ "orders/paid" ]
  uri = "/webhooks/orders/paid"

  [[webhooks.subscriptions]]
  topics = [ "orders/cancelled" ]
  uri = "/webhooks/orders/cancelled"

  [[webhooks.subscriptions]]
  topics = [ "products/delete" ]
  uri = "/webhooks/products/delete"

  [[webhooks.subscriptions]]
  topics = [ "app_subscriptions/update" ]
  uri = "/webhooks/app_subscriptions/update"

  [[webhooks.subscriptions]]
  compliance_topics = [ "customers/data_request", "customers/redact", "shop/redact" ]
  uri = "/webhooks/compliance"

[app_proxy]
url = "https://<app-host>/proxy"
prefix = "apps"
subpath = "auction"

# App-owned product metafield definitions (namespace $app). VERIFY syntax; if unsupported by the
# installed CLI, create them with metafieldDefinitionCreate in the afterAuth hook instead.
[product.metafields.app.auction_state]
type = "json"
name = "Auction state"
access.admin = "merchant_read"
access.storefront = "public_read"

[product.metafields.app.grader]
type = "single_line_text_field"
name = "Grader"
access.storefront = "public_read"

# ...same for grade, cert_number, condition, year, set_name, card_number
```

### 10.3 Metafields (product, namespace `$app`)

| Key | Type | Content |
| --- | --- | --- |
| `auction_state` | json | `{"auctionId","status","endsAt","winnerCustomerId"}` — written on SCHEDULED, LIVE, ENDED, SOLD, and cleared (deleted) when UNSOLD or cancelled. Read by the checkout guard and theme blocks. |
| `grader`, `grade`, `cert_number`, `condition`, `year`, `set_name`, `card_number` | single_line_text_field | Grading info for the lot details block |

Write with `metafieldsSet` (ownerId = product GID, namespace `$app`).

### 10.4 Admin GraphQL operations

| Operation | When | Notes |
| --- | --- | --- |
| `shop { currencyCode ianaTimezone }` | afterAuth | Store on Shop |
| `productSet` | CSV import | Title, image, price, status ACTIVE, metafields in one call |
| `metafieldsSet` / `metafieldsDelete` | Lot state changes | See 10.3 |
| `draftOrderCreate` | `CREATE_INVOICE` | `customerId`; lines `{ variantId, quantity: 1, priceOverride: { amount, currencyCode } }`; buyer's premium as a custom line `{ title, originalUnitPriceWithCurrency, quantity: 1, requiresShipping: false, taxable: <shop choice> }`; `shippingLine { title, priceWithCurrency }`; `customAttributes: [{ key: "_auction_settlement", value: <settlementId> }]`; `tags: ["auction"]`; `reserveInventoryUntil: dueAt`. **VERIFY** field names (`priceWithCurrency`, `originalUnitPriceWithCurrency`) on the 2026-10 reference. |
| `draftOrderInvoiceSend` | `SEND_INVOICE` | Shopify emails the invoice; save `invoiceUrl` from the draft order |
| `draftOrderDelete` | Lapse / cancel | |
| `customer(id) { firstName email }` | Before each bidder email | Do not store email in the app DB |
| `validationCreate(validation: { functionHandle: "checkout-guard", enable: true, blockOnFailure: false, title: "Auction checkout guard" })` | Onboarding | Check first with `validations` query to avoid duplicates |
| `billing.request` / `billing.check` / `billing.createUsageRecord` | Billing | Helpers from `@shopify/shopify-app-react-router` (wrap `appSubscriptionCreate`, `appUsageRecordCreate`) |

The engine's Shopify client is a small `fetch` wrapper: `POST https://{shop}/admin/api/2026-10/graphql.json` with header
`X-Shopify-Access-Token: <offline token from Session table>`; handle `THROTTLED` errors with backoff; surface `userErrors`.

### 10.5 Webhooks

All webhook routes: `const { topic, shop, payload } = await authenticate.webhook(request)`, write an outbox job or a small
DB update, return 200 fast. Webhook routes must not be nested under the `app` layout route.

| Topic | Action |
| --- | --- |
| `orders/paid` | Read `note_attributes` → `_auction_settlement`. Mark settlement PAID (`paidAt`, `orderId`), queue `USAGE_RECORD` (paid plans, not test), `EMAIL_RECEIPT`, clear lot metafields. Ignore orders without the attribute. |
| `orders/cancelled` | If linked: settlement CANCELLED, alert merchant |
| `products/delete` | Cancel SCHEDULED/LIVE auctions for that product, notify bidders |
| `app_subscriptions/update` | Update `Shop.plan`, `subscriptionId`, `usageLineItemId` (query `currentAppInstallation.activeSubscriptions`) |
| `app/uninstalled` | `uninstalledAt = now`, cancel scheduled/live auctions, delete sessions |
| `app/scopes_update` | Template default |
| `customers/data_request` | Email the merchant a JSON export of that customer's bids, settlements, strikes |
| `customers/redact` | Delete Bidder rows for that customer (anonymize bids: keep amounts, drop bidder link) |
| `shop/redact` | Delete all data for the shop (arrives 48 h after uninstall) |

### 10.6 App proxy

Storefront URL `https://{store}/apps/auction/*` → app `https://<app-host>/proxy/*`.
Every proxy route calls `const { liquid, session, admin } = await authenticate.public.appProxy(request)` and reads
`logged_in_customer_id` from the URL query (Shopify adds it, signed). No cookies in responses.
HTML pages return `liquid(markup)` so they render inside the store's theme.

### 10.7 Theme app extension (`extensions/auction-theme`)

| Block | Target | Content |
| --- | --- | --- |
| `bid-panel` | section (product template) | Current bid, countdown, min next bid, max-bid input, Bid button, BIN button, reserve status, last 10 bids (masked handles + time), login link when logged out, terms checkbox for first bid, "You're leading" / "Outbid" state |
| `lot-details` | section | Grader, grade, cert number + verify link, condition, year, set, card number (from `$app` metafields) |
| `live-auctions` | section | Grid of live lots from the engine's public API |
| `auction-embed` | body (app embed) | Finds `a[href*="/products/"]`, batches handles to `GET /public/:shop/lots?handles=`, adds badges; hides the theme's add-to-cart and dynamic checkout buttons on auction products (cosmetic; the Function is the real guard) |

Rules: plain JavaScript, no framework, each asset under 20 KB, no layout shift (reserve space), works on Dawn and one other free
theme, mobile-first. Block settings: engine URL comes from an app-level setting injected at install (**VERIFY** best
approach; simplest is to read it from a shop metafield `$app.engine_url` written in afterAuth). Bids post JSON to
`/apps/auction/bid` with a fresh `crypto.randomUUID()` idempotency key per click.

### 10.8 Checkout guard Function (`extensions/checkout-guard`)

Scaffold with `shopify app generate extension` → "Cart and checkout validation" → JavaScript. Target
`cart.validations.generate.run`.

Input query (`src/cart_validations_generate_run.graphql`, **VERIFY** field paths against the generated schema):

```graphql
query CartValidationsGenerateRunInput {
  cart {
    buyerIdentity { customer { id } }
    lines {
      merchandise {
        __typename
        ... on ProductVariant {
          product {
            id
            auctionState: metafield(namespace: "$app", key: "auction_state") { jsonValue }
          }
        }
      }
    }
  }
}
```

Logic (`src/cart_validations_generate_run.js`):

```js
export function cartValidationsGenerateRun(input) {
  const customerId = input.cart.buyerIdentity?.customer?.id ?? null;
  const errors = [];
  for (const line of input.cart.lines) {
    const state = line.merchandise?.product?.auctionState?.jsonValue;
    if (!state) continue;                                   // normal product
    if (state.status === "SCHEDULED" || state.status === "LIVE") {
      errors.push({ message: "This item is up for auction. Place a bid on the product page.", target: "cart" });
    } else if (state.status === "ENDED" && state.winnerCustomerId && state.winnerCustomerId !== customerId) {
      errors.push({ message: "This auction item is reserved for its winner.", target: "cart" });
    }
  }
  return { operations: [{ validationAdd: { errors } }] };
}
```

`target: "cart"` matches the current docs example; use whatever the CLI scaffold generates if it differs.
Unit-test the function with plain JSON inputs. Must test on the dev store that the **winner's draft-order invoice checkout passes**.

---

## 11. HTTP API contracts

### 11.1 App proxy (storefront → app)

`POST /apps/auction/bid`
```json
// request
{ "auctionId": "clx...", "maxAmount": 12500, "idempotencyKey": "6f1c...uuid" }
// 200
{ "ok": true, "state": { /* PublicLotState */ }, "you": { "leading": true, "maxAmount": 12500 } }
// errors: { "ok": false, "error": "<CODE>", ...extra }
```

| HTTP | `error` | Extra |
| --- | --- | --- |
| 400 | `BID_TOO_LOW` | `minNextBid` |
| 400 | `BID_NOT_HIGHER` | `yourMax` |
| 401 | `LOGIN_REQUIRED` | `loginUrl` |
| 403 | `TERMS_REQUIRED` | `termsText` |
| 403 | `BLOCKED` | |
| 403 | `APPROVAL_REQUIRED` | |
| 409 | `AUCTION_NOT_LIVE` / `AUCTION_ENDED` | `state` |
| 429 | `RATE_LIMITED` | `retryAfterSec` |

Other proxy routes:

| Route | Body / result |
| --- | --- |
| `POST /apps/auction/buy-now` | `{ auctionId, idempotencyKey }` → `{ ok, state }` (same errors + `BUY_NOW_UNAVAILABLE`) |
| `POST /apps/auction/terms` | `{}` → `{ ok }` (sets `termsAcceptedAt`) |
| `POST /apps/auction/pay-now` | `{}` → `{ ok, invoiceUrl? }` (closes bidder's COLLECTING settlement early) |
| `GET /apps/auction` | Liquid catalog page |
| `GET /apps/auction/me` | Liquid My bids page (login required) |
| `GET /apps/auction/offer/:token` | Liquid page: offer details + Accept / Decline buttons |
| `POST /apps/auction/offer/:token` | `{ action: "accept" \| "decline" }` |

### 11.2 Engine public API (no auth, CORS `*`, read-only)

| Route | Result |
| --- | --- |
| `GET /public/:shop/lots?ids=a,b` or `?handles=x,y` | `{ serverTime, lots: PublicLotState[] }` (max 50) |
| `GET /public/:shop/lots/:id` | `{ serverTime, lot: PublicLotState, recentBids: [{ handle, amount, at }] }` |
| `GET /public/:shop/events/:id` | Event + lots |
| `GET /sse/:shop/lots?ids=a,b` | `text/event-stream`, events named `lot` with `PublicLotState` |
| `GET /health` | 200 when DB answers and a heartbeat is < 15 s old, else 503 |
| `GET /status` | HTML (or JSON with `Accept: application/json`) status page |

```ts
type PublicLotState = {
  id: string; productHandle: string; title: string; status: "SCHEDULED" | "LIVE" | "ENDED" | "CANCELLED";
  outcome: string | null; currency: string;
  currentPrice: number; minNextBid: number; bidCount: number;
  startsAt: string; endsAt: string; serverTime: string;
  leaderHandle: string | null; reserveSet: boolean; reserveMet: boolean;
  buyNowPrice: number | null;   // null when BIN no longer available
  version: number;
};
```

`:shop` = `example.myshopify.com`. Cache public reads for 1 s per version.

---

## 12. Winner payment flow

```
 Lot SOLD ──> Collect wins ──> Invoice sent ──> Paid on time? ──yes──> PAID (usage fee, receipt)
 (you-won     (combine          (reminders          │
  email)       window)           24 h, 4 h)         no, at dueAt
                   ^                                 v
                   │                         LAPSED (draft deleted,
                   │                         strike, email)          [Starter+]
                   │                                 v
                   └──yes: new settlement── Accepted? <── Second-chance offer (next bidder, their max, 24 h)
                                                │
                                           no, after 2 offers
                                                v
                                     UNSOLD (merchant "relist?" alert, one-click relist)
```

Steps:

1. **Win:** closer → `SETTLE_WIN` + `EMAIL_YOU_WON` ("your invoice arrives by <time>").
2. **Collect:** `SETTLE_WIN` adds an active `SettlementItem` to the bidder's COLLECTING settlement for this shop, or creates
   one with `collectUntil` = event lots: last lot's `endsAt` + 15 min; single: `now + combineWindowHours`; BUY_NOW: now.
   Free plan: no combining (each win invoices immediately).
3. **Invoice:** at `collectUntil` → `CREATE_INVOICE` (computes subtotal, buyer's premium, shipping via `core.settlement`)
   → `SEND_INVOICE` → status INVOICED, `invoicedAt`, `dueAt = invoicedAt + paymentDeadlineHours`.
4. **Remind:** at `dueAt - 24h` and `dueAt - 4h` (skip ones already in the past) → `EMAIL_REMINDER`.
5. **Paid:** `orders/paid` → PAID → `USAGE_RECORD`, `EMAIL_RECEIPT`, clear lot metafields.
6. **Lapse (at `dueAt`):** LAPSED, items inactive, `DELETE_DRAFT_ORDER`, `MERCHANT_UNPAID` email.
   Starter+: insert Strike, `strikeCount++`, `EMAIL_STRIKE`; if strikes within window ≥ threshold → BLOCKED; then step 7 per lot.
7. **Second chance (Starter+):** pick the next-highest distinct bidder (by their highest max on that lot) who is ACTIVE,
   not the lapsed winner, not already offered, and whose max ≥ reserve. Create offer at their max, `expiresAt = now + 24h`,
   `EMAIL_OFFER` with link `/apps/auction/offer/<token>`. Accept → new settlement (source SECOND_CHANCE, `collectUntil = now`),
   metafield `winnerCustomerId` updated. Decline/expire → next candidate. Max 2 offers per lot.
8. **No taker:** outcome UNSOLD, clear metafields, alert merchant with a "Relist" button (creates a new DRAFT auction copy).
9. **Merchant overrides:** mark settlement paid manually (cash at a card show), extend deadline, cancel settlement, clear strike, unblock bidder.

---

## 13. Notifications

| Message | To | Trigger | Plan |
| --- | --- | --- | --- |
| Outbid | Bidder | Leader changes (debounce 60 s per lot per bidder; skip if `outbidEmails=false`) | Free |
| You won | Winner | Lot SOLD / BOUGHT_NOW | Free |
| Invoice | Winner | Shopify's own `draftOrderInvoiceSend` email | Free |
| Payment reminder | Winner | 24 h, 4 h before `dueAt` | Free |
| Payment received | Winner | `orders/paid` | Free |
| Strike notice | Bidder | Lapse | Starter |
| Second-chance offer | Next bidder | Offer created | Starter |
| Unpaid alert | Merchant | Lapse | Free |
| Daily summary | Merchant | 08:00 shop time: sold, awaiting payment, lapsed, unsold | Starter |
| Incident alert | Merchant | Close lag > 30 s on their lot, or DEAD job | Free |
| Discord: lot live / ending in 10 min / sold at $X | Merchant's channel | Lot events | Pro |

- `sendEmail({ to, template, data, shopId })` adapter with `postmark`, `resend`, `console` implementations chosen by env.
- Templates are TypeScript functions returning `{ subject, html, text }` with shop name, logo, lot image, price, links.
  Free plan footer: "Auctions powered by Card Auctions".
- Merchant email = shop's contact email (`shop { email }`; **VERIFY** field).
- Discord: `POST <webhookUrl>` with `{ embeds: [{ title, url, description, image: { url }, color }] }`; handle 429 `retry_after`.

---

## 14. Billing plans

| Plan | Price | Usage cap / 30 days | Includes |
| --- | --- | --- | --- |
| Free | $0 | — | 10 live auctions per calendar month (test auctions excluded), F1–F6, F8, F12, F14–F18, "Powered by" branding |
| Starter | $19 / 30 days + **1%** of each paid auction's hammer price | **$500** (assumption — confirm with the human) | Unlimited auctions, F7 strikes & second chance, F9 combined checkout, F13 CSV import, daily summary, no branding |
| Pro | $49 / 30 days + **0.5%** of each paid auction's hammer price | **$300** | Everything in Starter + F10 events/stagger, F11 buyer's premium, F19 Discord, priority support |

14-day free trial on paid plans. Fee base = sum of hammer prices in the paid settlement (not shipping, tax, premium).

```ts
// app/shopify.server.ts (excerpt)
import { ApiVersion, BillingInterval, shopifyApp } from "@shopify/shopify-app-react-router/server";

export const STARTER = "Starter";
export const PRO = "Pro";

const shopify = shopifyApp({
  apiVersion: ApiVersion.October26,
  // apiKey, apiSecretKey, appUrl, scopes, sessionStorage, distribution: as generated by the template
  billing: {
    [STARTER]: {
      trialDays: 14,
      lineItems: [
        { amount: 19, currencyCode: "USD", interval: BillingInterval.Every30Days },
        { amount: 500, currencyCode: "USD", interval: BillingInterval.Usage, terms: "1% of each paid auction" },
      ],
    },
    [PRO]: {
      trialDays: 14,
      lineItems: [
        { amount: 49, currencyCode: "USD", interval: BillingInterval.Every30Days },
        { amount: 300, currencyCode: "USD", interval: BillingInterval.Usage, terms: "0.5% of each paid auction, max $300 per 30 days" },
      ],
    },
  },
});
```

- **Plan page** (`app.billing.tsx`): `billing.check` shows current plan; upgrade → `billing.request({ plan, isTest: <dev store> })`.
- **Usage fee** (`USAGE_RECORD` job): `billing.createUsageRecord({ description, price: { amount, currencyCode: "USD" }, isTest, idempotencyKey: settlementId })`
  (**VERIFY** param names in `@shopify/shopify-api` 15.x). The engine has no request context: either call the Admin GraphQL
  `appUsageRecordCreate(subscriptionLineItemId, price, description, idempotencyKey)` directly with the offline token, or
  have the engine call an internal app endpoint. Prefer the direct GraphQL mutation.
- Convert shop currency to USD for the fee at the day's rate (store the rate used); state this in plan terms.
- Cap reached → record fails → mark job DONE with note; no further fees that period.
- **Gating:** `can(plan, feature)` and `limits(plan)` in `packages/core/src/plans.ts`, used by admin routes and the engine.
- **Free limit:** `UsageCounter` for the shop's current month (shop timezone). Scheduling the 11th non-test auction → upgrade prompt.

---

## 15. Reliability and status page

- Countdown in the browser is display only; database clock decides.
- Closing is DB-only; side effects retry from the outbox.
- Run **2 engine instances** in production; rolling deploys.
- `WorkerHeartbeat` every 5 s; watchdog (inside each instance) raises `Incident(ENGINE_DOWN)` if all heartbeats > 30 s old.
- `CloseMetric.lagMs` per lot; any LIVE lot > 30 s past `endsAt` → `Incident(CLOSE_LAG)` + merchant alert + admin banner.
- `/status`: up/down, close lag p50/p95 (24 h), lots closed (24 h), open incidents, last resolved incident.
- External uptime monitor (human sets up) pings `/health`.
- Managed Postgres with point-in-time recovery. Bids are append-only.
- **Load test before launch** (`tests/load/closing-minute.k6.js`): 500 virtual bidders, 50 lots ending in the same minute.
  Pass = bid p95 < 300 ms, 0 lost/duplicate bids, close lag p95 < 2 s, final price on every SSE client within 1 s.

---

## 16. Build order with checkpoints

Do one step at a time. Each checkpoint must pass before moving on. Commit after each step.

| # | Step | Build | Checkpoint (done when) |
| --- | --- | --- | --- |
| 1 | Scaffold | `shopify app init` (React Router template). Convert to npm workspaces. Prisma → PostgreSQL. `docker-compose.yml` (Postgres 16). `.env.example`. CI workflow. `CLAUDE.md`/`AGENTS.md` pointing to this spec. | `shopify app dev` installs the app on the dev store and shows the admin home. CI green. |
| 2 | Core rules | `packages/core`: increments, applyBid, buyNow, closeOutcome, stagger, settlement (window, shipping, premium), fees, strikes, plans, money. | All unit + property tests in 17 pass; full branch coverage on applyBid. |
| 3 | Database | Prisma schema (Section 8), migrations (incl. partial unique index), `placeBid`, `buyNow`, repositories. | 200 parallel `placeBid` on one lot: no lost/duplicate bids; idempotency works; version increments by bid rows. |
| 4 | Engine | Closer, scheduler, outbox (fake Shopify client), LISTEN/NOTIFY, SSE, public API, `/health`, `/status`. | Engine integration tests pass, incl. two closer instances never double-closing and last-second bid extending the end. |
| 5 | Admin basics | Settings, create auction (App Bridge resource picker), list, detail (bids, cancel, extend, retract bid with reason, block bidder), dashboard. | Merchant schedules an auction on the dev store; it goes LIVE on time. |
| 6 | Storefront | Theme extension (bid panel, lot details, live auctions, embed), proxy routes (bid, buy-now, terms, catalog, me). | Two test customers bid against each other on the dev store; both screens update within 1 s; soft close extends. |
| 7 | Shopify side effects | Real Shopify client: metafields, draft order + invoice, `orders/paid` → PAID. | A won auction produces an invoice; paying with Shopify's test gateway marks it PAID. |
| 8 | Checkout guard | Function + unit tests; `validationCreate` in onboarding. | Non-winner can't check out an auction item; winner's invoice checkout works. |
| 9 | Unpaid automation | Reminders, lapse, strikes, auto-block, second-chance offers + offer page. | A lapsed test invoice creates a strike and an offer to the runner-up that can be accepted and paid. |
| 10 | Events + CSV | Events admin with stagger preview, CSV import via `productSet`, buyer's premium line. | A 30-row CSV becomes an event whose lots end 1 minute apart and invoice together. |
| 11 | Notifications | Email adapter + all templates, Discord with test button, daily summary. | Every row in Section 13 fires once in an end-to-end run (console adapter OK locally). |
| 12 | Billing | Plans config, plan page, gating everywhere, usage records on PAID, Free limit. | Test-mode Starter subscription records a 1% usage charge after a paid test invoice; Free blocks the 11th auction. |
| 13 | Compliance | GDPR webhooks, uninstall cleanup, shop data deletion, privacy policy page text. | Each compliance topic has a passing test. |
| 14 | Hardening | k6 load test, incidents + alerts, status page copy, onboarding checklist, Built for Shopify checks (admin performance, theme app extensions only), App Store listing draft text. | Load test meets Section 15 targets. |

---

## 17. Testing plan

| Layer | Tool | Must cover |
| --- | --- | --- |
| `packages/core` | Vitest | Table-driven cases for every rule in 9.2: first bid, leader raises max, challenger wins, challenger loses, tie (earlier wins), reserve jump, below minimum, increment boundaries (0.99→1.00 etc.), soft close inside/outside window, extension cap, BIN availability, close outcomes, stagger times, settlement windows, shipping rule with cap, buyer's premium rounding, fee rounding (round half up to cents), strike threshold within window, plan gating. |
| Property tests | fast-check | Random bid sequences: price ≤ leader's max; price ≤ second-highest max + one increment unless reserve raised it; leader has the highest max (earliest wins ties); price never decreases; bidCount equals rows inserted. |
| `packages/db` | Vitest + real Postgres (docker compose / CI service) | 200 concurrent bids; idempotency; bid after end rejected; `FOR UPDATE` serialization; partial unique index. |
| Engine | Vitest + Postgres + fake Shopify + fake clock where possible | Closer on time; two instances; last-second extension; outbox retry/backoff/DEAD; stuck RUNNING recovery; SSE receives each version; public state hides secrets. |
| App routes | Vitest with signed sample requests | Webhook HMAC and app proxy signature rejection; `orders/paid` matching; proxy bid error codes. |
| Checkout guard | Vitest on input JSON | Live lot blocked; non-winner blocked; winner allowed; normal product allowed; mixed cart. |
| Theme | Playwright smoke + manual | Bid panel on Dawn + one other free theme; mobile width; countdown sync. |
| E2E on dev store | Manual checklist in `tests/e2e/checklist.md` | Create → bid (2 customers) → soft close → close → invoice → pay with test gateway → order linked → usage record (test). |
| Load | k6 | Section 15 targets. |

CI runs unit + integration tests on every push.

---

## 18. Setup steps the human does

The agent must stop and ask when it reaches any of these.

- [ ] Create a Shopify Partner account (free) and a development store with test data.
- [ ] Install Node 22+, Git, Docker Desktop and Shopify CLI (`npm install -g @shopify/cli`); run `shopify auth login`.
- [ ] Create a private GitHub repository.
- [ ] During step 1, let the Shopify CLI create/link the app in the Partner Dashboard (it writes the client ID; the API secret goes in `.env`, never in Git).
- [ ] In the dev store: enable Shopify's test payment gateway (Bogus Gateway) for invoice payment tests; create 2 test customer accounts.
- [ ] Create a Postmark or Resend account + API key + verified sending domain (step 11).
- [ ] Create a test Discord server + channel webhook (step 11).
- [ ] Request protected customer data access (name + email) in the Partner Dashboard before App Store review.
- [ ] Ask Shopify Partner support whether payment mandates (`orderCreateMandatePayment`) can be used for auction winners (phase 2 card-on-file).
- [ ] Decide the Starter usage cap (spec assumes $500).
- [ ] Before launch: hosting (e.g. Fly.io, Render, Railway) with managed Postgres; 2 engine instances + 1+ app instance; env vars; point app URL and app proxy to production; external uptime monitor on `/health`.
- [ ] Before launch: privacy policy, bidder auction terms, support email, App Store listing and submission.
- [ ] Before taking money as a business in Bangladesh: trade licence, e-TIN, BIN, and a local lawyer's confirmation that a normal (winner-pays) auction app is fine.

---

## 19. Environment variables

| Variable | Used by | Example |
| --- | --- | --- |
| `SHOPIFY_API_KEY` | app | from Partner Dashboard / CLI |
| `SHOPIFY_API_SECRET` | app | secret |
| `SHOPIFY_APP_URL` | app | `https://app.example.com` |
| `SCOPES` | app | see 10.1 |
| `DATABASE_URL` | app, engine | `postgresql://postgres:postgres@localhost:5432/auctions` |
| `ENGINE_PUBLIC_URL` | app, theme (via metafield) | `https://engine.example.com` |
| `ENGINE_INSTANCE_ID` | engine | `engine-1` |
| `ENCRYPTION_KEY` | app, engine | 32-byte base64, for Discord webhook URLs |
| `EMAIL_PROVIDER` | engine | `console` \| `postmark` \| `resend` |
| `POSTMARK_TOKEN` / `RESEND_API_KEY` | engine | secret |
| `EMAIL_FROM` | engine | `auctions@yourdomain.com` |
| `STATUS_PAGE_TITLE` | engine | `Card Auctions status` |
| `SHOPIFY_API_VERSION` | engine | `2026-10` |

---

## 20. Open questions and risks

| Question / risk | Why it matters | How to settle |
| --- | --- | --- |
| Does the validation Function run on draft-order invoice checkouts, and does the winner pass? | If it blocks the winner, invoices can't be paid | Test in step 8 before relying on it |
| Shipping on draft orders | Fixed combined-shipping line may not suit merchants wanting carrier rates | Start with the rule; test leaving `shippingLine` empty so checkout offers rates |
| Starter usage cap | Shopify requires a cap on every usage line item | $500 assumed; human decides |
| Usage fees vs shop currency | Usage records are USD | Convert at day's rate; disclose in terms |
| Protected customer data approval | Needed to read bidder emails on live stores | Apply early |
| Card hold / saved card | Strongest payment guarantee; needs approval, amounts need Plus | Phase 2 after Partner support answers |
| Crowded market (17 apps) | Hard to get noticed | Niche positioning; hand-onboard first 20 card shops for reviews |
| Template changes | Shopify updates the React Router template often | Follow the generated template where it differs from this spec's file names; keep the architecture |

---

*End of spec.*
