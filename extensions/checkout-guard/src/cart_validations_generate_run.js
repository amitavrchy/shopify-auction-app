const UP_FOR_AUCTION = "This item is up for auction. Place a bid on the product page.";
const RESERVED = "This auction item is reserved for its winner.";

/**
 * Blocks auction items for everybody but the winner. The app deletes `auction_state` once
 * a lot is paid, unsold or cancelled, so a product without it is a normal product.
 */
export function cartValidationsGenerateRun(input) {
  const customerId = input.cart.buyerIdentity?.customer?.id ?? null;
  const messages = new Set();
  for (const line of input.cart.lines) {
    const state = line.merchandise?.product?.auctionState?.jsonValue;
    if (!state) continue;
    if (state.status === "SCHEDULED" || state.status === "LIVE") messages.add(UP_FOR_AUCTION);
    // An ended lot without a winner here is being offered to the next bidder: nobody may buy it yet.
    else if (state.status === "ENDED" && (!state.winnerCustomerId || state.winnerCustomerId !== customerId)) {
      messages.add(RESERVED);
    }
  }
  const errors = [...messages].map((message) => ({ message, target: "$.cart" }));
  return { operations: [{ validationAdd: { errors } }] };
}
