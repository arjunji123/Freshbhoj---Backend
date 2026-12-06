-- AlterTable
ALTER TABLE "kitchens" ADD COLUMN     "isDemo" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "kitchens_isDemo_idx" ON "kitchens"("isDemo");
