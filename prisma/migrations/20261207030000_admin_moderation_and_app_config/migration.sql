-- AlterTable
ALTER TABLE "reviews" ADD COLUMN "isHidden" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "hiddenReason" TEXT,
ADD COLUMN "hiddenAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "reels" ADD COLUMN "moderationReason" TEXT,
ADD COLUMN "moderatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "bhojai_escalations" ADD COLUMN "assignedTo" TEXT,
ADD COLUMN "assignedAt" TIMESTAMP(3),
ADD COLUMN "resolutionNote" TEXT;

-- CreateTable
CREATE TABLE "app_configs" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_configs_pkey" PRIMARY KEY ("key")
);
