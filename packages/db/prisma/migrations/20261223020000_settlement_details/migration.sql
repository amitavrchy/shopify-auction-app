ALTER TABLE "Settlement" ADD COLUMN "draftOrderName" TEXT,
ADD COLUMN "usageFeeMinor" INTEGER,
ADD COLUMN "usageFxRate" DOUBLE PRECISION,
ADD COLUMN "usageNote" TEXT;

-- Test and real wins never share an invoice.
DROP INDEX "settlement_one_collecting";
CREATE UNIQUE INDEX "settlement_one_collecting" ON "Settlement"("shopId", "bidderId", "isTest") WHERE "status" = 'COLLECTING';
