import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return null;
};

export default function Index() {
  return (
    <s-page heading="Card Auctions">
      <s-section heading="Welcome to Card Auctions">
        <s-paragraph>
          Run timed auctions for trading cards, comics and collectibles in your
          Shopify store.
        </s-paragraph>
        <s-banner tone="info" heading="Development preview">
          This installation is a scaffold. Auction creation, bidding and
          checkout are not available yet.
        </s-banner>
      </s-section>
      <s-section heading="Getting started">
        <s-unordered-list>
          <s-list-item>Connect a Shopify development store.</s-list-item>
          <s-list-item>Verify database-backed authentication.</s-list-item>
          <s-list-item>Complete the remaining development checkpoints.</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
