# Security audit report: GCSE Greek, 28 November 2026

## 1. Run

- **Method:** Cloudflare's open-source security-audit skill (github.com/cloudflare/security-audit-skill), full audit mode, `standard` profile, whole repository in scope.
- **Source:** commit `ec8f57fd307d` of Zesty0wl/gcse-greek, clean worktree.
- **Execution:** source-and-local-only. No OS-enforced sandbox was available (no container runtime; macOS rejects RLIMIT_AS), so the audit ran no target code and no record could reach `confirmed`. Decisive runtime facts are recorded as `needs_validation` with exact plans. No audit traffic was sent to the live site.
- **Prior runs:** none. This is the first ledger for this repository.
- **Agents:** 53 delegated agents against a planning budget of 64 set by the auditor (no user-set budget; it was raised as critics added waves): 3 free-form pre-pass reviewers, 4 reconnaissance, 9 hunters over 3 waves, 5 coverage critics, 17 candidate verifiers, 15 record verifiers.
- **Critics:** Post-wave critics after waves 1, 2 and 3; final-clean critic after wave 2 added 2 units (wave 3); a second, distinct final-clean critic after wave 3 returned stop:true with no missing units.
- **Record verification:** 14 needs_validation records each re-checked by a fresh verifier: 9 verified; 4 non-material replacements applied (line numbers, a blocker correction, a safer owner plan, a sharper validation criterion); 1 material replacement (lockfile -> rejected after the parent's owner check that all 114 locked hashes match registry.npmjs.org) verified by a second fresh verifier before it was applied.
- **Deferred or out of scope:** none. One unit is `blocked`: which secrets and variables are set in production is outside source; the owner checked it (section 7).

## 2. Posture

No vulnerability was confirmed, because nothing could be executed under the method's sandbox rule. Independent verifiers kept 13 source-grounded leads and rejected 4 claims. The strongest leads concern how sign-in identities are bound to accounts (teacher-given emails, email confirmation by link, adding sign-in methods from an old session), plus counters that parallel requests could get around and request bodies with no size limit. Access control between teachers, students and admins, SQL injection, cross-site scripting, OAuth state handling, session cookies, logging and the deploy workflow were reviewed and held. All 13 leads were fixed the same day, with regression tests (section 4).

## 3. Confirmed findings

None in this run (see section 1).

## 4. Needs validation

Line numbers refer to commit `ec8f57f`. Full traces, blockers and plans are in [NEEDS-VALIDATION.md](NEEDS-VALIDATION.md).

| Lead | Where it ends | Deciding fact this run couldn't observe | Plans | Fixed |
| --- | --- | --- | --- | --- |
| Adding or removing a way to sign in needed only a session | `src/signin.ts:489` | Product policy: whether adding or removing an email or Google/Apple sign-in is meant to need the same step-up as changePassword. | local and owner | Adding, changing or removing the email, and connecting or removing Google or Apple, now need a sign-in in the last 15 minutes or the password typed again (`requireRecentSignIn`, `POST /api/account/reauth`). |
| An address a teacher typed for a student signed its owner straight into that account | `src/signin.ts:490` | Product policy: the operator must decide whether letting any self-registered teacher assert an unverified email that becomes a sign-in key is an accepted risk. | local and owner | The first time a teacher-given address is used, the person sees the account with its teacher and class and chooses it, or makes their own account instead (`/api/auth/choose-new`). |
| Wrong class join codes were counted in a way parallel requests could get around | `src/account.ts:346` | The number of production classes with join_code set is unknown. | local and owner | Each look-up now uses up a try before the code is checked, in one SQL statement (`bumpCounter`), and a code that matches gives the try back. |
| Opening a confirmation link (for example by a mail scanner) confirmed the email | `src/signin.ts:118` | The impact also depends on victim behaviour outside source. | local and owner | The link opens a page with a 'Confirm my email' button that posts the token. |
| Deleting a teacher failed if a student who joined had practised the teacher's own words | `src/admin.ts:231` | Whether D1 enforces foreign keys during this cascade has not been observed. | local and owner | Before deleting the teacher, the remaining students' answers to that teacher's own words are removed (the words go with the teacher). |
| An admin changing a teacher-made student's email left old sessions and linked Google/Apple working | `src/http.ts:122` | Whether this happens in practice depends on admins using the admin Email action on teacher-made students with wrongly entered addresses. | local and owner | As when a teacher changes it: the student's sessions end and Google/Apple accounts linked through the old address are removed. |
| Request bodies of any size were read into memory before any limit | `src/http.ts:67` | Whether a body near the cap makes request.json() go over the 128 MB isolate memory limit, and whether that termination makes other requests running in the same isolate fail (the shared effect needed for this to be more than hardening), is platform behaviour. | local and owner | Bodies are capped while they stream in (`readBodyText`): 64 KB for JSON, 256 KB for a pasted class list, about 7 MB for an admin's spreadsheet upload. |
| A username that is someone else's email locked them out of email-and-password sign-in | `src/index.ts:99` | No OS-enforced sandbox on this host (no container runtime; macOS rejects RLIMIT_AS), so target code was not run. | local and owner | If the password doesn't match the account with that username, sign-in also tries the account whose owner confirmed that email. |
| A typed username could use up a school's Google/Apple sign-in allowance | `src/signin.ts:410` | Workers Rate Limiting counts per Cloudflare location (src/security.ts:99-101, wrangler.jsonc:38). | local and owner | Password and emailed-code limits have separate key prefixes, and starting Google/Apple sign-in now uses the class-sized per-IP limit (120 a minute). |
| One inbox could be sent many sign-in codes by varying the address (+tags) | `src/account.ts:71` | Whether rotating CF-Connecting-IP (for example across one IPv6 /64) gives independent RL_EMAIL keys, and whether any zone-level WAF or rate-limiting rule covers /api/auth/email/start, are outside source. | local and owner | Codes are limited per inbox (lower case, no +tag, no dots for Gmail), counted in the same statement that adds the code. |
| Guesses sent together could get more than five tries at an emailed code | `src/signin.ts:196` | How many requests per burst Workers Rate Limiting (RL_LOGIN_USER 10/60s, per location, eventually consistent) admits, both within one location and across locations, is deployed behaviour outside source. | local and owner | Each guess uses up one of the code's five tries before it is compared, in one SQL statement. |
| A forwarded sign-in link could sign someone in to the sender's account without saying so | `src/signin.ts:127` | It is an owner decision whether cross-device magic links (open on phone, started on laptop) are an intended feature. | local and owner | Mitigated, not removed: the sign-in link page now shows the address it signs in as before Continue, and the choose-account page names the teacher and class. |
| The Apple sign-in return address read posted bodies of any size | `src/signin.ts:440` | Three facts are Cloudflare deployment facts outside source: the zone plan's request-body limit, the per-isolate memory limit (128 MB on Workers), and whether one request going over the limit makes other requests in flight on the same isolate fail. | local and owner | It now accepts only a URL-encoded form of up to 16 KB. |

### How the fixes were checked

After the audit, a regression test was written for each lead (`test/hardening.test.js`). The new tests were run against the code from before the fixes on a local development server, using the project's own test harness. That run was outside the audit's sandbox rule, so it does not change any verdict above. It is reported here as development evidence:

| Lead | Before the fix | Test |
| --- | --- | --- |
| Adding or removing a way to sign in needed only a session | Reproduced: an hour-old session changed the account email (200). | an old session can't change the email until the password is typed again; an old session can't connect Google or Apple, or remove one |
| An address a teacher typed for a student signed its owner straight into that account | Reproduced: the old flow signed the person straight in to the teacher's student account. | someone given an address by a teacher can make their own account instead; a teacher can give a student a school email instead of a password (updated) |
| Wrong class join codes were counted in a way parallel requests could get around | Reproduced: 14 wrong codes sent together got more than the 10 an hour allowed. | parallel wrong join codes count every time |
| Opening a confirmation link (for example by a mail scanner) confirmed the email | Reproduced: opening the link confirmed the address. | opening a confirmation link doesn't confirm the email; pressing the button does |
| Deleting a teacher failed if a student who joined had practised the teacher's own words | Reproduced: the delete failed with an error and nothing was deleted. | deleting a teacher works when a student who joined practised the teacher's own words |
| An admin changing a teacher-made student's email left old sessions and linked Google/Apple working | Reproduced: the student's existing session kept working. | an admin changing a teacher-made student's email ends their sessions |
| Request bodies of any size were read into memory before any limit | Reproduced: a 70 KB body was read and processed. | oversized request bodies are refused before they're read |
| A username that is someone else's email locked them out of email-and-password sign-in | Reproduced: the real owner got 'Wrong username, email or password'. | a username that is someone else's email doesn't lock them out |
| A typed username could use up a school's Google/Apple sign-in allowance | Reproduced: Google sign-in from that address was refused (429). | a typed username can't use up the Google/Apple start limit for an IP address |
| One inbox could be sent many sign-in codes by varying the address (+tags) | Reproduced: a sixth code to the same inbox was sent. | sign-in codes to one inbox are limited however the address is spelt |
| Guesses sent together could get more than five tries at an emailed code | Not reproduced locally: the local server handles requests one at a time, so the race needs deployed D1 timing. Fixed in the code regardless. | parallel guesses can't get more than five tries at an emailed code |
| A forwarded sign-in link could sign someone in to the sender's account without saying so | Source review only. | a sign-in link page can say which address it's for, without using the link |
| The Apple sign-in return address read posted bodies of any size | Reproduced: a multipart body was accepted and parsed. | the Apple callback only takes a small form |

With the fixes, the full suite passes: 82 tests (68 existing, one updated, 14 new), plus `tsc --noEmit`.

### Rejected claims

These were checked and disproved, and are kept so they aren't raised again without new evidence:

- `package-lock.json:resolved:ms-feed-25.pkgs.visualstudio.com`: Refuted by the decisive check. The owner compared all 114 locked integrity values in package-lock.json with registry.npmjs.org on 2026-11-28, using read-only registry requests with no install or execution: 114 of 114 matched, with no mismatches and no missing versions. npm ci enforces lockfile integrity, so the mirror can only supply tarballs byte-identical to npmjs, or the install fails. The token-bearing install scripts, bundler and deployed jose are therefore the canonical npmjs packages, and no lower-trust actor can inject code through this path. The rest (dependence on the third-party feed being available, SHA-1-only pins, and the job-level token) is hygiene with no concrete security result. The fix is to regenerate the lockfile against registry.npmjs.org, commit .npmrc registry=https://registry.npmjs.org/, and scope the Cloudflare secrets to the migrate and deploy steps.
- `scripts/seed_demo.mjs:DEMO_PASSWORD-default-greek2027`: Decisive prerequisite refuted: no seeded account exists in production (owner check 2026-11-28), and reaching it needs an operator with deploy credentials, not a lower-trust principal. Hardening: generate a random password or refuse without DEMO_PASSWORD, and drop --remote from the docs example.
- `src/index.ts:analyticsEvent:unbounded-body-relay`: Following the resource-exhaustion validation rules, missing limits without concrete shared impact are hardening. Source shows no amplification. One inbound request makes exactly one subrequest, with the same body size, to a public tracker endpoint the attacker can already reach directly. The relay doesn't let the caller hide or spoof its IP, because X-Forwarded-For comes from CF-Connecting-IP. No credentials, cookies or privileged headers are forwarded. Requester work matches service work, and recovery is immediate when the traffic stops. The only attacker-controlled effect is fake analytics events, which can equally be sent to /e directly. The memory risk from uncapped body buffering is bounded by the platform body limit. It is shared with every JSON route (src/http.ts:67) and with /p/csp (src/security.ts:77), so it is not this fingerprint's root cause. The claimed contrast with /p/csp is also wrong, because /p/csp has no byte cap either. Adding a small byte cap and a per-IP limiter to /p/event is reasonable hardening, but it is not a vulnerability.
- `src/index.ts:analyticsScript:unpinned-remote-script-served-same-origin`: SUPPLY-CHAIN-AND-RELEASE validation rule 1 requires a named lower-trust actor who can control the artifact. Source and repo docs name none. analytics.riffology.co is the site operator's own self-hosted Quick Web Analytics Worker (README.md:41, docs/DEVELOPMENT.md:198). Changing t.js therefore requires compromising the operator's own Cloudflare or deploy infrastructure, which is the same trust domain as this Worker's deploy credentials. That is not a boundary a lower-trust principal crosses through this code. Serving the script same-origin does not raise its authority: a cross-origin <script src> also executes in the page origin, can read URL-fragment tokens and passes checkOrigin. An enforced CSP would also have to allow-list that host, so the 'self' argument changes no trust decision. The path is constant, with no request-derived input to the URL or the cache key, so there is no cache-poisoning or SSRF angle. What remains is a defence-in-depth suggestion (vendor or digest-pin t.js, or skip it on admin views), not a source-grounded vulnerability. No local or owner observation would change this unless the analytics host were shown to be controlled by someone other than the operator, and the repository says the opposite.

## 5. Hardening notes and positive patterns

Hardening notes from the hunters (not vulnerabilities), as they reported them:

- .gitignore lacks generic .env*, *.pem, *.key, *.p8 patterns.
- Body-less mutation routes rely on SameSite + Origin (missing Origin passes).
- CODES_PER_HOUR is a shared unauthenticated per-email quota.
- Email sign-in links and handoff tokens not bound to the requesting browser (magic-link login CSRF).
- Email-code guessing ~25/hour per address; consider a daily cap.
- Email-link page should show the target email.
- GET /api/classes/join increments the failure counter; count only on POST.
- Join screen could state that the teacher sees history from before joining.
- Link callback does not recheck the current session.
- Local cftoken.md is mode 0644 while other secret files are 0600.
- Login 409 reveals shared confirmed emails; missing row skips PBKDF2 (timing).
- Logout does not bump token_version.
- Logout, own email change, unlink and admin setUserEmail do not bump token_version.
- Move Cloudflare secrets from repository secrets to the production environment restricted to main.
- No admin route lists or unlinks a user's Google/Apple identities.
- OAuth start uses RL_LOGIN_USER 10/min per IP, below a class signing in at once; use a separate larger per-IP binding.
- Open Dependabot PRs bump dev-only sharp and undici.
- PBKDF2 100k is below current OWASP guidance (Workers maximum).
- POST /api/classes/leave reads no JSON body; require the JSON content type.
- Pin actions/checkout and actions/setup-node to commit SHAs.
- RL_EMAIL uses one key per IP (email:<IP>) at 20/min, shared by email/start, email/verify, password/forgot, password/reset and account/email. A whole school class behind one NAT address (the reason RL_LOGIN_IP is 120) can therefore complete only about 10 email-code sign-ins per minute. One pupil sending 20 requests a minute can block email-code sign-in and password resets for everyone on the school network until they stop. Password and Google/Apple sign-in still work. Consider a higher per-IP limit plus a per-mailbox key for email/start and email/verify.
- Rate limiters and Turnstile fail open silently when binding/secret missing; warn.
- Session cookie lacks __Host- prefix; readCookie takes first match.
- Username and confirmed email are separate per-username buckets for one account; also key on resolved account id.
- addAdmin and setUserPassword on other admins need no step-up or audit record.
- checkUsernames allows 200 names but D1 caps 100 bound params (functional).
- chooseAccount lacks used_at guard.
- cspReport reuses the RL_EMAIL binding but with a distinct csp:<IP> key, so CSP reports do not use up the email allowance. No change needed, but a dedicated binding would make the separation explicit.
- deploy.yml: scope CLOUDFLARE_API_TOKEN/ACCOUNT_ID to the two wrangler steps, not job-level env.
- join-fails rows in app_state never purged.
- listUsers LIKE without escaping % and _ (admin-only).
- oauthCallback's 303 Location can carry 4 values of up to 4000 characters, percent-encoded (up to about 36 KB each for multibyte input). This only affects the requester's own response, but capping user at about 1 KB and code/state at about 512 bytes would keep headers small.
- public/app.js: HTML-taking helper params (authCard sub, formSheet body, showLoginDetails intro, mountHeatmap intro, account banner) make a future XSS regression easy; escape inside or rename *Html.
- public/app.js:639 and 2096-2100: route-derived keys looked up on plain objects resolve prototype members (harmless text today); use Object.hasOwn or Map.
- public/app.js:734: prefs.size from localStorage interpolated unescaped (self-only); coerce with Number().
- public/privacy.html:14 loads /p/script.js with data-domain and without data-manual unlike other pages.
- resetPassword does not invalidate other outstanding reset tokens.
- setUserEmail comment and admin UI text claim admin-set email needs owner confirmation, but for teacher-made students accountsForEmail makes it usable immediately.
- src/admin.ts checkOcr follows any absolute .xlsx href; restrict to ocr.org.uk.
- src/admin.ts download reads arrayBuffer before checking MAX_FILE; check Content-Length and cap streamed bytes.
- src/index.ts ADMIN_CODE honoured whenever set; gate on LOCAL_DEV.
- src/log.ts EMAIL regex vs EMAIL_RE mismatch on quotes/angle brackets in local part.
- src/pages.ts:52: decodeURIComponent on admin-supplied sourceUrl throws on malformed escapes, 500 on /vocabulary pages (admin-only input); wrap in try/catch.
- src/security.ts cspReport logs line-number unvalidated; coerce to integer.
- src/xlsx.ts colIndex accepts unbounded column letters; reject above 16384.
- src/xlsx.ts inflate has no output cap; stream through a byte counter.
- verifyToken treats missing exp as unexpired and has no aud/iss.

Done in the same change: request-size caps everywhere (including `/p/event` and CSP reports), the `chooseAccount` single-use guard, equal timing for unknown usernames, purging old join counters, a random demo password, a lockfile resolved from registry.npmjs.org with sha512 hashes and a project `.npmrc`, the Cloudflare deploy token given only to the two steps that use it, and patched `undici` (7.30.2) and `sharp` (0.35.5), which Dependabot flagged. Both are used only by the local development server, never by the deployed Worker, whose only runtime dependency is `jose`; they are pinned with npm `overrides` so the deploy tool itself is unchanged.

Not changed (deliberate): logging out ends only that browser's session (signing out everywhere is a password change); `/api/auth/complete-signup` relies on the per-IP sign-up limit and the emailed code or Google/Apple proof rather than Turnstile; the login message that an email is shared by several accounts stays, because it tells parents to use a username.

Positive patterns: every teacher query is scoped by `teacher_id` (`ownClass`, `ownStudent`); all SQL uses bound parameters; the SPA escapes everything it renders with `esc()`; OAuth state is single-use and bound to the browser by cookie, with PKCE and nonce; sessions are re-read from the database on every request with a `token_version` for revocation; logs strip emails and tokens; the CI workflow has a read-only token and never runs fork code with secrets.

## 6. Coverage

31 coverage units: 13 covered, 17 with candidates (all independently decided), 1 blocked, 0 deferred. Companion files used: WEB-PROTOCOL-AND-AUTH.md, DATA-ISOLATION-AND-LIFECYCLE.md, CLIENT-SIDE.md, RESOURCE-EXHAUSTION-AND-AVAILABILITY.md, CLOUD-AND-DEPLOYMENT.md, SUPPLY-CHAIN-AND-RELEASE.md. Excluded as not present in source: AI and LLM, memory safety and binary, desktop and local IPC, RPC and messaging.

| Wave | Subsystem | Surface | Attack class | Result |
| --- | --- | --- | --- | --- |
| 1 | `.github/workflows` | deploy job | Untrusted code in a privileged workflow | covered |
| 1 | `package-lock.json` | resolved registry | Dependency source and namespace confusion | candidate |
| 1 | `public` | innerHTML rendering | DOM-based XSS | covered |
| 1 | `repository` | all tracked files | Obvious things | candidate |
| 1 | `src` | D1 prepared statements | Injection | covered |
| 1 | `src/account.ts` | POST /api/account/email and /auth/start?intent=link | Session fixation and invalidation | candidate |
| 1 | `src/admin.ts` | POST /api/admin/lists/import and cron checkOcr | Resource and file handling | covered |
| 1 | `src/admin.ts` | POST /api/admin/users/:id/delete | Retention and queued-work overrun | candidate |
| 1 | `src/auth.ts` | session cookie | Cryptography and secrets | covered |
| 1 | `src/http.ts` | readJson request bodies | Unbounded buffering and cardinality | candidate |
| 1 | `src/index.ts` | /api/rounds/:id, /answer, /override, /api/stats | Access control | covered |
| 1 | `src/index.ts` | GET /p/script.js | Chained vulnerabilities and trust boundaries | candidate |
| 1 | `src/index.ts` | POST /p/event | Unbounded buffering and cardinality | candidate |
| 1 | `src/index.ts` | cookie-authenticated POST/PATCH/PUT/DELETE /api/* | Ordinary CSRF | covered |
| 1 | `src/index.ts` | response caching | Cache deception and private-response caching | covered |
| 1 | `src/log.ts` | Workers Logs and console output | Analytics, logs, traces, and diagnostics as alternate readers | covered |
| 1 | `src/pages.ts` | GET /vocabulary, /sitemap.xml | Injection | covered |
| 1 | `src/security.ts` | POST /api/login and sign-up | Pre-authentication work imbalance | candidate |
| 1 | `src/signin.ts` | GET|POST /auth/callback/{provider} | OAuth/OIDC request and callback binding | covered |
| 1 | `src/signin.ts` | POST /api/auth/email/verify | Password reset and broader recovery | covered |
| 1 | `src/signin.ts` | resolve email proof to account | Account linking and identity collision | candidate |
| 1 | `src/teacher.ts` | /api/teacher/* | Access control | covered |
| 1 | `wrangler.jsonc` | vars and Worker secrets | Security-control precedence drift | blocked |
| 2 | `src/account.ts` | GET /api/email/verify | Account linking and identity collision | candidate |
| 2 | `src/account.ts` | GET|POST /api/classes/join, /api/classes/leave, /api/account/list | Business logic | candidate |
| 2 | `src/admin.ts` | POST /api/admin/users/:id/password|email|delete and /api/admin/admins | Access control | candidate |
| 2 | `src/index.ts` | POST /api/login username-or-email resolution | Account linking and identity collision | candidate |
| 2 | `src/signin.ts` | POST /api/auth/email/verify code attempts | Business logic | candidate |
| 2 | `src/signin.ts` | fragment bearer routes email-link, choose-account, complete-signup | Ordinary CSRF | candidate |
| 3 | `src/signin.ts` | POST /api/auth/email/start and sendVerification callers | Quota-accounting scope and reset gaps | candidate |
| 3 | `src/signin.ts` | POST /auth/callback/{provider} form body | Unbounded buffering and cardinality | candidate |

The final-clean critic returned no missing units.

## 7. Owner-observed configuration (28 November 2026)

Read-only checks of the live configuration, made by the owner, not by the audit agents:

- Worker secrets set: Apple and Google sign-in settings, `JWT_SECRET`, `TURNSTILE_SECRET` (names only). `LOCAL_DEV`, `MOCK_OIDC`, `ADMIN_CODE` and `TEACHER_CODE` are not set in production.
- TLS 1.0 and 1.1 refused; TLS 1.2 and 1.3 accepted. Plain HTTP redirects to HTTPS (301), including the old address.
- Headers on `/app`: HSTS (`max-age=300`, to be raised), `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff`, referrer and permissions policies, and the full CSP in report-only mode. `/api/*` answers are `no-store`.
- `workers.dev` is off; Workers Logs are on with invocation logs off.
- DNS: DMARC `p=reject`, SPF set. DNSSEC and CAA records are not yet set (planned).
- No `demo.student` account exists in production.
- All 114 locked npm packages match registry.npmjs.org byte for byte (read-only registry lookups).
