-- Additive: payout batches, kitchen GSTIN, invoice numbers, verified direct-upload claims.
ALTER TABLE "payouts"
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "windowStart" TIMESTAMP(3),
  ADD COLUMN "windowEnd" TIMESTAMP(3),
  ADD COLUMN "batchOrderCount" INTEGER,
  ADD COLUMN "batchGrossAmount" INTEGER,
  ADD COLUMN "batchCommission" INTEGER,
  ADD COLUMN "batchRefunds" INTEGER;
CREATE UNIQUE INDEX "payouts_accountId_windowStart_key" ON "payouts"("accountId", "windowStart");

ALTER TABLE "kitchens" ADD COLUMN "gstin" TEXT;

ALTER TABLE "orders" ADD COLUMN "invoiceNumber" TEXT;
CREATE UNIQUE INDEX "orders_invoiceNumber_key" ON "orders"("invoiceNumber");
CREATE SEQUENCE IF NOT EXISTS "invoice_number_seq" START 1;

CREATE TABLE "upload_claims" (
  "id" TEXT NOT NULL,
  "publicId" TEXT NOT NULL,
  "ownerType" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "bytes" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "upload_claims_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "upload_claims_publicId_key" ON "upload_claims"("publicId");
CREATE INDEX "upload_claims_ownerType_ownerId_idx" ON "upload_claims"("ownerType", "ownerId");
