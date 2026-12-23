# Card Auctions — agent instructions

- Read BUILD_SPEC.md before any changes; docs/SPEC.md is its exact copy.
- Follow Section 16 one checkpoint at a time. Run npm test before every
  commit, along with the checkpoint-specific checks. Report test results,
  commit after a completed checkpoint, and wait for the human's OK.
- Do not create or link Shopify apps, accounts or stores, create hosting,
  push to a remote, or deploy without the human's explicit approval.
- Ask before installing any dependency not named in BUILD_SPEC.md or the
  official template. Preserve the specified major versions.
- Verify Shopify behavior against the official docs and CLI template.
  Use the Shopify AI Toolkit for future API work if available and approved.
- Keep money as integer minor units and timestamps in UTC.
- Current scope: Phase 1; later phases must not be implemented early.
