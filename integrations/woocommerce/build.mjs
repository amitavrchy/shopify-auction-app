// Builds the plugin folder and zip. The script, styles, words and panel come from the Shopify theme extension, so both stay the same.
// node integrations/woocommerce/build.mjs
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { minifyAuction } from "../../scripts/build-theme-assets.mjs";

const here = import.meta.dirname;
const theme = join(here, "../../extensions/auction-theme");
const out = join(here, "dist/card-auctions");
const words = JSON.parse(readFileSync(join(theme, "locales/en.default.json"), "utf8"));

/** Turns a theme block into plain HTML with %name% places. Stops when it meets Liquid it does not know. */
function toHtml(block, places) {
  let html = readFileSync(join(theme, `blocks/${block}.liquid`), "utf8")
    .replace(/{% schema %}[\s\S]*{% endschema %}/, "")
    .replace(/{%-? comment -?%}[\s\S]*?{%-? endcomment -?%}/g, "")
    .replace(/{% if request\.design_mode[\s\S]*?{% endif %}/g, "")
    .replace(/{% unless lot_state or request\.design_mode %}hidden{% endunless %}/, "")
    .replace(/{%-? (assign|render) [\s\S]*?%}/g, "")
    .replace(/{{ '([\w.]+)' \| t }}/g, (_, path) => path.split(".").reduce((at, key) => at?.[key], words) ?? `{{ no text ${path} }}`);
  for (const [liquid, value] of Object.entries(places)) html = html.replaceAll(liquid, value);
  const left = html.match(/{[{%][^\n]*/);
  if (left) throw new Error(`${block}.liquid has Liquid this script does not know: ${left[0]}`);
  return `${html.trim()}\n`;
}

rmSync(join(here, "dist"), { recursive: true, force: true });
mkdirSync(join(out, "assets"), { recursive: true });
cpSync(join(here, "card-auctions"), out, { recursive: true });
cpSync(join(theme, "assets", "auction.css"), join(out, "assets", "auction.css"));
writeFileSync(join(out, "assets/auction.js"), minifyAuction());
writeFileSync(join(out, "assets/words.json"), JSON.stringify({ bid: words.bid, error: words.error }));
writeFileSync(join(out, "assets/bid-panel.html"), toHtml("bid-panel", {
  "{{ product.handle | escape }}": "%handle%", "{{ shop.currency }}": "%currency%", "{{ block.id }}": "1",
  "{{ block.settings.accent }}": "#1f1f1f", "{{ block.settings.accent_text }}": "#ffffff",
  "{{ routes.account_login_url }}?return_url={{ product.url | url_encode }}": "%login%",
}));
writeFileSync(join(out, "assets/live-auctions.html"), toHtml("live-auctions", {
  "{{ block.settings.limit }}": "%limit%", "{{ block.settings.heading | escape }}": "Live auctions",
  "{% if block.settings.heading != blank %}": "", "{% endif %}": "",
}));
execFileSync("zip", ["-qr", "card-auctions.zip", "card-auctions"], { cwd: join(here, "dist") });
console.log(join(here, "dist/card-auctions.zip"));
