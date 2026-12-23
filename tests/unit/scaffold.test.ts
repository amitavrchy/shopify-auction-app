import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const rootFile = (name: string) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");

describe("Phase 1 project invariants", () => {
  it("preserves the source specification verbatim", () => {
    expect(rootFile("docs/SPEC.md")).toBe(rootFile("BUILD_SPEC.md"));
  });
  it("uses the expected npm workspaces and supported major versions", () => {
    const pkg = JSON.parse(rootFile("package.json"));
    expect(pkg.workspaces).toEqual(["packages/*", "services/*", "extensions/*"]);
    expect(pkg.dependencies["react-router"]).toMatch(/^7\./);
    expect(pkg.dependencies["@prisma/client"]).toMatch(/^\^6\.19\./);
    expect(pkg.dependencies["@shopify/shopify-api"]).toMatch(/^\^15\./);
    expect(pkg.dependencies["@shopify/shopify-app-react-router"]).toMatch(/^\^4\./);
    expect(pkg.dependencies["@shopify/shopify-app-session-storage-prisma"]).toMatch(/^\^11\./);
  });
  it("uses PostgreSQL and a database URL without hardcoded credentials", () => {
    const schema = rootFile("packages/db/prisma/schema.prisma");
    expect(schema).toMatch(/provider\s*=\s*"postgresql"/);
    expect(schema).toMatch(/url\s*=\s*env\("DATABASE_URL"\)/);
    expect(schema).toMatch(/model Session\s*\{/);
  });
  it("keeps secrets out of the environment example and targets the specified API", () => {
    expect(rootFile(".env.example")).toMatch(/^SHOPIFY_API_SECRET=$/m);
    expect(rootFile("shopify.app.toml")).toMatch(/api_version = "2026-10"/);
  });
});
