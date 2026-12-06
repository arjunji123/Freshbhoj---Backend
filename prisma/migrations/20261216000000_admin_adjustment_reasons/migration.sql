-- Enum values only. ALTER TYPE ... ADD VALUE must COMMIT before the value can be used
-- (Postgres limitation), so the backfill that uses ADMIN_ADJUSTMENT is in the NEXT migration.
ALTER TYPE "CoinTransactionReason" ADD VALUE IF NOT EXISTS 'ADMIN_ADJUSTMENT';
ALTER TYPE "CustomerWalletTransactionReason" ADD VALUE IF NOT EXISTS 'ADMIN_ADJUSTMENT';
