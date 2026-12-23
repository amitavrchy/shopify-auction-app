import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { requireAdmin } from "../lib/admin.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { isPlatformAdmin } = await requireAdmin(request);
  return { apiKey: process.env.SHOPIFY_API_KEY || "", isPlatformAdmin };
};

export default function App() {
  const { apiKey, isPlatformAdmin } = useLoaderData<typeof loader>();
  return (
    <AppProvider apiKey={apiKey}>
      <s-app-nav>
        {/* `rel` tells Shopify which page is the first one; the link type does not list it. */}
        <s-link href="/app" {...{ rel: "home" }}>Home</s-link>
        <s-link href="/app/auctions">Auctions</s-link>
        <s-link href="/app/events">Events</s-link>
        <s-link href="/app/import">Import</s-link>
        <s-link href="/app/settlements">Payments</s-link>
        <s-link href="/app/bidders">Bidders</s-link>
        <s-link href="/app/settings">Settings</s-link>
        <s-link href="/app/developers">Developers</s-link>
        <s-link href="/app/billing">Plan</s-link>
        {isPlatformAdmin ? <s-link href="/app/platform">App owner</s-link> : null}
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
