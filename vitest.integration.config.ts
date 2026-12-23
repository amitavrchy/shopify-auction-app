import { defineConfig } from "vitest/config";

// Test files run side by side; small pools keep them from using up the server's connections.
if (process.env.DATABASE_URL) {
  const url = new URL(process.env.DATABASE_URL);
  if (!url.searchParams.has("connection_limit")) url.searchParams.set("connection_limit", "5");
  process.env.DATABASE_URL = url.href;
}

export default defineConfig({
  test: {
    include: ["tests/app/**/*.integration.test.ts?(x)", "packages/db/test/**/*.integration.test.ts", "services/engine/test/**/*.integration.test.ts"],
    environment: "node",
    testTimeout: 15_000,
  },
});
