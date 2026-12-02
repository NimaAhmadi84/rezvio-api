-- ═══════════════════════════════════════════════════════════════
-- BASELINE: register two orphan NotificationType enum values
--
-- WHY THIS FILE EXISTS:
--   The live database contained SITE_REVIEW_APPROVED and
--   SITE_REVIEW_REJECTED in the "NotificationType" enum, but NO
--   migration file declared them. They came from an abandoned
--   half-applied attempt (db push or manual SQL) that never created
--   a table and never wrote a row.
--
--   Because `prisma migrate dev` diffs the real DB against the state
--   reconstructed from migration FILES (not schema.prisma), those two
--   values caused permanent drift and a destructive reset prompt.
--
--   This migration records reality. It is marked as ALREADY APPLIED via
--   `prisma migrate resolve --applied`, so its SQL never runs again.
--   IF NOT EXISTS makes it safe even if someone replays it.
--
--   PostgreSQL cannot drop an enum value without rebuilding the type,
--   so the values stay in the DB and are declared DEPRECATED in
--   schema.prisma. Application code uses PLATFORM_REVIEW_* instead.
--
--   ⚠️ NEVER run `prisma migrate reset` on this project — dev and prod
--   share the same Supabase database.
-- ═══════════════════════════════════════════════════════════════

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SITE_REVIEW_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SITE_REVIEW_REJECTED';