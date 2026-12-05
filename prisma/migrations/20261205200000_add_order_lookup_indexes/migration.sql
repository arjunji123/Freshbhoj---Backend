-- Indexes for frequent order filters: kitchen dashboards / history by date,
-- customer active-order lookups, per-reel / per-story attribution counts and
-- per-user coupon usage checks. Purely additive.
CREATE INDEX IF NOT EXISTS "orders_kitchenId_createdAt_idx" ON "orders"("kitchenId", "createdAt");
CREATE INDEX IF NOT EXISTS "orders_userId_status_idx" ON "orders"("userId", "status");
CREATE INDEX IF NOT EXISTS "orders_sourceReelId_idx" ON "orders"("sourceReelId");
CREATE INDEX IF NOT EXISTS "orders_sourceStoryId_idx" ON "orders"("sourceStoryId");
CREATE INDEX IF NOT EXISTS "orders_userId_couponCode_idx" ON "orders"("userId", "couponCode");
