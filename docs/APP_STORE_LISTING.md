> Draft for the Shopify App Store. Check the current length limits in the Partner Dashboard, and try every claim on a development store first.

# Listing

**Name:** Card Auctions

**Short introduction:** Timed auctions for card and collectibles shops, with invoices, reminders and second chances.

**Details:** Run auctions on your own store instead of a marketplace. Bidders enter their maximum and the app bids for them, step
by step. Late bids extend the end, so nobody wins by being last. Winners get one invoice for everything they won and pay in your normal
checkout. If someone doesn't pay, the app reminds them, gives them a strike and offers the lot to the next bidder. We charge our
percentage only on auctions that were paid.

**Features**

- Automatic bidding, reserve prices, Buy it now and protection against last-second bids
- Payment deadlines, reminders, strikes and second-chance offers
- Several wins on one invoice with one shipping charge
- Events with lots that end one after another, like an auction house
- PSA, BGS, CGC and SGC grades, and import of a whole catalog from a file
- Sealed bids, falling prices, offers, and alerts in your Discord

**Search terms:** auction, bidding, trading cards, collectibles, live auction

**Languages:** English

**Pricing:** copy from the App owner page when you submit. As built: Free with 10 auctions a month; Starter $19 per 30 days plus
1% of paid auctions, at most $500; Pro $49 per 30 days plus 0.5%, at most $300. 14 days free on paid plans.

## Needed from you

- App icon 1200 × 1200, and screenshots of the bid panel, an event, the auctions list and an invoice from a development store
- Support email, privacy policy address, and a demo store where the reviewer can bid
- A short screen recording for the reviewer

## For the reviewer

1. Open the app and follow the steps on its home page: turn on the checkout guard, then add the bid panel to the product template.
2. Create an auction that ends in 10 minutes. Mark it as a test, so it does not count toward the plan.
3. Log in to the store as two customers and bid against each other. Both pages update by themselves.
4. After the end, the winner gets an invoice. Pay it with the test gateway; the invoice shows as paid in the app.

Before you submit: every item in `tests/e2e/checklist.md` passes, protected customer data access is approved, and the admin pages load
fast enough for the Built for Shopify criteria.
