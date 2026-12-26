import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildThemeAssets, minifyAuction } from "../../scripts/build-theme-assets.mjs";

const rootFile = (name: string) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");

describe("Shopify extension build inputs", () => {
  it("gives the checkout guard the GraphQL codegen config Shopify CLI expects", () => {
    const pkg = JSON.parse(rootFile("extensions/checkout-guard/package.json"));
    expect(pkg.codegen).toMatchObject({
      schema: "schema.graphql",
      documents: "src/*.graphql",
    });
    expect(rootFile("extensions/checkout-guard/schema.graphql")).toMatch(/^# api_version: 2026-10$/m);
  });

  it("keeps every theme App Block JavaScript file under Shopify's 10,000 B limit", () => {
    const written = buildThemeAssets();
    for (const [file, size] of Object.entries(written)) {
      expect(size, file).toBeLessThan(10_000);
      expect(readFileSync(new URL(`../../extensions/auction-theme/assets/${file}`, import.meta.url)).byteLength).toBe(size);
    }
    expect(rootFile("extensions/auction-theme/blocks/bid-panel.liquid")).toContain('"javascript": "bid-panel.js"');
    expect(rootFile("extensions/auction-theme/blocks/live-auctions.liquid")).toContain('"javascript": "live-auctions.js"');
    expect(rootFile("extensions/auction-theme/blocks/auction-embed.liquid")).toContain('"javascript": "auction-embed.js"');
    expect(Buffer.byteLength(minifyAuction())).toBeGreaterThan(0);
    expect(minifyAuction()).toContain("CardAuctions");
    expect(readFileSync(new URL("../../extensions/auction-theme/assets/bid-panel.js", import.meta.url), "utf8")).not.toContain("CardAuctions");
  });
});
