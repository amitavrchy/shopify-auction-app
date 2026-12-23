import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { feeBps, FEATURES, formatMoney, PLANS, toDecimal } from "@card-auctions/core";
import type { Feature } from "@card-auctions/core";
import { dbNow, monthlyAuctionsUsed, prisma, RuleError } from "@card-auctions/db";
import { ActionForm, Result } from "../components/ui";
import { act, check, requireAdmin, setUpShop } from "../lib/admin.server";
import type { ShopInfo } from "../lib/admin.server";
import { PLAN_NAMES, subscriptionInput } from "../lib/billing.server";
import type { PaidPlan } from "../lib/billing.server";
import { QUERIES } from "../lib/queries";

const usd = (minor: number) => formatMoney(minor, "USD");
type Errors = { userErrors: { message: string }[] };

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop: before, graphql } = await requireAdmin(request);
  // Always read the plan from Shopify here: the merchant may just have approved a change.
  let problem: string | undefined;
  await setUpShop(before.domain, graphql, true).catch(() => { problem = "Shopify did not answer. The plan below may be out of date."; });
  const { ctx, shop } = await requireAdmin(request);
  const info = problem ? null : await graphql<ShopInfo>(QUERIES.shop);
  const pricing = info?.currentAppInstallation.activeSubscriptions.find((s) => s.id === shop.subscriptionId)
    ?.lineItems.find((l) => l.id === shop.usageLineItemId)?.plan.pricingDetails;
  const cents = (m?: { amount: string }) => (m ? Math.round(Number(m.amount) * 100) : null);
  return {
    problem, current: shop.plan, used: await monthlyAuctionsUsed(prisma, shop.id, shop.timezone, await dbNow(prisma)),
    feeBps: feeBps(shop.plan, ctx.platform, shop.agreedFeeBps),
    cap: cents(pricing?.cappedAmount), charged: cents(pricing?.balanceUsed),
    plans: PLANS.map((plan) => ({ plan, name: plan === "FREE" ? "Free" : PLAN_NAMES[plan], ...ctx.platform.plans[plan] })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { ctx, shop, graphql, leaveApp } = await requireAdmin(request);
  const form = await request.formData();
  const returnUrl = `https://${shop.domain}/admin/apps/${process.env.SHOPIFY_API_KEY}/app/billing`;
  return act(async () => {
    switch (form.get("intent")) {
      case "subscribe": {
        const plan = String(form.get("plan"));
        if (!(plan in PLAN_NAMES)) throw new RuleError("INVALID", "Choose a plan.");
        const input = subscriptionInput(plan as PaidPlan, ctx.platform.plans[plan as PaidPlan]);
        if (!input.lineItems.length) throw new RuleError("INVALID", "This plan has no price yet.");
        const { shop: info } = await graphql<ShopInfo>(QUERIES.shop);
        const { appSubscriptionCreate } = await graphql<{ appSubscriptionCreate: Errors & { confirmationUrl: string } }>(
          QUERIES.subscribe, { ...input, returnUrl, test: info.plan.partnerDevelopment || process.env.BILLING_TEST === "true" },
        );
        check(appSubscriptionCreate);
        return leaveApp(appSubscriptionCreate.confirmationUrl);
      }
      case "cap": {
        const cap = ctx.platform.plans[shop.plan].usageCapMinor;
        if (!shop.usageLineItemId) throw new RuleError("INVALID", "Your plan has no usage fee.");
        const { appSubscriptionLineItemUpdate } = await graphql<{
          appSubscriptionLineItemUpdate: Errors & { confirmationUrl: string };
        }>(QUERIES.raiseCap, { id: shop.usageLineItemId, cappedAmount: { amount: toDecimal(cap, "USD"), currencyCode: "USD" } });
        check(appSubscriptionLineItemUpdate);
        return leaveApp(appSubscriptionLineItemUpdate.confirmationUrl);
      }
      case "free": {
        if (!shop.subscriptionId) return "You are on the Free plan";
        const { appSubscriptionCancel } = await graphql<{ appSubscriptionCancel: Errors }>(
          QUERIES.unsubscribe, { id: shop.subscriptionId },
        );
        check(appSubscriptionCancel);
        await setUpShop(shop.domain, graphql, true);
        return "You are on the Free plan now";
      }
      default:
        throw new RuleError("INVALID", "Unknown action.");
    }
  });
};

export default function Billing() {
  const { plans, current, used, cap, charged, feeBps, problem } = useLoaderData<typeof loader>();
  const own = plans.find((p) => p.plan === current)!;
  return (
    <s-page heading="Plan" inlineSize="large">
      {problem ? <Result result={{ error: problem }} /> : null}
      <s-section heading={`You are on ${own.name}`}>
        <s-stack gap="small">
          <s-text>
            Auctions this month: {used}{own.monthlyAuctionLimit === null ? "" : ` of ${own.monthlyAuctionLimit}`}
          </s-text>
          {cap !== null ? (
            <s-text>Fees this period: {usd(charged ?? 0)} of at most {usd(cap)} ({feeBps / 100}% of each paid auction)</s-text>
          ) : null}
          {cap !== null && own.usageCapMinor > cap ? (
            <ActionForm intent="cap" button={`Raise the cap to ${usd(own.usageCapMinor)}`} />
          ) : null}
        </s-stack>
      </s-section>
      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(240px, 1fr))" gap="base">
        {plans.map((p) => (
          <s-section key={p.plan} heading={p.name}>
            <s-stack gap="small">
              <s-text type="strong">{p.priceMinor ? `${usd(p.priceMinor)} per 30 days` : "Free"}</s-text>
              {p.usageFeeBps ? (
                <s-text>
                  plus {p.usageFeeBps / 100}% of the winning bid of each paid auction, at most {usd(p.usageCapMinor)} per 30 days
                </s-text>
              ) : null}
              <s-text>{p.monthlyAuctionLimit === null ? "Unlimited auctions" : `${p.monthlyAuctionLimit} auctions per month`}</s-text>
              <s-unordered-list>
                {p.features.map((f) => <s-list-item key={f}>{FEATURES[f as Feature]}</s-list-item>)}
              </s-unordered-list>
              {p.plan === current ? <s-badge tone="success">Current plan</s-badge> : p.plan === "FREE" ? (
                <ActionForm intent="free" button="Change to Free" confirm="Paid features stop at once. Auctions that are open keep running." />
              ) : (
                <ActionForm intent="subscribe" values={{ plan: p.plan }} variant="primary"
                  button={p.trialDays ? `Try ${p.name} free for ${p.trialDays} days` : `Choose ${p.name}`} />
              )}
            </s-stack>
          </s-section>
        ))}
      </s-grid>
      <s-paragraph>Fees are in US dollars. Other currencies are converted at the rate of the day the invoice is paid.</s-paragraph>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
