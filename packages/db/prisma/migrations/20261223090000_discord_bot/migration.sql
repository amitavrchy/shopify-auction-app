CREATE TABLE "DiscordServer" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscordServer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DiscordServer_shopId_idx" ON "DiscordServer"("shopId");
CREATE TABLE "DiscordLink" (
    "userId" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "bidderId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscordLink_pkey" PRIMARY KEY ("userId","shopId")
);
CREATE UNIQUE INDEX "DiscordLink_bidderId_key" ON "DiscordLink"("bidderId");
