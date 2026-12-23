#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

for cmd in node npm git docker; do
  command -v "$cmd" >/dev/null || { echo "Missing required tool: $cmd"; exit 1; }
done
node -e 'const [major,minor]=process.versions.node.split(".").map(Number);if(!((major===22&&minor>=20)||(major===24&&minor>=5)||major>24)){console.error("Use Node 22.20+ LTS or 24.5+.");process.exit(1)}'
docker compose version >/dev/null
docker info >/dev/null 2>&1 || { echo "Start Docker Desktop first."; exit 1; }

npm ci
if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "Created .env from the example; no real credentials were added."
fi
docker compose up -d --wait
npm run setup
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build

echo "Local checks passed. The Shopify dev-store and GitHub CI checkpoints remain."
echo "No Shopify app was linked or deployed."
