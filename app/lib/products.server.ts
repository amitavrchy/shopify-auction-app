import { toDecimal } from "@card-auctions/core";
import { RuleError } from "@card-auctions/db";
import { check } from "./admin.server";
import type { AdminGraphQL } from "./admin.server";
import type { CsvLot } from "./csv";
import { QUERIES } from "./queries";

type Media = { preview: { image: { url: string } | null } | null } | null;
type ProductNode = { id: string; title: string; handle: string; featuredMedia: Media };
type VariantNode = { id: string; media: { nodes: Media[] }; product: ProductNode & { status: string } };
export type ProductSnapshot = {
  productId: string; variantId: string; productHandle: string; title: string; imageUrl: string | null;
};

const imageOf = (...media: Media[]) => media.map((m) => m?.preview?.image?.url).find(Boolean) ?? null;

/** Product facts always come from Shopify, never from the submitted form. */
export async function loadVariants(graphql: AdminGraphQL, ids: string[]): Promise<ProductSnapshot[]> {
  const { nodes } = await graphql<{ nodes: (Partial<VariantNode> | null)[] }>(QUERIES.variants, { ids });
  return nodes.map((node) => {
    if (!node?.id || !node.product || !node.media) throw new RuleError("INVALID", "A product no longer exists.");
    const { id, product, media } = node as VariantNode;
    if (product.status !== "ACTIVE") {
      throw new RuleError("INVALID", `"${product.title}" is not active in your store. Activate it first.`);
    }
    return {
      productId: product.id, variantId: id, productHandle: product.handle, title: product.title,
      imageUrl: imageOf(media.nodes[0] ?? null, product.featuredMedia),
    };
  });
}
export const loadVariant = async (graphql: AdminGraphQL, id: string) => (await loadVariants(graphql, [id]))[0];

/** Creates the product for one CSV row. It stays out of the Online Store until its auction is guarded. */
export async function createProduct(graphql: AdminGraphQL, lot: CsvLot, currency: string): Promise<ProductSnapshot> {
  const only = { optionName: "Title", name: "Default Title" };
  const { productSet } = await graphql<{ productSet: {
    product: (ProductNode & { variants: { nodes: { id: string }[] } }) | null; userErrors: { message: string }[];
  } }>(QUERIES.productSet, { input: {
    title: lot.title, status: "ACTIVE",
    productOptions: [{ name: "Title", values: [{ name: "Default Title" }] }],
    variants: [{
      optionValues: [only], price: toDecimal(lot.buyNowPrice ?? lot.startPrice, currency),
      ...(lot.sku ? { inventoryItem: { sku: lot.sku } } : {}),
    }],
    ...(lot.imageUrl ? { files: [{ originalSource: lot.imageUrl, contentType: "IMAGE", alt: lot.title }] } : {}),
  } });
  check(productSet);
  const product = productSet.product!;
  return {
    productId: product.id, variantId: product.variants.nodes[0].id, productHandle: product.handle, title: product.title,
    // Shopify still processes the picture at this point, so use the address from the file.
    imageUrl: imageOf(product.featuredMedia) ?? lot.imageUrl,
  };
}
