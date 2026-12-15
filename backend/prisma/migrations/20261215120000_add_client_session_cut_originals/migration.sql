-- AlterTable
ALTER TABLE "client" ADD COLUMN IF NOT EXISTS "original_duration" SMALLINT;
ALTER TABLE "client" ADD COLUMN IF NOT EXISTS "original_full_price" TEXT;
ALTER TABLE "client" ADD COLUMN IF NOT EXISTS "original_grant" TEXT;
ALTER TABLE "client" ADD COLUMN IF NOT EXISTS "original_actual_price" TEXT;
