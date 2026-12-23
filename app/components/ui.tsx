import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useFetcher } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { formatMoney } from "@card-auctions/core";
import type { ActionResult } from "../lib/admin.server";
import { fieldValue } from "../lib/fields";
import type { Field, FieldGroup } from "../lib/fields";

export type Brand = { currency: string; timezone: string };

export const money = (amount: number | null | undefined, brand: Brand) =>
  amount === null || amount === undefined ? "–" : formatMoney(amount, brand.currency);
export const when = (at: string | Date | null | undefined, brand: Brand) =>
  at ? new Intl.DateTimeFormat("en-US", {
    timeZone: brand.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(at)) : "–";

type Tone = "neutral" | "info" | "success" | "warning" | "critical";
const TONES: Record<string, Tone> = {
  LIVE: "success", SCHEDULED: "info", SOLD: "success", BOUGHT_NOW: "success", PAID: "success", ACTIVE: "success",
  INVOICED: "warning", INVOICING: "info", COLLECTING: "info", LAPSED: "critical", BLOCKED: "critical", UNSOLD: "warning",
  RESERVE_NOT_MET: "warning", PENDING_APPROVAL: "warning",
};
const LABELS: Record<string, string> = {
  BOUGHT_NOW: "Bought now", RESERVE_NOT_MET: "Reserve not met", NO_BIDS: "No bids", INVOICED: "Awaiting payment",
  INVOICING: "Creating invoice", COLLECTING: "Collecting wins", LAPSED: "Payment missed", PENDING_APPROVAL: "Waiting for approval",
};
export function Status({ value }: { value: string }) {
  const label = LABELS[value] ?? value.charAt(0) + value.slice(1).toLowerCase();
  return <s-badge tone={TONES[value] ?? "neutral"}>{label}</s-badge>;
}

export function Result({ result }: { result: ActionResult | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const shopify = useAppBridge();
  useEffect(() => {
    if (result?.ok) shopify.toast.show(result.ok);
    if (result?.error) box.current?.scrollIntoView({ block: "center" });
  }, [result, shopify]);
  return <div ref={box}>{result?.error ? <s-banner tone="critical">{result.error}</s-banner> : null}</div>;
}

/** A small form for one action, with its own error message. */
export function ActionForm({ intent, values = {}, button, tone, confirm, variant = "secondary", children }: {
  intent: string; values?: Record<string, string>; button: string; tone?: "critical"; confirm?: string;
  variant?: "primary" | "secondary" | "tertiary"; children?: ReactNode;
}) {
  const fetcher = useFetcher<ActionResult>();
  // Browsers block confirm() inside the Shopify admin's frame, so the question is asked on the page.
  const [asking, setAsking] = useState(false);
  if (confirm && !asking) {
    return (
      <s-stack direction="inline">
        <s-button variant={variant} tone={tone} onClick={() => setAsking(true)}>{button}</s-button>
      </s-stack>
    );
  }
  return (
    <fetcher.Form method="post">
      <input type="hidden" name="intent" value={intent} />
      {Object.entries(values).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <s-stack gap="small">
        <Result result={fetcher.data} />
        {children}
        {confirm ? <s-text>{confirm}</s-text> : null}
        <s-stack direction="inline" gap="small">
          <s-button type="submit" variant={variant} tone={tone} loading={fetcher.state !== "idle" || undefined}>
            {button}
          </s-button>
          {confirm ? <s-button variant="tertiary" onClick={() => setAsking(false)}>Go back</s-button> : null}
        </s-stack>
      </s-stack>
    </fetcher.Form>
  );
}

/** React 18 writes `false` as text on custom elements, so an unset flag must be undefined. */
export const flag = (on: boolean | undefined) => (on ? true : undefined);

function FieldInput({ field, source, brand, error }: { field: Field; source: unknown; brand: Brand; error?: string }) {
  const value = fieldValue(source, field, brand.currency);
  const common = { name: field.path, label: field.label, details: field.details, error };
  if (field.kind === "bool") return <s-checkbox {...common} value="on" checked={flag(value as boolean)} />;
  const text = value as string;
  if (field.kind === "longText") return <s-text-area {...common} rows={5} value={text} />;
  if (field.kind === "int") return <s-number-field {...common} inputMode="numeric" suffix={field.suffix} value={text} />;
  return (
    <s-text-field
      {...common} value={text}
      suffix={field.kind === "money" ? brand.currency : field.kind === "percent" ? "%" : field.suffix}
    />
  );
}

export function FieldGroups({ groups, source, brand, errors = {} }: {
  groups: FieldGroup[]; source: unknown; brand: Brand; errors?: Record<string, string>;
}) {
  return groups.map((group) => (
    <s-section key={group.heading} heading={group.heading}>
      <s-stack gap="base">
        {group.intro ? <s-paragraph>{group.intro}</s-paragraph> : null}
        {group.fields.map((f) => (
          <FieldInput key={f.path} field={f} source={source} brand={brand} error={errors[f.path]} />
        ))}
      </s-stack>
    </s-section>
  ));
}
