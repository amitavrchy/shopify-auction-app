import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/client";

afterAll(() => prisma.$disconnect());

describe("PostgreSQL Shopify session storage schema", () => {
  it("round-trips an offline session and deletes the test row", async () => {
    const id = "phase1-test-" + crypto.randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.session.create({
        data: { id, shop: "test-shop.myshopify.com", state: "", accessToken: "fake-ci-token" },
      });
      const session = await tx.session.findUniqueOrThrow({ where: { id } });
      expect(session.shop).toBe("test-shop.myshopify.com");
      expect(session.isOnline).toBe(false);
      await tx.session.delete({ where: { id } });
    });
  });
});
