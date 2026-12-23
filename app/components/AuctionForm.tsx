import { useState } from "react";
import { Form, useNavigation } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { DETAIL_FIELDS, GRADERS } from "../lib/auctionForm";
import type { ActionResult } from "../lib/admin.server";
import { flag, Result } from "./ui";
import type { Brand } from "./ui";

export type AuctionFormValues = {
  variantId?: string; title?: string; imageUrl?: string | null;
  startsDate: string; startsTime: string; endsDate: string; endsTime: string;
  startPrice: string; reservePrice: string; buyNowPrice: string; buyNowUntilReserve: boolean;
  softCloseWindowSec: number; softCloseExtendSec: number; maxExtensions: number | null;
  incrementTableId: string | null; requiresApproval: boolean; isTest: boolean;
  details: Partial<Record<string, string | null>>;
};

export function AuctionForm({ values, tables, brand, result, inEvent = false, scheduled = false }: {
  values: AuctionFormValues; tables: { id: string; name: string }[]; brand: Brand; result?: ActionResult;
  inEvent?: boolean; scheduled?: boolean;
}) {
  const shopify = useAppBridge();
  const busy = useNavigation().state !== "idle";
  const [product, setProduct] = useState({ id: values.variantId, title: values.title, image: values.imageUrl });
  const errors = result?.fields ?? {};

  async function pick() {
    const picked = await shopify.resourcePicker({
      type: "product", action: "select", multiple: false, filter: { variants: true, draft: false, archived: false },
    });
    const chosen = picked?.[0];
    if (chosen) {
      setProduct({ id: chosen.variants[0]?.id, title: chosen.title, image: chosen.images[0]?.originalSrc });
    }
  }

  return (
    <Form method="post">
      <input type="hidden" name="variantId" value={product.id ?? ""} />
      <s-stack gap="base">
        <Result result={result} />
        <s-section heading="Product">
          <s-stack gap="base">
            {product.id ? (
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-thumbnail src={product.image ?? undefined} alt="" />
                <s-text type="strong">{product.title}</s-text>
              </s-stack>
            ) : (
              <s-paragraph>Choose the product to auction. Nobody can buy it the normal way while the auction is open.</s-paragraph>
            )}
            {errors.variantId ? <s-text tone="critical">{errors.variantId}</s-text> : null}
            {scheduled ? null : (
              <s-stack direction="inline">
                <s-button onClick={pick}>{product.id ? "Choose another product" : "Choose product"}</s-button>
              </s-stack>
            )}
          </s-stack>
        </s-section>
        {inEvent ? null : (
          <s-section heading="Time">
            <s-stack gap="base">
              <s-paragraph>Times are in your store&apos;s time zone ({brand.timezone}).</s-paragraph>
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <s-date-field name="startsDate" label="Start date" value={values.startsDate} />
                <s-text-field name="startsTime" label="Start time" value={values.startsTime} error={errors.startsTime} />
                <s-date-field name="endsDate" label="End date" value={values.endsDate} />
                <s-text-field name="endsTime" label="End time" value={values.endsTime} error={errors.endsTime} />
              </s-grid>
              {scheduled ? null : (
                <s-checkbox name="startNow" value="on" label="Start as soon as I schedule it" />
              )}
            </s-stack>
          </s-section>
        )}
        <s-section heading="Price">
          <s-stack gap="base">
            <s-text-field name="startPrice" label="Starting bid" suffix={brand.currency} value={values.startPrice} error={errors.startPrice} />
            <s-text-field name="reservePrice" label="Reserve price" suffix={brand.currency} value={values.reservePrice}
              error={errors.reservePrice} details="Optional. The lot is not sold below this. Bidders never see the amount." />
            <s-text-field name="buyNowPrice" label="Buy it now price" suffix={brand.currency} value={values.buyNowPrice}
              error={errors.buyNowPrice} details="Optional. Ends the auction at once." />
            <s-checkbox name="buyNowUntilReserve" value="on" checked={flag(values.buyNowUntilReserve)}
              label="Keep Buy it now until the reserve is met" details="Otherwise it goes away with the first bid." />
            <s-select name="incrementTableId" label="Bid increments" value={values.incrementTableId ?? ""}>
              <s-option value="">Standard increments</s-option>
              {tables.map((t) => <s-option key={t.id} value={t.id}>{t.name}</s-option>)}
            </s-select>
          </s-stack>
        </s-section>
        <s-section heading="Late bids">
          <s-stack gap="base">
            <s-number-field name="softCloseWindowSec" label="Extend when a bid comes in the last" suffix="seconds"
              value={String(values.softCloseWindowSec)} error={errors.softCloseWindowSec} />
            <s-number-field name="softCloseExtendSec" label="Extend to at least" suffix="seconds"
              value={String(values.softCloseExtendSec)} error={errors.softCloseExtendSec} />
            <s-number-field name="maxExtensions" label="Most extensions" value={values.maxExtensions?.toString() ?? ""}
              error={errors.maxExtensions} details="Leave empty for no limit." />
          </s-stack>
        </s-section>
        <s-section heading="Card details">
          <s-stack gap="base">
            <s-select name="grader" label="Grader" value={values.details.grader ?? ""}>
              <s-option value="">Not graded</s-option>
              {GRADERS.map((g) => <s-option key={g} value={g}>{g}</s-option>)}
            </s-select>
            <s-grid gridTemplateColumns="1fr 1fr" gap="base">
              {DETAIL_FIELDS.map(([name, label]) => (
                <s-text-field key={name} name={name} label={label} value={values.details[name] ?? ""} />
              ))}
            </s-grid>
          </s-stack>
        </s-section>
        <s-section heading="Rules">
          <s-stack gap="base">
            <s-checkbox name="requiresApproval" value="on" label="Only approved bidders can bid" checked={flag(values.requiresApproval)} />
            {inEvent || scheduled ? null : (
              <s-checkbox name="isTest" value="on" label="Test auction" checked={flag(values.isTest)}
                details="Works like a real one, but does not count toward your plan and is never charged a fee." />
            )}
          </s-stack>
        </s-section>
        <s-stack direction="inline" gap="base">
          <SubmitAs intent={scheduled || inEvent ? "save" : "schedule"} label={scheduled || inEvent ? "Save" : "Schedule auction"} busy={busy} primary />
          {scheduled || inEvent ? null : <SubmitAs intent="draft" label="Save as draft" busy={busy} />}
        </s-stack>
      </s-stack>
    </Form>
  );
}

/** Polaris buttons do not submit a name and value, so a hidden field says which was pressed. */
function SubmitAs({ intent, label, busy, primary }: { intent: string; label: string; busy: boolean; primary?: boolean }) {
  return (
    <s-button
      variant={primary ? "primary" : "secondary"} loading={flag(busy)}
      onClick={(event) => {
        const form = (event.currentTarget as HTMLElement).closest("form");
        if (!form) return;
        let field = form.querySelector<HTMLInputElement>('input[name="intent"]');
        if (!field) {
          field = document.createElement("input");
          field.type = "hidden";
          field.name = "intent";
          form.append(field);
        }
        field.value = intent;
        form.requestSubmit();
      }}
    >
      {label}
    </s-button>
  );
}
