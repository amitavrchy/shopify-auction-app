import { describe, expect, it } from "vitest";
import { cartValidationsGenerateRun } from "../src/cart_validations_generate_run.js";

const WINNER = "gid://shopify/Customer/1";
const line = (state) => ({ merchandise: { __typename: "ProductVariant", product: { id: "p", auctionState: state && { jsonValue: state } } } });
const run = (customerId, ...states) => cartValidationsGenerateRun({
  cart: { buyerIdentity: customerId && { customer: { id: customerId } }, lines: states.map(line) },
}).operations[0].validationAdd.errors;

describe("checkout guard", () => {
  const ended = { status: "ENDED", winnerCustomerId: WINNER };
  it("leaves normal products alone", () => {
    expect(run(null, null)).toEqual([]);
    expect(cartValidationsGenerateRun({ cart: { lines: [{ merchandise: { __typename: "CustomProduct" } }] } }).operations[0].validationAdd.errors).toEqual([]);
  });
  it.each(["SCHEDULED", "LIVE"])("blocks a %s lot, even for its later winner", (status) => {
    expect(run(WINNER, { status, winnerCustomerId: null })).toHaveLength(1);
  });
  it("lets the winner through and nobody else", () => {
    expect(run(WINNER, ended)).toEqual([]);
    expect(run("gid://shopify/Customer/2", ended)).toEqual([{ message: expect.stringContaining("reserved"), target: "$.cart" }]);
    expect(run(null, ended)).toHaveLength(1);
  });
  it("blocks everybody while a second-chance offer is open", () => {
    expect(run(WINNER, { status: "ENDED", winnerCustomerId: null })).toHaveLength(1);
    expect(run(null, { status: "ENDED", winnerCustomerId: null })).toHaveLength(1);
  });
  it("blocks a mixed cart once per reason", () => {
    expect(run(WINNER, null, { status: "LIVE" }, { status: "LIVE" }, ended)).toHaveLength(1);
  });
});
