# GCSE Greek — developer guide

How GCSE Greek works inside: the code, the data, testing and deploying. For what it is and how it protects data,
start with the [README](../README.md) and the [security page](https://gcsegreek.co.uk/security).

Multiple-choice practice for the **OCR GCSE Classical Greek (J292) Defined Vocabulary List, for assessment 2018–2027**
(`gcse_class_greek_dvl_rvl_v1.5.xlsx`, 409 entries). Teachers set up classes and add their students; students sign in, play rounds of 5/10/15/20 questions
(Greek shown, pick the English), and get a per-word strength heatmap.

> OCR's spreadsheets are © OCR and are **not in this repository**. `scripts/fetch_ocr_lists.sh` downloads them from OCR's
> [planning and teaching page](https://www.ocr.org.uk/qualifications/gcse/classical-greek-j292-from-2016/planning-and-teaching/)
> into `source/` (git-ignored) and checks their checksums; the tests that read them are skipped without them.
> `v1.5` is for exams up to summer **2027**; `v1.4` (despite the number) is the **new** list for exams from summer **2028**.
> New lists are imported in the app (see Admins), not by rebuilding.

Live at <https://gcsegreek.co.uk> (Cloudflare Worker + static assets + D1). The original address,
greek-to-english.bzwrd.co.uk, and www.gcsegreek.co.uk redirect there (301, same path).

## How the Greek is kept accurate

`scripts/build_vocab.py` turns the spreadsheet into `data/vocab.json` and `migrations/0002_seed_words.sql`, and
**fails the build** on any Greek it can't vouch for:

- Unicode NFC throughout (one precomposed code point per accented letter), no stray combining marks.
- Repairs encoding faults in the source: Cyrillic `А` in Ἀθῆναι etc., detached breathings on Ἑλλάς/Ἕλλην,
  spacing psili used as an elision mark, a stray breve.
- Rule checks on every word: one accent, breathings only where allowed, accent position/type against the
  rules of accentuation. Known-good exceptions (καίπερ, ὥστε, πόλεως…) are listed with reasons.
- Six genuine errors in the source are corrected, each keyed to its spreadsheet row with a reason (ἀρχή, αὐτός, ἐπί,
  ἑσπέρα, τιμή, φημί). See `data/VALIDATION.md`.

Also: `scripts/verify_wiktionary.py` checks every form against Wiktionary (all 819 confirmed or hand-reviewed), and
`scripts/check_font_coverage.py` checks the self-hosted Gentium Book Plus has a real glyph for every character used,
so a browser never falls back to another font mid-word. Synthetic bold/italic is disabled for Greek.

## Multiple choice and typed answers

Each question is chosen per word from the student's own record (`questionKind` in `src/quiz.ts`): multiple choice
while a word is new or still being learnt; a **typed English answer** once it has been answered right at least twice,
is at 60%+ strength and was right last time. A wrong typed answer lowers the strength, so the word drops back to
multiple choice. Glosses that can't be typed (e.g. ἆρα "[introduces a question]") are always multiple choice.

Typed answers are marked by `src/answers.ts`: any one meaning of the gloss counts; bracketed parts are optional;
"I/to/the", plurals and British/American spelling are ignored; longer words allow one or two typos, short words
none, and a slip is never accepted if it is exactly another word's meaning. After a wrong typed answer the student
can press **I was right**; it counts as correct and shows as *self-marked* in round reviews (including the teacher's).
`test/answers.test.js` checks every meaning of every word is accepted as written.

## Teachers, classes and students

The app is teacher-centred. A **teacher signs up** (`#/register`; needs `TEACHER_CODE` if that secret is set, otherwise
anyone can) and gets three tabs:

- **My classes** — a card per class with average words strong, a mastery bar, who practised this week, rounds and
  accuracy. Create and rename classes (e.g. when the school year moves on); a class can be deleted once it's empty.
  Each class page shows its students, who hasn't practised this week, class activity, the words it finds hardest and
  a **Word map** (class heatmap). A student's page has their stats, struggling words, score history, heatmap and every
  round's answers, plus **Edit details** (name, username, move class), **Set a new password** and **Remove student**
  (deletes the account and all its history).
- **Word list** — the teacher's own copy of the vocabulary (below).
- **Try it** — the student view, so the teacher can play rounds themselves.

**Students never sign themselves up.** The teacher types their names (one per line, or pasted from a spreadsheet),
gets a suggested username and password for each (editable; names in Greek script are transliterated), and creates
the accounts. Every row is checked before any account is made. The login details are then shown once, with
**Print login slips** and **Copy**: passwords are stored only as hashes, so later the teacher sets a new one
instead. A new password ends the student's existing sessions (`users.token_version`).

### Students without a teacher

Students aged 13 or over can sign up themselves (`#/student-signup`, `src/account.ts`): first name, username,
password, the summer they sit the exam (picks their word list), optional email. Their account is theirs
(`users.own_account = 1`). To join a teacher, the **student** enters the class's join code (`classes.join_code`,
off until the teacher turns it on) after being told the teacher will see their practice history; a teacher can
never pull an existing account into a class. Once in a class a teacher can see their progress and move them between
classes, but not rename them, set their password or delete the account (they reset their own password by email): "remove" only takes them out of the
class, and deleting a teacher releases these students. Students leave classes and delete their own accounts from
their account page. Ten wrong join codes block further attempts for an hour.

**Signing in:** with a username, or with an email its owner has confirmed (if one confirmed email belongs to
several accounts, e.g. a parent's for two children, the username is needed). Teachers sign up with their email,
which becomes their username; teachers without a confirmed email see a prompt to add one. Students keep usernames
(login slips), with an optional email. Admins can set anyone's email from Accounts; it's only used once confirmed.

Email (Cloudflare Email Service, the `send_email` binding `EMAIL`) is only used to confirm an address and reset a
forgotten password; without the binding these features are hidden. Tokens are single-use and only their hash is
stored. The privacy notice is `public/privacy.html`.

### Privacy between teachers

Each teacher's area is private. Every student belongs to one teacher (`users.teacher_id`) and one of their classes
(`users.class_id`), and every query in `src/teacher.ts` is limited to the signed-in teacher; anything of another
teacher's is a 404, as if it didn't exist. `test/privacy.test.js` tries every teacher route against another teacher's
classes, students and rounds. Usernames are site-wide (they're how everyone signs in), so the only thing one teacher
can learn about another is that a username is already taken.

### Word lists

There can be several official lists (`word_lists`, with `list_words` saying which words are on which): today
OCR's list for exams up to summer 2027 and, once imported, the one for exams from summer 2028. A teacher picks
a published list when creating a class (`classes.list_id`), and it never changes after that. **Copy class** makes
a new class (new name, any list) and moves the chosen students into it, optionally deleting the emptied old class.
A word that is identical on two lists (same Greek, meaning and type) is one word, so students keep their
progress on it when they move list.

Each teacher also has their own view of the lists, so one teacher's changes never reach another teacher's
students. Edits and removals of an official word are stored per teacher in `word_overrides` (NULL = as in the
OCR list; they apply on every list the word is on), and **Undo my changes** goes back to the OCR entry; words a
teacher adds belong to them and to the list they added them to (`words.teacher_id`, ids from 100000 so official
lists can grow underneath). The `vocab(t, l)` CTE in `src/data.ts` builds the words a teacher's students see on a
list, and every query that shows or marks a word uses it.

Edits run through `src/greek.ts` (a port of the build-time checker, kept in step by `test/greek.test.js`): lookalike
Latin/Cyrillic letters and stray marks are rejected; accent/breathing rule breaks are warnings the teacher can
override. Every change is logged in `vocab_edits` and shown (to that teacher only) as the word's change history.
Removed words stay in the database so past rounds and stats stay intact.

## Admins

Admins (`users.is_admin`) run the service and nothing else: they have no classes, can't use any teacher route
(`requireTeacher` refuses them), and are left out of every teacher and usage figure. (In the database an admin is
role `teacher` with `is_admin = 1`; changing `role`'s CHECK would mean rebuilding `users`, whose cascades would wipe
rounds and classes.) Their top bar is **Overview · Usage · Accounts · Word lists**:

- **Overview** — teachers, students and classes, who practised this week, rounds and answers, activity per day,
  and a table of teachers (classes, students, activity).
- **Usage** — who used the site in the last 7, 30 or 90 days and how often: people active each day, how often people
  come back (most days / every week / now and then / not at all), and per person a strip of the days they were active,
  visits, rounds, practice time, accuracy and when they were last seen. Visits are recorded by `requireUser`
  (`users.last_seen_at`, `user_days`; at most one write per person every 5 minutes, a new visit after 30 minutes away);
  days before that was recorded come from finished rounds.
- **Accounts** — every account, searchable and filterable by role or teacher: set a new password, delete an account,
  and **Add an admin** (a separate admin login; teachers are never turned into admins). Deleting a teacher deletes their classes and students too, so it needs the
  username typed to confirm. Admins can't delete or demote themselves.
- **Word lists** — import OCR's spreadsheet (from OCR's site, a link or an upload). `src/xlsx.ts` reads the .xlsx
  and `src/vocabImport.ts` runs the same repairs, known-error fixes and accent checks as `scripts/build_vocab.py`
  (importing v1.5 reproduces `data/vocab.json` exactly; `test/import.test.js`). The result is a **draft**: anything
  flagged must be corrected, confirmed or left out before **Publish**. Then teachers can choose it for a class.
- A weekly cron (Mondays 07:00 UTC, `wrangler.jsonc`) and a **Check now** button look at OCR's teaching-resources
  page for vocabulary spreadsheets and flag any not yet imported (matched by file checksum).

To create an admin account: `node scripts/create_admin.mjs <username> "<Name>" > admin.sql`, then
`npx wrangler d1 execute greek-vocab --remote --file admin.sql`. The password is written to `.admin-password`
(gitignored, owner-only); sign in and change it on the account page (select your initial, top right). After that,
add further admins from the Accounts page. `ADMIN_CODE` in `.dev.vars` lets tests sign up admins
locally; never set it in production.

A demo student with ~3 weeks of synthetic practice can be (re)created in a teacher's class with
`DEMO_TEACHER=eleni DEMO_CLASS="Demo class" node scripts/seed_demo.mjs > demo.sql && npx wrangler d1 execute greek-vocab --local --file demo.sql`
(username `demo.student`, with a random password printed when the script runs; see the script header for options).

## Layout

| Path | What |
|---|---|
| `src/index.ts` | Worker entry: teacher sign-up, sign-in and student routes (rounds, answers, stats) |
| `src/teacher.ts` | teacher routes: classes (incl. copying), adding and managing students, progress, the teacher's word lists |
| `src/admin.ts` | admin routes: site overview, all accounts, importing/reviewing/publishing word lists, the OCR check |
| `src/xlsx.ts`, `src/vocabImport.ts` | reading an .xlsx in the Worker; turning OCR's spreadsheet into checked entries |
| `src/greek.ts` | Greek normalisation and accent/breathing checks for edits |
| `src/data.ts`, `src/http.ts` | shared queries (incl. the per-teacher `vocab` CTE); request helpers, signed-in user and access checks |
| `src/auth.ts` | PBKDF2 password hashing, HS256 JWT in an HttpOnly cookie |
| `src/quiz.ts` | word selection (smart/weakest/new/random), question type, distractors, strength score |
| `src/answers.ts` | marking typed English answers |
| `public/index.html`, `landing.css` | the public landing page at `/` (static, indexable; JSON-LD, Open Graph, FAQ) |
| `public/app.html` | the app itself, at `/app` (hash routes, `noindex`); `app.js`, `styles.css` |
| `public/robots.txt`, `sitemap.xml`, `404.html`, `og.png`, `img/` | search engines, sharing preview, real 404s, landing screenshots |
| `migrations/` | D1 schema + generated word seed |
| `test/` | Greek checker unit tests; end-to-end API, teacher and teacher-privacy tests against a running server |
| `scripts/seed_demo.mjs` | synthetic demo student for trying out the teacher dashboard |
| `scripts/create_admin.mjs` | SQL for an admin account (random password to `.admin-password`) |

Strength per word = smoothed overall accuracy blended with accuracy over the last five attempts (the recent part
weighs up to half as evidence builds, so "strong" needs a couple of right answers in a row). "Smart" rounds weight
unseen and weak words. Wrong answers are drawn from the same part of speech and never share a meaning with the right answer.

## The landing page and search

`/` is a static landing page written for search engines and first-time visitors; the app is at `/app`. The Worker
handles `/` first (`run_worker_first`): anyone with a valid session is sent straight to `/app`, everyone else
(including Google) gets the landing page. Old links like `/#/heatmap` are forwarded to `/app#/heatmap`. Unknown
paths are real 404s (`not_found_handling: "404-page"`), so Google never sees soft-404 copies of the home page.
The screenshots in `public/img/` are of a fictional local demo class; `og.png` is the 1200×630 sharing preview.
When pages are added, list them in `sitemap.xml`.

## Public vocabulary pages

`src/pages.ts` renders `/vocabulary` (every published list), `/vocabulary/<slug>` (every word, grouped by letter,
searchable) and `/vocabulary/<slug>/changes` (new, changed and removed words against the previous list), plus
`/sitemap.xml`, straight from the published lists — so a newly published list gets its pages automatically. Each page
says plainly where the list comes from (OCR's planning and teaching page and the exact spreadsheet imported), what
was corrected and what was added (word types), and that the site isn't affiliated with OCR. Only official words are
shown, never a teacher's edits. A list's address (`word_lists.slug`) is fixed the first time it's needed, so renaming
a list never breaks links. To take the pages down, remove the `/vocabulary` route in `src/index.ts`.

## Analytics

[Quick Web Analytics](https://analytics.riffology.co) (self-hosted on Cloudflare, cookieless) for `gcsegreek.co.uk`. The
script and events go through the Worker (`/p/script.js` → `/t.js`, `/p/event` → `/e`) so ad blockers don't hide real
visits. The tracker runs in manual mode with outbound-link and download tracking off. `public/analytics.js` holds the
helpers; the app reports route templates only (`/app/class`, never `/app/class/95`), counts in bands, and no names,
usernames or ids. Admins aren't tracked, and the tracker ignores localhost. Events: Try a word, Signup click, Sign in
click (landing); Signup, Login, Class created, Class copied, Students added, Login slips printed, Round finished,
Practise mistakes, Password reset, Student removed, Word edited (app); 404. Every event name shows on the dashboard
automatically (no goals to set up).

## Signing in

`src/signin.ts` (design follows PPFL's passwordless sign-in). Everyone can sign in with:

- **A username and password**, as before. Existing passwords are never cleared or forced to change.
- **An emailed code** (6 digits, plus a link with the same effect): `POST /api/auth/email/start`, then
  `/api/auth/email/verify` with the code or the link token. Codes last 15 minutes, work once, allow 5 wrong guesses
  (each guess uses up a try before the code is compared, in one statement, so guesses sent together can't get more),
  and only their hashes are stored. At most 5 codes an hour go to one inbox, counted per mailbox (`login_codes.mailbox`:
  lower case, no `+tag`, no dots for Gmail) in the same statement that adds the code. The link opens
  `/app#/email-link/<token>`, which shows the address it signs in as and needs a click, so mail scanners that open
  links can't use it up.
- **Google or Apple** (`/auth/start/<provider>` → `/auth/callback/<provider>`): authorization code flow with state
  tied to the browser by a cookie, a nonce, and PKCE for Google. Apple posts its answer, which the Worker turns into a
  GET on this site so the `SameSite=Lax` cookies come with it. Only the provider's account ID and email are kept
  (`user_identities`). A provider is offered only when all its settings are present.

**Which account an email signs in to:** one whose owner confirmed that address, or a student made by their teacher
whose teacher gave them that address (`users.email`, set when adding students or on the student's page). An address
someone typed but never confirmed never matches, so nobody can sign up with another person's email and wait for them.
A teacher-given address doesn't sign straight in the first time: the person sees the account, with its teacher and
class, and chooses it, or makes their own account instead (`/api/auth/choose-new`), because anyone can sign up as a
teacher and type any address. After that the address is confirmed and signs straight in. When several accounts share
an address (a parent's, for two children) the person picks one. Google/Apple also link themselves to that account the
first time. On the account page people can link or remove them (removing needs another way in). A teacher or an admin
changing a teacher-made student's email removes linked Google/Apple accounts and signs the student out.

**Changes that need a recent sign-in** (15 minutes): adding, changing or removing the email, connecting or removing
Google/Apple, setting a first password and deleting an account. With a password, typing it again counts
(`POST /api/account/reauth` issues a fresh session); without one, the person signs out and back in.

**Confirming an email** (`/app#/email/confirm/<token>`, from the email) needs a button press, which posts the token
to `/api/email/verify`. Links in older emails (`GET /api/email/verify?token=…`) only forward to that page.

**New people** prove an email (code, Google or Apple), then `/app#/complete-signup/<token>` asks teacher or student
(13+, word list) and their name. These accounts have no password (`password_hash = ''`, which never matches); they can
add one from the account page within 15 minutes of signing in, and the same recent sign-in replaces the password when
a student deletes their own account.

**Settings** (Worker secrets, apart from the public IDs):

| Setting | What |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth client (web). Redirect URI `https://gcsegreek.co.uk/auth/callback/google`; scopes `openid email profile`. |
| `APPLE_SERVICES_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Sign in with Apple: Services ID with return URL `https://gcsegreek.co.uk/auth/callback/apple`, team `8352865GK4`, and a Sign in with Apple key (`.p8` contents; `\n` escapes are fine). Register `hello@gcsegreek.co.uk` with Apple's private email relay so codes reach "Hide My Email" addresses. |

The tests run Google and Apple against a stand-in server (`test/oidc-mock.js`) that signs real tokens: `.dev.vars`
needs `MOCK_OIDC=http://127.0.0.1:8790` plus test values for the settings above (see the workflow). With `LOCAL_DEV=1`
the email-code answer includes the code, for the tests; that never happens on Cloudflare.

## Security

`src/security.ts`, wired in by `src/index.ts`. Audited on 28 November 2026 with Cloudflare's security-audit skill:
see [security-audit/2026-11-28/](../security-audit/2026-11-28/README.md).

- **HTTPS only.** Cloudflare's *Always Use HTTPS* and a TLS 1.2 minimum are on for the zone, and the Worker also
  redirects any plain-http request (301 for page loads, 308 otherwise) and always sets `Secure` on the session cookie.
- **Headers on every response:** `X-Frame-Options: DENY` plus `frame-ancestors 'none'` (no framing), `nosniff`,
  `Referrer-Policy`, `Permissions-Policy`, and HSTS (`max-age` starts at 300 seconds; raise it once the site has run
  on https only for a while). Pages also get a full Content-Security-Policy in **report-only** mode: browsers post
  what it would block to `/p/csp`, which logs it as `csp-report` in Workers Logs. The inline scripts on `/`, `/404`,
  `/privacy` and the `/vocabulary` pages are the known reports; move them into files before enforcing it.
- **Rate limits** (Workers Rate Limiting, `ratelimits` in `wrangler.jsonc`): sign-in per account tried (10 a minute;
  passwords and emailed codes have separate key prefixes, so a typed username can't spend another kind's allowance)
  and per IP address (120 a minute, so a school class on one address is fine, and also used for starting Google/Apple
  sign-in and checking codes), sign-ups per IP (20 a minute), and emails per IP (20 a minute). At most 5 confirmation
  emails an hour per account and per address, at most 5 sign-in codes an hour per inbox, and at most 2,000 emails a
  day for the whole site (`app_state` key `emails-sent`), so nobody can use the site to send mail by the thousand.
  Wrong class join codes: 10 an hour per student, counted atomically (`bumpCounter`).
- **Request sizes:** JSON bodies up to 64 KB (256 KB for a pasted class list, about 7 MB for an admin's spreadsheet
  upload), the Apple sign-in form up to 16 KB, CSP reports 16 KB and analytics events 4 KB. Larger requests get a 413
  before they are read into memory (`readBodyText`).
- **Turnstile** on teacher and student sign-up (widget "GCSE Greek sign-up"; `TURNSTILE_SITE_KEY` in `wrangler.jsonc`,
  `TURNSTILE_SECRET` as a Worker secret). It is off unless both are set, so local development and the tests run without it.
- **Requests that change something** must send `Content-Type: application/json` exactly, and if a browser sends an
  `Origin`, it must be this site's.
- **Changing `JWT_SECRET` without signing anyone out:** set the current value as `JWT_SECRET_PREVIOUS` and a new
  `JWT_SECRET` (both Worker secrets). New sessions use the new secret and existing ones keep working until they
  expire; delete `JWT_SECRET_PREVIOUS` after 30 days.
- Passwords are PBKDF2-SHA256 (100,000 iterations, the Workers maximum) with a salt per user. D1 encrypts all data
  at rest. Existing passwords are never cleared or forced to change.

## Local development

```sh
npm install
python3 -m pip install openpyxl        # only needed to rebuild the word list
scripts/fetch_ocr_lists.sh             # OCR's spreadsheets into source/ (needed by build:vocab and some tests)
npm run build:vocab                    # regenerate data + seed from the spreadsheet
npm run db:migrate:local
printf 'JWT_SECRET=%s\nLOCAL_DEV=1\n' "$(openssl rand -base64 48)" > .dev.vars   # LOCAL_DEV: plain http, no https redirect
npm run dev                            # http://127.0.0.1:8787
npm test                               # with the dev server running
```

## Deploy

**Pushing to `main` deploys.** `.github/workflows/deploy.yml` typechecks and runs every test against a local copy
of the Worker (fresh database, all migrations); if they pass, it applies D1 migrations to production and runs
`wrangler deploy`. Pull requests run the tests only. The workflow needs two repository secrets,
`CLOUDFLARE_API_TOKEN` (a token limited to this account's Workers, D1 and the gcsegreek.co.uk zone) and
`CLOUDFLARE_ACCOUNT_ID`. Secrets on Cloudflare itself (`JWT_SECRET`, `TURNSTILE_SECRET`) aren't touched by deploys.

Deploying by hand still works:

Secrets live only on Cloudflare (`wrangler secret put`, piping the value in rather than typing it into a command).
Teacher sign-up is open (since 2026-10-07); setting `TEACHER_CODE` would make it invite-only again. Turnstile and a
hidden form field catch bots.

```sh
export CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=...
npm run deploy     # applies D1 migrations remotely, then deploys (secrets on Cloudflare are kept)
```

If the word list changes, rebuild and add the changes as a **new** migration (applied migrations don't re-run).
