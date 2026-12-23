/** Every Admin GraphQL document the app sends. Checked against the 2026-10 schema. */
export const QUERIES = {
  shop: `#graphql
    query AppShop { shop { currencyCode ianaTimezone plan { partnerDevelopment } }
      currentAppInstallation { id activeSubscriptions { id name status test currentPeriodEnd
        lineItems { id plan { pricingDetails { __typename
          ... on AppUsagePricing { terms cappedAmount { amount } balanceUsed { amount } } } } } } } }`,
  metafieldsSet: `#graphql
    mutation AppMetafieldsSet($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { message } } }`,
  subscribe: `#graphql
    mutation Subscribe($name: String!, $lineItems: [AppSubscriptionLineItemInput!]!, $returnUrl: URL!, $trialDays: Int, $test: Boolean) {
      appSubscriptionCreate(name: $name, lineItems: $lineItems, returnUrl: $returnUrl, trialDays: $trialDays, test: $test) {
        confirmationUrl userErrors { message } } }`,
  unsubscribe: `#graphql
    mutation Unsubscribe($id: ID!) { appSubscriptionCancel(id: $id) { userErrors { message } } }`,
  raiseCap: `#graphql
    mutation RaiseCap($id: ID!, $cappedAmount: MoneyInput!) {
      appSubscriptionLineItemUpdate(id: $id, cappedAmount: $cappedAmount) { confirmationUrl userErrors { message } } }`,
  validations: `#graphql
    query Validations { validations(first: 50) { nodes { id enabled shopifyFunction { handle } } } }`,
  validationCreate: `#graphql
    mutation ValidationCreate($validation: ValidationCreateInput!) {
      validationCreate(validation: $validation) { validation { id } userErrors { message } } }`,
  validationEnable: `#graphql
    mutation ValidationEnable($id: ID!, $validation: ValidationUpdateInput!) {
      validationUpdate(id: $id, validation: $validation) { validation { id } userErrors { message } } }`,
  productSet: `#graphql
    mutation ProductSet($input: ProductSetInput!) { productSet(input: $input, synchronous: true) {
      product { id title handle featuredMedia { preview { image { url } } } variants(first: 1) { nodes { id } } } userErrors { message } } }`,
  customer: `#graphql
    query AppCustomer($id: ID!) { customer(id: $id) { firstName } }`,
  variants: `#graphql
    query Variants($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id
      product { id title handle status featuredMedia { preview { image { url } } } } media(first: 1) { nodes { preview { image { url } } } } } } }`,
} as const;
