// Accounts people manage themselves: students who sign up on their own, joining and leaving a
// teacher's class with a join code, email for password resets, and deleting your own account.
//
// Consent and privacy: a teacher never adds an existing account to their class; the student does,
// by entering the class's join code after being told the teacher will see their practice history.
import { hashPassword, sessionCookie, signToken, verifyPassword } from "./auth";
import {
  HttpError,
  MIN_PASSWORD,
  USERNAME,
  USERNAME_RULE,
  bumpCounter,
  isSecure,
  json,
  readJson,
  requireUser,
  type Env,
  type User,
} from "./http";
import { logError } from "./log";
import { checkTurnstile, limitEmail, limitLogin, limitSignup } from "./security";
import { signInMethods } from "./signin";

/** Changes that need a recent sign-in when there's no password to ask for (seconds). */
const RECENT_SIGN_IN = 15 * 60;
export const signedInRecently = (u: User) => Date.now() / 1000 - u.signedInAt < RECENT_SIGN_IN;

/**
 * Adding, changing or removing a way to sign in needs a recent sign-in (or the password typed again,
 * see reauth), so someone using a computer left signed in can't give themselves a lasting way in.
 */
export function requireRecentSignIn(u: User) {
  if (!signedInRecently(u)) throw new HttpError(403, "For your security, please confirm it’s you first", { reauth: true });
}

export const SITE = "https://gcsegreek.co.uk";
const FROM = { email: "hello@gcsegreek.co.uk", name: "GCSE Greek" };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Every email the site sends in a day, all kinds together (normally a handful). */
const MAX_EMAILS_PER_DAY = 2_000;
export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
/** Join codes: no 0/O, 1/I/L, so they're easy to read off a board. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Failed join attempts allowed per student per hour (codes are 31^6 ≈ 900 million). */
const MAX_JOIN_FAILS = 10;
/** Confirmation emails per account per hour (each "send the link again" press sends one), and to one address. */
const MAX_VERIFY_EMAILS = 5;

export const emailEnabled = (env: Env) => Boolean(env.EMAIL);

const publicUser = (u: User) => ({
  id: u.id, username: u.username, displayName: u.displayName, role: u.role, isAdmin: u.isAdmin, ownAccount: u.ownAccount,
});

export function newJoinCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const c = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `${c.slice(0, 3)}-${c.slice(3)}`;
}
const normaliseCode = (raw: unknown) => {
  const c = String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 6 ? `${c.slice(0, 3)}-${c.slice(3)}` : "";
};

// ---------- Email ----------

export async function sha256(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sendEmail(env: Env, to: string, subject: string, lines: string[], link: { url: string; label: string }) {
  if (!env.EMAIL) throw new HttpError(503, "Email isn’t available yet");
  const text = [...lines, "", `${link.label}: ${link.url}`, "", "— GCSE Greek, gcsegreek.co.uk"].join("\n");
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#151513;max-width:520px">
    <p style="font-weight:700;font-size:18px;margin:0 0 16px">GCSE Greek</p>
    ${lines.map((l) => `<p style="margin:0 0 12px">${l.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)}</p>`).join("")}
    <p style="margin:24px 0"><a href="${link.url}" style="background:#1c5cab;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:600">${link.label}</a></p>
    <p style="color:#6f6e69;font-size:13px;margin:0">If the button doesn’t work, copy this link into your browser:<br>${link.url}</p>
  </div>`;
  // A ceiling on everything the site sends in a day, so nobody can use it to send mail by the
  // thousand (which would also stop real sign-in and reset emails arriving).
  if ((await bumpCounter(env, "emails-sent", DAY)) > MAX_EMAILS_PER_DAY) {
    logError("email", new Error("daily email limit reached"));
    throw new HttpError(503, "We can’t send email just now — please try again tomorrow, or sign in another way");
  }
  try {
    await env.EMAIL.send({ to, from: FROM, subject, text, html } as unknown as EmailMessageBuilder);
  } catch (err) {
    logError("email send failed", err);
    throw new HttpError(503, "We couldn’t send the email just now — please try again later");
  }
}

/** A one-time link (only its hash is stored). */
async function emailToken(env: Env, userId: number, purpose: "verify" | "reset", email: string, hours: number) {
  const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT INTO email_tokens (token_hash, user_id, purpose, email, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256(token), userId, purpose, email, new Date(Date.now() + hours * HOUR).toISOString())
    .run();
  return token;
}

/** Stop an account being used to send endless confirmation emails (to any address it likes). */
async function checkVerifyAllowance(env: Env, userId: number) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_tokens WHERE user_id = ? AND purpose = 'verify' AND created_at > ?")
    .bind(userId, new Date(Date.now() - HOUR).toISOString())
    .first<{ n: number }>();
  if ((row?.n ?? 0) >= MAX_VERIFY_EMAILS) throw new HttpError(429, "We’ve sent several emails already — please wait an hour and try again");
}

/** The same limit per address, so many accounts can't between them flood one person's inbox. */
async function checkAddressAllowance(env: Env, email: string) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_tokens WHERE email = ? COLLATE NOCASE AND purpose = 'verify' AND created_at > ?")
    .bind(email, new Date(Date.now() - HOUR).toISOString())
    .first<{ n: number }>();
  if ((row?.n ?? 0) >= MAX_VERIFY_EMAILS) throw new HttpError(429, "We’ve sent several emails to that address already — please wait an hour and try again");
}

export async function sendVerification(env: Env, user: { id: number; displayName: string }, email: string) {
  await checkVerifyAllowance(env, user.id);
  await checkAddressAllowance(env, email);
  const token = await emailToken(env, user.id, "verify", email, 72);
  await sendEmail(env, email, "Confirm your email for GCSE Greek", [
    `Hello ${user.displayName},`,
    "Please confirm this email address so it can be used to reset your GCSE Greek password if you ever forget it.",
    "If you didn’t ask for this, you can ignore this email.",
  ], { url: `${SITE}/app#/email/confirm/${token}`, label: "Confirm my email" });
  return token;
}

/**
 * Links in older confirmation emails pointed here. Opening a link must not confirm anything by itself
 * (mail scanners open links too), so this only passes the token on to the page with the button.
 */
function verifyEmailLink(request: Request): Response {
  const token = (new URL(request.url).searchParams.get("token") ?? "").replace(/[^0-9a-f]/gi, "");
  return new Response(null, { status: 302, headers: { Location: `/app#/email/confirm/${token}`, "Cache-Control": "no-store" } });
}

/** The "Confirm my email" button on the page the email links to: mark the address as confirmed. */
async function verifyEmail(request: Request, env: Env): Promise<Response> {
  const token = String((await readJson<{ token?: string }>(request)).token ?? "");
  const row = await env.DB.prepare(
    "SELECT user_id AS userId, email FROM email_tokens WHERE token_hash = ? AND purpose = 'verify' AND used_at IS NULL AND expires_at > ?",
  )
    .bind(await sha256(token), new Date().toISOString())
    .first<{ userId: number; email: string }>();
  const now = new Date().toISOString();
  if (row) {
    await env.DB.batch([
      env.DB.prepare("UPDATE email_tokens SET used_at = ? WHERE token_hash = ?").bind(now, await sha256(token)),
      env.DB.prepare("UPDATE users SET email_verified_at = ? WHERE id = ? AND email = ?").bind(now, row.userId, row.email),
    ]);
  }
  // The page works signed out too: people often open the email on another device.
  return json({ confirmed: Boolean(row) });
}

/** "Forgot password": always the same answer, so it never reveals whether an account or email exists. */
async function forgotPassword(request: Request, env: Env): Promise<Response> {
  const { username = "" } = await readJson<{ username?: string }>(request);
  await limitEmail(request, env);
  // A username, or a confirmed email (which may belong to more than one account: each gets its own link).
  const { results: accounts } = await env.DB.prepare(
    "SELECT id, username, display_name AS displayName, email FROM users WHERE email IS NOT NULL AND email_verified_at IS NOT NULL " +
      "AND (username = ?1 OR (?1 LIKE '%@%' AND email = ?1 COLLATE NOCASE)) LIMIT 5",
  )
    .bind(username.trim())
    .all<{ id: number; username: string; displayName: string; email: string }>();
  for (const u of accounts) {
    if (!env.EMAIL) break;
    const recent = await env.DB.prepare("SELECT 1 FROM email_tokens WHERE user_id = ? AND purpose = 'reset' AND created_at > ?")
      .bind(u.id, new Date(Date.now() - 5 * 60_000).toISOString())
      .first();
    if (!recent) {
      const token = await emailToken(env, u.id, "reset", u.email, 1);
      // Even if sending fails, the answer stays the same, so it never reveals which accounts have an email.
      await sendEmail(env, u.email, "Reset your GCSE Greek password", [
        `Hello ${u.displayName},`,
        `Someone asked to reset the password for the GCSE Greek account “${u.username}”. The link below works for one hour.`,
        "If it wasn’t you, you can ignore this email — your password hasn’t changed.",
      ], { url: `${SITE}/app#/reset/${token}`, label: "Choose a new password" }).catch(() => {});
    }
  }
  return json({ ok: true });
}

async function resetPassword(request: Request, env: Env): Promise<Response> {
  const { token = "", password = "" } = await readJson<{ token?: string; password?: string }>(request);
  await limitEmail(request, env);
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`);
  const hashToken = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT t.user_id AS userId FROM email_tokens t JOIN users u ON u.id = t.user_id " +
      "WHERE t.token_hash = ? AND t.purpose = 'reset' AND t.used_at IS NULL AND t.expires_at > ? AND u.email = t.email",
  )
    .bind(hashToken, new Date().toISOString())
    .first<{ userId: number }>();
  if (!row) throw new HttpError(400, "This link has expired — ask for a new one");
  const { hash, salt } = await hashPassword(password);
  await env.DB.batch([
    env.DB.prepare("UPDATE email_tokens SET used_at = ? WHERE token_hash = ?").bind(new Date().toISOString(), hashToken),
    env.DB.prepare("UPDATE users SET password_hash = ?, password_salt = ?, token_version = token_version + 1 WHERE id = ?").bind(hash, salt, row.userId),
  ]);
  return json({ ok: true });
}

// ---------- Student sign-up ----------

/** A student signing up on their own: no teacher, their own choice of word list. 13 or over only. */
async function registerStudent(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ username?: string; password?: string; displayName?: string; listId?: number; over13?: boolean; email?: string; website?: string; turnstile?: string }>(request);
  if (body.website) throw new HttpError(400, "Something went wrong — please try again");
  await limitSignup(request, env);
  await checkTurnstile(request, env, body.turnstile);
  const displayName = (body.displayName ?? "").trim().replace(/\s+/g, " ");
  const username = (body.username ?? "").trim();
  const password = body.password ?? "";
  const email = (body.email ?? "").trim();
  if (!displayName) throw new HttpError(400, "Please enter your first name");
  if (displayName.length > 40) throw new HttpError(400, "Name is too long");
  if (!USERNAME.test(username)) throw new HttpError(400, USERNAME_RULE);
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`);
  if (body.over13 !== true) throw new HttpError(400, "You need to be 13 or over to make your own account — ask your teacher to add you instead");
  if (email && !EMAIL_RE.test(email)) throw new HttpError(400, "That email address doesn’t look right");
  const list = await env.DB.prepare("SELECT id FROM word_lists WHERE id = ? AND status = 'published'").bind(Number(body.listId) || 0).first<{ id: number }>();
  if (!list) throw new HttpError(400, "Choose which summer you sit the exam");
  const { hash, salt } = await hashPassword(password);
  const row = await env.DB.prepare(
    "INSERT INTO users (username, display_name, password_hash, password_salt, role, own_account, list_id, email) " +
      "VALUES (?, ?, ?, ?, 'student', 1, ?, ?) ON CONFLICT(username) DO NOTHING RETURNING id",
  )
    .bind(username, displayName, hash, salt, list.id, email && env.EMAIL ? email : null)
    .first<{ id: number }>();
  if (!row) throw new HttpError(409, "That username is taken — please choose another");
  if (email && env.EMAIL) await sendVerification(env, { id: row.id, displayName }, email).catch((err) => logError("verify email", err));
  const token = await signToken(row.id, displayName, 0, env.JWT_SECRET);
  return json(
    { user: { id: row.id, username, displayName, role: "student", isAdmin: false, ownAccount: true } },
    { status: 201, headers: { "Set-Cookie": sessionCookie(token, isSecure(request, env)) } },
  );
}

// ---------- Your account ----------

/** Everything the account page shows. */
async function accountDetails(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  const row = await env.DB.prepare(
    "SELECT u.email, u.email_verified_at AS emailVerifiedAt, u.list_id AS ownListId, c.name AS className, c.list_id AS classListId, " +
      "t.display_name AS teacherName FROM users u LEFT JOIN classes c ON c.id = u.class_id LEFT JOIN users t ON t.id = u.teacher_id WHERE u.id = ?",
  )
    .bind(user.id)
    .first<{ email: string | null; emailVerifiedAt: string | null; ownListId: number | null; className: string | null; classListId: number | null; teacherName: string | null }>();
  const { results: lists } = await env.DB.prepare(
    "SELECT id, name FROM word_lists WHERE status = 'published' ORDER BY published_at DESC, id DESC",
  ).all();
  return json({
    user: publicUser(user),
    email: row?.email ?? null,
    emailVerified: Boolean(row?.emailVerifiedAt),
    emailEnabled: emailEnabled(env),
    listId: user.listId,
    lists,
    className: row?.className ?? null,
    teacherName: row?.teacherName ?? null,
    signIn: await signInMethods(env, user.id),
    recentSignIn: signedInRecently(user),
  });
}

/** Who can manage their own sign-in: teachers, and students with their own account. */
const managesOwnAccount = (u: User) => u.role === "teacher" || u.ownAccount;

async function changePassword(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  if (!managesOwnAccount(user)) throw new HttpError(403, "Ask your teacher to set a new password");
  const body = await readJson<{ current?: string; password?: string }>(request);
  const row = await env.DB.prepare("SELECT password_hash, password_salt, token_version FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ password_hash: string; password_salt: string; token_version: number }>();
  if (row?.password_hash === "") {
    // No password yet (signs in by email, Google or Apple): setting one needs a recent sign-in instead.
    if (!signedInRecently(user)) throw new HttpError(403, "For your security, sign out and back in, then set a password within 15 minutes");
  } else if (!row || !(await verifyPassword(body.current ?? "", row.password_hash, row.password_salt))) {
    throw new HttpError(403, "Your current password isn’t right");
  }
  const password = body.password ?? "";
  if (password.length < MIN_PASSWORD) throw new HttpError(400, `Password must be at least ${MIN_PASSWORD} characters`);
  const { hash, salt } = await hashPassword(password);
  const version = row.token_version + 1;
  await env.DB.prepare("UPDATE users SET password_hash = ?, password_salt = ?, token_version = ? WHERE id = ?").bind(hash, salt, version, user.id).run();
  const token = await signToken(user.id, user.displayName, version, env.JWT_SECRET);
  return json({ ok: true }, { headers: { "Set-Cookie": sessionCookie(token, isSecure(request, env)) } });
}

/** Add or change the email used for password resets (sends a confirmation link), or remove it. */
async function setEmail(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  if (!managesOwnAccount(user)) throw new HttpError(403, "Your teacher manages this account");
  requireRecentSignIn(user);
  const email = String((await readJson<{ email?: string }>(request)).email ?? "").trim();
  if (!email) {
    await env.DB.prepare("UPDATE users SET email = NULL, email_verified_at = NULL WHERE id = ?").bind(user.id).run();
    return json({ ok: true });
  }
  if (!env.EMAIL) throw new HttpError(503, "Email isn’t available yet");
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "That email address doesn’t look right");
  await limitEmail(request, env);
  await checkVerifyAllowance(env, user.id);
  await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = NULL WHERE id = ?").bind(email, user.id).run();
  const token = await sendVerification(env, user, email);
  // Local development only (never set on Cloudflare): the tests read the link from the answer.
  return json({ ok: true, sent: true, ...(env.LOCAL_DEV === "1" ? { devToken: token } : {}) });
}

/** Typing the password again counts as a fresh sign-in (for the changes that need one). */
async function reauth(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  const { password = "" } = await readJson<{ password?: string }>(request);
  await limitLogin(request, env, "password", user.username);
  const row = await env.DB.prepare("SELECT password_hash, password_salt, token_version FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ password_hash: string; password_salt: string; token_version: number }>();
  if (!row || row.password_hash === "") throw new HttpError(403, "You sign in without a password, so sign out and back in instead");
  if (!(await verifyPassword(password, row.password_hash, row.password_salt))) throw new HttpError(403, "That password isn’t right");
  const token = await signToken(user.id, user.displayName, row.token_version, env.JWT_SECRET);
  return json({ ok: true }, { headers: { "Set-Cookie": sessionCookie(token, isSecure(request, env)) } });
}

/** An independent student chooses their word list (a class's list takes priority while they're in one). */
async function setList(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  if (user.role !== "student" || !user.ownAccount) throw new HttpError(403, "Your teacher chooses your word list");
  const { listId } = await readJson<{ listId?: number }>(request);
  const list = await env.DB.prepare("SELECT id FROM word_lists WHERE id = ? AND status = 'published'").bind(Number(listId) || 0).first<{ id: number }>();
  if (!list) throw new HttpError(400, "Choose a word list");
  await env.DB.prepare("UPDATE users SET list_id = ? WHERE id = ?").bind(list.id, user.id).run();
  return json({ ok: true });
}

/** Students with their own account can delete it, with all their practice history. */
async function deleteAccount(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  if (user.role !== "student" || !user.ownAccount) throw new HttpError(403, "Ask your teacher (or, for teacher accounts, us) to delete this account");
  const { password = "" } = await readJson<{ password?: string }>(request);
  const row = await env.DB.prepare("SELECT password_hash, password_salt FROM users WHERE id = ?").bind(user.id).first<{ password_hash: string; password_salt: string }>();
  if (row?.password_hash === "") {
    if (!signedInRecently(user)) throw new HttpError(403, "For your security, sign out and back in, then delete your account within 15 minutes");
  } else if (!row || !(await verifyPassword(password, row.password_hash, row.password_salt))) throw new HttpError(403, "That password isn’t right");
  await env.DB.prepare("DELETE FROM users WHERE id = ? AND own_account = 1").bind(user.id).run();
  return json({ ok: true });
}

// ---------- Joining a class ----------

// Each look-up uses one of MAX_JOIN_FAILS tries an hour before the code is checked (so tries sent
// together can't all get in under the limit), and a code that matches gives its try back.
const joinTries = (env: Env, userId: number, by: number) => bumpCounter(env, `join-fails:${userId}`, HOUR, by);

/** Look a code up (to show "Year 11 Greek — Ms Hart" before joining), or join with it. */
async function joinClass(request: Request, env: Env, confirm: boolean): Promise<Response> {
  const user = await requireUser(request, env);
  if (user.role !== "student") throw new HttpError(403, "Only students can join a class");
  if (!user.ownAccount) throw new HttpError(403, "Your teacher manages your account, so you’re already in their class");
  const code = normaliseCode(confirm ? (await readJson<{ code?: string }>(request)).code : new URL(request.url).searchParams.get("code"));
  if ((await joinTries(env, user.id, 1)) > MAX_JOIN_FAILS) throw new HttpError(429, "Too many wrong codes — try again in an hour");
  const cls = code
    ? await env.DB.prepare(
        "SELECT c.id, c.name, c.teacher_id AS teacherId, t.display_name AS teacherName FROM classes c JOIN users t ON t.id = c.teacher_id " +
          "WHERE c.join_code = ? AND t.is_admin = 0",
      )
        .bind(code)
        .first<{ id: number; name: string; teacherId: number; teacherName: string }>()
    : null;
  if (!cls) {
    throw new HttpError(404, "That code doesn’t match a class — check it with your teacher");
  }
  await joinTries(env, user.id, -1);
  const current = user.teacherId
    ? await env.DB.prepare("SELECT c.name AS className, t.display_name AS teacherName FROM users t LEFT JOIN classes c ON c.id = ? WHERE t.id = ?")
        .bind(user.classId, user.teacherId)
        .first<{ className: string | null; teacherName: string }>()
    : null;
  const preview = { className: cls.name, teacherName: cls.teacherName, leaving: current && user.classId !== cls.id ? current : null, already: user.classId === cls.id };
  if (!confirm) return json(preview);
  await env.DB.prepare("UPDATE users SET teacher_id = ?, class_id = ? WHERE id = ? AND own_account = 1").bind(cls.teacherId, cls.id, user.id).run();
  return json({ ok: true, ...preview });
}

/** A student with their own account leaves their teacher's class (their history stays with them). */
async function leaveClass(request: Request, env: Env): Promise<Response> {
  const user = await requireUser(request, env);
  if (user.role !== "student" || !user.ownAccount) throw new HttpError(403, "Your teacher manages your account");
  await env.DB.prepare("UPDATE users SET teacher_id = NULL, class_id = NULL WHERE id = ? AND own_account = 1").bind(user.id).run();
  return json({ ok: true });
}

export function accountRoute(request: Request, env: Env, path: string): Promise<Response> | null {
  const m = request.method;
  if (m === "POST" && path === "/api/register/student") return registerStudent(request, env);
  if (m === "GET" && path === "/api/account") return accountDetails(request, env);
  if (m === "POST" && path === "/api/account/password") return changePassword(request, env);
  if (m === "POST" && path === "/api/account/email") return setEmail(request, env);
  if (m === "POST" && path === "/api/account/list") return setList(request, env);
  if (m === "POST" && path === "/api/account/delete") return deleteAccount(request, env);
  if (m === "GET" && path === "/api/email/verify") return Promise.resolve(verifyEmailLink(request));
  if (m === "POST" && path === "/api/email/verify") return verifyEmail(request, env);
  if (m === "POST" && path === "/api/account/reauth") return reauth(request, env);
  if (m === "POST" && path === "/api/password/forgot") return forgotPassword(request, env);
  if (m === "POST" && path === "/api/password/reset") return resetPassword(request, env);
  if (m === "GET" && path === "/api/classes/join") return joinClass(request, env, false);
  if (m === "POST" && path === "/api/classes/join") return joinClass(request, env, true);
  if (m === "POST" && path === "/api/classes/leave") return leaveClass(request, env);
  return null;
}
