import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { prisma, savePlatformConfig } from "@card-auctions/db";
import { FieldGroups, flag, Result } from "../components/ui";
import { act, failed, requireAdmin } from "../lib/admin.server";
import type { ActionResult } from "../lib/admin.server";
import { PLATFORM_FORM, platformFormValues, readPlatformForm } from "../lib/fields";

async function requireOwner(request: Request) {
  const admin = await requireAdmin(request);
  if (!admin.isPlatformAdmin) throw data("Not found", { status: 404 });
  return admin;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { ctx } = await requireOwner(request);
  const byPlan = await prisma.shop.groupBy({ by: ["plan"], where: { uninstalledAt: null }, _count: true });
  return { values: platformFormValues(ctx.platform), shops: byPlan.map((r) => ({ plan: r.plan, count: r._count })) };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop } = await requireOwner(request);
  const form = await request.formData();
  return act(async () => {
    const { errors } = await savePlatformConfig(prisma, readPlatformForm(form), shop.domain);
    return Object.keys(errors).length ? failed(errors) : "Plans saved";
  });
};

export default function Platform() {
  const { values, shops } = useLoaderData<typeof loader>();
  const result = useActionData<ActionResult>();
  const busy = useNavigation().state !== "idle";
  return (
    <s-page heading="Plans, fees and limits">
      <Form method="post">
        <s-stack gap="base">
          <Result result={result} />
          <s-banner tone="info">
            Limits and features apply to every shop at once. Prices, trials, fees and caps apply to shops that subscribe from
            now on: each shop keeps what it agreed to with Shopify, and can accept a higher cap on its Plan page.
          </s-banner>
          <s-text>Installed shops: {shops.map((s) => `${s.plan.toLowerCase()} ${s.count}`).join(", ") || "none"}</s-text>
          <FieldGroups groups={PLATFORM_FORM} source={values} brand={{ currency: "USD", timezone: "UTC" }} errors={result?.fields} />
          <s-stack direction="inline"><s-button type="submit" variant="primary" loading={flag(busy)}>Save plans</s-button></s-stack>
        </s-stack>
      </Form>
    </s-page>
  );
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
