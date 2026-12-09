# Code Standards

## General

- Keep route modules, services, and React views focused on clear domain responsibilities.
- Fix root causes rather than layering temporary patches.
- Never embed system telemetry, debug logs, or placeholder mock data inside user-facing UI views.

## TypeScript

- Strict TypeScript compilation (`tsc --noEmit`) is required across both frontend and backend codebases; never leave implicit `any` parameters or unsafe casts.
- Use explicit interfaces (`src/types.ts` for shared client contracts, `src/db/schema.ts` inferred types on backend) and parse untrusted request inputs with `zod` before processing.
- Keep ES module imports at the top of files; use `.ts` extensions in backend server/script imports (`server.ts`, `src/server/*`, `src/db/*`, `scripts/*`) matching `tsx` / Node ESM resolution.

## React & Frontend

- Functional React 19 components using hooks (`useState`, `useEffect`, `useCallback`, `useRef`) and `useAuth()` from `src/context/AuthContext.tsx`.
- Communicate with backend APIs through `apiFetch` or `getAuthHeaders` so bearer tokens, refresh retries, `x-session-key`, and GET caching remain consistent.
- Never import `src/lib/supabase-admin.ts`, `src/lib/firebase-admin.ts`, `src/db/*`, or server services inside client components.

## Styling

- Use Tailwind CSS v4 utility classes configured via `@import "tailwindcss";` in `src/index.css`.
- Always provide accessible contrast and `dark:*` variants for dark mode consistency.
- Follow color, typography, radius, and `lucide-react` sizing rules in `context/ui-context.md`. Avoid inline `style={{ ... }}` attributes or extra per-component CSS files.

## API Routes & Services

- Validate `req.params`, `req.query`, and `req.body` with `zod` and positive-integer ID helpers at the top of each Express handler.
- Apply `requireAuth` (or `optionalAuth` for public feeds), `requireRole`, and `requireOrgRole` middleware prior to data access.
- Use Drizzle query builder (`eq`, `and`, `or`, `inArray`, parameterized `sql`) — never string-concatenate SQL values.
- Wrap storage object paths with `sanitizeStorageObjectKey` to prevent directory traversal, and return safe JSON error payloads (`{ error: '...' }`) without stack traces.

## Data & Storage

- Structured metadata, ownership, and relationships live in Supabase PostgreSQL (`src/db/schema.ts`).
- Binary CV uploads, video posts, and uploaded images live in private Supabase Storage buckets (`cvs`, `post-videos`, `media-images`), never committed to git or stored raw in standard relational text columns.
- Maintain dual-mode configuration checks (`isSupabaseConfigured()`, `isSupabaseAdminConfigured()`, `getDatabaseConnectionInfo().mode === 'database_url'`) safely while `.env` provisioning is pending.

## File Organization

- `src/components/` — Domain views and shared UI components
- `src/context/` — Application auth and session context provider
- `src/lib/` — Browser & server Supabase/file helpers (plus transitional Firebase files until removal)
- `src/db/` — Drizzle pool, connection diagnostics, and PostgreSQL schema
- `src/server/` — Express auth middleware, Socket.IO server, domain routes, and services
- `drizzle/` — Versioned SQL migrations and rollback scripts
- `scripts/` — Data migration and verification CLI scripts
- `tests/` — Unit and HTTP endpoint integration/security test suites
