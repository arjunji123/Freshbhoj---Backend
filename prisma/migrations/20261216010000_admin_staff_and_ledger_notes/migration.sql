-- CreateEnum
CREATE TYPE "AdminStaffRole" AS ENUM ('ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER');

-- AlterTable: internal admin notes on ledger rows
ALTER TABLE "coin_transactions" ADD COLUMN "note" TEXT;
ALTER TABLE "customer_wallet_transactions" ADD COLUMN "note" TEXT;

-- AlterTable: requesting IP on OTP logs (admin OTP viewer)
ALTER TABLE "otp_logs" ADD COLUMN "ipAddress" TEXT;
CREATE INDEX "otp_logs_createdAt_idx" ON "otp_logs"("createdAt");

-- AlterTable: audit actor snapshot
ALTER TABLE "admin_audit_logs" ADD COLUMN "actorId" TEXT, ADD COLUMN "actorName" TEXT, ADD COLUMN "actorRole" TEXT;
CREATE INDEX "admin_audit_logs_actorId_createdAt_idx" ON "admin_audit_logs"("actorId", "createdAt");
-- Everything logged before staff accounts existed was the owner.
UPDATE "admin_audit_logs" SET "actorName" = 'Owner', "actorRole" = 'OWNER' WHERE "actorRole" IS NULL;

-- CreateTable
CREATE TABLE "admin_accounts" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "AdminStaffRole" NOT NULL,
    "note" TEXT,
    "codePrefix" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "lastLoginIp" TEXT,
    "codeRotatedAt" TIMESTAMP(3),
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admin_accounts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "admin_accounts_codePrefix_key" ON "admin_accounts"("codePrefix");

-- Backfill: admin wallet adjustments were stored as REFUND (credit) / WITHDRAWAL (debit) with
-- description "Admin adjustment: <reason>" and referenceId 'admin-adjustment'.
UPDATE "customer_wallet_transactions"
SET "reason" = 'ADMIN_ADJUSTMENT',
    "note" = NULLIF(BTRIM(REGEXP_REPLACE("description", '^Admin adjustment:\s*', '')), ''),
    "description" = 'Admin adjustment'
WHERE "referenceId" = 'admin-adjustment' AND "reason" IN ('REFUND', 'WITHDRAWAL');
