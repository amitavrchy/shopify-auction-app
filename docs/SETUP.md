# Setup

## 1. Shopify app

1. Create a Shopify Partner account and a development store with test data.
2. `npm install -g @shopify/cli`, then `shopify auth login`.
3. `npm run config:link` and choose or create the app. This writes `client_id` into `shopify.app.toml`.
4. Put the app's API key and secret in `.env`. Never commit them.
5. Set `PLATFORM_ADMIN_SHOPS` to your own store, such as `my-store.myshopify.com`, to see the **App owner** page.
6. `npm run dev` in one terminal and `npm run dev:engine` in another. Install the app when the CLI offers it.
7. In the app, follow the steps on the home page: checkout guard, theme blocks, first auction.

In the Partner or Dev Dashboard, also:

- **Protected customer data**: ask for access to name and email. Live stores need it for bidder emails, and "My bids"
  in customer accounts needs it to know who is looking. Development stores work without it.
- **Network access** (Settings, Access requests): turn it on for the "My bids" account page.

The app asks for two scopes that BUILD_SPEC does not list, `read_publications` and `write_publications`. They put an
imported product in the Online Store only after its checkout guard is in place.

### Addresses to change before the first deploy

| Where | Value |
| --- | --- |
| `shopify.app.toml`: `application_url`, `redirect_urls`, `app_proxy.url` | the app's address |
| `shopify.app.toml`: `allowed_sources` | the engine's address, the same as `ENGINE_PUBLIC_URL` |
| `extensions/my-bids/src/config.js`: `APP_URL` | the app's address |

A merchant adds "My bids" to customer accounts in Shopify's checkout and accounts editor.

## 2. Email

Set `EMAIL_PROVIDER` to `postmark` or `resend`, with its key and `EMAIL_FROM` on a domain you verified there.
`console` prints emails to the engine's log instead. Shopify itself sends the invoice email.

## 3. Discord

**Alerts** need nothing from you: the merchant pastes a channel's webhook address in Settings.

**Bidding from Discord** needs one Discord application for all shops:

1. Create an application at https://discord.com/developers/applications.
2. In the app, open **App owner**, then **Discord bot**. Enter the application ID, public key and bot token, and save.
   This registers the commands.
3. In Discord's developer page, set **Interactions Endpoint URL** to the address shown there
   (`https://<engine>/discord/interactions`). The engine must be reachable from the internet for this.
4. The merchant invites the bot and connects their server from **Settings**, **Bidding from Discord**. A bidder connects
   their own account with the code on My bids.

## 4. WooCommerce stores

1. In the app, open **App owner**, then **WooCommerce stores**. Add the store's https address and copy the key. It is shown once.
2. Build the plugin: `node integrations/woocommerce/build.mjs` makes `integrations/woocommerce/dist/card-auctions.zip`.
3. In WordPress, upload the zip under Plugins, activate it, and open **WooCommerce**, **Auctions**, **Connection**. Enter
   the app's address and the key.
4. Choose the store's plan on the App owner page. You bill these stores yourself.

The store must be at the top of its domain. The plugin does not do events, CSV import, buyer's premium, Discord,
badges on product cards, or variable products yet.
