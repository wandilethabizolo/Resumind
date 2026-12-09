# Architecture Context

## Stack

| Layer | Technology | Role |
| --- | --- | --- |
| Frontend | React 19 + TypeScript + Vite | SPA client shell, views, and optimistic/cached API consumption |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`) | Utility styling, dark mode variant, and institutional design tokens |
| Backend | Node.js + Express.js (`server.ts`) | Unified HTTP server, REST API routes, Vite dev middleware, static prod serving |
| Real-time | Socket.IO | Authenticated WebSocket notifications and direct messaging events |
| Auth | Supabase Auth (Firebase transitional fallback) | JWT authentication, Google OAuth, Email/Password, session refresh |
| Database | Supabase PostgreSQL + `pg` + Drizzle ORM | Relational data model (37 tables), constraints, audit trail, session records |
| Storage | Supabase Storage (local/DB fallback when unconfigured) | Private object storage for CVs (`cvs`), videos (`post-videos`), images (`media-images`) |
| AI | Google Gemini (`@google/genai`) | Server-side AI coaching, CV analysis, interview prep, and employer tools |
| Validation | Zod | Request body/query validation at API route boundaries |

## System Boundaries

- `server.ts` — Express bootstrap, security middleware (`helmet`, `cors`, `rateLimit`), API router mounting, Socket.IO initialization, Vite/static serving on port `3000`.
- `src/components/` — Modular React UI views (`HomeFeed`, `JobsView`, `NetworkView`, `CareerCoachView`, `MessagesView`, `NotificationsView`, `ProfileView`, `EmployerWorkspaceView`, `LandingView`, modals, shared UI helpers). No direct database or admin SDK imports.
- `src/context/AuthContext.tsx` — Client auth lifecycle (Supabase primary when configured, Firebase transitional fallback), in-memory bearer token/session-key state, `apiFetch` with 12s GET cache & deduplication, and Socket.IO client connection.
- `src/lib/` — Client helpers (`supabase.ts`, `cvFiles.ts`, `postMedia.tsx`, transitional `firebase.ts` & `firestoreApi.ts`) and server-only admin SDK (`supabase-admin.ts`, transitional `firebase-admin.ts`).
- `src/db/` — Drizzle ORM connection pool (`index.ts`), PostgreSQL schema (`schema.ts`), and `drizzle.config.ts`.
- `src/server/middleware/auth.ts` — Dual JWT/ID-token verification (`requireAuth`, `optionalAuth`, `requireRole`, `requireOrgRole`) and email-matched numeric user ID resolution.
- `src/server/routes/` — Express domain routers (`auth`, `profiles`, `network`, `feed`, `jobs`, `employers`, `messaging`, `notifications`, `reports`, `career`).
- `src/server/services/` — Server domain helpers (`supabaseStorage.ts`, `gemini.ts`, `audit.ts`, `notifications.ts`, `notificationsDispatch.ts`, `fileStore.ts`, `totp.ts`, `limits.ts`).
- `drizzle/` — Versioned SQL migrations (`0001_reconcile_core_schema.sql`, `0002_rls_and_security.sql`, `0003_storage_buckets_and_policies.sql`) and `rollback/` scripts.
- `scripts/` — One-time/repeatable migration (`migrate-firestore-to-supabase.ts`) and post-migration verification (`verify-migration.ts`).
- `tests/` — Node test runner suites (`security.test.ts`, `upgrades.test.ts`, `migration-api.test.ts`).

## Storage Model

- **Supabase PostgreSQL**: Authoritative relational records (`users`, `sessions`, `profiles`, `organizations`, `organization_members`, `posts`, `jobs`, `job_applications`, `cv_documents`, `conversations`, `messages`, `notifications`, `reports`, `audit_events`, etc.) plus immutable CV application snapshot metadata & extracted text (`job_applications.cv_*`).
- **Private Supabase Storage**: Binary files stored in private buckets (`cvs` up to 10 MB, `post-videos` up to 65 MB, `media-images` up to 5 MB) accessed exclusively through authorized backend endpoints or short-lived signed URLs. Falls back to `uploads/` + `stored_files` only when Supabase Admin env vars are not set.
- **In-Memory Client/Server Cache**: Short-lived browser GET cache (12s) and in-memory bearer token / `sessionKey` refs in `AuthContext.tsx` (tokens never persisted to custom localStorage keys; only Supabase Auth's session manager persists browser session state).

## Auth and Access Model

- Every protected API route requires `Authorization: Bearer <jwt>` verified server-side via `verifyBearerToken`.
- `resolveOrSyncDbUser` maps Supabase UUIDs (`users.uid`) to existing numeric `users.id` values by UID first and `lower(email)` fallback second so migrated records keep all relational FKs intact.
- Platform roles (`users.role`): `user`, `moderator`, `admin`, `superadmin`. Suspended accounts are rejected with `403`.
- Organization roles (`organization_members.role`): `owner`, `admin`, `recruiter`, `hiring_manager`, `interviewer`, `viewer` enforced via `requireOrgRole`.
- High-risk admin/auth actions require active session checks and optional TOTP MFA (`mfa_enabled` / `sessions.mfa_verified`).

## Invariants

1. **Zero Secret Leakage**: `SUPABASE_SECRET_KEY`, `DATABASE_URL`, and `GEMINI_API_KEY` must never appear in `VITE_*` variables or frontend modules; `src/lib/supabase-admin.ts` throws immediately if imported in a browser context.
2. **Server-Side Auth & Ownership**: Every mutation and private read route validates the bearer token via `requireAuth` and verifies resource ownership or `requireOrgRole` / `requireRole` membership before querying or mutating records.
3. **Immutable Application Snapshots**: Submitting a job application copies CV metadata, extracted text, and storage object (`copyCvSnapshotObject`) onto `job_applications` so employer review and downloads remain intact even if the candidate later edits or deletes their vault CV.
4. **Non-Destructive Schema Workflow**: Never execute `drizzle-kit push` or drop tables destructively; manage database evolution through explicit SQL migrations in `drizzle/` with matching rollback scripts.
5. **Safe Migration Continuity**: Preserve Firebase modules and dependencies until Supabase `.env` variables are configured, data migration & verification pass, and explicit removal approval is given.
