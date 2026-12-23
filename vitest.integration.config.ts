import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/app/**/*.integration.test.ts?(x)", "packages/db/test/**/*.integration.test.ts", "services/engine/test/**/*.integration.test.ts"],
    environment: "node",
    testTimeout: 15_000,
  },
});
