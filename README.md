# GCSE Greek

**Free vocabulary practice for OCR GCSE Classical Greek (J292).** Students learn every word on OCR’s Defined Vocabulary
Lists in short rounds that focus on the words they find hardest. Teachers set up classes and see exactly which words
each student knows.

**Use it at [gcsegreek.co.uk](https://gcsegreek.co.uk)** — it’s free, with nothing to install. This repository is the
complete source code of that site, published so that schools, teachers and IT staff can see exactly how it works and
how it looks after data.

- [For teachers](#for-teachers)
- [For schools, data protection officers and IT staff](#for-schools-data-protection-officers-and-it-staff)
- [How it’s built](#how-its-built)
- [Licence](#licence)

## For teachers

- **Both OCR lists**: exams up to summer 2027, and the new list for exams from summer 2028. Every accent and breathing
  has been checked, and a handful of errors in OCR’s spreadsheet are corrected ([data/VALIDATION.md](data/VALIDATION.md)).
- **Practice that adapts**: multiple choice while a word is new, then typed answers once a student knows it. Small
  spelling slips are allowed, and students can mark an answer right if it means the same thing (you’ll see that they did).
- **Classes**: add students by pasting their names. Each class has a dashboard showing who has practised, how many words
  each student knows well, the words the class finds hardest, and every answer in every round.
- **Your own word list**: correct a meaning, hide a word, or add your own, just for your classes.
- **Signing in**: give students a username and password, which needs no email or Google account, or add their school
  email so they can use “Continue with Google” or a code we email them. Students aged 13 or over can also make their own
  account and join your class with a code.

## For schools, data protection officers and IT staff

The short version is on **[gcsegreek.co.uk/security](https://gcsegreek.co.uk/security)**, with what we store about each
person in the [privacy notice](https://gcsegreek.co.uk/privacy). In summary:

| | |
| --- | --- |
| **Data we hold** | A name (first names or initials are fine), a username, practice results and, only if added, an email address. No dates of birth, addresses, photos or school names. |
| **Encryption** | HTTPS only (TLS 1.2 or newer, HSTS). The database is encrypted at rest (AES-256) by Cloudflare. No copies are kept anywhere else, and logs contain no personal data. |
| **Passwords** | Never stored: only a salted PBKDF2-SHA256 hash. Google, Apple and emailed codes are optional. |
| **Who sees what** | Teachers see only their own classes. Students see only their own practice. Checked on every request and by automated tests. |
| **Where** | Cloudflare (hosting, database in Western Europe, email). Google or Apple only if a person chooses to sign in with them. |
| **Analytics** | Usage is counted with [Quick Web Analytics](https://github.com/Zesty0wl/quick-web-analytics), our own open-source, cookieless analytics on Cloudflare, purely to see how the site is used. No names, usernames or IP addresses are kept, and it isn't used for anything else. |
| **No** | Adverts, tracking cookies, selling or sharing data, or profiling of children. |
| **Contact** | [neil@bzwrd.co.uk](mailto:neil@bzwrd.co.uk), including for a data processing agreement or help with a DPIA. |

Because the code is open, you can check any of this for yourself. Good places to start:

- [`src/security.ts`](src/security.ts): HTTPS, security headers, rate limits and the bot check
- [`src/auth.ts`](src/auth.ts) and [`src/signin.ts`](src/signin.ts): passwords, sessions, emailed codes, Google and Apple
- [`src/teacher.ts`](src/teacher.ts): every teacher query is limited to that teacher’s own classes and students
- [`test/privacy.test.js`](test/privacy.test.js): tests that try to reach another teacher’s data
- [`migrations/`](migrations): the complete database structure

The code was audited on 28 November 2026 with Cloudflare's open-source security-audit method. What we checked, what we
found and what we fixed is in [security-audit/2026-11-28](security-audit/2026-11-28/README.md).

Found a security problem? Please report it privately: see [SECURITY.md](SECURITY.md).

## How it’s built

A [Cloudflare Worker](https://developers.cloudflare.com/workers/) in TypeScript with a [D1](https://developers.cloudflare.com/d1/)
(SQLite) database, and a plain HTML, CSS and JavaScript front end with no build step. Every change runs the full test
suite before it is deployed. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) covers the code, the data, running it locally and
deploying.

Ideas, mistakes in the word lists and bug reports are welcome as [issues](../../issues). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

The code is licensed under the [GNU Affero General Public License v3.0](LICENSE): you can read, run and change it, and if
you run a modified copy for other people, you must share your changes under the same licence. OCR’s vocabulary lists are
© OCR and the fonts have their own licence; see [NOTICE.md](NOTICE.md). GCSE Greek is not affiliated with or endorsed by OCR.

Designed by [bzwrd](https://bzwrd.co.uk).
