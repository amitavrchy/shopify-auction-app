import { parseVideo, staggerEndTimes } from "@card-auctions/core";
import { dbNow, inTransaction } from "../tx.ts";
import type { Db, Event, Tx } from "../types.ts";
import { cancelAuctionTx, createAuction, scheduleAuction } from "./auctions.ts";
import type { NewAuction } from "./auctions.ts";
import { getShopContext } from "./shops.ts";
import { RuleError } from "../errors.ts";

export const MAX_EVENT_LOTS = 500;
export type EventInput = {
  title: string; description?: string | null; startsAt: Date; firstLotEndsAt: Date;
  staggerSeconds: number; buyersPremiumBps: number; isTest: boolean;
};

function checkEvent(e: EventInput) {
  if (!e.title.trim()) throw new RuleError("INVALID", "Give the event a title.");
  if (e.firstLotEndsAt <= e.startsAt) throw new RuleError("INVALID", "The first lot must end after the event starts.");
  if (!Number.isInteger(e.staggerSeconds) || e.staggerSeconds < 0 || e.staggerSeconds > 3_600) {
    throw new RuleError("INVALID", "The time between lots must be 0 to 3600 seconds.");
  }
  if (!Number.isInteger(e.buyersPremiumBps) || e.buyersPremiumBps < 0 || e.buyersPremiumBps > 5_000) {
    throw new RuleError("INVALID", "The buyer's premium must be 0% to 50%.");
  }
}

async function assertAllowed(tx: Tx, shopId: string, premiumBps: number) {
  const ctx = await getShopContext(tx, shopId);
  if (!ctx.can("EVENTS")) throw new RuleError("PLAN_FEATURE", "Your plan does not include events.");
  if (premiumBps > 0 && !ctx.can("BUYERS_PREMIUM")) {
    throw new RuleError("PLAN_FEATURE", "Your plan does not include a buyer's premium.");
  }
}

async function lockEvent(tx: Tx, shopId: string, eventId: string): Promise<Event> {
  await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
  const event = await tx.event.findFirst({ where: { id: eventId, shopId } });
  if (!event) throw new RuleError("NOT_FOUND", "Event not found.");
  return event;
}
function assertDraft(event: Event) {
  if (event.status !== "DRAFT") throw new RuleError("NOT_DRAFT", "Only a draft event can be changed.");
}

export async function createEvent(tx: Tx, shopId: string, input: EventInput): Promise<Event> {
  checkEvent(input);
  await assertAllowed(tx, shopId, input.buyersPremiumBps);
  return tx.event.create({ data: { ...input, shopId } });
}

export function updateEvent(db: Db, shopId: string, eventId: string, input: EventInput): Promise<Event> {
  checkEvent(input);
  return inTransaction(db, async (tx) => {
    assertDraft(await lockEvent(tx, shopId, eventId));
    await assertAllowed(tx, shopId, input.buyersPremiumBps);
    return tx.event.update({ where: { id: eventId }, data: input });
  });
}

/** The stream's address is often known only on the day, so it can change until the event is over. */
export async function setEventVideo(tx: Tx, shopId: string, eventId: string, address: string): Promise<void> {
  if (!(await getShopContext(tx, shopId)).can("LIVE_VIDEO")) throw new RuleError("PLAN_FEATURE", "Your plan does not include live video.");
  if (address && !parseVideo(address)) throw new RuleError("INVALID", "Paste the address of a YouTube or Twitch stream.");
  const { count } = await tx.event.updateMany({ where: { id: eventId, shopId }, data: { videoUrl: address || null } });
  if (!count) throw new RuleError("NOT_FOUND", "Event not found.");
}

export type NewLot = Omit<NewAuction, "startsAt" | "endsAt" | "eventId" | "lotNumber" | "isTest" | "buyersPremiumBps">;

/** Adds lots to the end of a draft event. Their times follow from the event when it is published. */
export function addEventLots(db: Db, shopId: string, eventId: string, lots: NewLot[]) {
  return inTransaction(db, async (tx) => {
    const event = await lockEvent(tx, shopId, eventId);
    assertDraft(event);
    const last = await tx.auction.aggregate({ where: { eventId }, _max: { lotNumber: true }, _count: true });
    if (last._count + lots.length > MAX_EVENT_LOTS) {
      throw new RuleError("INVALID", `An event can have at most ${MAX_EVENT_LOTS} lots.`);
    }
    const created = [];
    for (const [i, lot] of lots.entries()) {
      created.push(await createAuction(tx, shopId, {
        ...lot, eventId, lotNumber: (last._max.lotNumber ?? 0) + i + 1, isTest: event.isTest,
        startsAt: event.startsAt, endsAt: event.firstLotEndsAt,
      }, { schedule: false }));
    }
    return created;
  });
}

export function removeEventLot(db: Db, shopId: string, eventId: string, auctionId: string) {
  return inTransaction(db, async (tx) => {
    assertDraft(await lockEvent(tx, shopId, eventId));
    await tx.auction.deleteMany({ where: { id: auctionId, eventId, shopId, status: "DRAFT" } });
  });
}

/** Swaps a lot with its neighbour. */
export function moveEventLot(db: Db, shopId: string, eventId: string, auctionId: string, by: -1 | 1) {
  return inTransaction(db, async (tx) => {
    assertDraft(await lockEvent(tx, shopId, eventId));
    const lots = await tx.auction.findMany({ where: { eventId, status: "DRAFT" }, orderBy: { lotNumber: "asc" } });
    const at = lots.findIndex((l) => l.id === auctionId);
    const other = lots[at + by];
    if (at < 0 || !other) return;
    await tx.auction.update({ where: { id: auctionId }, data: { lotNumber: other.lotNumber } });
    await tx.auction.update({ where: { id: other.id }, data: { lotNumber: lots[at].lotNumber } });
  });
}

export function publishEvent(db: Db, shopId: string, eventId: string): Promise<Event> {
  return db.$transaction(async (tx) => {
    const event = await lockEvent(tx, shopId, eventId);
    assertDraft(event);
    await assertAllowed(tx, shopId, event.buyersPremiumBps);
    if (event.firstLotEndsAt <= (await dbNow(tx))) {
      throw new RuleError("INVALID", "The first lot's end time is already in the past.");
    }
    const lots = await tx.auction.findMany({ where: { eventId, status: "DRAFT" }, orderBy: { lotNumber: "asc" } });
    if (!lots.length) throw new RuleError("INVALID", "Add at least one lot first.");
    const ends = staggerEndTimes(event.firstLotEndsAt.getTime(), event.staggerSeconds, lots.length);
    for (const [i, lot] of lots.entries()) {
      const endsAt = new Date(ends[i]);
      await scheduleAuction(tx, await tx.auction.update({
        where: { id: lot.id },
        data: {
          lotNumber: i + 1, startsAt: event.startsAt, endsAt, originalEndsAt: endsAt,
          buyersPremiumBps: event.buyersPremiumBps, isTest: event.isTest,
        },
      }));
    }
    return tx.event.update({ where: { id: eventId }, data: { status: "SCHEDULED" } });
  }, { maxWait: 10_000, timeout: 60_000 });
}

export function cancelEvent(db: Db, shopId: string, eventId: string): Promise<Event> {
  return db.$transaction(async (tx) => {
    const event = await lockEvent(tx, shopId, eventId);
    if (event.status === "ENDED" || event.status === "CANCELLED") {
      throw new RuleError("NOT_OPEN", "This event is already over.");
    }
    const lots = await tx.auction.findMany({
      where: { eventId, status: { in: ["DRAFT", "SCHEDULED", "LIVE"] } }, select: { id: true }, orderBy: { id: "asc" },
    });
    for (const { id } of lots) {
      // A lot that closed while we worked keeps its result.
      await cancelAuctionTx(tx, shopId, id).catch((error) => {
        if (!(error instanceof RuleError && error.code === "NOT_OPEN")) throw error;
      });
    }
    return tx.event.update({ where: { id: eventId }, data: { status: "CANCELLED" } });
  }, { maxWait: 10_000, timeout: 60_000 });
}

