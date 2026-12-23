import type { Prisma, PrismaClient } from "@prisma/client";

export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;
export type {
  Auction, Bid, Bidder, Event, Incident, LotDetails, OutboxJob, SecondChanceOffer, Session,
  Settlement, SettlementItem, Shop, Strike,
} from "@prisma/client";
