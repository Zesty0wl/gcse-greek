# Architecture (run gcse-greek-run-1-2026-11-28)

1. **Product, principals, authority, resources.** GCSE Greek (gcsegreek.co.uk): vocabulary practice for OCR GCSE Classical Greek. Principals: anonymous visitor; teacher (open self sign-up, TEACHER_CODE unset per docs); teacher-made student (`own_account=0`, credentials controlled by their teacher, may be under 13); own-account student (13+, self sign-up, joins a teacher's class only by entering a join code); admin (`is_admin=1`, site operator, all accounts and word lists). Protected resources: students' practice history and personal data (names, optional emails), teacher accounts and their classes, admin authority, the official word lists shown to everyone, session/sign-in credentials, and the deploy credentials in CI.

2. **Comparable baseline.** Sign-in follows the author's PPFL passwordless design (emailed code/link, Google/Apple OIDC, additive identity table, passwords kept). No other source-grounded comparable.

3. **Stack and deployment.** One TypeScript Cloudflare Worker (`src/index.ts`: `fetch`, `scheduled`) with D1 (`migrations/0001-0010`), static assets (`public/`, `run_worker_first`), `send_email`, four Workers Rate Limiting bindings, Turnstile, two crons (weekly OCR check, daily purge). Dependency: `jose`. CI: `.github/workflows/deploy.yml` (tests on every push/PR; deploy job on push to main in `production` environment with `CLOUDFLARE_API_TOKEN`). Single deployment mode; production-only facts (zone settings, which secrets are set, LOCAL_DEV/ADMIN_CODE absence) are outside source. **No target code is executed in this audit**: the host cannot OS-enforce a memory limit (macOS rejects RLIMIT_AS; no container runtime), so local confirmation is unavailable and decisive runtime facts become `needs_validation`.

4. **Entry surfaces and key paths.**
   - Public HTTP: `/`, `/vocabulary*`, `/sitemap.xml` (`src/pages.ts`), `/p/script.js` (proxied third-party analytics script served same-origin), `/p/event` (body relayed to analytics), `/p/csp`.
   - Unauthenticated API: `/api/signup`, `/api/register` (teacher; `ADMIN_CODE` branch), `/api/register/student`, `/api/login`, `/api/logout`, `/api/password/forgot|reset`, `/api/email/verify`, `/api/auth/email/start|verify`, `/api/auth/handoff|choose|complete-signup`, `/auth/start|callback/{google,apple}`.
   - Signed-in: rounds/answers/override/stats (`src/index.ts`), account (`src/account.ts`: email, password, list, delete, join/leave class), identity unlink (`src/signin.ts`).
   - Teacher: `/api/teacher/*` (`src/teacher.ts`: classes, students incl. optional school email and password set, word overrides, heatmaps, join codes, username check).
   - Admin: `/api/admin/*` (`src/admin.ts`: users, admins, passwords, emails, deletion, list import from URL or upload via hand-written zip/xlsx parser `src/xlsx.ts`, publish).
   - Browser: `public/app.js` hash router, `innerHTML` rendering with `esc()`, tokens in URL fragments.
   - Lifecycle: account/teacher deletion cascades, `purgeExpired`, email change and identity link/unlink, token_version revocation.

5. **Trust boundaries and strongest controls.**
   - Session: HS256 JWT cookie (`src/auth.ts`), user row and `token_version` re-read every request (`src/http.ts#requireUser`).
   - CSRF: SameSite=Lax + exact `application/json` + Origin check on `/api/*` (`src/security.ts#checkOrigin`).
   - Email-to-account mapping: `src/signin.ts#accountsForEmail` (confirmed emails, plus teacher-given emails on teacher-made students).
   - OIDC: cookie-bound single-use state, nonce, PKCE (Google), jose verification of iss/aud.
   - Tenant isolation: `src/teacher.ts#ownClass/ownStudent`, `AND teacher_id = ?` on mutations, `src/data.ts#vocab` CTE, `roundDetail`.
   - Admin: `src/http.ts#requireAdmin`.
   - Abuse: rate limits (`src/security.ts`, fail-open if binding missing), Turnstile on sign-up.
   - Browser: `esc()`, X-Frame-Options DENY + `frame-ancestors 'none'`; script CSP report-only.
   - Supply chain: `package-lock.json`, CI permissions `contents: read`, `pull_request` (not `_target`).

6. **Starting paths.** `src/index.ts`, `src/http.ts`, `src/auth.ts`, `src/signin.ts`, `src/account.ts`, `src/teacher.ts`, `src/admin.ts`, `src/data.ts`, `src/security.ts`, `src/pages.ts`, `src/xlsx.ts`, `src/vocabImport.ts`, `src/log.ts`, `public/app.js`, `wrangler.jsonc`, `migrations/`, `.github/workflows/deploy.yml`, `package-lock.json`.

7. **Prior coverage.** No prior `coverage-ledger.json` or `findings.json` for this repository. An informal security review earlier the same day (not a skill run) produced the current hardening. Three free-form pre-pass reviewers ran before this workflow; their leads (`pre-pass-leads.md`) are coverage input for the critic and candidates for independent validation, never findings by themselves.

8. **Companion selection.** WEB-PROTOCOL-AND-AUTH (sessions, JWT, OAuth/OIDC, account linking, recovery codes, CSRF, cache); DATA-ISOLATION-AND-LIFECYCLE (teacher/student tenant scope, deletion cascades, logs); CLIENT-SIDE (SPA `innerHTML`, fragment tokens, clickjacking); RESOURCE-EXHAUSTION-AND-AVAILABILITY (unbounded bodies, pre-auth PBKDF2, zip parsing); CLOUD-AND-DEPLOYMENT (LOCAL_DEV/ADMIN_CODE/MOCK_OIDC precedence, secrets, edge runtime); SUPPLY-CHAIN-AND-RELEASE (CI deploy, lockfile registry, proxied analytics script). Excluded: AI-AND-LLM, MEMORY-SAFETY-AND-BINARY, DESKTOP-MOBILE-AND-LOCAL-IPC, PROTOCOLS-RPC-AND-MESSAGING (no such surfaces in source).
