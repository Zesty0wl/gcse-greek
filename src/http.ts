// Shared request/response helpers and access checks.
import { COOKIE_NAME, readCookie, verifyToken, type Claims } from "./auth";
import { logError } from "./log";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  JWT_SECRET: string;
  /**
   * The previous JWT_SECRET while the secret is being changed: sessions it signed still work until they
   * expire (30 days), and every new session is signed with JWT_SECRET. Remove it after 30 days.
   */
  JWT_SECRET_PREVIOUS?: string;
  /** If set, teachers need this code to create an account. Students are only ever added by their teacher. */
  TEACHER_CODE?: string;
  /** For development and tests only (never set in production): signing up with this code creates an admin. */
  ADMIN_CODE?: string;
  /** Cloudflare Email Service (wrangler.jsonc send_email). Without it, email features are hidden. */
  EMAIL?: SendEmail;
  /** "1" in .dev.vars only: the local development / test server (plain http, no HTTPS redirect). */
  LOCAL_DEV?: string;
  /** Sign in with Google (OAuth web client). Redirect URI https://gcsegreek.co.uk/auth/callback/google. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Sign in with Apple: Services ID, team, key id and the .p8 key (Worker secret). Return URL https://gcsegreek.co.uk/auth/callback/apple. */
  APPLE_SERVICES_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  /** Local tests only (with LOCAL_DEV=1): a stand-in Google/Apple server (test/oidc-mock.js). */
  MOCK_OIDC?: string;
  /** Turnstile on the sign-up forms (src/security.ts). The site key is public (wrangler.jsonc vars), the secret isn't. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  /** Rate limiters (wrangler.jsonc ratelimits; src/security.ts). */
  RL_LOGIN_USER?: RateLimit;
  RL_LOGIN_IP?: RateLimit;
  RL_SIGNUP_IP?: RateLimit;
  RL_EMAIL?: RateLimit;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Extra fields returned alongside `error` (e.g. validation details). */
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}

/** Most JSON bodies are a few hundred bytes; 64 KB leaves room for a pasted class list. */
export const MAX_JSON_BYTES = 64 * 1024;

/**
 * Read at most `limit` bytes of the body, refusing anything larger before it is buffered:
 * by Content-Length when there is one, and by counting as it streams when there isn't.
 */
export async function readBodyText(request: Request, limit: number): Promise<string> {
  const declared = Number(request.headers.get("Content-Length") ?? "");
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, "That's too much to send at once");
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, "That's too much to send at once");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

export async function readJson<T>(request: Request, limit = MAX_JSON_BYTES): Promise<T> {
  // Requiring a JSON body blocks cross-site form posts (CSRF) along with SameSite cookies.
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") {
    throw new HttpError(415, "Expected JSON");
  }
  const text = await readBodyText(request, limit);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

/**
 * Add `by` to a counter in app_state that starts again `windowMs` after it was first counted, and return
 * the new count. It's one statement, so requests arriving together each count (none are lost).
 */
export async function bumpCounter(env: Env, key: string, windowMs: number, by = 1): Promise<number> {
  const now = Date.now();
  const row = await env.DB.prepare(
    "INSERT INTO app_state (key, value) VALUES (?1, json_object('n', ?3, 'since', ?2)) ON CONFLICT(key) DO UPDATE SET " +
      "value = CASE WHEN json_extract(value, '$.since') < ?2 - ?4 THEN json_object('n', ?3, 'since', ?2) " +
      "ELSE json_set(value, '$.n', json_extract(value, '$.n') + ?3) END, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "RETURNING json_extract(value, '$.n') AS n",
  )
    .bind(key, now, by, windowMs)
    .first<{ n: number }>();
  return row?.n ?? by;
}

export const USERNAME = /^[a-zA-Z0-9_.@+-]{3,64}$/;
export const USERNAME_RULE = "Usernames are 3–64 letters or numbers (dots, dashes, @ and _ are fine too)";
export const MIN_PASSWORD = 6;

/**
 * Admin accounts are site operators, not teachers: in the database they are role 'teacher' with
 * is_admin = 1 (the role's CHECK can't be changed without rebuilding users), and everything that
 * counts or lists teachers leaves them out.
 */
export interface User {
  id: number;
  username: string;
  displayName: string;
  role: "student" | "teacher";
  /** A student's teacher (null for teachers, and for students made before classes existed with no teacher). */
  teacherId: number | null;
  classId: number | null;
  /** A student who signed up themselves (their account isn't their teacher's to rename or delete). */
  ownAccount: boolean;
  /** Has an email address its owner has confirmed (usable to sign in and reset a password). */
  emailConfirmed: boolean;
  isAdmin: boolean;
  /** The word list this user practises: their class's list; for a teacher, their newest class's (or the newest list). */
  listId: number | null;
  /** When this session began (seconds): some changes need a recent sign-in. */
  signedInAt: number;
}

/**
 * The signed-in user, read from the database on every call so a role change, a new password
 * (which ends older sessions) or a removed account takes effect immediately.
 */
export async function requireUser(request: Request, env: Env): Promise<User> {
  const token = readCookie(request, COOKIE_NAME);
  const claims = token ? await verifySession(token, env) : null;
  const user = claims
    ? await env.DB.prepare(
        "SELECT u.id, u.username, u.display_name AS displayName, u.role, u.teacher_id AS teacherId, u.class_id AS classId, " +
          "u.is_admin AS isAdmin, u.own_account AS ownAccount, (u.email_verified_at IS NOT NULL) AS emailConfirmed, " +
          "u.token_version AS tokenVersion, u.last_seen_at AS lastSeen, COALESCE(" +
          "(SELECT list_id FROM classes WHERE id = u.class_id), " +
          "(SELECT list_id FROM classes WHERE teacher_id = u.id ORDER BY id DESC LIMIT 1), " +
          "(SELECT id FROM word_lists WHERE id = u.list_id AND status = 'published'), " +
          "(SELECT id FROM word_lists WHERE status = 'published' ORDER BY published_at DESC, id DESC LIMIT 1)) AS listId " +
          "FROM users u WHERE u.id = ?",
      )
        .bind(claims.sub)
        .first<Omit<User, "isAdmin" | "ownAccount" | "emailConfirmed" | "signedInAt"> & { isAdmin: number; ownAccount: number; emailConfirmed: number; tokenVersion: number; lastSeen: string | null }>()
    : null;
  if (!claims || !user || user.tokenVersion !== (claims.v ?? 0)) throw new HttpError(401, "Please sign in");
  const { tokenVersion: _, lastSeen, ...rest } = user;
  await recordVisit(env, rest.id, lastSeen);
  return { ...rest, isAdmin: rest.isAdmin === 1, ownAccount: rest.ownAccount === 1, emailConfirmed: rest.emailConfirmed === 1, signedInAt: claims.iat };
}

/** Usage is written at most this often per person. */
const SEEN_EVERY_MS = 5 * 60_000;
/** Back after this long away counts as a new visit. */
const NEW_VISIT_MS = 30 * 60_000;

/** Note that someone is using the site: last seen, and today's visits (see migrations/0007_usage.sql). */
async function recordVisit(env: Env, userId: number, lastSeen: string | null) {
  const now = new Date();
  const prev = lastSeen ? new Date(lastSeen).getTime() : 0;
  if (now.getTime() - prev < SEEN_EVERY_MS) return;
  const iso = now.toISOString();
  const newVisit = now.getTime() - prev >= NEW_VISIT_MS ? 1 : 0;
  try {
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").bind(iso, userId),
      env.DB.prepare(
        "INSERT INTO user_days (user_id, day, visits, first_at, last_at) VALUES (?1, ?2, 1, ?3, ?3) " +
          "ON CONFLICT(user_id, day) DO UPDATE SET visits = visits + ?4, last_at = ?3",
      ).bind(userId, iso.slice(0, 10), iso, newVisit),
    ]);
  } catch (err) {
    // Usage figures must never stop someone using the site.
    logError("recordVisit", err);
  }
}

export async function requireAdmin(request: Request, env: Env): Promise<User> {
  const user = await requireUser(request, env);
  if (!user.isAdmin) throw new HttpError(403, "Admins only");
  return user;
}

/** A teacher. Admin accounts run the service and never act as teachers (no classes or students). */
export async function requireTeacher(request: Request, env: Env): Promise<User> {
  const user = await requireUser(request, env);
  if (user.role !== "teacher" || user.isAdmin) throw new HttpError(403, "Teachers only");
  return user;
}

/**
 * The words this user practises: which list, seen through which teacher's edits
 * (their own for a teacher, their teacher's for a student; null = no edits).
 */
export interface ListContext {
  teacher: number | null;
  list: number | null;
}
export const listContext = (user: User): ListContext => ({ teacher: user.role === "teacher" ? user.id : user.teacherId, list: user.listId });

// D1 batches are atomic, so a transient failure can safely be retried.
export async function batchWithRetry(db: D1Database, statements: D1PreparedStatement[]) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.batch(statements);
    } catch (err) {
      const transient = /SQLITE_BUSY|Network connection lost|reset because its code was updated|storage operation exceeded timeout/i;
      if (attempt >= 3 || !transient.test(String(err))) throw err;
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
}

/** Session cookies are always Secure, except on the local development server (plain http). */
export const isSecure = (request: Request, env: Env) => {
  const { protocol, hostname } = new URL(request.url);
  return protocol === "https:" || !(env.LOCAL_DEV === "1" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname));
};

/** A session token signed with the current secret, or the previous one while it is being changed. */
export async function verifySession(token: string, env: Env): Promise<Claims | null> {
  return (await verifyToken(token, env.JWT_SECRET)) ?? (env.JWT_SECRET_PREVIOUS ? await verifyToken(token, env.JWT_SECRET_PREVIOUS) : null);
}
