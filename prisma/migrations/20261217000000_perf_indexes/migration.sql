-- Performance indexes (additive, safe to re-run). Found with EXPLAIN ANALYZE against a 100k-order / 20k-user dataset
-- (scripts/perf-seed.ts). See docs/PERFORMANCE.md "Index list" for which query each one serves.

-- Admin order list (ORDER BY createdAt DESC LIMIT n), dashboard "recent orders", COUNT(*)
CREATE INDEX IF NOT EXISTS "orders_createdAt_idx" ON "orders"("createdAt" DESC);
-- Revenue / GMV / COD aggregates: status = DELIVERED AND deliveredAt in range
CREATE INDEX IF NOT EXISTS "orders_status_deliveredAt_idx" ON "orders"("status", "deliveredAt");
-- "orders placed in range" aggregates + admin date filters
CREATE INDEX IF NOT EXISTS "orders_placedAt_idx" ON "orders"("placedAt");
CREATE INDEX IF NOT EXISTS "orders_cancelledAt_idx" ON "orders"("cancelledAt");

-- Admin users list / growth stats
CREATE INDEX IF NOT EXISTS "users_createdAt_idx" ON "users"("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "users_lastLoginAt_idx" ON "users"("lastLoginAt");

-- Top meals aggregates + FK (deleting/renumbering a meal no longer scans every order line)
CREATE INDEX IF NOT EXISTS "order_items_mealId_idx" ON "order_items"("mealId");

-- Notifications inbox (review replies for a user) + "my reviews"
CREATE INDEX IF NOT EXISTS "reviews_userId_createdAt_idx" ON "reviews"("userId", "createdAt");

-- Coin ledger: newest first per user
CREATE INDEX IF NOT EXISTS "coin_transactions_userId_createdAt_idx" ON "coin_transactions"("userId", "createdAt" DESC);

-- Admin payments: global ledger lists and type/reason/date aggregates
CREATE INDEX IF NOT EXISTS "wallet_transactions_createdAt_idx" ON "wallet_transactions"("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "wallet_transactions_type_reason_createdAt_idx" ON "wallet_transactions"("type", "reason", "createdAt");
CREATE INDEX IF NOT EXISTS "customer_wallet_transactions_createdAt_idx" ON "customer_wallet_transactions"("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "customer_wallet_transactions_type_reason_createdAt_idx" ON "customer_wallet_transactions"("type", "reason", "createdAt");
CREATE INDEX IF NOT EXISTS "payouts_status_paidAt_idx" ON "payouts"("status", "paidAt");
CREATE INDEX IF NOT EXISTS "payouts_requestedAt_idx" ON "payouts"("requestedAt" DESC);

-- Default meals feed (RECOMMENDED sort) and its keyset cursor
CREATE INDEX IF NOT EXISTS "meals_isAvailable_isBestseller_orderCount_rating_id_idx"
  ON "meals"("isAvailable", "isBestseller" DESC, "orderCount" DESC, "rating" DESC, "id");

-- Reels feed (published, not paused, newest first) and its keyset cursor
CREATE INDEX IF NOT EXISTS "reels_status_isPaused_publishedAt_id_idx"
  ON "reels"("status", "isPaused", "publishedAt" DESC, "id" DESC);

-- Customer-visible kitchen filter (status = ACTIVE [AND isDemo = false when SHOW_DEMO_DATA is off])
CREATE INDEX IF NOT EXISTS "kitchens_status_isDemo_idx" ON "kitchens"("status", "isDemo");
