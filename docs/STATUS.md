# Status, 2026-12-23

The MVP (BUILD_SPEC section 3) and Phase 2 (section 4) are built, except charging a saved card. Nothing has run inside a real Shopify store yet,
because that needs the owner's Shopify account.

## Built

| Area | Where to look |
| --- | --- |
| F1 to F19 of the spec | `packages/`, `services/engine`, `app`, `extensions` |
| Owner page: prices, trials, fees, usage caps, limits and features per plan | `app/routes/app.platform.tsx` |
| Watchlist and ending-soon emails; sealed bids, falling prices, offers | `packages/core`, `services/engine` |
| Bidding API and signed webhooks | docs/API.md |
| Live video on event pages; import from marketplace files | `app/routes` |
| Bids shown and entered in the shopper's currency | theme block and engine |
| "My bids" inside customer accounts | `extensions/my-bids` |
| Bidding from Discord | `services/engine/src/discordBot.ts` |
| WooCommerce plugin | `integrations/woocommerce` |

**Not built: holding or charging a saved card.** Shopify must first allow payment mandates for this app. Ask Partner Support.

## Checked

| Check | Result |
| --- | --- |
| Unit and property tests | 147 pass |
| Integration tests on PostgreSQL 16 | 126 pass |
| Types, lint, production build | pass |
| Load test, all targets of section 15 | pass on one laptop (docs/OPERATIONS.md) |
| Theme script in a browser, against the built app and engine, with Shopify's part simulated | pass |
| WooCommerce plugin on WordPress 7.2, PHP 8.3: from listing to paid order | pass |
| The same on PHP 7.4 | works up to the invoice; the invoice email crashed the PHP emulator itself, so that step is unproven |

## Not checked yet

- Anything on a real Shopify store: see tests/e2e/checklist.md. The biggest open question is whether the winner's invoice checkout passes the
  checkout guard.
- Building the extensions with the Shopify CLI, the Docker image, and GitHub CI.
- A real Discord application and real email delivery.
