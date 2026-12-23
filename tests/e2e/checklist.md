# By hand on a development store

Automated tests use a stand-in for Shopify. These steps are the ones only a real store can prove. Setup: docs/SETUP.md.
Use Shopify's test payment gateway and two customer accounts, A and B.

## Install
- [ ] `npm run dev` installs the app; its home page opens in the admin.
- [ ] `shopify app build` succeeds for every extension, and the CI run on GitHub is green.
- [ ] The home page turns on the checkout guard. It is listed in Shopify under Settings, Checkout, Checkout rules.

## Auction
- [ ] The bid panel, lot details, live auctions and badges look right on Dawn and one other free theme, also on a phone.
- [ ] Create an auction. It goes live on time.
- [ ] A and B bid against each other. Both pages update within a second, and the one who is outbid gets an email.
- [ ] A bid in the last two minutes moves the end.
- [ ] While it is live, nobody can buy the product: product page, cart, and a `/cart/<variant>:1` link.

## Payment
- [ ] After the end, the winner gets Shopify's invoice email.
- [ ] **The winner can pay that invoice with the checkout guard on.** Shopify's documentation does not settle this one.
- [ ] After paying, the invoice shows as paid in the app and links to the order.
- [ ] The other customer cannot buy the product while the invoice is open.
- [ ] Two wins by A arrive on one invoice with one shipping charge.
- [ ] Let an invoice run out: reminder, strike, and an offer to the next bidder that they can accept and pay.

## Plans
- [ ] Upgrade to Starter with a test charge. A paid auction adds a 1% test usage charge.
- [ ] On Free, the 11th auction in a month is refused with a link to the plans.
- [ ] Change a price, fee and cap on the App owner page. New subscriptions use them; the current one keeps its agreed fee.

## The rest
- [ ] An event from a 30-row CSV ends one lot a minute. Imported products appear in the store only once guarded.
- [ ] Sealed bids, falling price and offers each run from start to paid invoice.
- [ ] "My bids" opens inside customer accounts and shows A's bids.
- [ ] Discord: alerts arrive; `/auctions`, `/link` and `/bid` work with a real Discord application.
- [ ] A shopper in another currency sees and bids in it, when that setting is on.
- [ ] Uninstall: auctions stop. Reinstall: the app opens again.
- [ ] Postmark or Resend delivers an email to a real inbox.
