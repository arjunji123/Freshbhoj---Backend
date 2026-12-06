-- Tip, scheduled-order promotion marker, kitchen-created coupons, customer order-help tickets. Additive only.
ALTER TABLE "orders" ADD COLUMN "tipAmount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD COLUMN "scheduledPromotedAt" TIMESTAMP(3);
CREATE INDEX "orders_status_scheduledFor_idx" ON "orders"("status", "scheduledFor");

ALTER TABLE "coupons" ADD COLUMN "kitchenId" TEXT;
CREATE INDEX "coupons_kitchenId_idx" ON "coupons"("kitchenId");
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "kitchens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "bhojai_escalations" ALTER COLUMN "accountId" DROP NOT NULL;
ALTER TABLE "bhojai_escalations" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'BHOJAI';
ALTER TABLE "bhojai_escalations" ADD COLUMN "userId" TEXT;
ALTER TABLE "bhojai_escalations" ADD COLUMN "orderId" TEXT;
ALTER TABLE "bhojai_escalations" ADD COLUMN "issueType" TEXT;
CREATE INDEX "bhojai_escalations_orderId_idx" ON "bhojai_escalations"("orderId");
CREATE INDEX "bhojai_escalations_userId_idx" ON "bhojai_escalations"("userId");
ALTER TABLE "bhojai_escalations" ADD CONSTRAINT "bhojai_escalations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bhojai_escalations" ADD CONSTRAINT "bhojai_escalations_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TYPE "SupportSenderType" AS ENUM ('CUSTOMER', 'SUPPORT');
CREATE TABLE "support_messages" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "sender" "SupportSenderType" NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "support_messages_ticketId_createdAt_idx" ON "support_messages"("ticketId", "createdAt");
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "bhojai_escalations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
