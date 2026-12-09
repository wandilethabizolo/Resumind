# Progress Tracker

Update this file after every meaningful implementation change.

## Current Phase

- Firebase-to-Supabase Complete Migration — Codebase Ready, Awaiting Live `.env` Cutover & Verification

## Current Goal

- Adopt the six-file context system (`CLAUDE.md` + `context/*.md`), then execute live Supabase SQL setup, Firestore-to-PostgreSQL data migration, verification, and final Firebase cleanup once `.env` credentials are configured.

## Completed

- Phase 1 & Phase 2: Full backend audit, `@supabase/supabase-js` installation, `.env.example` setup, browser/admin Supabase clients (`src/lib/supabase.ts`, `src/lib/supabase-admin.ts`), SSL/pooler Drizzle database configuration (`src/db/index.ts`, `src/db/drizzle.config.ts`).
- Phase 3 Schema & SQL: Reconciled 37-table Drizzle schema (`src/db/schema.ts`), additive schema/indexes/constraints (`drizzle/0001_reconcile_core_schema.sql`), RLS & security policies (`drizzle/0002_rls_and_security.sql`), private storage buckets & policies (`drizzle/0003_storage_buckets_and_policies.sql`), and rollback scripts (`drizzle/rollback/`).
- Backend Services & Real-Time Layer: Implemented private Supabase Storage helper (`src/server/services/supabaseStorage.ts`), PostgreSQL audit logging (`audit.ts`), notification helpers (`notifications.ts`), Gemini AI service (`gemini.ts`), dual Supabase JWT / Firebase middleware (`src/server/middleware/auth.ts`), and authenticated Socket.IO server (`src/server/socket.ts`).
- Full Express API Migration: Migrated all 10 Express route modules (`auth`, `profiles`, `network`, `feed`, `jobs`, `employers`, `messaging`, `notifications`, `reports`, `career`) to Drizzle ORM + private Supabase Storage (`cvs`, `post-videos`, `media-images`) + immutable CV application snapshots.
- Migration & Verification Tooling: Built `scripts/migrate-firestore-to-supabase.ts` (`--dry-run` default and `--execute`) and `scripts/verify-migration.ts`, registered in `package.json` (`migrate:supabase`, `verify:migration`).
- Frontend Supabase Cutover: Updated `src/context/AuthContext.tsx` (Supabase Auth Google OAuth + Email/Password + refresh + REST `apiFetch` + Socket.IO), `src/lib/cvFiles.ts`, `src/components/LandingView.tsx`, and `src/components/ErrorBoundary.tsx` with transitional Firebase fallback while `.env` is unconfigured.
- Verification & Context System: Added `tests/migration-api.test.ts`; verified `npm run build`, `npm run lint` (`tsc --noEmit`), and `npx tsx --test tests/*.test.ts` (8/8 passing on live server). Created `CLAUDE.md` and `context/*`.
- UI & UX Polish Pass: Unified neutral slate + emerald-teal (`#0F5C4D`) tokens in `src/index.css`, `LandingView.tsx`, and `BrandLogo.tsx` (removing tiled watermarks); added global `ToastContext`, URL hash routing (`#home`..`#profile?user=<id>`), `localStorage`-persisted light/dark theme (`resumind_theme`), 5-item mobile bottom nav + top-bar Alerts utility button, inline onboarding checklist + on-demand Quick Setup modal, optimistic save toggles, Escape modal/popover dismissal, horizontally scrollable mobile sub-tabs (`CareerCoachView`, `EmployerWorkspaceView`), and geometry-matching loading skeletons across views.

## In Progress

- Provisioning runtime `.env` Supabase credentials (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `DATABASE_URL`) by project owner.

## Next Up

1. Configure `.env` with live Supabase Project URL, Publishable Key, Secret Key, and `DATABASE_URL`.
2. Apply `drizzle/0001_reconcile_core_schema.sql`, `drizzle/0002_rls_and_security.sql`, and `drizzle/0003_storage_buckets_and_policies.sql` to Supabase PostgreSQL.
3. Preview data migration (`npm run migrate:supabase`), execute (`npm run migrate:supabase -- --execute`), and run `npm run verify:migration`.
4. Verify end-to-end authentication, CV upload/download, job applications, messaging, and Socket.IO against live Supabase.
5. Remove legacy Firebase dependencies and files (`firebase`, `firebase-admin`, `src/lib/firebase*.ts`, `src/lib/firestoreApi.ts`, `firestore.rules`, etc.) upon user approval.

## Open Questions

- Are existing production user/application records currently stored in Firebase Firestore ready to be migrated via `npm run migrate:supabase -- --execute` once `.env` is populated?

## Architecture Decisions

- Preserved numeric `serial` `users.id` keys across all 37 tables; `resolveOrSyncDbUser` relinks existing rows by `lower(email)` when a migrated user first authenticates with a Supabase Auth UUID.
- Added immutable CV snapshot columns (`cv_title`, `cv_file_name`, `cv_mime_type`, `cv_storage_key`, `cv_extracted_text`) to `job_applications` so candidate CV edits or deletions never break employer application downloads.
- Kept `AuthContext.tsx` and Express routes dual-mode (Supabase/PostgreSQL active whenever env vars exist; Firebase fallback otherwise) so development preview remains functional prior to `.env` configuration.

## Session Notes

- Zero server secrets exist in client-accessible files (`src/components/`, `src/context/`, `src/lib/` browser modules).
- UI/UX polish edits verified cleanly with build, TypeScript lint, restarted dev server, and `tests/*.test.ts`.
