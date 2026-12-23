# Card Auctions — Shopify Auction App

The official Shopify React Router TypeScript template, prepared for the
auction architecture in `BUILD_SPEC.md`. This is **Phase 1 only**; no
auction features, payments or production deployment have been implemented.

## Requirements

- Node.js **22.20+ (22 LTS) or 24.5+** (official template requirement)
- npm, Git and Docker Desktop
- Shopify CLI, a Shopify Partner/developer account, and an approved development store

## Start on your Mac

Open the extracted `shopify-auction-app` folder in Codex. If you saved the
ZIP in Downloads, extract it and move the entire project folder into
`~/Desktop/Project`.

From inside the project folder, run `bash scripts/setup-local.sh` to
perform the local setup and tests, or run the following individually:

```bash
npm ci
cp .env.example .env  # only if .env does not already exist
docker compose up -d --wait
npm run setup
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build
```

Install Shopify CLI if it is not already installed (this changes your local
machine):

```bash
npm install -g @shopify/cli
shopify auth login
```

Only when you are ready to authorize app linking, run:

```bash
npm run config:link
npm run dev
```

Select your approved app/development store and follow the Shopify CLI
instructions. The CLI will write your actual client ID and tunnel URL.
Keep actual Shopify credentials in `.env`, never Git. The application's
authentication flow must be tested in the Shopify admin.

## Layout and next checkpoints

- `app/`: Shopify embedded admin and template authentication.
- `packages/db/`: shared Prisma schema and client; only the Session model now.
- `packages/core/`: reserved for pure bid rules (Phase 2).
- `services/engine/`: reserved for Fastify bid engine (Phase 4).
- `extensions/`: generated when phases 6 and 8 reach the Shopify CLI.
- `tests/`: scaffold checks and manual development store checklist.

`shopify.app.toml` deliberately requests only the read-products scope in
this scaffold. Configure additional scopes, proxy, app-owned metafields,
and subscriptions when their implementations are ready.

The GitHub Actions workflow runs with PostgreSQL 16. No deployment
workflow is included. Do not start Phase 2 until Phase 1's Shopify dev-store
and CI checkpoint is verified and approved. See `docs/PHASE_1_STATUS.md`
for the checks completed in the preparation environment.

Upstream: Shopify/shopify-app-template-react-router, commit
`df65c99bdf385f3e091da6a01bc5b2c79997ff4e`. The original template README
and license are retained.
