# Card Auctions

Timed auctions for trading card, comic and collectibles shops, on their own Shopify store. A smaller version
runs on WooCommerce through a plugin. What it does and why is in [BUILD_SPEC.md](BUILD_SPEC.md); what is built,
tested and still open is in [docs/STATUS.md](docs/STATUS.md).

## Run it on your computer

You need Node.js 22.20+ (or 24.5+), PostgreSQL 16, and the Shopify CLI for anything inside Shopify.

```bash
npm ci
cp .env.example .env       # then fill in DATABASE_URL and ENCRYPTION_KEY
npm run setup              # database client and tables
npm test                   # rules; no database needed
npm run test:integration   # needs DATABASE_URL; use a database of its own
npm run dev                # the app, through the Shopify CLI
npm run dev:engine         # the engine, in a second terminal
```

`docker compose up -d --wait` gives you a PostgreSQL 16 that matches `.env.example`.

## Parts

| Folder | What it is |
| --- | --- |
| `packages/core` | Bid rules, plans, settings, money. No database, no network. |
| `packages/db` | Database schema and every change to it: bids, closing, invoices, privacy. |
| `services/engine` | The always-on service: closes lots, sends emails and invoices, streams live prices, public API, Discord bot. |
| `app` | The Shopify admin app, the storefront's signed pages, and Shopify's webhooks. |
| `extensions` | Theme blocks, the checkout guard, and "My bids" in customer accounts. |
| `integrations/woocommerce` | The WooCommerce plugin. |

## Guides

- [docs/SETUP.md](docs/SETUP.md): linking the Shopify app, email, Discord bot, WooCommerce stores
- [docs/OPERATIONS.md](docs/OPERATIONS.md): hosting, monitoring, load test
- [docs/API.md](docs/API.md): bidding API and webhooks, for shops' developers
- [tests/e2e/checklist.md](tests/e2e/checklist.md): what to try by hand on a development store
- [docs/PRIVACY_POLICY.md](docs/PRIVACY_POLICY.md) and [docs/APP_STORE_LISTING.md](docs/APP_STORE_LISTING.md): drafts to finish before launch

Prices, fees, usage caps, limits and which plan has which feature are changed in the app itself, on the
**App owner** page. Only the stores named in `PLATFORM_ADMIN_SHOPS` see it.

Built on Shopify's React Router template, commit `df65c99bdf385f3e091da6a01bc5b2c79997ff4e`; its
[README](docs/SHOPIFY_TEMPLATE_README.md) and license are kept.
