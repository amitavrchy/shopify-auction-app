// Minifies the theme storefront script into one App Block file per block.
// Shopify Theme Check rejects a block JavaScript file of 10,000 B or more.
// node scripts/build-theme-assets.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = join(root, "extensions/auction-theme/src/auction.js");
const assetsDir = join(root, "extensions/auction-theme/assets");
const LIMIT = 10_000;

const bundles = {
  "bid-panel.js": { CA_PANEL: 1, CA_LIVE: 0, CA_CARDS: 0, CA_BADGES: 0, CA_ONCE: 0 },
  "live-auctions.js": { CA_PANEL: 0, CA_LIVE: 1, CA_CARDS: 0, CA_BADGES: 0, CA_ONCE: 0 },
  "auction-embed.js": { CA_PANEL: 0, CA_LIVE: 0, CA_CARDS: 1, CA_BADGES: 1, CA_ONCE: 0 },
  "auction.js": { CA_PANEL: 1, CA_LIVE: 1, CA_CARDS: 1, CA_BADGES: 1, CA_ONCE: 1 },
};

export function minifyAuction(flags = bundles["auction.js"]) {
  const source = readFileSync(sourcePath, "utf8").replace(/^var CA_(PANEL|LIVE|CARDS|BADGES|ONCE) = \d;\n/gm, "");
  return transformSync(source, {
    minify: true,
    target: "es2020",
    legalComments: "none",
    define: Object.fromEntries(Object.entries(flags).map(([name, value]) => [name, String(value)])),
  }).code;
}

export function buildThemeAssets() {
  mkdirSync(assetsDir, { recursive: true });
  const written = {};
  for (const [file, flags] of Object.entries(bundles)) {
    if (file === "auction.js") continue; // WooCommerce builds this combined file itself.
    const code = minifyAuction(flags);
    const size = Buffer.byteLength(code);
    if (size >= LIMIT) throw new Error(`${file} is ${size} B; App Block JavaScript must stay under ${LIMIT} B`);
    writeFileSync(join(assetsDir, file), code);
    written[file] = size;
  }
  return written;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const written = buildThemeAssets();
  for (const [file, size] of Object.entries(written)) console.log(`${file} ${size} B`);
}
