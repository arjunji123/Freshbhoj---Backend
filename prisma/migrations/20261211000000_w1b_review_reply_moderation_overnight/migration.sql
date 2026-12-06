-- Additive: review replies, moderation reason shown to the partner, explicit overnight flag.
ALTER TABLE "reviews" ADD COLUMN "replyText" TEXT, ADD COLUMN "replyAt" TIMESTAMP(3), ADD COLUMN "replyUpdatedAt" TIMESTAMP(3);
ALTER TABLE "kitchens" ADD COLUMN "moderationReason" TEXT, ADD COLUMN "moderatedAt" TIMESTAMP(3);
ALTER TABLE "kitchen_operating_hours" ADD COLUMN "isOvernight" BOOLEAN NOT NULL DEFAULT false;
-- Existing rows that already cross midnight keep working.
UPDATE "kitchen_operating_hours" SET "isOvernight" = true
 WHERE ("session1Start" IS NOT NULL AND "session1End" IS NOT NULL AND "session1End" < "session1Start")
    OR ("session2Start" IS NOT NULL AND "session2End" IS NOT NULL AND "session2End" < "session2Start");
