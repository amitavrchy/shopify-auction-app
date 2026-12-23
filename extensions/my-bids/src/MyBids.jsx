import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { APP_URL } from "./config.js";

export default async () => {
  render(<MyBids />, document.body);
};

/** The app decides what to show and in which words; this page only draws it. */
function MyBids() {
  const [state, setState] = useState(/** @type {{ page?: import("../../../app/lib/myBids.types").MyBidsPage, failed?: boolean }} */ ({}));
  const t = shopify.i18n.translate;

  async function load() {
    setState({});
    try {
      const token = await shopify.sessionToken.get();
      const response = await fetch(`${APP_URL}/api/my-bids`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setState({ page: await response.json() });
    } catch {
      setState({ failed: true });
    }
  }
  useEffect(() => { load(); }, []);

  const { page, failed } = state;
  return (
    <s-page heading={t("title")}>
      {failed ? (
        <s-banner tone="critical" heading={t("failed")}><s-button onClick={load}>{t("retry")}</s-button></s-banner>
      ) : !page ? (
        <s-spinner accessibilityLabel={t("loading")} />
      ) : (
        <s-stack gap="base">
          {page.notice ? <s-banner tone="warning">{page.notice}</s-banner> : null}
          {page.sections.map((section) => (
            <s-section key={section.heading} heading={section.heading}>
              <s-stack gap="base">
                {section.rows.map((row) => (
                  <s-grid key={row.id} gridTemplateColumns="1fr auto" gap="base" alignItems="center">
                    <s-stack gap="small-300">
                      <s-text type="strong">{row.title}</s-text>
                      <s-text color="subdued">{row.text}</s-text>
                    </s-stack>
                    {row.link ? <s-button href={row.link.href} variant={row.link.main ? "primary" : "secondary"}>{row.link.label}</s-button> : null}
                  </s-grid>
                ))}
              </s-stack>
            </s-section>
          ))}
          {page.sections.length
            ? <s-link href={page.shopUrl}>{t("all")}</s-link>
            : <s-section><s-stack gap="base"><s-text>{t("empty")}</s-text><s-link href={page.catalogUrl}>{t("browse")}</s-link></s-stack></s-section>}
        </s-stack>
      )}
    </s-page>
  );
}
