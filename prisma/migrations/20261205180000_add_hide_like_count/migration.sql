-- Kitchens can keep the like count of a reel / story private.
ALTER TABLE "reels" ADD COLUMN "hideLikeCount" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "kitchen_stories" ADD COLUMN "hideLikeCount" BOOLEAN NOT NULL DEFAULT false;
