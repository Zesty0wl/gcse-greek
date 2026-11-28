// Teacher routes: classes, students, progress and the teacher's own word list.
//
// Privacy: every query here is limited to the signed-in teacher's own classes and students
// (users.teacher_id / classes.teacher_id). Anything belonging to another teacher is a 404,
// exactly as if it did not exist. test/privacy.test.js checks every route.
import { EMAIL_RE, newJoinCode } from "./account";
import { hashPassword } from "./auth";
import { completedRounds, roundDetail, roundSummary, vocab, wordsWithStats } from "./data";
import { checkEntry } from "./greek";
import {
  HttpError,
  MIN_PASSWORD,
  USERNAME,
  USERNAME_RULE,
  batchWithRetry,
  json,
  readJson,
  requireTeacher,
  type Env,
  type User,
} from "./http";
import { POS_FILTERS, strength, type WordStat } from "./quiz";

const DAY = 86_400_000;
const STRONG = 0.79;
const STRUGGLING = 0.5;
const MAX_CLASS_NAME = 60;
/** Students created per request; each password hash is deliberately slow. */
const MAX_NEW_STUDENTS = 5;

async function ownClass(env: Env, teacher: User, id: number) {
  const row = await env.DB.prepare(
    "SELECT c.id, c.name, c.created_at AS createdAt, c.list_id AS listId, l.name AS listName, c.join_code AS joinCode " +
      "FROM classes c LEFT JOIN word_lists l ON l.id = c.list_id WHERE c.id = ? AND c.teacher_id = ?",
  )
    .bind(id, teacher.id)
    .first<{ id: number; name: string; createdAt: string; listId: number; listName: string; joinCode: string | null }>();
  if (!row) throw new HttpError(404, "Class not found");
  return row;
}

async function ownStudent(env: Env, teacher: User, id: number) {
  const row = await env.DB.prepare(
    "SELECT u.id, u.username, u.display_name AS displayName, u.created_at AS createdAt, u.class_id AS classId, c.name AS className, " +
      "c.list_id AS listId, u.own_account AS ownAccount, CASE WHEN u.own_account = 0 THEN u.email END AS email, " +
      "u.password_hash != '' AS hasPassword, (SELECT group_concat(provider, ' ') FROM user_identities WHERE user_id = u.id) AS providers " +
      "FROM users u LEFT JOIN classes c ON c.id = u.class_id " +
      "WHERE u.id = ? AND u.teacher_id = ? AND u.role = 'student'",
  )
    .bind(id, teacher.id)
    .first<{ id: number; username: string; displayName: string; createdAt: string; classId: number | null; className: string | null; listId: number | null; ownAccount: number; email: string | null; hasPassword: number; providers: string | null }>();
  if (!row) throw new HttpError(404, "Student not found");
  return row;
}

function className(raw: unknown): string {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new HttpError(400, "Please give the class a name");
  if (name.length > MAX_CLASS_NAME) throw new HttpError(400, "That name is too long");
  return name;
}

function studentName(raw: unknown): string {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new HttpError(400, "Please enter the student's name");
  if (name.length > 60) throw new HttpError(400, "That name is too long");
  return name;
}

/** A published word list, or 400. */
async function publishedList(env: Env, id: unknown) {
  const row = await env.DB.prepare("SELECT id, name FROM word_lists WHERE id = ? AND status = 'published'")
    .bind(Number(id) || 0)
    .first<{ id: number; name: string }>();
  if (!row) throw new HttpError(400, "Choose a word list");
  return row;
}

/** Words in use on each class's list (one class, or all of this teacher's), after the teacher's own edits. */
async function classListSizes(env: Env, teacher: User, classId: number | null) {
  const { results } = await env.DB.prepare(
    `WITH ${vocab(1)} SELECT c.id AS classId, COUNT(w.id) AS n FROM classes c ` +
      "JOIN list_words lw ON lw.list_id = c.list_id JOIN vocab w ON w.id = lw.word_id AND w.active = 1 " +
      "WHERE c.teacher_id = ?1 AND (?2 IS NULL OR c.id = ?2) GROUP BY c.id",
  )
    .bind(teacher.id, classId)
    .all<{ classId: number; n: number }>();
  return new Map(results.map((r) => [r.classId, r.n]));
}

/**
 * Per-student activity and strength bands for this teacher's students (one class, or all of them),
 * plus difficulty per word across those students.
 */
async function progress(env: Env, teacher: User, classId: number | null) {
  const since7 = new Date(Date.now() - 7 * DAY).toISOString();
  const [students, stats, total] = await Promise.all([
    env.DB.prepare(
      "SELECT u.id, u.username, u.display_name AS displayName, u.class_id AS classId, u.created_at AS createdAt, " +
        "u.own_account AS ownAccount, MAX(r.completed_at) AS lastActive, COUNT(r.id) AS rounds, " +
        "COALESCE(SUM(CASE WHEN r.completed_at >= ?3 THEN 1 END), 0) AS rounds7d, " +
        "COALESCE(SUM(r.size), 0) AS questions, COALESCE(SUM(r.correct), 0) AS correct, " +
        "COALESCE(SUM(CASE WHEN r.completed_at >= ?3 THEN r.size END), 0) AS questions7d, " +
        "COALESCE(SUM(CASE WHEN r.completed_at >= ?3 THEN r.correct END), 0) AS correct7d " +
        "FROM users u LEFT JOIN rounds r ON r.user_id = u.id AND r.completed_at IS NOT NULL " +
        "WHERE u.role = 'student' AND u.teacher_id = ?1 AND (?2 IS NULL OR u.class_id = ?2) " +
        "GROUP BY u.id ORDER BY lastActive IS NULL, lastActive DESC, u.display_name COLLATE NOCASE",
    )
      .bind(teacher.id, classId, since7)
      .all<{ id: number; classId: number | null; lastActive: string | null; rounds7d: number; questions7d: number; correct7d: number } & Record<string, unknown>>(),
    // Only words on the student's own class list count.
    env.DB.prepare(
      `WITH ${vocab(1)} SELECT s.user_id AS userId, s.word_id AS wordId, s.attempts, s.correct, s.recent, w.greek, w.headword, w.english ` +
        "FROM word_stats s JOIN users u ON u.id = s.user_id AND u.role = 'student' AND u.teacher_id = ?1 AND (?2 IS NULL OR u.class_id = ?2) " +
        "JOIN classes c ON c.id = u.class_id JOIN list_words lw ON lw.list_id = c.list_id AND lw.word_id = s.word_id " +
        "JOIN vocab w ON w.id = s.word_id AND w.active = 1",
    )
      .bind(teacher.id, classId)
      .all<WordStat & { userId: number; wordId: number; greek: string; headword: string; english: string }>(),
    classListSizes(env, teacher, classId),
  ]);

  const bands = new Map<number, number[]>();
  const words = new Map<number, { id: number; greek: string; headword: string; english: string; attempts: number; correct: number; students: number; struggling: number }>();
  for (const s of stats.results) {
    const st = strength(s)!;
    const b = bands.get(s.userId) ?? [0, 0, 0, 0, 0];
    b[st < 0.35 ? 0 : st < 0.5 ? 1 : st < 0.65 ? 2 : st < STRONG ? 3 : 4]++;
    bands.set(s.userId, b);
    const w = words.get(s.wordId) ?? { id: s.wordId, greek: s.greek, headword: s.headword, english: s.english, attempts: 0, correct: 0, students: 0, struggling: 0 };
    w.attempts += s.attempts;
    w.correct += s.correct;
    w.students++;
    if (st < STRUGGLING) w.struggling++;
    words.set(s.wordId, w);
  }
  return {
    sizes: total,
    students: students.results.map((s) => {
      const b = bands.get(s.id) ?? [0, 0, 0, 0, 0];
      const tried = b.reduce((x, y) => x + y, 0);
      return { ...s, bands: [...b, Math.max(0, (total.get(s.classId ?? -1) ?? 0) - tried)], wordsTried: tried, wordsStrong: b[4] };
    }),
    words: [...words.values()],
  };
}

// ---------- Classes ----------

/** "My classes": every class with a progress summary. */
async function listClasses(request: Request, env: Env): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const since7 = Date.now() - 7 * DAY;
  const [{ results: classes }, p] = await Promise.all([
    env.DB.prepare(
      "SELECT c.id, c.name, c.created_at AS createdAt, c.list_id AS listId, l.name AS listName FROM classes c " +
        "LEFT JOIN word_lists l ON l.id = c.list_id WHERE c.teacher_id = ? ORDER BY c.name COLLATE NOCASE, c.id",
    )
      .bind(teacher.id)
      .all<{ id: number; name: string; createdAt: string; listId: number; listName: string }>(),
    progress(env, teacher, null),
  ]);
  return json({
    classes: classes.map((c) => {
      const members = p.students.filter((s) => s.classId === c.id);
      const n = members.length;
      const sum = (f: (s: (typeof members)[number]) => number) => members.reduce((t, s) => t + f(s), 0);
      return {
        ...c,
        totalWords: p.sizes.get(c.id) ?? 0,
        students: n,
        active7: members.filter((s) => s.lastActive && new Date(s.lastActive).getTime() >= since7).length,
        rounds7d: sum((s) => s.rounds7d),
        questions7d: sum((s) => s.questions7d),
        correct7d: sum((s) => s.correct7d),
        avgStrong: n ? Math.round(sum((s) => s.wordsStrong) / n) : 0,
        bands: [0, 1, 2, 3, 4, 5].map((i) => sum((s) => s.bands[i])),
      };
    }),
  });
}

/** The published word lists a class can use, newest first. */
async function listLists(request: Request, env: Env): Promise<Response> {
  await requireTeacher(request, env);
  const { results } = await env.DB.prepare(
    "SELECT l.id, l.name, l.title, (SELECT COUNT(*) FROM list_words lw JOIN words w ON w.id = lw.word_id " +
      "WHERE lw.list_id = l.id AND w.teacher_id IS NULL) AS words FROM word_lists l WHERE l.status = 'published' " +
      "ORDER BY l.published_at DESC, l.id DESC",
  ).all();
  return json({ lists: results });
}

/** A new class practises one published word list, chosen now and fixed for the life of the class. */
async function createClass(request: Request, env: Env): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const { name, listId } = await readJson<{ name?: string; listId?: number }>(request);
  const list = await publishedList(env, listId);
  const row = await env.DB.prepare("INSERT INTO classes (teacher_id, name, list_id) VALUES (?, ?, ?) RETURNING id, name, list_id AS listId")
    .bind(teacher.id, className(name), list.id)
    .first<{ id: number; name: string; listId: number }>();
  return json({ class: row }, { status: 201 });
}

/**
 * Copy a class: a new class (new name, any word list) that some or all of its students move into.
 * Students keep all their progress; words on both lists keep their scores. The old class can be
 * deleted at the same time once it is empty.
 */
async function copyClass(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const from = await ownClass(env, teacher, id);
  const body = await readJson<{ name?: string; listId?: number; studentIds?: unknown; deleteOld?: boolean }>(request);
  const name = className(body.name);
  const list = await publishedList(env, body.listId);
  const ids = Array.isArray(body.studentIds) ? [...new Set(body.studentIds.map(Number).filter(Number.isInteger))] : [];
  if (ids.length > 500) throw new HttpError(400, "Too many students");
  if (ids.length) {
    const { results } = await env.DB.prepare(
      `SELECT id FROM users WHERE teacher_id = ? AND class_id = ? AND role = 'student' AND id IN (${ids.map(() => "?").join(",")})`,
    )
      .bind(teacher.id, from.id, ...ids)
      .all();
    if (results.length !== ids.length) throw new HttpError(400, "Some of those students aren't in this class");
  }
  const created = await env.DB.prepare("INSERT INTO classes (teacher_id, name, list_id) VALUES (?, ?, ?) RETURNING id")
    .bind(teacher.id, name, list.id)
    .first<{ id: number }>();
  const moves = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    moves.push(
      env.DB.prepare(`UPDATE users SET class_id = ? WHERE teacher_id = ? AND class_id = ? AND id IN (${chunk.map(() => "?").join(",")})`)
        .bind(created!.id, teacher.id, from.id, ...chunk),
    );
  }
  if (body.deleteOld) {
    moves.push(
      env.DB.prepare("DELETE FROM classes WHERE id = ?1 AND teacher_id = ?2 AND NOT EXISTS (SELECT 1 FROM users WHERE class_id = ?1)")
        .bind(from.id, teacher.id),
    );
  }
  if (moves.length) await batchWithRetry(env.DB, moves);
  const oldDeleted = body.deleteOld
    ? !(await env.DB.prepare("SELECT 1 FROM classes WHERE id = ?").bind(from.id).first())
    : false;
  return json({ class: { id: created!.id, name, listId: list.id }, moved: ids.length, oldDeleted }, { status: 201 });
}

async function renameClass(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const { name } = await readJson<{ name?: string }>(request);
  await ownClass(env, teacher, id);
  await env.DB.prepare("UPDATE classes SET name = ? WHERE id = ? AND teacher_id = ?").bind(className(name), id, teacher.id).run();
  return json({ ok: true });
}

async function deleteClass(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  await ownClass(env, teacher, id);
  const res = await env.DB.prepare(
    "DELETE FROM classes WHERE id = ?1 AND teacher_id = ?2 AND NOT EXISTS (SELECT 1 FROM users WHERE class_id = ?1)",
  )
    .bind(id, teacher.id)
    .run();
  if (res.meta.changes !== 1) throw new HttpError(409, "Move or remove the students in this class first");
  return json({ ok: true });
}

/** One class: students, activity and the words the class finds hardest. */
async function classOverview(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const cls = await ownClass(env, teacher, id);
  const since28 = new Date(Date.now() - 28 * DAY).toISOString();
  const [p, activity, { results: classes }] = await Promise.all([
    progress(env, teacher, id),
    env.DB.prepare(
      "SELECT substr(r.completed_at, 1, 10) AS day, COUNT(*) AS rounds, SUM(r.correct) AS correct, SUM(r.size) AS questions " +
        "FROM rounds r JOIN users u ON u.id = r.user_id AND u.role = 'student' AND u.teacher_id = ? AND u.class_id = ? " +
        "WHERE r.completed_at >= ? GROUP BY day ORDER BY day",
    )
      .bind(teacher.id, id, since28)
      .all(),
    env.DB.prepare("SELECT id, name FROM classes WHERE teacher_id = ? ORDER BY name COLLATE NOCASE, id").bind(teacher.id).all(),
  ]);
  const hardest = p.words
    .filter((w) => w.attempts >= 3)
    .sort((a, b) => a.correct / a.attempts - b.correct / b.attempts || b.attempts - a.attempts)
    .slice(0, 12);
  return json({ class: cls, classes, totalWords: p.sizes.get(id) ?? 0, students: p.students, hardest, activity: activity.results });
}

/**
 * Everything a class heatmap needs, so the page can combine any selection of its
 * students without another request. Stats rows are compact tuples:
 * [studentId, wordId, attempts, correct, recent, lastSeen, strength].
 */
async function classHeatmap(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const cls = await ownClass(env, teacher, id);
  const [students, words, stats] = await Promise.all([
    env.DB.prepare(
      "SELECT id, username, display_name AS displayName FROM users WHERE role = 'student' AND teacher_id = ? AND class_id = ? " +
        "ORDER BY display_name COLLATE NOCASE, id",
    )
      .bind(teacher.id, id)
      .all(),
    env.DB.prepare(`WITH ${vocab(1, 2)} SELECT id, greek, headword, english, pos, letter FROM vocab WHERE active = 1 ORDER BY sort_key, id`)
      .bind(teacher.id, cls.listId)
      .all(),
    env.DB.prepare(
      `WITH ${vocab(1, 3)} SELECT s.user_id AS userId, s.word_id AS wordId, s.attempts, s.correct, s.recent, s.last_seen AS lastSeen ` +
        "FROM word_stats s JOIN users u ON u.id = s.user_id AND u.role = 'student' AND u.teacher_id = ?1 AND u.class_id = ?2 " +
        "JOIN vocab w ON w.id = s.word_id AND w.active = 1",
    )
      .bind(teacher.id, id, cls.listId)
      .all<WordStat & { userId: number; wordId: number; lastSeen: string | null }>(),
  ]);
  return json({
    class: cls,
    students: students.results,
    words: words.results,
    stats: stats.results.map((s) => [s.userId, s.wordId, s.attempts, s.correct, s.recent, s.lastSeen, strength(s)]),
  });
}

// ---------- Students ----------

/** Which of these usernames are already in use (by anyone: usernames are how everyone signs in). */
async function checkUsernames(request: Request, env: Env): Promise<Response> {
  await requireTeacher(request, env);
  const { usernames } = await readJson<{ usernames?: unknown }>(request);
  if (!Array.isArray(usernames) || usernames.length > 200) throw new HttpError(400, "Invalid list");
  const names = usernames.map((u) => String(u).trim()).filter((u) => USERNAME.test(u));
  if (!names.length) return json({ taken: [] });
  const { results } = await env.DB.prepare(`SELECT username FROM users WHERE username IN (${names.map(() => "?").join(",")})`)
    .bind(...names)
    .all<{ username: string }>();
  const taken = new Set(results.map((r) => r.username.toLowerCase()));
  return json({ taken: names.filter((n) => taken.has(n.toLowerCase())) });
}

/** The teacher creates student accounts (a few at a time) and sets their passwords. */
async function addStudents(request: Request, env: Env, classId: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  await ownClass(env, teacher, classId);
  // A pasted class list can be a few hundred rows.
  const body = await readJson<{ students?: { displayName?: string; username?: string; password?: string; email?: string }[] }>(request, 256 * 1024);
  const list = body.students;
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, "Add at least one student");
  if (list.length > MAX_NEW_STUDENTS) throw new HttpError(400, `Add up to ${MAX_NEW_STUDENTS} students at a time`);

  const errors: { index: number; field: string; message: string }[] = [];
  const rows = list.map((s, index) => {
    const displayName = String(s.displayName ?? "").trim().replace(/\s+/g, " ");
    const username = String(s.username ?? "").trim();
    const password = String(s.password ?? "");
    const email = String(s.email ?? "").trim();
    if (!displayName || displayName.length > 60) errors.push({ index, field: "displayName", message: "Enter a name (up to 60 letters)" });
    if (!USERNAME.test(username)) errors.push({ index, field: "username", message: USERNAME_RULE });
    if (email && !EMAIL_RE.test(email)) errors.push({ index, field: "email", message: "That email address doesn’t look right" });
    // A school email (to sign in with Google, Apple or an emailed code) can stand in for a password.
    if (!(email && !password) && password.length < MIN_PASSWORD) errors.push({ index, field: "password", message: email ? `At least ${MIN_PASSWORD} characters, or leave it empty` : `At least ${MIN_PASSWORD} characters` });
    return { displayName, username, password, email };
  });
  const seen = new Set<string>();
  rows.forEach((r, index) => {
    const key = r.username.toLowerCase();
    if (seen.has(key)) errors.push({ index, field: "username", message: "Used twice in this list" });
    seen.add(key);
  });
  const wellFormed = rows.filter((r) => USERNAME.test(r.username));
  if (wellFormed.length) {
    const { results } = await env.DB.prepare(`SELECT username FROM users WHERE username IN (${wellFormed.map(() => "?").join(",")})`)
      .bind(...wellFormed.map((r) => r.username))
      .all<{ username: string }>();
    const taken = new Set(results.map((r) => r.username.toLowerCase()));
    rows.forEach((r, index) => {
      if (taken.has(r.username.toLowerCase())) errors.push({ index, field: "username", message: "Already taken — try another" });
    });
  }
  if (errors.length) throw new HttpError(422, errors[0].message, { errors });

  const hashed = await Promise.all(rows.map((r) => (r.password ? hashPassword(r.password) : { hash: "", salt: "" })));
  let created;
  try {
    created = await batchWithRetry(
      env.DB,
      rows.map((r, i) =>
        env.DB.prepare(
          "INSERT INTO users (username, display_name, password_hash, password_salt, role, teacher_id, class_id, email) " +
            "VALUES (?, ?, ?, ?, 'student', ?, ?, ?) RETURNING id",
        ).bind(r.username, r.displayName, hashed[i].hash, hashed[i].salt, teacher.id, classId, r.email || null),
      ),
    );
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) throw new HttpError(409, "One of those usernames was just taken — please try again");
    throw err;
  }
  return json(
    { students: rows.map((r, i) => ({ id: (created[i].results[0] as { id: number }).id, displayName: r.displayName, username: r.username, email: r.email || null })) },
    { status: 201 },
  );
}

async function student(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const s = await ownStudent(env, teacher, id);
  const [words, summary, rounds, classes] = await Promise.all([
    wordsWithStats(env, id, { teacher: teacher.id, list: s.listId }),
    roundSummary(env, id),
    completedRounds(env, id, 200),
    env.DB.prepare("SELECT id, name FROM classes WHERE teacher_id = ? ORDER BY name COLLATE NOCASE, id").bind(teacher.id).all(),
  ]);
  return json({ student: s, classes: classes.results, words, summary, rounds });
}

/** Rename a student, change their username, or move them to another of the teacher's classes. */
async function updateStudent(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const s = await ownStudent(env, teacher, id);
  const body = await readJson<{ displayName?: string; username?: string; classId?: number; email?: string | null }>(request);
  if (s.ownAccount && ((body.displayName !== undefined && body.displayName !== s.displayName) || (body.username !== undefined && body.username !== s.username)
    || (body.email !== undefined && body.email !== null))) {
    throw new HttpError(403, "This student made their own account, so only they can change their name, username or email");
  }
  // A teacher-made student's school email: they can then sign in with it (Google, Apple or an emailed code).
  const email = s.ownAccount || body.email === undefined ? undefined : String(body.email ?? "").trim() || null;
  if (email && !EMAIL_RE.test(email)) throw new HttpError(400, "That email address doesn’t look right");
  const displayName = body.displayName === undefined ? s.displayName : studentName(body.displayName);
  const username = body.username === undefined ? s.username : String(body.username).trim();
  if (!USERNAME.test(username)) throw new HttpError(400, USERNAME_RULE);
  const classId = body.classId === undefined ? s.classId : (await ownClass(env, teacher, Number(body.classId))).id;
  try {
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET display_name = ?, username = ?, class_id = ? WHERE id = ? AND teacher_id = ?")
        .bind(displayName, username, classId, id, teacher.id),
      // A new (or no) email: the Google/Apple accounts linked through the old one stop working, and so do
      // sessions started with it, so only the person with the new address gets in that way.
      ...(email === undefined || email === s.email ? [] : [
        env.DB.prepare("UPDATE users SET email = ?, email_verified_at = NULL, token_version = token_version + 1 WHERE id = ? AND teacher_id = ? AND own_account = 0")
          .bind(email, id, teacher.id),
        env.DB.prepare("DELETE FROM user_identities WHERE user_id = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND teacher_id = ? AND own_account = 0)")
          .bind(id, id, teacher.id),
      ]),
    ]);
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) throw new HttpError(409, "That username is already taken — try another");
    throw err;
  }
  return json({ ok: true });
}

/** Set a new password. The student's existing sessions end, so only the new details work. */
async function setPassword(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const s = await ownStudent(env, teacher, id);
  // A student who made their own account manages its sign-in themselves (they can reset it by email).
  if (s.ownAccount) throw new HttpError(403, "This student made their own account, so only they can change its password");
  const { password = "" } = await readJson<{ password?: string }>(request);
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`);
  const { hash, salt } = await hashPassword(password);
  await env.DB.prepare(
    "UPDATE users SET password_hash = ?, password_salt = ?, token_version = token_version + 1 WHERE id = ? AND teacher_id = ? AND own_account = 0",
  )
    .bind(hash, salt, id, teacher.id)
    .run();
  return json({ ok: true });
}

/**
 * Remove a student. An account the teacher created is deleted with all its practice data; a student
 * who made their own account just leaves the class, keeping their account and history.
 */
async function removeStudent(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const s = await ownStudent(env, teacher, id);
  if (s.ownAccount) {
    await env.DB.prepare("UPDATE users SET teacher_id = NULL, class_id = NULL WHERE id = ? AND teacher_id = ?").bind(id, teacher.id).run();
    return json({ ok: true, removed: "left-class" });
  }
  await env.DB.prepare("DELETE FROM users WHERE id = ? AND teacher_id = ? AND role = 'student' AND own_account = 0").bind(id, teacher.id).run();
  return json({ ok: true, removed: "deleted" });
}

/** Turn a class's join code on (a new code each time) or off. */
async function setJoinCode(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  await ownClass(env, teacher, id);
  const { on } = await readJson<{ on?: boolean }>(request);
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = on ? newJoinCode() : null;
    try {
      await env.DB.prepare("UPDATE classes SET join_code = ? WHERE id = ? AND teacher_id = ?").bind(code, id, teacher.id).run();
      return json({ joinCode: code });
    } catch (err) {
      if (!/UNIQUE/i.test(String(err))) throw err;
    }
  }
  throw new HttpError(500, "Couldn’t make a join code — please try again");
}

async function round(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const detail = await roundDetail(env, id, { teacherId: teacher.id, editsBy: teacher.id });
  if (!detail) throw new HttpError(404, "Round not found");
  return json(detail);
}

// ---------- Word lists ----------
// Each teacher has their own view of the lists: changes to an official word are stored in
// word_overrides for that teacher (and apply on every list the word is on), and words they
// add belong to them (words.teacher_id) and to the list they added them to.

/** Words a teacher adds get ids from here, leaving room below for the official list to grow. */
const OWN_WORD_IDS_FROM = 100_000;

interface WordInput {
  greek?: string;
  english?: string;
  pos?: string;
  /** Save despite accent/breathing warnings. */
  force?: boolean;
  /** The list being edited: a new word is added to it, and the Greek must be new to it. */
  listId?: number;
}

function validate(body: WordInput) {
  const checked = checkEntry(body.greek ?? "", body.english ?? "");
  if (!POS_FILTERS.includes(body.pos as (typeof POS_FILTERS)[number])) checked.errors.push("Choose a word type");
  if (checked.errors.length) {
    throw new HttpError(422, checked.errors[0], { errors: checked.errors, warnings: checked.warnings, checked });
  }
  if (checked.warnings.length && !body.force) {
    throw new HttpError(422, "Please check the warnings", { errors: [], warnings: checked.warnings, needsConfirm: true, checked });
  }
  return checked;
}

async function listWords(request: Request, env: Env): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const asked = new URL(request.url).searchParams.get("list");
  const list = await publishedList(env, asked ?? teacher.listId);
  const { results } = await env.DB.prepare(
    `WITH ${vocab(1, 2)} SELECT w.id, w.greek, w.headword, w.english, w.pos, w.letter, w.active, w.updated_at AS updatedAt, ` +
      "w.ownerId IS NOT NULL AS own, CASE WHEN w.ownerId IS NULL AND w.updated_at IS NOT NULL THEN o.greek END AS originalGreek, " +
      "CASE WHEN w.ownerId IS NULL AND w.updated_at IS NOT NULL THEN o.english END AS originalEnglish, " +
      "COALESCE(SUM(s.attempts), 0) AS attempts, COALESCE(SUM(s.correct), 0) AS correct, COUNT(s.user_id) AS students " +
      "FROM vocab w JOIN words o ON o.id = w.id " +
      "LEFT JOIN word_stats s ON s.word_id = w.id AND s.user_id IN (SELECT id FROM users WHERE teacher_id = ?1 AND role = 'student') " +
      "GROUP BY w.id ORDER BY w.sort_key, w.id",
  )
    .bind(teacher.id, list.id)
    .all();
  return json({ list, words: results });
}

async function validateWord(request: Request, env: Env): Promise<Response> {
  await requireTeacher(request, env);
  const body = await readJson<WordInput>(request);
  return json(checkEntry(body.greek ?? "", body.english ?? ""));
}

const snapshot = (w: { greek: string; english: string; pos: string }) =>
  JSON.stringify({ greek: w.greek, english: w.english, pos: w.pos });

/** A word on this teacher's list (their view of it), or 404. */
async function ownWord(env: Env, teacher: User, id: number) {
  const w = await env.DB.prepare(`WITH ${vocab(2)} SELECT id, ownerId, greek, english, pos, active, updated_at AS updatedAt FROM vocab WHERE id = ?1`)
    .bind(id, teacher.id)
    .first<{ id: number; ownerId: number | null; greek: string; english: string; pos: string; active: number; updatedAt: string | null }>();
  if (!w) throw new HttpError(404, "Word not found");
  return w;
}

async function saveWord(request: Request, env: Env, id: number | null): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const body = await readJson<WordInput>(request);
  // Check the word is on this teacher's list before anything else, so other teachers' words stay invisible.
  const before = id === null ? null : await ownWord(env, teacher, id);
  const list = id === null || body.listId !== undefined ? await publishedList(env, body.listId) : null;
  const c = validate(body);
  const now = new Date().toISOString();
  if (list) {
    const clash = await env.DB.prepare(`WITH ${vocab(2, 4)} SELECT id FROM vocab WHERE greek = ?1 AND id != ?3`)
      .bind(c.greek, teacher.id, id ?? -1, list.id)
      .first<{ id: number }>();
    if (clash) throw new HttpError(409, "That Greek entry is already on the list", { errors: ["Duplicate entry"], warnings: [] });
  }

  if (id === null) {
    const row = await env.DB.prepare(
      "INSERT INTO words (id, teacher_id, greek, headword, english, pos, sort_key, letter, active, updated_at) " +
        "VALUES ((SELECT MAX(COALESCE(MAX(id), 0) + 1, ?) FROM words), ?, ?, ?, ?, ?, ?, ?, 1, ?) RETURNING id",
    )
      .bind(OWN_WORD_IDS_FROM, teacher.id, c.greek, c.headword, c.english, body.pos, c.sortKey, c.letter, now)
      .first<{ id: number }>();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO list_words (list_id, word_id, position) VALUES (?, ?, ?)").bind(list!.id, row!.id, row!.id),
      env.DB.prepare("INSERT INTO vocab_edits (word_id, user_id, action, after) VALUES (?, ?, 'create', ?)")
        .bind(row!.id, teacher.id, snapshot({ ...c, pos: body.pos! })),
    ]);
    return json({ word: { id: row!.id, ...c, pos: body.pos }, warnings: c.warnings }, { status: 201 });
  }

  if (!before) throw new HttpError(404, "Word not found");
  const write = before.ownerId !== null
    ? env.DB.prepare(
        "UPDATE words SET greek = ?, headword = ?, english = ?, pos = ?, sort_key = ?, letter = ?, updated_at = ? WHERE id = ? AND teacher_id = ?",
      ).bind(c.greek, c.headword, c.english, body.pos, c.sortKey, c.letter, now, id, teacher.id)
    : env.DB.prepare(
        "INSERT INTO word_overrides (teacher_id, word_id, greek, headword, english, pos, sort_key, letter, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(teacher_id, word_id) DO UPDATE SET greek = excluded.greek, " +
          "headword = excluded.headword, english = excluded.english, pos = excluded.pos, sort_key = excluded.sort_key, " +
          "letter = excluded.letter, updated_at = excluded.updated_at",
      ).bind(teacher.id, id, c.greek, c.headword, c.english, body.pos, c.sortKey, c.letter, now);
  await env.DB.batch([
    write,
    env.DB.prepare("INSERT INTO vocab_edits (word_id, user_id, action, before, after) VALUES (?, ?, 'update', ?, ?)").bind(
      id,
      teacher.id,
      snapshot(before),
      snapshot({ ...c, pos: body.pos! }),
    ),
  ]);
  return json({ word: { id, ...c, pos: body.pos }, warnings: c.warnings });
}

async function setActive(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const { active } = await readJson<{ active?: boolean }>(request);
  const w = await ownWord(env, teacher, id);
  if (Boolean(w.active) === Boolean(active)) return json({ ok: true });
  const now = new Date().toISOString();
  await env.DB.batch([
    w.ownerId !== null
      ? env.DB.prepare("UPDATE words SET active = ?, updated_at = ? WHERE id = ? AND teacher_id = ?").bind(active ? 1 : 0, now, id, teacher.id)
      : env.DB.prepare(
          "INSERT INTO word_overrides (teacher_id, word_id, active, updated_at) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(teacher_id, word_id) DO UPDATE SET active = excluded.active, updated_at = excluded.updated_at",
        ).bind(teacher.id, id, active ? 1 : 0, now),
    env.DB.prepare("INSERT INTO vocab_edits (word_id, user_id, action, before, after) VALUES (?, ?, ?, ?, ?)").bind(
      id,
      teacher.id,
      active ? "restore" : "remove",
      snapshot(w),
      snapshot(w),
    ),
  ]);
  return json({ ok: true });
}

/** Undo this teacher's edits to an official word, going back to the OCR entry. */
async function resetWord(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  const w = await ownWord(env, teacher, id);
  const original = await env.DB.prepare(
    "SELECT w.greek, w.english, w.pos FROM words w JOIN word_overrides o ON o.word_id = w.id AND o.teacher_id = ? " +
      "WHERE w.id = ? AND w.teacher_id IS NULL AND o.greek IS NOT NULL",
  )
    .bind(teacher.id, id)
    .first<{ greek: string; english: string; pos: string }>();
  if (!original) throw new HttpError(409, "This word has no changes to undo");
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE word_overrides SET greek = NULL, headword = NULL, english = NULL, pos = NULL, sort_key = NULL, letter = NULL, " +
        "updated_at = ? WHERE teacher_id = ? AND word_id = ?",
    ).bind(new Date().toISOString(), teacher.id, id),
    env.DB.prepare("INSERT INTO vocab_edits (word_id, user_id, action, before, after) VALUES (?, ?, 'reset', ?, ?)").bind(
      id,
      teacher.id,
      snapshot(w),
      snapshot(original),
    ),
  ]);
  return json({ ok: true });
}

async function history(request: Request, env: Env, id: number): Promise<Response> {
  const teacher = await requireTeacher(request, env);
  await ownWord(env, teacher, id);
  const { results } = await env.DB.prepare(
    "SELECT e.id, e.action, e.before, e.after, e.created_at AS createdAt, u.display_name AS by " +
      "FROM vocab_edits e JOIN users u ON u.id = e.user_id WHERE e.word_id = ? AND e.user_id = ? ORDER BY e.id DESC",
  )
    .bind(id, teacher.id)
    .all<{ before: string | null; after: string | null }>();
  return json({
    edits: results.map((e) => ({ ...e, before: e.before && JSON.parse(e.before), after: e.after && JSON.parse(e.after) })),
  });
}

export function teacherRoute(request: Request, env: Env, path: string): Promise<Response> | null {
  const m = request.method;
  let x: RegExpMatchArray | null;
  if (m === "GET" && path === "/api/teacher/classes") return listClasses(request, env);
  if (m === "GET" && path === "/api/teacher/lists") return listLists(request, env);
  if (m === "POST" && (x = path.match(/^\/api\/teacher\/classes\/(\d+)\/copy$/))) return copyClass(request, env, Number(x[1]));
  if (m === "POST" && (x = path.match(/^\/api\/teacher\/classes\/(\d+)\/join-code$/))) return setJoinCode(request, env, Number(x[1]));
  if (m === "POST" && path === "/api/teacher/classes") return createClass(request, env);
  if ((x = path.match(/^\/api\/teacher\/classes\/(\d+)$/))) {
    const id = Number(x[1]);
    if (m === "GET") return classOverview(request, env, id);
    if (m === "PATCH") return renameClass(request, env, id);
    if (m === "DELETE") return deleteClass(request, env, id);
  }
  if (m === "GET" && (x = path.match(/^\/api\/teacher\/classes\/(\d+)\/heatmap$/))) return classHeatmap(request, env, Number(x[1]));
  if (m === "POST" && (x = path.match(/^\/api\/teacher\/classes\/(\d+)\/students$/))) return addStudents(request, env, Number(x[1]));
  if (m === "POST" && path === "/api/teacher/usernames") return checkUsernames(request, env);
  if ((x = path.match(/^\/api\/teacher\/students\/(\d+)$/))) {
    const id = Number(x[1]);
    if (m === "GET") return student(request, env, id);
    if (m === "PATCH") return updateStudent(request, env, id);
    if (m === "DELETE") return removeStudent(request, env, id);
  }
  if (m === "POST" && (x = path.match(/^\/api\/teacher\/students\/(\d+)\/password$/))) return setPassword(request, env, Number(x[1]));
  if (m === "GET" && (x = path.match(/^\/api\/teacher\/rounds\/(\d+)$/))) return round(request, env, Number(x[1]));
  if (m === "GET" && path === "/api/teacher/words") return listWords(request, env);
  if (m === "POST" && path === "/api/teacher/words") return saveWord(request, env, null);
  if (m === "POST" && path === "/api/teacher/words/validate") return validateWord(request, env);
  if (m === "PUT" && (x = path.match(/^\/api\/teacher\/words\/(\d+)$/))) return saveWord(request, env, Number(x[1]));
  if (m === "POST" && (x = path.match(/^\/api\/teacher\/words\/(\d+)\/active$/))) return setActive(request, env, Number(x[1]));
  if (m === "POST" && (x = path.match(/^\/api\/teacher\/words\/(\d+)\/reset$/))) return resetWord(request, env, Number(x[1]));
  if (m === "GET" && (x = path.match(/^\/api\/teacher\/words\/(\d+)\/history$/))) return history(request, env, Number(x[1]));
  return null;
}
