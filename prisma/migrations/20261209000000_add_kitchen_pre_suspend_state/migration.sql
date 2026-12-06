-- Additive: remembers the kitchen's state before an admin suspension so unsuspend restores it.
ALTER TABLE "kitchens" ADD COLUMN "preSuspendStatus" "KitchenStatus";
ALTER TABLE "kitchens" ADD COLUMN "preSuspendAccepting" BOOLEAN;
