-- ═══════════════════════════════════════════════════════════════
-- Phase 29: Platform Reviews (نظرات کاربران دربارهٔ خودِ رزویو)
--
-- جدا از BusinessReview:
--   BusinessReview → نظر دربارهٔ یک کسب‌وکار → /b/[slug]
--   PlatformReview → نظر دربارهٔ خودِ پلتفرم  → /reviews
--
-- userId UNIQUE: هر کاربر یک نظر دارد (تصمیم صاحب پروژه).
--   unique در سطح DB جلوی race condition را می‌گیرد.
--   ویرایش پس از REJECTED همان رکورد را update می‌کند.
--
-- NOTE: orphan SITE_REVIEW_* enum values are handled by the preceding
--       baseline migration 20261127110000_baseline_orphan_enum_values.
-- ═══════════════════════════════════════════════════════════════

-- AlterEnum: Phase 29 notification types
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PLATFORM_REVIEW_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PLATFORM_REVIEW_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PLATFORM_REVIEW_REJECTED';

-- CreateEnum
CREATE TYPE "PlatformReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'HIDDEN');

-- CreateTable
CREATE TABLE "platform_reviews" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "roleAtSubmit" "UserRole" NOT NULL,
    "hasRealBooking" BOOLEAN NOT NULL DEFAULT false,
    "status" "PlatformReviewStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedByAdminId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_reviews_userId_key" ON "platform_reviews"("userId");

-- CreateIndex
CREATE INDEX "platform_reviews_status_createdAt_idx" ON "platform_reviews"("status", "createdAt");

-- CreateIndex
CREATE INDEX "platform_reviews_status_rating_idx" ON "platform_reviews"("status", "rating");

-- AddForeignKey
ALTER TABLE "platform_reviews" ADD CONSTRAINT "platform_reviews_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;