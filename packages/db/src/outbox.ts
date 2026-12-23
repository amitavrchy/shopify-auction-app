import type { Prisma } from "@prisma/client";
import type { Tx } from "./types.ts";

export type JobType =
  | "SET_LOT_METAFIELD" | "SETTLE_WIN" | "CREATE_INVOICE" | "SEND_INVOICE" | "DELETE_DRAFT_ORDER"
  | "USAGE_RECORD" | "ORDER_PAID"
  | "EMAIL_OUTBID" | "EMAIL_YOU_WON" | "EMAIL_REMINDER" | "EMAIL_RECEIPT" | "EMAIL_STRIKE"
  | "EMAIL_OFFER" | "EMAIL_CANCELLED" | "EMAIL_MERCHANT_UNPAID" | "EMAIL_MERCHANT_UNSOLD"
  | "EMAIL_MERCHANT_SUMMARY" | "EMAIL_MERCHANT_INCIDENT" | "EMAIL_MERCHANT_DATA_REQUEST" | "EMAIL_ENDING_SOON"
  | "EMAIL_MERCHANT_OFFER" | "EMAIL_OFFER_DECLINED"
  | "WEBHOOK"
  | "DISCORD_LIVE" | "DISCORD_ENDING_SOON" | "DISCORD_SOLD";

export type NewJob = {
  shopId: string;
  type: JobType;
  payload: Prisma.InputJsonObject;
  /** The type is added in front; the same key never runs twice. */
  key: string;
  runAt?: Date;
};

export async function enqueue(tx: Tx, jobs: NewJob[]): Promise<void> {
  if (!jobs.length) return;
  await tx.outboxJob.createMany({
    data: jobs.map(({ key, ...job }) => ({ ...job, dedupeKey: `${job.type}:${key}` })),
    skipDuplicates: true,
  });
}

/** At most one outbid email per lot and bidder within the shop's cooldown. */
export async function enqueueOutbidEmail(
  tx: Tx,
  input: { shopId: string; auctionId: string; bidderId: string; version: number; now: Date; cooldownSec: number },
): Promise<void> {
  const { shopId, auctionId, bidderId, now } = input;
  const base = `${auctionId}:${bidderId}`;
  const payload = { auctionId, bidderId };
  if (input.cooldownSec === 0) {
    return enqueue(tx, [{ shopId, type: "EMAIL_OUTBID", payload, key: `${base}:v${input.version}` }]);
  }
  const span = input.cooldownSec * 1000;
  const bucket = Math.floor(now.getTime() / span);
  const previous = await tx.outboxJob.findUnique({
    where: { dedupeKey: `EMAIL_OUTBID:${base}:${bucket - 1}` },
    select: { createdAt: true },
  });
  if (previous && now.getTime() - previous.createdAt.getTime() < span) return;
  await enqueue(tx, [{ shopId, type: "EMAIL_OUTBID", payload, key: `${base}:${bucket}` }]);
}

/**
 * Finished jobs are kept for 30 days and failed ones for 90, for looking into problems. By then nothing
 * can ask for the same job again, so their keys are not needed either.
 */
export async function clearOldJobs(tx: Tx, limit = 5_000): Promise<number> {
  return tx.$executeRaw`
    DELETE FROM "OutboxJob" WHERE id IN (
      SELECT id FROM "OutboxJob"
      WHERE (status = 'DONE' AND "runAt" < clock_timestamp() - interval '30 days')
         OR (status = 'DEAD' AND "runAt" < clock_timestamp() - interval '90 days')
      LIMIT ${limit})`;
}
