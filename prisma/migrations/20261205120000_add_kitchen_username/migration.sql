-- Kitchen @username: unique, lowercase. Existing kitchens get one derived from their slug.
ALTER TABLE "kitchens" ADD COLUMN "username" TEXT;

WITH base AS (
  SELECT id,
         left(trim(both '_' from regexp_replace(lower(slug), '[^a-z0-9]+', '_', 'g')), 24) AS b,
         "createdAt"
  FROM "kitchens"
), ranked AS (
  SELECT id,
         CASE WHEN length(b) < 3 THEN 'kitchen' ELSE b END AS b,
         row_number() OVER (PARTITION BY CASE WHEN length(b) < 3 THEN 'kitchen' ELSE b END ORDER BY "createdAt", id) AS rn
  FROM base
)
UPDATE "kitchens" k
SET "username" = CASE WHEN r.rn = 1 THEN r.b ELSE r.b || '_' || r.rn END
FROM ranked r
WHERE k.id = r.id;

CREATE UNIQUE INDEX "kitchens_username_key" ON "kitchens"("username");
