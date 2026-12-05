-- CreateEnum
CREATE TYPE "HomeBannerCtaType" AS ENUM ('ROUTE', 'MEAL', 'KITCHEN', 'CATEGORY', 'URL', 'BHOJ_FIT', 'SUBSCRIPTIONS');

-- CreateEnum
CREATE TYPE "HomeBannerPlacement" AS ENUM ('HOME_TOP', 'HOME_MID');

-- CreateTable
CREATE TABLE "customer_notification_reads" (
    "userId" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_notification_reads_pkey" PRIMARY KEY ("userId","notificationId")
);

-- CreateTable
CREATE TABLE "customer_notification_category_reads" (
    "userId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_notification_category_reads_pkey" PRIMARY KEY ("userId","category")
);

-- CreateTable
CREATE TABLE "home_banners" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "imageUrl" TEXT,
    "gradientFrom" TEXT,
    "gradientTo" TEXT,
    "ctaLabel" TEXT,
    "ctaType" "HomeBannerCtaType",
    "ctaTarget" TEXT,
    "placement" "HomeBannerPlacement" NOT NULL DEFAULT 'HOME_TOP',
    "city" TEXT,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "home_banners_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "home_banners_isActive_placement_sortOrder_idx" ON "home_banners"("isActive", "placement", "sortOrder");

-- AddForeignKey
ALTER TABLE "customer_notification_reads" ADD CONSTRAINT "customer_notification_reads_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notification_category_reads" ADD CONSTRAINT "customer_notification_category_reads_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Starter banners (idempotent: fixed ids, re-running is a no-op)
INSERT INTO "home_banners" ("id","title","subtitle","gradientFrom","gradientTo","ctaLabel","ctaType","ctaTarget","placement","isActive","sortOrder","updatedAt") VALUES
  ('00000000-0000-4000-8000-00000000b001','Eat smart with Bhoj Fit','Macro-friendly home-cooked meals for your goal.','#1F8A4C','#0F5C32','Explore Bhoj Fit','BHOJ_FIT',NULL,'HOME_TOP',true,10,CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-00000000b002','Never plan lunch again','Save more with a weekly or monthly meal plan from your favourite kitchen.','#2E9E5B','#146B3A','See meal plans','SUBSCRIPTIONS',NULL,'HOME_MID',true,20,CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-00000000b003','Refer a friend, earn 100 coins','Your friend gets 50 coins too when they use your code.','#16A34A','#0B3D2A','Invite friends','ROUTE','Referral','HOME_MID',true,30,CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
