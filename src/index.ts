import { COOKIE_NAME, clearCookie, hashPassword, readCookie, sessionCookie, signToken, verifyPassword } from "./auth";
import { activeWords, completedRounds, loadStats, roundDetail, roundSummary, vocab, wordsWithStats } from "./data";
import {
  HttpError,
  MIN_PASSWORD,
  USERNAME,
  USERNAME_RULE,
  batchWithRetry,
  isSecure,
  json,
  listContext,
  readBodyText,
  readJson,
  requireUser,
  verifySession,
  type Env,
} from "./http";
import { checkOrigin, checkTurnstile, cspReport, httpsRedirect, limitLogin, limitSignup, turnstileSiteKey, withSecurityHeaders } from "./security";
import { markTyped, senses, type Marked } from "./answers";
import { MODES, POS_FILTERS, ROUND_SIZES, buildOptions, pickWords, questionKind, shuffle, type Word } from "./quiz";
import { adminRoute, checkOcr } from "./admin";
import { EMAIL_RE, accountRoute, emailEnabled, sendVerification } from "./account";
import { publicPage } from "./pages";
import { logError } from "./log";
import { providersOn, purgeExpired, signinRoute } from "./signin";
import { teacherRoute } from "./teacher";

export type { Env };

/** The site's address. */
const SITE_HOST = "gcsegreek.co.uk";
/** Addresses that redirect to it: www, and the original prototype address. */
const REDIRECT_HOSTS = new Set(["www.gcsegreek.co.uk", "greek-to-english.bzwrd.co.uk"]);

const publicUser = (u: { id: number; username: string; displayName: string; role: string; isAdmin?: boolean | number; ownAccount?: boolean | number; classId?: number | null; emailConfirmed?: boolean | number }) => ({
  id: u.id,
  username: u.username,
  displayName: u.displayName,
  role: u.role,
  isAdmin: Boolean(u.isAdmin),
  ownAccount: Boolean(u.ownAccount),
  inClass: Boolean(u.classId),
  emailConfirmed: Boolean(u.emailConfirmed),
});

/** Teachers sign themselves up. Students never do: their teacher creates their account. */
async function register(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ username?: string; email?: string; password?: string; displayName?: string; code?: string; website?: string; turnstile?: string }>(
    request,
  );
  // A field people never see (public/app.js): only form-filling bots put anything in it.
  if (body.website) throw new HttpError(400, "Something went wrong — please try again");
  await limitSignup(request, env);
  await checkTurnstile(request, env, body.turnstile);
  // Teachers sign up with their email, which is also their username (until confirmed, it's just the username).
  const email = (body.email ?? "").trim();
  if (email && !EMAIL_RE.test(email)) throw new HttpError(400, "That email address doesn’t look right");
  const username = (body.username ?? email).trim();
  if (email && !USERNAME.test(username)) throw new HttpError(400, "Please use an email made of letters, numbers, dots and dashes");
  const password = body.password ?? "";
  const displayName = (body.displayName ?? "").trim();
  if (!displayName) throw new HttpError(400, "Please enter your name");
  if (displayName.length > 60) throw new HttpError(400, "Name is too long");
  if (!USERNAME.test(username)) throw new HttpError(400, USERNAME_RULE);
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`);
  const isAdmin = Boolean(env.ADMIN_CODE) && body.code === env.ADMIN_CODE;
  if (env.TEACHER_CODE && body.code !== env.TEACHER_CODE && !isAdmin) throw new HttpError(403, "That teacher code is not right");
  const { hash, salt } = await hashPassword(password);
  const row = await env.DB.prepare(
    "INSERT INTO users (username, display_name, password_hash, password_salt, role, is_admin, email) VALUES (?, ?, ?, ?, 'teacher', ?, ?) " +
      "ON CONFLICT(username) DO NOTHING RETURNING id",
  )
    .bind(username, displayName, hash, salt, isAdmin ? 1 : 0, email && env.EMAIL ? email : null)
    .first<{ id: number }>();
  if (!row) throw new HttpError(409, email ? "There’s already an account with that email — try signing in" : "That username is taken — please choose another");
  if (email && env.EMAIL) await sendVerification(env, { id: row.id, displayName }, email).catch((err) => logError("verify email", err));
  const token = await signToken(row.id, displayName, 0, env.JWT_SECRET);
  return json(
    { user: publicUser({ id: row.id, username, displayName, role: "teacher", isAdmin, emailConfirmed: false }) },
    { status: 201, headers: { "Set-Cookie": sessionCookie(token, isSecure(request, env)) } },
  );
}

async function login(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ username?: string; password?: string }>(request);
  const login = (body.username ?? "").trim();
  await limitLogin(request, env, "password", login);
  // A username, or an email its owner has confirmed. An email can belong to more than one account
  // (a parent's, for two children): then the username is needed.
  const { results } = await env.DB.prepare(
    "SELECT id, username, display_name AS displayName, role, is_admin AS isAdmin, own_account AS ownAccount, class_id AS classId, " +
      "(email_verified_at IS NOT NULL) AS emailConfirmed, token_version AS tokenVersion, password_hash, password_salt " +
      "FROM users WHERE username = ?1 OR (?1 LIKE '%@%' AND email = ?1 COLLATE NOCASE AND email_verified_at IS NOT NULL) LIMIT 5",
  )
    .bind(login)
    .all<{ id: number; username: string; displayName: string; role: string; isAdmin: number; ownAccount: number; classId: number | null; emailConfirmed: number; tokenVersion: number; password_hash: string; password_salt: string }>();
  const password = body.password ?? "";
  const byUsername = results.find((u) => u.username.toLowerCase() === login.toLowerCase());
  const byEmail = results.filter((u) => u !== byUsername);
  if (!byUsername && byEmail.length > 1) throw new HttpError(409, "That email is used by more than one account — sign in with your username");
  // Usernames may look like emails, and anyone can pick one, so a username that happens to be someone
  // else's email must not lock that person out: if its password doesn't match, try the account whose
  // owner confirmed that email.
  let user = null;
  for (const candidate of [byUsername, byEmail.length === 1 ? byEmail[0] : undefined]) {
    if (candidate && (await verifyPassword(password, candidate.password_hash, candidate.password_salt))) { user = candidate; break; }
  }
  if (!user) {
    // Take as long as a real check, so the answer's timing doesn't say whether the account exists.
    if (!byUsername && !byEmail.length) await hashPassword(password);
    throw new HttpError(401, "Wrong username, email or password");
  }
  const token = await signToken(user.id, user.displayName, user.tokenVersion, env.JWT_SECRET);
  return json({ user: publicUser(user) }, { headers: { "Set-Cookie": sessionCookie(token, isSecure(request, env)) } });
}

async function me(request: Request, env: Env): Promise<Response> {
  return json({ user: publicUser(await requireUser(request, env)) });
}

async function createRound(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  const body = await readJson<{ size?: number; mode?: string; pos?: string | null; include?: unknown }>(request);
  const size = Number(body.size);
  const mode = (body.mode ?? "smart") as (typeof MODES)[number];
  const pos = body.pos || null;
  if (!ROUND_SIZES.includes(size as (typeof ROUND_SIZES)[number])) throw new HttpError(400, "Choose 5, 10, 15 or 20");
  if (!MODES.includes(mode)) throw new HttpError(400, "Unknown mode");
  if (pos && !POS_FILTERS.includes(pos as (typeof POS_FILTERS)[number])) throw new HttpError(400, "Unknown word type");
  const include = body.include ?? [];
  if (!Array.isArray(include) || include.length > size || !include.every((id) => Number.isInteger(id))) {
    throw new HttpError(400, "Invalid word list");
  }

  const [words, stats] = await Promise.all([activeWords(env, listContext(user)), loadStats(env, user.id)]);
  const byId = new Map(words.map((w) => [w.id, w]));
  // Words asked for by the student (e.g. "practise my mistakes") come first;
  // the rest of the round is filled by the chosen mode.
  const included = [...new Set(include as number[])].map((id) => byId.get(id)).filter((w): w is Word => !!w);
  const pool = (pos ? words.filter((w) => w.pos === pos) : words).filter((w) => !included.includes(w));
  // A small word type (e.g. 17 pronouns) caps the round at the largest size that fits.
  const available = included.length + pool.length;
  const actualSize = [...ROUND_SIZES].reverse().find((n) => n <= Math.min(size, available)) ?? available;
  if (actualSize < ROUND_SIZES[0]) throw new HttpError(400, "Not enough words of that type");
  const first = included.slice(0, actualSize);
  const picked = shuffle([...first, ...pickWords(pool, stats, actualSize - first.length, mode)]);

  const round = await env.DB.prepare(
    "INSERT INTO rounds (user_id, size, mode, pos_filter) VALUES (?, ?, ?, ?) RETURNING id",
  )
    .bind(user.id, picked.length, mode, pos)
    .first<{ id: number }>();
  if (!round) throw new HttpError(500, "Could not start round");

  // Each word is asked as multiple choice or typed, depending on how well this student knows it.
  const questions = picked.map((w, i) => {
    const kind = questionKind(w, stats.get(w.id));
    return { position: i + 1, word: w, kind, options: kind === "choice" ? buildOptions(w, words) : [] };
  });
  await batchWithRetry(
    env.DB,
    questions.map((q) =>
      env.DB.prepare("INSERT INTO round_questions (round_id, position, word_id, options, kind) VALUES (?, ?, ?, ?, ?)").bind(
        round.id,
        q.position,
        q.word.id,
        JSON.stringify(q.options),
        q.kind,
      ),
    ),
  );
  return json(
    {
      roundId: round.id,
      questions: questions.map((q) => ({
        position: q.position,
        greek: q.word.greek,
        pos: q.word.pos,
        kind: q.kind,
        options: q.options.map((id) => ({ id, english: byId.get(id)!.english })),
      })),
    },
    { status: 201 },
  );
}

const recountRound =
  "UPDATE rounds SET correct = (SELECT COUNT(*) FROM round_questions WHERE round_id = ?1 AND is_correct = 1), " +
  "completed_at = CASE WHEN EXISTS (SELECT 1 FROM round_questions WHERE round_id = ?1 AND answered_at IS NULL) " +
  "THEN NULL ELSE COALESCE(completed_at, ?2) END WHERE id = ?1";

async function answer(request: Request, env: Env, roundId: number): Promise<Response> {
  const user = await requireUser(request, env);
  const ctx = listContext(user);
  const body = await readJson<{ position?: number; choice?: number; text?: string }>(request);
  const q = await env.DB.prepare(
    `WITH ${vocab(4)} SELECT q.word_id, q.kind, q.options, q.answered_at, w.english FROM round_questions q ` +
      "JOIN rounds r ON r.id = q.round_id JOIN vocab w ON w.id = q.word_id " +
      "WHERE q.round_id = ?1 AND q.position = ?2 AND r.user_id = ?3",
  )
    .bind(roundId, body.position ?? null, user.id, ctx.teacher)
    .first<{ word_id: number; kind: string; options: string; answered_at: string | null; english: string }>();
  if (!q) throw new HttpError(404, "Question not found");
  if (q.answered_at !== null) throw new HttpError(409, "Already answered");

  let correct: 0 | 1;
  let chosen: number | null = null;
  let typed: string | null = null;
  let marked: Marked | null = null;
  if (q.kind === "typed") {
    typed = String(body.text ?? "").trim().slice(0, 200);
    if (!typed) throw new HttpError(400, "Type your answer first");
    // A spelling slip is never accepted if it is exactly another word's meaning.
    const { results } = await env.DB.prepare(`WITH ${vocab(2, 3)} SELECT english FROM vocab WHERE active = 1 AND id != ?1`)
      .bind(q.word_id, ctx.teacher, ctx.list)
      .all<{ english: string }>();
    marked = markTyped(q.english, typed, new Set(results.flatMap((r) => senses(r.english))));
    correct = marked.correct ? 1 : 0;
  } else {
    chosen = Number(body.choice);
    if (!(JSON.parse(q.options) as number[]).includes(chosen)) throw new HttpError(400, "Invalid choice");
    correct = chosen === q.word_id ? 1 : 0;
  }

  const now = new Date().toISOString();
  const [update] = await batchWithRetry(env.DB, [
    env.DB.prepare(
      "UPDATE round_questions SET chosen_word_id = ?, typed_answer = ?, is_correct = ?, answered_at = ? " +
        "WHERE round_id = ? AND position = ? AND answered_at IS NULL",
    ).bind(chosen, typed, correct, now, roundId, body.position),
    env.DB.prepare(
      "INSERT INTO word_stats (user_id, word_id, attempts, correct, recent, last_seen) " +
        "SELECT ?, ?, 1, ?, ?, ? WHERE changes() = 1 " +
        "ON CONFLICT(user_id, word_id) DO UPDATE SET attempts = attempts + 1, " +
        "correct = correct + excluded.correct, recent = substr(recent || excluded.recent, -5), " +
        "last_seen = excluded.last_seen",
    ).bind(user.id, q.word_id, correct, String(correct), now),
    env.DB.prepare(recountRound).bind(roundId, now),
  ]);
  if (update.meta.changes !== 1) throw new HttpError(409, "Already answered");
  return json({
    correct: correct === 1,
    kind: q.kind,
    answerId: q.word_id,
    answer: q.english,
    close: marked?.close ?? false,
    matched: marked?.matched ?? null,
  });
}

/** "I was right": the student marks a typed answer correct. Recorded as self-marked for the teacher. */
async function override(request: Request, env: Env, roundId: number): Promise<Response> {
  const user = await requireUser(request, env);
  const body = await readJson<{ position?: number }>(request);
  const q = await env.DB.prepare(
    "SELECT q.word_id, q.kind, q.is_correct, q.answered_at FROM round_questions q " +
      "JOIN rounds r ON r.id = q.round_id WHERE q.round_id = ? AND q.position = ? AND r.user_id = ?",
  )
    .bind(roundId, body.position ?? null, user.id)
    .first<{ word_id: number; kind: string; is_correct: number | null; answered_at: string | null }>();
  if (!q) throw new HttpError(404, "Question not found");
  if (q.kind !== "typed" || q.answered_at === null || q.is_correct !== 0) throw new HttpError(409, "Only a wrong typed answer can be changed");
  const [update] = await batchWithRetry(env.DB, [
    env.DB.prepare(
      "UPDATE round_questions SET is_correct = 1, overridden = 1 WHERE round_id = ? AND position = ? AND is_correct = 0",
    ).bind(roundId, body.position),
    // Turn this answer's '0' (the latest in `recent`) into a '1'.
    env.DB.prepare(
      "UPDATE word_stats SET correct = correct + 1, recent = substr(recent, 1, length(recent) - 1) || '1' " +
        "WHERE user_id = ? AND word_id = ? AND changes() = 1 AND substr(recent, -1) = '0'",
    ).bind(user.id, q.word_id),
    env.DB.prepare(recountRound).bind(roundId, new Date().toISOString()),
  ]);
  if (update.meta.changes !== 1) throw new HttpError(409, "Already changed");
  return json({ correct: true });
}

async function listRounds(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  return json({ rounds: await completedRounds(env, user.id, 100) });
}

async function getRound(request: Request, env: Env, roundId: number): Promise<Response> {
  const user = await requireUser(request, env);
  const detail = await roundDetail(env, roundId, { userId: user.id, editsBy: listContext(user).teacher });
  if (!detail) throw new HttpError(404, "Round not found");
  return json(detail);
}

async function wordStats(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  const [words, summary] = await Promise.all([wordsWithStats(env, user.id, listContext(user)), roundSummary(env, user.id)]);
  return json({ words, summary });
}

// ---------- Analytics ----------
// Quick Web Analytics (cookieless), served from this domain so ad blockers don't hide real visits.
// The page code (public/analytics.js) sends no names, usernames or record ids.
const QWA = "https://analytics.riffology.co";

async function analyticsScript(): Promise<Response> {
  const res = await fetch(`${QWA}/t.js`, { cf: { cacheTtl: 3_600, cacheEverything: true } });
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}

async function analyticsEvent(request: Request): Promise<Response> {
  // A page-view event is a few hundred bytes.
  const body = await readBodyText(request, 4 * 1024).catch(() => null);
  if (body === null) return new Response(null, { status: 413 });
  const res = await fetch(`${QWA}/e`, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "text/plain",
      "User-Agent": request.headers.get("User-Agent") ?? "",
      // Visitors are counted from IP + user agent, hashed with a daily salt; neither is stored.
      "X-Forwarded-For": request.headers.get("CF-Connecting-IP") ?? "",
    },
  });
  return new Response(res.body, { status: res.status, headers: { "Cache-Control": "no-store" } });
}

/** The landing page — except for someone already signed in, who goes straight to the app. */
async function home(request: Request, env: Env): Promise<Response> {
  const token = readCookie(request, COOKIE_NAME);
  if (token && (await verifySession(token, env))) {
    return new Response(null, { status: 302, headers: { Location: "/app", "Cache-Control": "no-store", Vary: "Cookie" } });
  }
  const page = await env.ASSETS.fetch(request);
  const res = new Response(page.body, page);
  res.headers.set("Vary", "Cookie");
  return res;
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (path === "/" && (method === "GET" || method === "HEAD")) return home(request, env);
  if (method === "GET" && path === "/p/script.js") return analyticsScript();
  if (method === "POST" && path === "/p/event") return analyticsEvent(request);
  if (method === "POST" && path === "/p/csp") return cspReport(request, env);
  if (!path.startsWith("/api/")) {
    const page = await publicPage(request, env, path);
    if (page) return page;
  }
  const roundMatch = path.match(/^\/api\/rounds\/(\d+)(\/answer|\/override)?$/);

  if (method === "GET" && path === "/api/signup") {
    const { results: lists } = await env.DB.prepare("SELECT id, name FROM word_lists WHERE status = 'published' ORDER BY published_at DESC, id DESC").all();
    return json({ codeRequired: Boolean(env.TEACHER_CODE), email: emailEnabled(env), lists, turnstile: turnstileSiteKey(env), ...providersOn(env) });
  }
  const signin = signinRoute(request, env, path);
  if (signin) return signin;
  const account = accountRoute(request, env, path);
  if (account) return account;
  if (method === "POST" && path === "/api/register") return register(request, env);
  if (method === "POST" && path === "/api/login") return login(request, env);
  if (method === "POST" && path === "/api/logout")
    return json({ ok: true }, { headers: { "Set-Cookie": clearCookie(isSecure(request, env)) } });
  if (method === "GET" && path === "/api/me") return me(request, env);
  if (method === "GET" && path === "/api/stats") return wordStats(request, env);
  if (method === "GET" && path === "/api/rounds") return listRounds(request, env);
  if (method === "POST" && path === "/api/rounds") return createRound(request, env);
  if (roundMatch && method === "POST" && roundMatch[2] === "/answer") return answer(request, env, Number(roundMatch[1]));
  if (roundMatch && method === "POST" && roundMatch[2] === "/override") return override(request, env, Number(roundMatch[1]));
  if (roundMatch && method === "GET" && !roundMatch[2]) return getRound(request, env, Number(roundMatch[1]));
  if (path.startsWith("/api/admin/")) {
    const res = adminRoute(request, env, path);
    if (res) return res;
  }
  if (path.startsWith("/api/teacher/")) {
    const res = teacherRoute(request, env, path);
    if (res) return res;
  }
  throw new HttpError(404, "Not found");
}

export default {
  /** wrangler.jsonc triggers: weekly, look for a new word list on OCR's site; daily, delete expired sign-in data. */
  async scheduled(controller, env, ctx): Promise<void> {
    if (controller.cron === "0 3 * * *") ctx.waitUntil(purgeExpired(env).catch((err) => logError("purgeExpired", err)));
    else ctx.waitUntil(checkOcr(env));
  },
  async fetch(request, env): Promise<Response> {
    return withSecurityHeaders(request, env, await handle(request, env));
  },
} satisfies ExportedHandler<Env>;

async function handle(request: Request, env: Env): Promise<Response> {
  try {
    if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) throw new Error("JWT_SECRET is missing or too short");
    const toHttps = httpsRedirect(request, env);
    if (toHttps) return toHttps;
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith("/api/");
    if (isApi) checkOrigin(request);
    // Page loads on an old address move permanently to the same path on the site (the browser keeps any #/…).
    // API calls there still work, so a tab already open on the old address isn't broken mid-round.
    if (REDIRECT_HOSTS.has(url.hostname) && !isApi && (request.method === "GET" || request.method === "HEAD")) {
      return Response.redirect(`https://${SITE_HOST}${url.pathname}${url.search}`, 301);
    }
    const workerPage = url.pathname === "/" || url.pathname.startsWith("/p/") || url.pathname.startsWith("/auth/") || url.pathname === "/sitemap.xml"
      || url.pathname === "/vocabulary" || url.pathname.startsWith("/vocabulary/");
    if (!isApi && !workerPage) return env.ASSETS.fetch(request);
    return await route(request, env);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message, ...err.details }, { status: err.status });
    logError("unhandled", err);
    return json({ error: "Something went wrong" }, { status: 500 });
  }
}
