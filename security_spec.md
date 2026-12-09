# ResuMind Firestore Security Specification

## 1. Core Data Invariants
1. **Verified Identity Binding**: Every mutating operation requires `request.auth != null && request.auth.token.email_verified == true`. Author, owner, requester, or actor UID fields must equal `request.auth.uid`.
2. **PII & Private Account Isolation**: `users/{uid}` (email, numericId, role, status) and owner-only Career Studio collections (`cvDocuments`, `cvVersions`, `cvAnalyses`, `aiDocuments`, `coachThreads`, `coachMessages`, `aiInterviewSessions`) are readable and writable exclusively by `request.auth.uid` (or `isAdmin()` for user moderation).
3. **Self-Assigned Privilege Prevention**: Creating a `users/{uid}` document enforces `role == 'user' && status == 'active'`; owners cannot alter `role`, `status`, `uid`, `numericId`, or `createdAt` on update. Creating `organizations` enforces `verified == false`.
4. **Participant-Only Messaging & Applications**: `conversations`, `messages`, `connections`, `jobApplications`, and `interviews` restrict `get` and `list` access strictly via `resource.data` participant/applicant/employer UID checks without `get()` lookups inside `allow list`.
5. **Immutable Audit Timestamps & Path Hardening**: Single-document reads/writes validate document IDs via `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars), and every write validates exact schema keys and `request.time` timestamps.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Profile Read (`GET /profiles/uid_1`)** — `auth: null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write (`CREATE /posts/p_1`)** — `email_verified: false` -> `PERMISSION_DENIED`.
3. **Self-Assigned Admin Escalation (`CREATE /users/uid_1`)** — `{ role: "superadmin", status: "active" }` -> `PERMISSION_DENIED`.
4. **Role Escalation Shadow Update (`UPDATE /users/uid_1`)** — `{ fullName: "Alice", role: "admin" }` -> `PERMISSION_DENIED`.
5. **Cross-User PII Read (`GET /users/uid_other`)** — caller `uid_1` reads `uid_other` -> `PERMISSION_DENIED`.
6. **Spoofed Post Authorship (`CREATE /posts/p_bad`)** — caller `uid_1` writes `authorUid: "uid_other"` -> `PERMISSION_DENIED`.
7. **Shadow Field Injection on Organization (`CREATE /organizations/org_1`)** — includes `verified: true` -> `PERMISSION_DENIED`.
8. **Document ID Poisoning (`CREATE /posts/bad..id$`)** — invalid ID characters / length > 128 -> `PERMISSION_DENIED`.
9. **Spoofed Timestamp (`CREATE /posts/p_2`)** — client supplies past `createdAt` instead of server `request.time` -> `PERMISSION_DENIED`.
10. **Non-Participant Message Eavesdrop (`LIST /messages`)** — caller `uid_3` queries messages where `participantUids: ["uid_1", "uid_2"]` -> `PERMISSION_DENIED`.
11. **Non-Applicant Employer Stage Tampering (`UPDATE /jobApplications/app_1`)** — candidate attempts to update `stage: "hired"` -> `PERMISSION_DENIED`.
12. **Blanket CV Vault Read (`GET /cvDocuments/cv_other`)** — caller `uid_1` reads `cv_other` owned by `uid_other` -> `PERMISSION_DENIED`.
