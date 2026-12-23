import "@shopify/ui-extensions";

// The same form that Shopify CLI generates.
declare module "./src/MyBids.jsx" {
  const shopify: import("@shopify/ui-extensions/customer-account.page.render").Api;
  const globalThis: { shopify: typeof shopify };
}
