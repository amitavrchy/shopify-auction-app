export function Upgrade({ feature }: { feature: string }) {
  return (
    <s-banner tone="info" heading="Not in your plan">
      <s-paragraph>{feature} needs a higher plan.</s-paragraph>
      <s-button href="/app/billing">See plans</s-button>
    </s-banner>
  );
}
