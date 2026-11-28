# Security audit, 28 November 2026

On 28 November 2026 we audited the whole of GCSE Greek's code for security problems, fixed everything the audit raised,
and published the results here so that schools, IT staff and data protection officers can see what was checked and
what was found.

## In short

- **Method:** Cloudflare's open-source [security-audit method](https://github.com/cloudflare/security-audit-skill), run
  in full on the complete source code at commit `ec8f57f`.
- **Result:** no vulnerability was confirmed. 17 possible problems were investigated in depth. 4 were ruled out; 13
  were credible enough that we fixed them the same day, with an automated test for each.
- **No personal data was touched.** The audit read the source code only. It did not test the live site, and no real
  accounts were used.

## What was checked

The audit mapped every way into the service and every place where one person's access ends and another's begins:
signed-out visitors, students their teacher created, students with their own account, teachers and administrators. It
then checked each area against the kinds of attack that apply to it:

| Area | What was checked | Result |
| --- | --- | --- |
| Who can see what | Can a student see another student's work, or a teacher another teacher's class? Every teacher, student and admin route. | Held |
| Signing in | Passwords, sessions, emailed codes and links, Google and Apple sign-in, password resets, linking accounts. | 7 leads, all fixed |
| Emails | Confirmation and sign-in emails: who can trigger them, how many, and to whom. | 1 lead, fixed |
| Web pages | Cross-site scripting, clickjacking, cross-site request forgery, caching of private pages. | Held |
| Database | SQL injection, deleting accounts and what happens to related data. | 1 lead, fixed |
| Abuse and overload | Oversized requests, rate limits, counters that many requests at once could get around. | 4 leads, all fixed |
| Logs and analytics | Whether personal data reaches logs or analytics. | Held |
| Build and deploy | The automated test and deploy pipeline, third-party packages, secrets. | Tidied up (see below) |
| Hosting settings | HTTPS and TLS versions, security headers, which secrets are set, DNS records. | Checked by hand (see REPORT.md section 7) |

Each possible problem was judged by a separate reviewer that hadn't raised it, and every record was then checked again
by another fresh reviewer before this report was written.

## What we fixed

| Problem the audit raised | What changed |
| --- | --- |
| Someone using a computer left signed in could add their own email, Google or Apple account as a way back in | Adding or removing a way to sign in now needs the password again, or a sign-in in the last 15 minutes |
| A self-registered "teacher" could type someone else's school email onto a student account, so that person's first Google sign-in landed in it | The first time a teacher-given email is used, the person sees whose class the account is in and chooses it, or makes their own account instead |
| A mail scanner opening a confirmation link would confirm the email | Confirming now needs a button press |
| A forwarded sign-in link didn't say which account it signs in to | The page now shows the email address before you continue |
| A username that is someone else's email could block them from signing in with their email and password | Sign-in now also tries the account whose owner confirmed that email |
| An admin changing a student's email left old sessions working | Changing it now signs the student out everywhere, as it already did for teachers |
| Deleting a teacher could fail if a student who joined their class had practised the teacher's own words | Fixed, so data can always be deleted on request |
| Typing a crafted username could stop a school's network using Google sign-in for a minute (and a large class could hit the limit on its own) | Each kind of sign-in now has its own limit, sized for a whole class |
| Many requests at once could get more than 5 guesses at an emailed code, or more than 10 at a class join code | Each guess is now counted before it is checked, in a single database step |
| One inbox could be sent many sign-in codes using address variations such as `name+1@` | Limits now count per inbox, and the whole site sends at most 2,000 emails a day |
| Requests of any size were read into memory | Every request now has a size limit |

The build pipeline was also tidied up: packages now come straight from the public npm registry with strong checksums,
and the deploy credentials are given only to the two steps that need them. Two packages used only by the local
development server (never by the live site) were updated to versions without known vulnerabilities.

## How the fixes were checked

Each fix has an automated test in [`test/hardening.test.js`](../../test/hardening.test.js). We ran those tests against
the code from before the fixes, and they failed there for the reasons the audit predicted. Only the emailed-code race
couldn't be reproduced locally, because it depends on timing on Cloudflare's servers. With the fixes, the full suite
of 82 tests passes, and it runs automatically before every change goes live.

## Limits

- **No live testing.** The audit worked from the code. Some questions depend on how Cloudflare behaves in production,
  for example memory limits and rate-limit counting. Those are listed with a safe way to check each one in
  [NEEDS-VALIDATION.md](NEEDS-VALIDATION.md).
- **"Confirmed" means demonstrated.** The method only calls something a confirmed vulnerability after reproducing it in
  a locked-down test environment. That environment wasn't available on the machine used, so every lead is recorded as
  "needs validation" rather than confirmed, even where our own tests later showed the problem. We fixed them all
  anyway.
- **One audit isn't proof of no bugs.** It is a careful, documented look at a point in time. We'll repeat it after
  major changes.
- **Still to do:** a longer HSTS lifetime and an enforced Content Security Policy once the trial period ends, plus
  DNSSEC and CAA records for the domain.

## The files

| File | What it is |
| --- | --- |
| [REPORT.md](REPORT.md) | The full technical report: method, coverage, every lead, rejected claims, hardening notes and hosting checks |
| [NEEDS-VALIDATION.md](NEEDS-VALIDATION.md) | Every lead in detail: the code path, evidence, what couldn't be checked, and how to check it |
| [FINDINGS-DETAIL.md](FINDINGS-DETAIL.md) | Reproductions of confirmed findings (none in this run) |
| [findings.json](findings.json) | All 17 records in the method's machine-readable format |
| [coverage-ledger.json](coverage-ledger.json) | The 31 areas checked, with what each check looked at and concluded |
| [architecture.md](architecture.md) | The map of the service the audit worked from |
| [run-metadata.json](run-metadata.json) | When, what commit, which profile, and how the run went |

Questions, or a security problem to report? Email [neil@bzwrd.co.uk](mailto:neil@bzwrd.co.uk), or see
[SECURITY.md](../../SECURITY.md).
