-- CreateEnum
CREATE TYPE "Plan" AS ENUM ('FREE', 'STARTER', 'PRO');

-- CreateEnum
CREATE TYPE "AuctionStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'LIVE', 'ENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AuctionOutcome" AS ENUM ('SOLD', 'BOUGHT_NOW', 'RESERVE_NOT_MET', 'NO_BIDS', 'UNSOLD');

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'LIVE', 'ENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BidderStatus" AS ENUM ('ACTIVE', 'PENDING_APPROVAL', 'BLOCKED');

-- CreateEnum
CREATE TYPE "BidKind" AS ENUM ('MANUAL', 'AUTO', 'BUY_NOW');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('COLLECTING', 'INVOICING', 'INVOICED', 'PAID', 'LAPSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SettlementItemSource" AS ENUM ('WIN', 'BUY_NOW', 'SECOND_CHANCE');

-- CreateEnum
CREATE TYPE "OfferStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'DEAD');

-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "plan" "Plan" NOT NULL DEFAULT 'FREE',
    "subscriptionId" TEXT,
    "usageLineItemId" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "settings" JSONB NOT NULL,
    "installedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uninstalledAt" TIMESTAMPTZ(3),

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Event" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "firstLotEndsAt" TIMESTAMPTZ(3) NOT NULL,
    "staggerSeconds" INTEGER NOT NULL DEFAULT 60,
    "buyersPremiumBps" INTEGER NOT NULL DEFAULT 0,
    "status" "EventStatus" NOT NULL DEFAULT 'DRAFT',
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Auction" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "eventId" TEXT,
    "lotNumber" INTEGER,
    "productId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "productHandle" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "imageUrl" TEXT,
    "status" "AuctionStatus" NOT NULL DEFAULT 'DRAFT',
    "outcome" "AuctionOutcome",
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "originalEndsAt" TIMESTAMPTZ(3) NOT NULL,
    "extensionCount" INTEGER NOT NULL DEFAULT 0,
    "maxExtensions" INTEGER,
    "softCloseWindowSec" INTEGER NOT NULL DEFAULT 120,
    "softCloseExtendSec" INTEGER NOT NULL DEFAULT 120,
    "startPrice" INTEGER NOT NULL,
    "reservePrice" INTEGER,
    "buyNowPrice" INTEGER,
    "buyNowUntilReserve" BOOLEAN NOT NULL DEFAULT false,
    "currentPrice" INTEGER NOT NULL,
    "bidCount" INTEGER NOT NULL DEFAULT 0,
    "leaderBidderId" TEXT,
    "leaderMaxBid" INTEGER,
    "buyersPremiumBps" INTEGER NOT NULL DEFAULT 0,
    "incrementTableId" TEXT,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "winnerBidderId" TEXT,
    "hammerPrice" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 0,
    "endingSoonQueued" BOOLEAN NOT NULL DEFAULT false,
    "closedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Auction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LotDetails" (
    "auctionId" TEXT NOT NULL,
    "grader" TEXT,
    "grade" TEXT,
    "certNumber" TEXT,
    "condition" TEXT,
    "year" TEXT,
    "setName" TEXT,
    "cardNumber" TEXT,

    CONSTRAINT "LotDetails_pkey" PRIMARY KEY ("auctionId")
);

-- CreateTable
CREATE TABLE "Bidder" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "status" "BidderStatus" NOT NULL DEFAULT 'ACTIVE',
    "approvedHighValue" BOOLEAN NOT NULL DEFAULT false,
    "strikeCount" INTEGER NOT NULL DEFAULT 0,
    "outbidEmails" BOOLEAN NOT NULL DEFAULT true,
    "termsAcceptedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Bidder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Bid" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "bidderId" TEXT NOT NULL,
    "maxAmount" INTEGER NOT NULL,
    "visiblePrice" INTEGER NOT NULL,
    "kind" "BidKind" NOT NULL,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retractedAt" TIMESTAMPTZ(3),
    "retractReason" TEXT,

    CONSTRAINT "Bid_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Settlement" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "bidderId" TEXT NOT NULL,
    "status" "SettlementStatus" NOT NULL DEFAULT 'COLLECTING',
    "collectUntil" TIMESTAMPTZ(3) NOT NULL,
    "draftOrderId" TEXT,
    "invoiceUrl" TEXT,
    "orderId" TEXT,
    "subtotal" INTEGER NOT NULL DEFAULT 0,
    "buyersPremium" INTEGER NOT NULL DEFAULT 0,
    "shipping" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "invoicedAt" TIMESTAMPTZ(3),
    "dueAt" TIMESTAMPTZ(3),
    "paidAt" TIMESTAMPTZ(3),
    "remindersSent" INTEGER NOT NULL DEFAULT 0,
    "usageRecordId" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Settlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SettlementItem" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "premiumBps" INTEGER NOT NULL DEFAULT 0,
    "source" "SettlementItemSource" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "SettlementItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecondChanceOffer" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "bidderId" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "status" "OfferStatus" NOT NULL DEFAULT 'OFFERED',
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecondChanceOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Strike" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "bidderId" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clearedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Strike_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxJob" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "runAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutboxJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncrementTable" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "steps" JSONB NOT NULL,

    CONSTRAINT "IncrementTable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageCounter" (
    "shopId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "liveAuctions" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "UsageCounter_pkey" PRIMARY KEY ("shopId","month")
);

-- CreateTable
CREATE TABLE "WorkerHeartbeat" (
    "workerId" TEXT NOT NULL,
    "lastBeatAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "WorkerHeartbeat_pkey" PRIMARY KEY ("workerId")
);

-- CreateTable
CREATE TABLE "CloseMetric" (
    "auctionId" TEXT NOT NULL,
    "scheduledAt" TIMESTAMPTZ(3) NOT NULL,
    "closedAt" TIMESTAMPTZ(3) NOT NULL,
    "lagMs" INTEGER NOT NULL,

    CONSTRAINT "CloseMetric_pkey" PRIMARY KEY ("auctionId")
);

-- CreateTable
CREATE TABLE "Incident" (
    "id" TEXT NOT NULL,
    "shopId" TEXT,
    "kind" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformSetting" (
    "id" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Shop_domain_key" ON "Shop"("domain");

-- CreateIndex
CREATE INDEX "Event_shopId_status_idx" ON "Event"("shopId", "status");

-- CreateIndex
CREATE INDEX "Auction_status_endsAt_idx" ON "Auction"("status", "endsAt");

-- CreateIndex
CREATE INDEX "Auction_status_startsAt_idx" ON "Auction"("status", "startsAt");

-- CreateIndex
CREATE INDEX "Auction_shopId_status_idx" ON "Auction"("shopId", "status");

-- CreateIndex
CREATE INDEX "Auction_shopId_productHandle_idx" ON "Auction"("shopId", "productHandle");

-- CreateIndex
CREATE UNIQUE INDEX "Bidder_shopId_customerId_key" ON "Bidder"("shopId", "customerId");

-- CreateIndex
CREATE INDEX "Bid_auctionId_createdAt_idx" ON "Bid"("auctionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Bid_auctionId_idempotencyKey_key" ON "Bid"("auctionId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "Settlement_status_collectUntil_idx" ON "Settlement"("status", "collectUntil");

-- CreateIndex
CREATE INDEX "Settlement_status_dueAt_idx" ON "Settlement"("status", "dueAt");

-- CreateIndex
CREATE INDEX "Settlement_shopId_bidderId_status_idx" ON "Settlement"("shopId", "bidderId", "status");

-- CreateIndex
CREATE INDEX "SettlementItem_auctionId_idx" ON "SettlementItem"("auctionId");

-- CreateIndex
CREATE UNIQUE INDEX "SecondChanceOffer_tokenHash_key" ON "SecondChanceOffer"("tokenHash");

-- CreateIndex
CREATE INDEX "SecondChanceOffer_status_expiresAt_idx" ON "SecondChanceOffer"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Strike_settlementId_key" ON "Strike"("settlementId");

-- CreateIndex
CREATE INDEX "Strike_bidderId_idx" ON "Strike"("bidderId");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxJob_dedupeKey_key" ON "OutboxJob"("dedupeKey");

-- CreateIndex
CREATE INDEX "OutboxJob_status_runAt_idx" ON "OutboxJob"("status", "runAt");

-- CreateIndex
CREATE INDEX "CloseMetric_closedAt_idx" ON "CloseMetric"("closedAt");

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Auction" ADD CONSTRAINT "Auction_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Auction" ADD CONSTRAINT "Auction_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LotDetails" ADD CONSTRAINT "LotDetails_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bidder" ADD CONSTRAINT "Bidder_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_bidderId_fkey" FOREIGN KEY ("bidderId") REFERENCES "Bidder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Settlement" ADD CONSTRAINT "Settlement_bidderId_fkey" FOREIGN KEY ("bidderId") REFERENCES "Bidder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementItem" ADD CONSTRAINT "SettlementItem_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "Settlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementItem" ADD CONSTRAINT "SettlementItem_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondChanceOffer" ADD CONSTRAINT "SecondChanceOffer_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecondChanceOffer" ADD CONSTRAINT "SecondChanceOffer_bidderId_fkey" FOREIGN KEY ("bidderId") REFERENCES "Bidder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Strike" ADD CONSTRAINT "Strike_bidderId_fkey" FOREIGN KEY ("bidderId") REFERENCES "Bidder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One ACTIVE settlement item per auction (BUILD_SPEC section 8); Prisma cannot express partial indexes.
CREATE UNIQUE INDEX "settlement_item_one_active" ON "SettlementItem"("auctionId") WHERE "active";
-- One open settlement per bidder, so two wins closing together cannot open two invoices.
CREATE UNIQUE INDEX "settlement_one_collecting" ON "Settlement"("shopId", "bidderId") WHERE "status" = 'COLLECTING';
