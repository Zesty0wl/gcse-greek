// Admin routes: site-wide usage, every account, and the word lists teachers choose from.
//
// Admins (users.is_admin) run the service: they have no classes or students of their own and are
// left out of every teacher and usage figure. These routes are the only place anyone can see
// across teachers' areas.
import { hashPassword } from "./auth";
import { checkEntry } from "./greek";
import { EMAIL_RE, sendVerification } from "./account";
import { HttpError, MIN_PASSWORD, USERNAME, USERNAME_RULE, batchWithRetry, json, readJson, requireAdmin, type Env } from "./http";
import { POS_FILTERS } from "./quiz";
import { importSpreadsheet, markDuplicates, partOfSpeech, type ImportedEntry } from "./vocabImport";

const DAY = 86_400_000;
/** OCR's page for GCSE Classical Greek teaching resources, where the vocabulary lists are published. */
export const OCR_PAGE = "https://www.ocr.org.uk/qualifications/gcse/classical-greek-j292-from-2016/planning-and-teaching/";
const MAX_FILE = 5_000_000;
/** Official words added by an import get ids below this; teachers' own words start here. */
const OWN_WORD_IDS_FROM = 100_000;

// ---------- Dashboard ----------

async function overview(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env);
  const since7 = new Date(Date.now() - 7 * DAY).toISOString();
  const since28 = new Date(Date.now() - 28 * DAY).toISOString();
  const [totals, activity, teachers, lists, ocr] = await Promise.all([
    env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM users WHERE role = 'teacher' AND is_admin = 0) AS teachers, " +
        "(SELECT COUNT(*) FROM users WHERE role = 'student') AS students, (SELECT COUNT(*) FROM classes) AS classes, " +
        "(SELECT COUNT(DISTINCT r.user_id) FROM rounds r JOIN users u ON u.id = r.user_id AND u.role = 'student' WHERE r.completed_at >= ?1) AS active7, " +
        "(SELECT COUNT(*) FROM rounds WHERE completed_at >= ?1) AS rounds7, (SELECT COALESCE(SUM(size), 0) FROM rounds WHERE completed_at >= ?1) AS answers7, " +
        "(SELECT COUNT(*) FROM rounds WHERE completed_at IS NOT NULL) AS rounds, (SELECT COALESCE(SUM(size), 0) FROM rounds WHERE completed_at IS NOT NULL) AS answers, " +
        "(SELECT COUNT(*) FROM users WHERE created_at >= ?1 AND is_admin = 0) AS newAccounts7",
    )
      .bind(since7)
      .first(),
    env.DB.prepare(
      "SELECT substr(completed_at, 1, 10) AS day, COUNT(*) AS rounds, COUNT(DISTINCT user_id) AS people, SUM(correct) AS correct, SUM(size) AS questions " +
        "FROM rounds WHERE completed_at >= ? GROUP BY day ORDER BY day",
    )
      .bind(since28)
      .all(),
    env.DB.prepare(
      "SELECT t.id, t.username, t.display_name AS displayName, t.is_admin AS isAdmin, t.created_at AS createdAt, " +
        "(SELECT COUNT(*) FROM classes c WHERE c.teacher_id = t.id) AS classes, " +
        "(SELECT COUNT(*) FROM users s WHERE s.teacher_id = t.id) AS students, " +
        "(SELECT COUNT(DISTINCT r.user_id) FROM rounds r JOIN users s ON s.id = r.user_id WHERE s.teacher_id = t.id AND r.completed_at >= ?1) AS active7, " +
        "(SELECT COUNT(*) FROM rounds r JOIN users s ON s.id = r.user_id WHERE s.teacher_id = t.id AND r.completed_at >= ?1) AS rounds7, " +
        "(SELECT MAX(r.completed_at) FROM rounds r JOIN users s ON s.id = r.user_id WHERE s.teacher_id = t.id) AS lastActive " +
        "FROM users t WHERE t.role = 'teacher' AND t.is_admin = 0 ORDER BY lastActive IS NULL, lastActive DESC, t.display_name COLLATE NOCASE",
    )
      .bind(since7)
      .all(),
    listSummaries(env),
    env.DB.prepare("SELECT value FROM app_state WHERE key = 'ocr_check'").first<{ value: string }>(),
  ]);
  return json({ totals, activity: activity.results, teachers: teachers.results, lists, ocr: ocr ? JSON.parse(ocr.value) : null });
}

// ---------- Usage ----------

const USAGE_PERIODS = [7, 30, 90];
/** Minutes counted for one round at most (a round left open overnight isn't hours of practice). */
const MAX_ROUND_MINUTES = 30;

/**
 * Who used the site in the last 7, 30 or 90 days, and how often: per person, the days they were active
 * (visits recorded by requireUser, plus finished rounds from before that was recorded), visits, rounds and
 * practice time; per day, how many students and teachers were active.
 */
async function usage(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env);
  const asked = Number(new URL(request.url).searchParams.get("days"));
  const days = USAGE_PERIODS.includes(asked) ? asked : 30;
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * DAY).toISOString();
  const fromDay = from.slice(0, 10);
  const minutes = `SUM(MIN((julianday(completed_at) - julianday(started_at)) * 1440, ${MAX_ROUND_MINUTES}))`;
  const [people, visitsByDay, roundsByDay, activeDays] = await Promise.all([
    env.DB.prepare(
      "SELECT u.id, u.username, u.display_name AS displayName, u.role, u.is_admin AS isAdmin, u.created_at AS createdAt, " +
        "u.own_account AS ownAccount, u.last_seen_at AS lastSeen, t.display_name AS teacherName, c.name AS className, " +
        "COALESCE(v.days, 0) AS daysActive, COALESCE(v.visits, 0) AS visits, COALESCE(r.rounds, 0) AS rounds, " +
        "COALESCE(r.questions, 0) AS questions, COALESCE(r.correct, 0) AS correct, COALESCE(r.minutes, 0) AS minutes " +
        "FROM users u LEFT JOIN users t ON t.id = u.teacher_id LEFT JOIN classes c ON c.id = u.class_id " +
        "LEFT JOIN (SELECT user_id, COUNT(*) AS days, SUM(visits) AS visits FROM user_days WHERE day >= ?1 GROUP BY user_id) v ON v.user_id = u.id " +
        `LEFT JOIN (SELECT user_id, COUNT(*) AS rounds, SUM(size) AS questions, SUM(correct) AS correct, ${minutes} AS minutes ` +
        "FROM rounds WHERE completed_at >= ?2 GROUP BY user_id) r ON r.user_id = u.id " +
        "WHERE u.is_admin = 0 ORDER BY daysActive DESC, u.last_seen_at DESC",
    )
      .bind(fromDay, from)
      .all<{ id: number }>(),
    env.DB.prepare(
      "SELECT d.day, SUM(u.role = 'student') AS students, SUM(u.role = 'teacher') AS teachers, SUM(d.visits) AS visits " +
        "FROM user_days d JOIN users u ON u.id = d.user_id AND u.is_admin = 0 WHERE d.day >= ? GROUP BY d.day",
    )
      .bind(fromDay)
      .all<{ day: string; students: number; teachers: number; visits: number }>(),
    env.DB.prepare(`SELECT substr(completed_at, 1, 10) AS day, COUNT(*) AS rounds, ${minutes} AS minutes FROM rounds WHERE completed_at >= ? GROUP BY day`)
      .bind(from)
      .all<{ day: string; rounds: number; minutes: number }>(),
    env.DB.prepare("SELECT d.user_id AS userId, d.day FROM user_days d JOIN users u ON u.id = d.user_id AND u.is_admin = 0 WHERE d.day >= ? ORDER BY d.day")
      .bind(fromDay)
      .all<{ userId: number; day: string }>(),
  ]);
  const active = new Map<number, string[]>();
  for (const a of activeDays.results) active.set(a.userId, [...(active.get(a.userId) ?? []), a.day]);
  const rounds = new Map(roundsByDay.results.map((r) => [r.day, r]));
  const visits = new Map(visitsByDay.results.map((v) => [v.day, v]));
  const daily = Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.parse(from) + i * DAY).toISOString().slice(0, 10);
    const v = visits.get(day);
    const r = rounds.get(day);
    return { day, students: v?.students ?? 0, teachers: v?.teachers ?? 0, visits: v?.visits ?? 0, rounds: r?.rounds ?? 0, minutes: Math.round(r?.minutes ?? 0) };
  });
  return json({
    days,
    from: fromDay,
    daily,
    people: people.results.map((p) => ({ ...p, active: active.get(p.id) ?? [] })),
  });
}

// ---------- Accounts ----------

async function listUsers(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env);
  const params = new URL(request.url).searchParams;
  const q = (params.get("q") ?? "").trim();
  const role = params.get("role") ?? "";
  const teacherId = Number(params.get("teacher")) || null;
  const { results } = await env.DB.prepare(
    "SELECT u.id, u.username, u.display_name AS displayName, u.role, u.is_admin AS isAdmin, u.created_at AS createdAt, " +
      "u.own_account AS ownAccount, u.email, (u.email_verified_at IS NOT NULL) AS emailConfirmed, " +
      "u.password_hash != '' AS hasPassword, (SELECT group_concat(provider, ' ') FROM user_identities WHERE user_id = u.id) AS providers, " +
      "u.teacher_id AS teacherId, t.display_name AS teacherName, c.name AS className, " +
      "(SELECT MAX(completed_at) FROM rounds WHERE user_id = u.id) AS lastActive, " +
      "(SELECT COUNT(*) FROM rounds WHERE user_id = u.id AND completed_at IS NOT NULL) AS rounds, " +
      "(SELECT COUNT(*) FROM users s WHERE s.teacher_id = u.id) AS students " +
      "FROM users u LEFT JOIN users t ON t.id = u.teacher_id LEFT JOIN classes c ON c.id = u.class_id " +
      "WHERE (?1 = '' OR u.username LIKE ?2 OR u.display_name LIKE ?2) " +
      "AND (?3 = '' OR (?3 = 'admin' AND u.is_admin = 1) OR (?3 = 'independent' AND u.role = 'student' AND u.teacher_id IS NULL) " +
      "OR (?3 NOT IN ('admin', 'independent') AND u.role = ?3 AND u.is_admin = 0)) " +
      "AND (?4 IS NULL OR u.teacher_id = ?4 OR u.id = ?4) " +
      "ORDER BY u.is_admin DESC, u.role DESC, u.display_name COLLATE NOCASE LIMIT 500",
  )
    .bind(q, `%${q}%`, role, teacherId)
    .all();
  return json({ users: results });
}

async function account(env: Env, id: number) {
  const u = await env.DB.prepare(
    "SELECT id, username, display_name AS displayName, role, is_admin AS isAdmin, " +
      "(SELECT COUNT(*) FROM users s WHERE s.teacher_id = users.id AND s.own_account = 0) AS students " +
      "FROM users WHERE id = ?",
  )
    .bind(id)
    .first<{ id: number; username: string; displayName: string; role: string; isAdmin: number; students: number }>();
  if (!u) throw new HttpError(404, "Account not found");
  return u;
}

async function setUserPassword(request: Request, env: Env, id: number): Promise<Response> {
  const admin = await requireAdmin(request, env);
  if (id === admin.id) throw new HttpError(400, "Change your own password from your account page");
  await account(env, id);
  const { password = "" } = await readJson<{ password?: string }>(request);
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`);
  const { hash, salt } = await hashPassword(password);
  await env.DB.prepare("UPDATE users SET password_hash = ?, password_salt = ?, token_version = token_version + 1 WHERE id = ?")
    .bind(hash, salt, id)
    .run();
  return json({ ok: true });
}

/**
 * Set someone's email (or remove it). It's only used once its owner follows the confirmation link we send,
 * so an admin can't attach an address that isn't theirs to control. (A student made by their teacher can
 * also sign in with it, as with an address their teacher gives them, after choosing the account the first time.)
 * As when a teacher changes it: a new (or no) email on a student made by their teacher stops the Google/Apple
 * accounts linked through the old one, and ends sessions started with it.
 */
async function setUserEmail(request: Request, env: Env, id: number): Promise<Response> {
  await requireAdmin(request, env);
  const u = await account(env, id);
  const email = String((await readJson<{ email?: string }>(request)).email ?? "").trim();
  if (email) {
    if (!env.EMAIL) throw new HttpError(503, "Email isn’t available yet");
    if (!EMAIL_RE.test(email)) throw new HttpError(400, "That email address doesn’t look right");
  }
  const teacherMade = "AND role = 'student' AND own_account = 0 AND teacher_id IS NOT NULL";
  await batchWithRetry(env.DB, [
    env.DB.prepare("UPDATE users SET email = ?, email_verified_at = NULL WHERE id = ?").bind(email || null, id),
    env.DB.prepare(`UPDATE users SET token_version = token_version + 1 WHERE id = ? ${teacherMade}`).bind(id),
    env.DB.prepare(`DELETE FROM user_identities WHERE user_id = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? ${teacherMade})`).bind(id, id),
  ]);
  if (!email) return json({ ok: true });
  await sendVerification(env, u, email);
  return json({ ok: true, sent: true });
}

/** A new admin account: a separate login for someone who runs the service (never a teacher's account). */
async function addAdmin(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env);
  const body = await readJson<{ displayName?: string; username?: string; password?: string }>(request);
  const displayName = (body.displayName ?? "").trim().replace(/\s+/g, " ");
  const username = (body.username ?? "").trim();
  const password = body.password ?? "";
  if (!displayName || displayName.length > 60) throw new HttpError(400, "Enter their name");
  if (!USERNAME.test(username)) throw new HttpError(400, USERNAME_RULE);
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`);
  const { hash, salt } = await hashPassword(password);
  const row = await env.DB.prepare(
    "INSERT INTO users (username, display_name, password_hash, password_salt, role, is_admin) VALUES (?, ?, ?, ?, 'teacher', 1) " +
      "ON CONFLICT(username) DO NOTHING RETURNING id",
  )
    .bind(username, displayName, hash, salt)
    .first<{ id: number }>();
  if (!row) throw new HttpError(409, "That username is taken — please choose another");
  return json({ id: row.id }, { status: 201 });
}

/**
 * Delete an account and everything that belongs to it. A teacher goes with their classes, their
 * students and all those students' results, so the admin must type the username to confirm.
 */
async function deleteUser(request: Request, env: Env, id: number): Promise<Response> {
  const admin = await requireAdmin(request, env);
  if (id === admin.id) throw new HttpError(400, "You can’t delete your own account");
  const u = await account(env, id);
  const { confirm } = await readJson<{ confirm?: string }>(request);
  if ((confirm ?? "").trim().toLowerCase() !== u.username.toLowerCase()) throw new HttpError(400, "Type the username to confirm");
  // Students who made their own account keep it (and their history); they just lose their teacher.
  // The teacher's own words go with them, so first remove those students' answers to those words
  // (otherwise the words can't be deleted, and nor can the account).
  const ownWords = "SELECT id FROM words WHERE teacher_id = ?";
  await batchWithRetry(env.DB, [
    env.DB.prepare(`UPDATE round_questions SET chosen_word_id = NULL WHERE chosen_word_id IN (${ownWords})`).bind(id),
    env.DB.prepare(`DELETE FROM round_questions WHERE word_id IN (${ownWords})`).bind(id),
    env.DB.prepare(`DELETE FROM word_stats WHERE word_id IN (${ownWords})`).bind(id),
    env.DB.prepare("UPDATE users SET teacher_id = NULL, class_id = NULL WHERE teacher_id = ? AND own_account = 1").bind(id),
    env.DB.prepare("DELETE FROM users WHERE teacher_id = ?").bind(id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id),
  ]);
  return json({ ok: true, students: u.role === "teacher" ? u.students : 0 });
}

// ---------- Word lists ----------

interface DraftEntry extends ImportedEntry {
  /** Left out of the list by the admin. */
  exclude?: boolean;
  /** The admin has checked this entry's warnings and the Greek is right. */
  accepted?: boolean;
  /** Set on publish: the word this entry became. */
  wordId?: number;
}

const OFFICIAL_KEY = (w: { greek: string; english: string; pos: string }) => `${w.greek}\u0000${w.english}\u0000${w.pos}`;

async function listSummaries(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT l.id, l.name, l.title, l.status, l.source_url AS sourceUrl, l.created_at AS createdAt, l.published_at AS publishedAt, " +
      "(SELECT COUNT(*) FROM list_words lw JOIN words w ON w.id = lw.word_id WHERE lw.list_id = l.id AND w.teacher_id IS NULL) AS words, " +
      "(SELECT COUNT(*) FROM classes c WHERE c.list_id = l.id) AS classes, l.entries " +
      "FROM word_lists l ORDER BY l.status = 'draft' DESC, l.published_at DESC, l.id DESC",
  ).all<{ status: string; entries: string | null; words: number }>();
  return results.map(({ entries, ...l }) => {
    if (l.status !== "draft") return l;
    const list = (entries ? JSON.parse(entries) : []) as DraftEntry[];
    const live = list.filter((e) => !e.exclude);
    return { ...l, words: live.length, toReview: live.filter(needsReview).length };
  });
}

const needsReview = (e: DraftEntry) => !e.exclude && (e.errors.length > 0 || (e.warnings.length > 0 && !e.accepted));

/** A plain name for teachers, from the list's own title. */
function suggestName(title: string): string {
  const from = title.match(/first assessment (?:in )?summer (\d{4})/i);
  if (from) return `OCR GCSE — exams from summer ${from[1]}`;
  const upTo = title.match(/between \d{4} and (\d{4})/i);
  if (upTo) return `OCR GCSE — exams up to summer ${upTo[1]}`;
  return title.slice(0, 80);
}

const sha256 = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function download(url: string): Promise<Uint8Array> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new HttpError(400, "That isn’t a web address"); }
  if (parsed.protocol !== "https:") throw new HttpError(400, "Use an https:// link");
  const res = await fetch(parsed, { headers: { "User-Agent": "Mozilla/5.0 (compatible; GCSEGreek/1.0 (+https://gcsegreek.co.uk))" } });
  if (!res.ok) throw new HttpError(502, `Couldn’t download the file (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_FILE) throw new HttpError(400, "That file is too big for a word list");
  return bytes;
}

/** Import a spreadsheet (from a link or an upload) as a draft list for review. Nothing is published yet. */
async function importList(request: Request, env: Env): Promise<Response> {
  const admin = await requireAdmin(request, env);
  // An uploaded spreadsheet arrives base64-encoded: a third bigger than the file.
  const body = await readJson<{ url?: string; file?: string }>(request, Math.ceil(MAX_FILE / 3) * 4 + 4096);
  let bytes: Uint8Array;
  if (body.file) {
    const raw = atob(body.file);
    if (raw.length > MAX_FILE) throw new HttpError(400, "That file is too big for a word list");
    bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  } else if (body.url) bytes = await download(body.url.trim());
  else throw new HttpError(400, "Give a link to the spreadsheet, or upload it");

  const hash = await sha256(bytes);
  const same = await env.DB.prepare("SELECT id, name FROM word_lists WHERE source_sha256 = ?").bind(hash).first<{ id: number; name: string }>();
  if (same) throw new HttpError(409, `That file has already been imported as “${same.name}”`, { listId: same.id });
  let imported;
  try { imported = await importSpreadsheet(bytes); }
  catch (err) { throw new HttpError(400, err instanceof Error ? err.message : "Couldn’t read that spreadsheet"); }
  const row = await env.DB.prepare(
    "INSERT INTO word_lists (name, title, source_url, source_sha256, status, entries, created_by) VALUES (?, ?, ?, ?, 'draft', ?, ?) RETURNING id",
  )
    .bind(suggestName(imported.title), imported.title, body.file ? null : body.url!.trim(), hash, JSON.stringify(imported.entries), admin.id)
    .first<{ id: number }>();
  return json({ id: row!.id }, { status: 201 });
}

async function loadList(env: Env, id: number) {
  const l = await env.DB.prepare(
    "SELECT id, name, title, status, source_url AS sourceUrl, created_at AS createdAt, published_at AS publishedAt, entries, " +
      "(SELECT COUNT(*) FROM classes c WHERE c.list_id = word_lists.id) AS classes FROM word_lists WHERE id = ?",
  )
    .bind(id)
    .first<{ id: number; name: string; title: string; status: string; sourceUrl: string | null; entries: string | null; classes: number }>();
  if (!l) throw new HttpError(404, "Word list not found");
  return { ...l, entries: (l.entries ? JSON.parse(l.entries) : null) as DraftEntry[] | null };
}

/** One list: for a draft, every imported row with its checks and whether it matches a word already in use. */
async function getList(request: Request, env: Env, id: number): Promise<Response> {
  await requireAdmin(request, env);
  const l = await loadList(env, id);
  let entries = l.entries;
  if (entries) {
    const { results } = await env.DB.prepare("SELECT id, greek, english, pos FROM words WHERE teacher_id IS NULL").all<{ id: number; greek: string; english: string; pos: string }>();
    const official = new Map(results.map((w) => [OFFICIAL_KEY(w), w.id]));
    entries = entries.map((e) => ({ ...e, existing: official.has(OFFICIAL_KEY(e)) }));
  } else {
    // A list made before imports kept a record (the original OCR list): show its words.
    const { results } = await env.DB.prepare(
      "SELECT w.id AS wordId, w.greek, w.english, w.pos FROM list_words lw JOIN words w ON w.id = lw.word_id " +
        "WHERE lw.list_id = ? AND w.teacher_id IS NULL ORDER BY lw.position",
    )
      .bind(id)
      .all<{ wordId: number; greek: string; english: string; pos: string }>();
    entries = results.map((w, i) => ({ ...w, row: i + 1, source: w.greek, headword: "", sortKey: "", letter: "", fixes: [], errors: [], warnings: [], existing: true }));
  }
  return json({ list: { ...l, entries: undefined }, entries });
}

async function saveEntries(env: Env, id: number, entries: DraftEntry[]) {
  markDuplicates(entries.filter((e) => !e.exclude));
  await env.DB.prepare("UPDATE word_lists SET entries = ? WHERE id = ? AND status = 'draft'").bind(JSON.stringify(entries), id).run();
}

/** Correct, accept or leave out one row of a draft. */
async function editEntry(request: Request, env: Env, id: number, row: number): Promise<Response> {
  await requireAdmin(request, env);
  const l = await loadList(env, id);
  if (l.status !== "draft" || !l.entries) throw new HttpError(409, "Only a draft list can be changed");
  const e = l.entries.find((x) => x.row === row);
  if (!e) throw new HttpError(404, "Row not found");
  const body = await readJson<{ greek?: string; english?: string; pos?: string; exclude?: boolean; accepted?: boolean }>(request);
  if (body.greek !== undefined || body.english !== undefined) {
    const c = checkEntry(body.greek ?? e.greek, body.english ?? e.english);
    const edited = c.greek !== e.greek || c.english !== e.english;
    Object.assign(e, { greek: c.greek, english: c.english, headword: c.headword, sortKey: c.sortKey, letter: c.letter, errors: c.errors, warnings: c.warnings });
    if (edited) {
      e.fixes = [...e.fixes.filter((f) => f !== "edited by an admin"), "edited by an admin"];
      if (body.pos === undefined) e.pos = partOfSpeech(e.greek, e.english);
      e.accepted = false;
    }
  }
  if (body.pos !== undefined) {
    if (!POS_FILTERS.includes(body.pos as (typeof POS_FILTERS)[number])) throw new HttpError(400, "Choose a word type");
    e.pos = body.pos;
  }
  if (body.exclude !== undefined) e.exclude = body.exclude;
  if (body.accepted !== undefined) e.accepted = body.accepted;
  await saveEntries(env, id, l.entries);
  return json({ entry: e });
}

async function renameList(request: Request, env: Env, id: number): Promise<Response> {
  await requireAdmin(request, env);
  await loadList(env, id);
  const name = String((await readJson<{ name?: string }>(request)).name ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) throw new HttpError(400, "Give the list a name (up to 80 characters)");
  await env.DB.prepare("UPDATE word_lists SET name = ? WHERE id = ?").bind(name, id).run();
  return json({ ok: true });
}

/**
 * Make a reviewed draft available to every teacher. Entries identical to a word already in use
 * (same Greek, meaning and type) share that word, so students' progress on it carries over.
 */
async function publishList(request: Request, env: Env, id: number): Promise<Response> {
  await requireAdmin(request, env);
  const l = await loadList(env, id);
  if (l.status !== "draft" || !l.entries) throw new HttpError(409, "This list is already published");
  const live = l.entries.filter((e) => !e.exclude);
  if (!live.length) throw new HttpError(400, "The list has no words");
  const blocked = live.filter(needsReview);
  if (blocked.length) throw new HttpError(409, `${blocked.length} ${blocked.length === 1 ? "word needs" : "words need"} checking first`);

  const { results } = await env.DB.prepare("SELECT id, greek, english, pos FROM words WHERE teacher_id IS NULL").all<{ id: number; greek: string; english: string; pos: string }>();
  const official = new Map(results.map((w) => [OFFICIAL_KEY(w), w.id]));
  let next = ((await env.DB.prepare("SELECT MAX(id) AS n FROM words WHERE id < ?").bind(OWN_WORD_IDS_FROM).first<{ n: number | null }>())?.n ?? 0) + 1;
  const fresh: DraftEntry[] = [];
  for (const e of live) {
    const existing = official.get(OFFICIAL_KEY(e));
    if (existing) e.wordId = existing;
    else {
      e.wordId = next++;
      official.set(OFFICIAL_KEY(e), e.wordId);
      fresh.push(e);
    }
  }
  if (next >= OWN_WORD_IDS_FROM) throw new HttpError(500, "Out of word ids for official lists");

  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < fresh.length; i += 14) {
    const chunk = fresh.slice(i, i + 14);
    statements.push(
      env.DB.prepare(
        "INSERT INTO words (id, teacher_id, greek, headword, english, pos, sort_key, letter, active) VALUES " +
          chunk.map(() => "(?, NULL, ?, ?, ?, ?, ?, ?, 1)").join(", "),
      ).bind(...chunk.flatMap((e) => [e.wordId, e.greek, e.headword, e.english, e.pos, e.sortKey, e.letter])),
    );
  }
  const seen = new Set<number>();
  const links = live.filter((e) => !seen.has(e.wordId!) && seen.add(e.wordId!));
  for (let i = 0; i < links.length; i += 33) {
    const chunk = links.slice(i, i + 33);
    statements.push(
      env.DB.prepare(`INSERT INTO list_words (list_id, word_id, position) VALUES ${chunk.map(() => "(?, ?, ?)").join(", ")}`)
        .bind(...chunk.flatMap((e) => [id, e.wordId, e.row])),
    );
  }
  statements.push(
    env.DB.prepare("UPDATE word_lists SET status = 'published', published_at = ?, entries = ? WHERE id = ? AND status = 'draft'")
      .bind(new Date().toISOString(), JSON.stringify(l.entries), id),
  );
  await batchWithRetry(env.DB, statements);
  return json({ ok: true, words: links.length, newWords: fresh.length, shared: links.length - fresh.length });
}

/** Delete a draft, or a published list no class uses. Its words stay, so past rounds still show. */
async function deleteList(request: Request, env: Env, id: number): Promise<Response> {
  await requireAdmin(request, env);
  const l = await loadList(env, id);
  if (l.classes) throw new HttpError(409, `${l.classes} ${l.classes === 1 ? "class uses" : "classes use"} this list, so it can’t be deleted`);
  await env.DB.prepare("DELETE FROM word_lists WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

// ---------- Watching OCR's site ----------

/**
 * Look at OCR's resources page for vocabulary-list spreadsheets and note any not yet imported.
 * Runs weekly (cron) and on demand; the result shows on the admin dashboard.
 */
export async function checkOcr(env: Env) {
  const state: { checkedAt: string; page: string; files: { url: string; title: string | null; listId: number | null; listName: string | null }[]; error?: string } =
    { checkedAt: new Date().toISOString(), page: OCR_PAGE, files: [] };
  try {
    const res = await fetch(OCR_PAGE, { headers: { "User-Agent": "Mozilla/5.0 (compatible; GCSEGreek/1.0 (+https://gcsegreek.co.uk))" } });
    if (!res.ok) throw new Error(`OCR’s page returned ${res.status}`);
    const html = await res.text();
    const urls = [...new Set([...html.matchAll(/href="([^"]*dvl[^"]*\.xlsx)"/gi)].map((m) => new URL(m[1].replace(/&amp;/g, "&"), OCR_PAGE).href))];
    if (!urls.length) throw new Error("No vocabulary spreadsheets found on OCR’s page — it may have moved");
    for (const url of urls) {
      try {
        const bytes = await download(url);
        const hash = await sha256(bytes);
        const known = await env.DB.prepare("SELECT id, name FROM word_lists WHERE source_sha256 = ?").bind(hash).first<{ id: number; name: string }>();
        let title: string | null = null;
        try { title = (await importSpreadsheet(bytes)).title; } catch { /* not a list we can read */ }
        state.files.push({ url, title, listId: known?.id ?? null, listName: known?.name ?? null });
      } catch (err) {
        state.files.push({ url, title: null, listId: null, listName: `Couldn’t download: ${err instanceof Error ? err.message : err}` });
      }
    }
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
  }
  await env.DB.prepare(
    "INSERT INTO app_state (key, value, updated_at) VALUES ('ocr_check', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2",
  )
    .bind(JSON.stringify(state), state.checkedAt)
    .run();
  return state;
}

async function runOcrCheck(request: Request, env: Env): Promise<Response> {
  await requireAdmin(request, env);
  return json({ ocr: await checkOcr(env) });
}

export function adminRoute(request: Request, env: Env, path: string): Promise<Response> | null {
  const m = request.method;
  let x: RegExpMatchArray | null;
  if (m === "GET" && path === "/api/admin/overview") return overview(request, env);
  if (m === "GET" && path === "/api/admin/users") return listUsers(request, env);
  if (m === "GET" && path === "/api/admin/usage") return usage(request, env);
  if (m === "POST" && path === "/api/admin/admins") return addAdmin(request, env);
  if (m === "POST" && (x = path.match(/^\/api\/admin\/users\/(\d+)\/password$/))) return setUserPassword(request, env, Number(x[1]));
  if (m === "POST" && (x = path.match(/^\/api\/admin\/users\/(\d+)\/delete$/))) return deleteUser(request, env, Number(x[1]));
  if (m === "POST" && (x = path.match(/^\/api\/admin\/users\/(\d+)\/email$/))) return setUserEmail(request, env, Number(x[1]));
  if (m === "GET" && path === "/api/admin/lists") return requireAdmin(request, env).then(async () => json({ lists: await listSummaries(env) }));
  if (m === "POST" && path === "/api/admin/lists/import") return importList(request, env);
  if (m === "POST" && path === "/api/admin/ocr-check") return runOcrCheck(request, env);
  if ((x = path.match(/^\/api\/admin\/lists\/(\d+)$/))) {
    const id = Number(x[1]);
    if (m === "GET") return getList(request, env, id);
    if (m === "PATCH") return renameList(request, env, id);
    if (m === "DELETE") return deleteList(request, env, id);
  }
  if (m === "POST" && (x = path.match(/^\/api\/admin\/lists\/(\d+)\/publish$/))) return publishList(request, env, Number(x[1]));
  if (m === "PUT" && (x = path.match(/^\/api\/admin\/lists\/(\d+)\/entries\/(\d+)$/))) return editEntry(request, env, Number(x[1]), Number(x[2]));
  return null;
}
