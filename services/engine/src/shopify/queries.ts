/** Every Admin GraphQL document the engine sends. Checked against the 2026-10 schema. */
export const QUERIES = {
  shopInfo: `query ShopInfo { shop { name email contactEmail url } }`,
  customer: `query Customer($id: ID!) { customer(id: $id) { firstName defaultEmailAddress { emailAddress } } }`,
  metafieldsSet: `mutation MetafieldsSet($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) { userErrors { field message code } } }`,
  metafieldsDelete: `mutation MetafieldsDelete($metafields: [MetafieldIdentifierInput!]!) {
    metafieldsDelete(metafields: $metafields) { userErrors { field message } } }`,
  publications: `query Publications { publications(first: 50) { nodes { id name } } }`,
  publish: `mutation Publish($id: ID!, $input: [PublicationInput!]!) {
    publishablePublish(id: $id, input: $input) { userErrors { field message } } }`,
  draftOrderCreate: `mutation DraftOrderCreate($input: DraftOrderInput!) {
    draftOrderCreate(input: $input) { draftOrder { id name invoiceUrl } userErrors { field message } } }`,
  draftOrderFind: `query DraftOrderFind($query: String!) {
    draftOrders(first: 1, query: $query) { nodes { id name invoiceUrl } } }`,
  draftOrder: `query DraftOrder($id: ID!) { draftOrder(id: $id) { id status order { id } } }`,
  draftOrderInvoiceSend: `mutation DraftOrderInvoiceSend($id: ID!, $email: EmailInput) {
    draftOrderInvoiceSend(id: $id, email: $email) { draftOrder { id invoiceUrl } userErrors { field message } } }`,
  draftOrderDelete: `mutation DraftOrderDelete($input: DraftOrderDeleteInput!) {
    draftOrderDelete(input: $input) { deletedId userErrors { field message } } }`,
  usageRecordCreate: `mutation UsageRecordCreate($lineItem: ID!, $price: MoneyInput!, $description: String!, $key: String!) {
    appUsageRecordCreate(subscriptionLineItemId: $lineItem, price: $price, description: $description, idempotencyKey: $key) {
      appUsageRecord { id } userErrors { field message } } }`,
} as const;
