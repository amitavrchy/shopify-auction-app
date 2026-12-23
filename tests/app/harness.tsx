import { randomUUID } from "node:crypto";
import { renderToString } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { prisma } from "@card-auctions/db";

process.env.ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString("base64");
process.env.SHOPIFY_API_KEY = "test-key";

/** The shop that the mocked `authenticate` signs requests in as, and what its Admin API answers. */
export const world = {
  shop: "", customerId: null as string | null, plan: "FREE" as "FREE" | "STARTER" | "PRO", guard: false,
  calls: [] as { name: string; variables: Record<string, unknown> }[],
};

export function newWorld() {
  world.shop = `app-${randomUUID()}.myshopify.com`;
  Object.assign(world, { customerId: null, plan: "FREE", guard: false, calls: [] });
}

const image = { preview: { image: { url: "https://cdn.shopify.com/card.jpg" } } };
const answers: Record<string, (v: Record<string, unknown>) => unknown> = {
  AppShop: () => ({
    shop: { currencyCode: "USD", ianaTimezone: "America/New_York", plan: { partnerDevelopment: true } },
    currentAppInstallation: { id: "gid://shopify/AppInstallation/1", activeSubscriptions: world.plan === "FREE" ? [] : [{
      id: "gid://shopify/AppSubscription/1", name: world.plan === "PRO" ? "Pro" : "Starter", status: "ACTIVE", test: true,
      currentPeriodEnd: null, lineItems: [{ id: "gid://shopify/AppSubscriptionLineItem/1", plan: { pricingDetails: {
        __typename: "AppUsagePricing", terms: "0.75% of the winning bid", cappedAmount: { amount: "100.0" }, balanceUsed: { amount: "1.5" },
      } } }],
    }] },
  }),
  AppMetafieldsSet: () => ({ metafieldsSet: { userErrors: [] } }),
  Variants: ({ ids }) => ({ nodes: (ids as string[]).map((id) => {
    const n = id.split("/").pop();
    return { id, media: { nodes: [] }, product: {
      id: `gid://shopify/Product/${n}`, title: `Card ${n}`, handle: `card-${n}`, status: n === "404" ? "DRAFT" : "ACTIVE", featuredMedia: image,
    } };
  }) }),
  ProductSet: ({ input }) => {
    const { title } = input as { title: string };
    if (title === "Refused") return { productSet: { product: null, userErrors: [{ message: "Image is not reachable" }] } };
    const n = randomUUID();
    return { productSet: { userErrors: [], product: {
      id: `gid://shopify/Product/${n}`, title, handle: n, featuredMedia: null, variants: { nodes: [{ id: `gid://shopify/ProductVariant/${n}` }] },
    } } };
  },
  Validations: () => ({ validations: { nodes: world.guard
    ? [{ id: "gid://shopify/Validation/1", enabled: true, shopifyFunction: { handle: "checkout-guard" } }] : [] } }),
  ValidationCreate: () => { world.guard = true; return { validationCreate: { userErrors: [] } }; },
  Subscribe: () => ({ appSubscriptionCreate: { confirmationUrl: "https://admin.shopify.com/confirm", userErrors: [] } }),
  RaiseCap: () => ({ appSubscriptionLineItemUpdate: { confirmationUrl: "https://admin.shopify.com/cap", userErrors: [] } }),
  Unsubscribe: () => { world.plan = "FREE"; return { appSubscriptionCancel: { userErrors: [] } }; },
  AppCustomer: () => ({ customer: { firstName: "Karen" } }),
};

export const admin = {
  graphql: async (query: string, options: { variables?: Record<string, unknown> } = {}) => {
    const name = /(?:query|mutation) (\w+)/.exec(query)![1];
    const variables = options.variables ?? {};
    world.calls.push({ name, variables });
    if (!answers[name]) throw new Error(`No answer for ${name}`);
    return Response.json({ data: answers[name](variables) });
  },
};

export const shopRow = () => prisma.shop.findUniqueOrThrow({ where: { domain: world.shop } });

type Args = { request: Request; params: Record<string, string>; context: never };
type RouteModule = {
  loader?: (args: never) => Promise<unknown>; action?: (args: never) => Promise<unknown>; default?: React.ComponentType;
};
const args = (request: Request, params: Record<string, string>) => ({ request, params, context: {} }) as unknown as Args;

export type Answer = {
  ok?: string; error?: string; fields?: Record<string, string>; location?: string | null; rows?: unknown[];
};

/** Calls an action and flattens `data()` results; a redirect gives its Location. */
export async function post(route: RouteModule, fields: Record<string, string | string[]>, params: Record<string, string> = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const v of [value].flat()) form.append(name, v);
  const result = await route.action!(args(new Request("https://app.example/x", { method: "POST", body: form }), params) as never);
  if (result instanceof Response) return { location: result.headers.get("Location") } as Answer;
  const plain = result as { type?: string; data?: unknown };
  return (plain?.type === "DataWithResponseInit" ? plain.data : result) as Answer;
}

/** Loads a page and renders it to HTML, the way the server would. */
export async function show(route: RouteModule, params: Record<string, string> = {}, query = "") {
  const loaded = await route.loader!(args(new Request(`https://app.example/x${query}`), params) as never);
  // Loader data goes through JSON in the browser; React Router keeps dates, so structuredClone is the fair copy.
  const loaderData = structuredClone(loaded);
  const Stub = createRoutesStub([{ id: "page", path: "/", Component: route.default as never, loader: () => loaderData }]);
  const html = renderToString(<Stub initialEntries={["/"]} hydrationData={{ loaderData: { page: loaderData } }} />);
  return { data: loaded as Record<string, unknown>, html };
}
