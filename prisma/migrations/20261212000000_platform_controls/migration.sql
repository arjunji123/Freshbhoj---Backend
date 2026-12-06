-- Platform controls: commission snapshot/override + editable legal content. Additive only.
ALTER TABLE "orders" ADD COLUMN "commissionPercent" DECIMAL(5,2);
ALTER TABLE "kitchens" ADD COLUMN "commissionPercentOverride" DECIMAL(5,2);

CREATE TABLE "legal_contents" (
  "key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "legal_contents_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "legal_content_revisions" (
  "id" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "legal_content_revisions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "legal_content_revisions_key_version_idx" ON "legal_content_revisions"("key", "version");
ALTER TABLE "legal_content_revisions" ADD CONSTRAINT "legal_content_revisions_key_fkey" FOREIGN KEY ("key") REFERENCES "legal_contents"("key") ON DELETE CASCADE ON UPDATE CASCADE;
