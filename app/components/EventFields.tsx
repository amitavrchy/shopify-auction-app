import type { Brand } from "./ui";
import { flag } from "./ui";

export type EventValues = {
  title: string; description: string; startsDate: string; startsTime: string; endsDate: string; endsTime: string;
  staggerSeconds: number; premium: string; isTest: boolean;
};

export function EventFields({ values, brand, errors = {}, canPremium }: {
  values: EventValues; brand: Brand; errors?: Record<string, string>; canPremium: boolean;
}) {
  return (
    <s-stack gap="base">
      <s-text-field name="title" label="Title" value={values.title} error={errors.title} />
      <s-text-area name="description" label="Description" value={values.description} rows={3} />
      <s-paragraph>Times are in your store&apos;s time zone ({brand.timezone}).</s-paragraph>
      <s-grid gridTemplateColumns="1fr 1fr" gap="base">
        <s-date-field name="startsDate" label="Bidding opens" value={values.startsDate} />
        <s-text-field name="startsTime" label="Time" value={values.startsTime} error={errors.startsTime} />
        <s-date-field name="endsDate" label="First lot ends" value={values.endsDate} />
        <s-text-field name="endsTime" label="Time" value={values.endsTime} error={errors.endsTime} />
      </s-grid>
      <s-number-field name="staggerSeconds" label="Time between lots" suffix="seconds" min={0} max={3600}
        value={String(values.staggerSeconds)} error={errors.staggerSeconds} />
      {canPremium ? (
        <s-text-field name="premium" label="Buyer's premium" suffix="%" value={values.premium} error={errors.premium}
          details="Added to the invoice on top of the winning bid. 0 for none." />
      ) : null}
      <s-checkbox name="isTest" value="on" label="Test event" checked={flag(values.isTest)}
        details="Does not count toward your plan and is never charged a fee." />
    </s-stack>
  );
}
