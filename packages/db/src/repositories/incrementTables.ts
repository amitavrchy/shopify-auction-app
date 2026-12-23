import { validateIncrementTable } from "@card-auctions/core";
import type { IncrementTable } from "@card-auctions/core";
import type { Tx } from "../types.ts";
import { RuleError } from "./auctions.ts";

export async function saveIncrementTable(
  tx: Tx, shopId: string, input: { id?: string; name: string; steps: IncrementTable },
) {
  const name = input.name.trim();
  if (!name || name.length > 60) throw new RuleError("INVALID", "Give the table a name of at most 60 characters.");
  const problem = validateIncrementTable(input.steps);
  if (problem) throw new RuleError("INVALID", problem);
  const data = { name, steps: input.steps.map((s) => ({ ...s })) };
  if (!input.id) return tx.incrementTable.create({ data: { shopId, ...data } });
  const { count } = await tx.incrementTable.updateMany({ where: { id: input.id, shopId }, data });
  if (!count) throw new RuleError("NOT_FOUND", "Increment table not found.");
}

export async function deleteIncrementTable(tx: Tx, shopId: string, id: string) {
  const used = await tx.auction.count({
    where: { shopId, incrementTableId: id, status: { in: ["DRAFT", "SCHEDULED", "LIVE"] } },
  });
  if (used) throw new RuleError("IN_USE", `${used} auction(s) still use this table.`);
  await tx.incrementTable.deleteMany({ where: { id, shopId } });
}
