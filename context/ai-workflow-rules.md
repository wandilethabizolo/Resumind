# AI Workflow Rules

## Approach

Build and maintain ResuMind incrementally using a context-driven and spec-driven workflow. Read `CLAUDE.md` and all six files in `context/` at the start of every session before making architectural or code changes. Always verify changes against the documented invariants and standards.

## Scoping Rules

- Work on one scoped unit or domain change at a time (e.g., database migration step, single backend route domain, or frontend auth cutover).
- Do not make speculative refactors outside the current unit's scope.
- Do not mix destructive schema edits, frontend layout redesigns, and unrelated backend changes inside a single unverified step.

## When to Split Work

Split an implementation task into separate sequential units if it combines:

- Database SQL migrations / Drizzle schema updates and frontend view changes
- Multiple unrelated backend route domains or security boundaries
- Live data migration execution (`--execute`) and code removal of legacy Firebase dependencies

## Handling Missing Requirements & Credentials

- Do not invent secrets, Supabase URLs, database credentials, or fake user data.
- If a feature or live verification step depends on unset environment variables (`.env` keys), keep dual-mode safe fallbacks operational, document the missing prerequisite clearly in `context/progress-tracker.md`, and wait for user configuration before declaring live verification complete.
- Never assume a database query or storage bucket works solely because env variables exist; verify via health/verification scripts.

## Protected Files

Do not delete, drop, or overwrite destructively without explicit user instruction and prior live verification:

- `firebase-applet-config.json`, `firebase-blueprint.json`, `firestore.rules`
- `src/lib/firebase.ts`, `src/lib/firebase-admin.ts`, `src/lib/firestoreApi.ts`
- Legacy dependencies (`firebase`, `firebase-admin`) in `package.json`
- Existing SQL migrations (`drizzle/000*.sql`) and rollback scripts (`drizzle/rollback/*.sql`)

## Keeping Docs in Sync

Update `context/progress-tracker.md` after every meaningful code change, migration step, or verification run. Update `context/architecture.md`, `context/code-standards.md`, or `context/project-overview.md` whenever system boundaries, routes, storage buckets, or UI tokens change.

## Before Moving to the Next Unit

1. Changes stay strictly within the unit's scope and satisfy every invariant in `context/architecture.md`.
2. Zero server-only secrets (`SUPABASE_SECRET_KEY`, `DATABASE_URL`, `GEMINI_API_KEY`) appear in client bundles.
3. `npm run lint` (`tsc --noEmit`) succeeds cleanly.
4. `npm run build` succeeds cleanly.
5. `npx tsx --test tests/*.test.ts` passes cleanly (restart the server first if verifying live port `3000` routes).
6. `context/progress-tracker.md` reflects completed work and next steps.
