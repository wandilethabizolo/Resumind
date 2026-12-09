# ResuMind

## Overview

ResuMind is an Eswatini and Pan-African professional networking, recruitment, and AI career studio platform built with React 19, TypeScript, Express.js, Socket.IO, Drizzle ORM, Supabase PostgreSQL, Supabase Auth, Supabase Storage, and Google Gemini AI. It serves job seekers, students, professionals, recruiters, company administrators, and platform moderators in a unified workspace.

## Goals

1. Connect regional professionals through posts, comments, reactions, connections, follows, and real-time direct messaging.
2. Enable verified employer organizations to publish job listings, manage applicant pipelines, store immutable CV snapshots, search talent, and schedule interviews with calendar invites.
3. Provide an AI Career Studio offering CV vault storage, job match scoring, cover letter generation, interactive coaching threads, and mock interview practice powered by Gemini AI.
4. Complete the backend migration from Firebase/Firestore to Supabase Auth, PostgreSQL, and private Supabase Storage with zero data loss and preserved numeric IDs.

## Core User Flow

1. User arrives at `LandingView` and signs in via Google OAuth or Email/Password (including registration and password recovery).
2. `AuthContext` exchanges the bearer token with `POST /api/auth/session` to resolve or provision the user's numeric PostgreSQL account, active profile, organization memberships, MFA verification state, and real-time Socket.IO connection.
3. New users complete quick onboarding or edit their structured `ProfileView` (headline, bio, skills, experience, education, projects, certifications, visibility, read receipts).
4. Candidates explore `HomeFeed`, build connections in `NetworkView`, browse/save/apply to roles in `JobsView`, practice in `CareerCoachView`, and message peers in `MessagesView`.
5. Employers create or join organizations in `EmployerWorkspaceView`, manage team roles, post jobs, review applicant CVs/snapshots, track hiring stages, schedule interviews, and use AI screening tools.

## Features

### Identity, Security & Moderation

- Google OAuth and Email/Password authentication with email confirmation and password recovery
- Per-user TOTP multi-factor authentication (setup, verify, disable) and active session management/revocation
- Account data export (`GET /api/auth/export`) and account deletion
- Content reporting and moderation (`reports` route) with platform RBAC (`user`, `moderator`, `admin`, `superadmin`)

### Professional Networking & Feed

- Rich feed posts (`update`, `achievement`, `article`, `repost`), image and private video uploads, topic filtering, bookmarks, reactions, and nested comments
- Post view/click analytics and trending search keywords
- Peer connections (`pending`/`accepted`/`rejected`), one-way follows, and user blocking

### Jobs & Employer Recruitment

- Public/filtered job board, saved jobs, one-click apply with CV selection, withdrawal, and application history tracking
- Immutable CV application snapshots preserved even if the candidate edits or removes the source CV later
- Multi-role employer workspaces (`owner`, `admin`, `recruiter`, `hiring_manager`, `interviewer`, `viewer`), verification requests, talent pools, talent discovery/invites, interview scheduling with `.ics` exports, and hiring analytics

### AI Career Studio

- Private CV vault with PDF/DOCX/TXT text extraction and structured CV builder versions
- AI Job Match scoring, tailored CV bullets, and cover letter generation
- Stateful AI Career Coach conversation threads with interactive action steps
- AI Mock Interview practice sessions with answer grading and follow-up questions
- Employer AI helpers for job drafting, candidate matching, and interview question generation

### Real-Time Communication

- Authenticated Socket.IO channels per user and conversation
- 1:1 direct messaging gated by accepted connections or message requests, symmetric read-receipt preferences, and live notification badges

## Scope

### In Scope

- Full-stack React 19 + Express + Socket.IO application on port 3000
- Supabase Auth, Supabase PostgreSQL (37-table Drizzle schema), and private Supabase Storage buckets (`cvs`, `post-videos`, `media-images`)
- Transitional dual-mode support preserving Firebase compatibility until `.env` credentials and live migration verification complete
- Automated unit and route security tests in `tests/`

### Out of Scope

- Payments, wallets, credit purchases, or subscriptions (intentionally removed and verified 404 by `tests/security.test.ts`)
- Client-side exposure of `SUPABASE_SECRET_KEY`, `DATABASE_URL`, or `GEMINI_API_KEY`
- Destructive schema pushes (`drizzle-kit push`) or premature deletion of Firebase files prior to verified live cutover and user approval

## Success Criteria

1. `npm run lint` (`tsc --noEmit`) passes with zero TypeScript errors.
2. `npm run build` compiles client bundle and server bundle cleanly.
3. `npx tsx --test tests/*.test.ts` passes all unit and live-server security checks.
4. With `.env` configured, SQL migrations (`drizzle/0001..0003`), `npm run migrate:supabase -- --execute`, and `npm run verify:migration` succeed with zero orphan foreign keys and intact private buckets.
