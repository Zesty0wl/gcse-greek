// Signing in without a password: an emailed code (or its link), Google or Apple. Passwords keep working
// alongside these. The design follows PPFL's (docs/auth-passwordless.md there), adapted to this site's
// accounts: usernames, teachers, students made by their teacher, and emails shared by several accounts.
//
// Which accounts an email signs in to: those whose owner confirmed that address, and students made by their
// teacher whose teacher gave them that address. An address someone typed but never confirmed never matches,
// so nobody can sign up with another person's email and wait for them to sign in. A teacher-given address
// isn't used to sign straight in the first time: the person sees whose class the account is in and chooses
// it (or makes their own account), because anyone can sign up as a teacher and type any address.
import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT, type JWTPayload } from "jose";
import { EMAIL_RE, SITE, emailEnabled, requireRecentSignIn, sendEmail, sha256, signedInRecently } from "./account";
import { readCookie, sessionCookie, signToken } from "./auth";
import { HttpError, USERNAME, isSecure, json, readBodyText, readJson, requireUser, type Env } from "./http";
import { limitEmail, limitLogin, limitSignInIp, limitSignup } from "./security";
import { logError } from "./log";

export type Provider = "google" | "apple";

const MINUTE = 60_000;
const CODE_MINUTES = 15;
const CODES_PER_HOUR = 5;
const CODE_TRIES = 5;
const HANDOFF_MINUTES = 30;
const STATE_MINUTES = 10;
const STATE_COOKIE = "oauth_state";

const iso = (msFromNow = 0) => new Date(Date.now() + msFromNow).toISOString();
const randomHex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function equalHex(a: string, b: string) {
  if (a.length !== b.length) return false;
  const enc = new TextEncoder();
  return crypto.subtle.timingSafeEqual(enc.encode(a), enc.encode(b));
}

/** Six digits, uniformly random. */
function sixDigits(): string {
  const max = 4_294_000_000; // a multiple of 1,000,000 below 2^32
  for (;;) {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    if (n < max) return String(n % 1_000_000).padStart(6, "0");
  }
}

const normaliseEmail = (raw: unknown) => String(raw ?? "").trim();

/**
 * The inbox an address delivers to, for counting emails sent to it: lower case, without a +tag, and for
 * Gmail without dots. (victim+1@gmail.com and v.ictim@gmail.com are the same inbox.)
 */
export function mailboxKey(email: string): string {
  const at = email.lastIndexOf("@");
  let local = email.slice(0, at).toLowerCase();
  let domain = email.slice(at + 1).toLowerCase();
  local = local.split("+")[0];
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

// ---------- Who an email or identity signs in to ----------

interface Account {
  id: number;
  username: string;
  displayName: string;
  role: string;
  tokenVersion: number;
  /** The email on this account hasn't been confirmed by its owner yet (only teacher-given addresses match then). */
  unconfirmed: number;
}

const ACCOUNT_COLUMNS = "u.id, u.username, u.display_name AS displayName, u.role, u.token_version AS tokenVersion, (u.email_verified_at IS NULL) AS unconfirmed";

async function accountsForEmail(env: Env, email: string): Promise<Account[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${ACCOUNT_COLUMNS} FROM users u WHERE u.email = ?1 COLLATE NOCASE AND (u.email_verified_at IS NOT NULL ` +
      "OR (u.role = 'student' AND u.own_account = 0 AND u.teacher_id IS NOT NULL)) ORDER BY u.id LIMIT 10",
  )
    .bind(email)
    .all<Account>();
  return results;
}

async function accountForIdentity(env: Env, provider: Provider, subject: string): Promise<Account | null> {
  return env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.subject = ?`)
    .bind(provider, subject)
    .first<Account>();
}

/** The proven email is now confirmed on this account (teacher-given addresses become confirmed on first use). */
const confirmEmail = (env: Env, userId: number, email: string) =>
  env.DB.prepare("UPDATE users SET email_verified_at = ?3 WHERE id = ?1 AND email = ?2 COLLATE NOCASE AND email_verified_at IS NULL")
    .bind(userId, email, iso());

const linkIdentity = (env: Env, userId: number, p: Profile) =>
  env.DB.prepare("INSERT INTO user_identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .bind(p.provider, p.subject, userId, p.email);

interface Profile {
  provider: Provider;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

type Outcome =
  | { status: "signed_in"; account: Account }
  | { status: "needs_profile"; token: string }
  | { status: "choose_account"; token: string };

async function handoff(env: Env, kind: "signup" | "choose", email: string, profile: Profile | null) {
  const token = randomHex(24);
  await env.DB.prepare(
    "INSERT INTO auth_handoffs (token_hash, kind, email, provider, subject, suggested_name, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(await sha256(token), kind, email, profile?.provider ?? null, profile?.subject ?? null, profile?.name?.slice(0, 40) ?? null, iso(HANDOFF_MINUTES * MINUTE))
    .run();
  return token;
}

/**
 * Someone has proven they own `email` (a code, a link, or Google/Apple saying it's verified), or signed in
 * with a provider identity. Sign them in, ask which account (shared email), or start sign-up.
 */
async function resolve(env: Env, email: string, profile: Profile | null): Promise<Outcome> {
  if (profile) {
    const linked = await accountForIdentity(env, profile.provider, profile.subject);
    if (linked) return { status: "signed_in", account: linked };
  }
  const accounts = await accountsForEmail(env, email);
  if (accounts.length === 1 && !accounts[0].unconfirmed) {
    const [account] = accounts;
    await env.DB.batch([confirmEmail(env, account.id, email), ...(profile ? [linkIdentity(env, account.id, profile)] : [])]);
    return { status: "signed_in", account };
  }
  if (accounts.length) return { status: "choose_account", token: await handoff(env, "choose", email, profile) };
  return { status: "needs_profile", token: await handoff(env, "signup", email, profile) };
}

function signedIn(request: Request, env: Env, account: Account, extra: Record<string, unknown> = {}) {
  return signToken(account.id, account.displayName, account.tokenVersion, env.JWT_SECRET).then((token) =>
    json({ status: "signed_in", ...extra }, { headers: { "Set-Cookie": sessionCookie(token, isSecure(request, env)) } }),
  );
}

function outcomeJson(request: Request, env: Env, o: Outcome) {
  if (o.status === "signed_in") return signedIn(request, env, o.account);
  return json({ status: o.status, token: o.token });
}

// ---------- Email code and link ----------

async function emailStart(request: Request, env: Env): Promise<Response> {
  const { email: raw } = await readJson<{ email?: string }>(request);
  const email = normaliseEmail(raw);
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "That email address doesn’t look right");
  if (!emailEnabled(env)) throw new HttpError(503, "Email isn’t available yet");
  await limitEmail(request, env);
  const code = sixDigits();
  const link = randomHex(24);
  // At most CODES_PER_HOUR codes an hour to one inbox, counted and added in one statement so a burst
  // of requests can't all slip under the limit.
  const added = await env.DB.prepare(
    "INSERT INTO login_codes (email, mailbox, code_hash, link_hash, expires_at) SELECT ?1, ?2, ?3, ?4, ?5 " +
      "WHERE (SELECT COUNT(*) FROM login_codes WHERE mailbox = ?2 AND created_at > ?6) < ?7 RETURNING id",
  )
    .bind(email, mailboxKey(email), await sha256(code), await sha256(link), iso(CODE_MINUTES * MINUTE), iso(-60 * MINUTE), CODES_PER_HOUR)
    .first<{ id: number }>();
  if (!added) throw new HttpError(429, "We’ve sent several codes to that address already — please wait a while and try again");
  // The same email for everyone, account or not: it signs in, or starts sign-up.
  await sendEmail(env, email, `${code} is your GCSE Greek sign-in code`, [
    `Your sign-in code is ${code.slice(0, 3)} ${code.slice(3)}`,
    `Type it on the sign-in page, or use the button below. Both work once, for ${CODE_MINUTES} minutes.`,
    "If you didn’t ask to sign in, you can ignore this email.",
  ], { url: `${SITE}/app#/email-link/${link}`, label: "Sign in to GCSE Greek" });
  // Local development only (never set on Cloudflare): the tests read the code from the answer.
  const dev = env.LOCAL_DEV === "1" ? { devCode: code, devLink: link } : {};
  return json({ ok: true, expiresIn: CODE_MINUTES * 60, ...dev });
}

async function emailVerify(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ email?: string; code?: string; token?: string }>(request);
  // Checking sends nothing, so it uses the class-sized sign-in limit, not the email one.
  await limitSignInIp(request, env);
  let email: string;
  if (body.token) {
    const hash = await sha256(String(body.token));
    const row = await env.DB.prepare("UPDATE login_codes SET used_at = ? WHERE link_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email")
      .bind(iso(), hash, iso())
      .first<{ email: string }>();
    if (!row) throw new HttpError(400, "This sign-in link has expired or was already used — ask for a new one");
    email = row.email;
  } else {
    email = normaliseEmail(body.email);
    const code = String(body.code ?? "").replace(/\D/g, "");
    await limitLogin(request, env, "code", email);
    const wrong = () => new HttpError(400, "That code isn’t right, or has expired — check the latest email, or ask for a new code");
    // Use up one of the code's tries before comparing, in one statement, so parallel guesses can't
    // get more than CODE_TRIES between them.
    const row = await env.DB.prepare(
      "UPDATE login_codes SET attempts = attempts + 1 WHERE id = (SELECT id FROM login_codes WHERE email = ?1 AND used_at IS NULL AND expires_at > ?2 ORDER BY id DESC LIMIT 1) " +
        "AND attempts < ?3 RETURNING id, code_hash AS codeHash",
    )
      .bind(email, iso(), CODE_TRIES)
      .first<{ id: number; codeHash: string }>();
    if (!row || code.length !== 6 || !equalHex(await sha256(code), row.codeHash)) throw wrong();
    const used = await env.DB.prepare("UPDATE login_codes SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(iso(), row.id).run();
    if (used.meta.changes !== 1) throw wrong();
  }
  return outcomeJson(request, env, await resolve(env, email, null));
}

// ---------- After proving an email: sign-up, or choosing between accounts ----------

interface Handoff {
  kind: "signup" | "choose";
  email: string;
  provider: Provider | null;
  subject: string | null;
  suggestedName: string | null;
}

async function loadHandoff(env: Env, token: unknown, kind?: Handoff["kind"]): Promise<Handoff & { hash: string }> {
  const hash = await sha256(String(token ?? ""));
  const row = await env.DB.prepare(
    "SELECT kind, email, provider, subject, suggested_name AS suggestedName FROM auth_handoffs WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
  )
    .bind(hash, iso())
    .first<Handoff>();
  if (!row || (kind && row.kind !== kind)) throw new HttpError(400, "This sign-in has expired — please start again");
  return { ...row, hash };
}

const profileOf = (h: Handoff): Profile | null =>
  h.provider && h.subject ? { provider: h.provider, subject: h.subject, email: h.email, emailVerified: true, name: h.suggestedName } : null;

/** What the sign-up or choose page shows. */
async function handoffDetails(request: Request, env: Env): Promise<Response> {
  const { token } = await readJson<{ token?: string }>(request);
  const h = await loadHandoff(env, token);
  const accounts = [];
  if (h.kind === "choose") {
    for (const a of await accountsForEmail(env, h.email)) {
      // For a student their teacher made: whose class it's in, so they can tell it's theirs.
      const cls = a.role === "student"
        ? await env.DB.prepare("SELECT t.display_name AS teacherName, c.name AS className FROM users u JOIN users t ON t.id = u.teacher_id LEFT JOIN classes c ON c.id = u.class_id WHERE u.id = ? AND u.own_account = 0")
            .bind(a.id)
            .first<{ teacherName: string; className: string | null }>()
        : null;
      accounts.push({ id: a.id, username: a.username, displayName: a.displayName, role: a.role, teacherName: cls?.teacherName ?? null, className: cls?.className ?? null });
    }
  }
  const { results: lists } = await env.DB.prepare("SELECT id, name FROM word_lists WHERE status = 'published' ORDER BY published_at DESC, id DESC").all();
  return json({ kind: h.kind, email: h.email, provider: h.provider, suggestedName: h.suggestedName, accounts, lists, codeRequired: Boolean(env.TEACHER_CODE) });
}

async function chooseAccount(request: Request, env: Env): Promise<Response> {
  const { token, userId } = await readJson<{ token?: string; userId?: number }>(request);
  const h = await loadHandoff(env, token, "choose");
  const account = (await accountsForEmail(env, h.email)).find((a) => a.id === Number(userId));
  if (!account) throw new HttpError(400, "Choose one of the accounts shown");
  const profile = profileOf(h);
  const used = await env.DB.prepare("UPDATE auth_handoffs SET used_at = ? WHERE token_hash = ? AND used_at IS NULL").bind(iso(), h.hash).run();
  if (used.meta.changes !== 1) throw new HttpError(400, "This sign-in has expired — please start again");
  await env.DB.batch([confirmEmail(env, account.id, h.email), ...(profile ? [linkIdentity(env, account.id, profile)] : [])]);
  return signedIn(request, env, account);
}

/** "None of these": make a new account with this email instead. */
async function chooseNew(request: Request, env: Env): Promise<Response> {
  const { token } = await readJson<{ token?: string }>(request);
  const h = await loadHandoff(env, token, "choose");
  const used = await env.DB.prepare("UPDATE auth_handoffs SET used_at = ? WHERE token_hash = ? AND used_at IS NULL").bind(iso(), h.hash).run();
  if (used.meta.changes !== 1) throw new HttpError(400, "This sign-in has expired — please start again");
  return json({ status: "needs_profile", token: await handoff(env, "signup", h.email, profileOf(h)) });
}

/** Which address a sign-in link is for, shown before it's used (it doesn't use it). */
async function emailLinkInfo(request: Request, env: Env): Promise<Response> {
  const { token } = await readJson<{ token?: string }>(request);
  await limitSignInIp(request, env);
  const row = await env.DB.prepare("SELECT email FROM login_codes WHERE link_hash = ? AND used_at IS NULL AND expires_at > ?")
    .bind(await sha256(String(token ?? "")), iso())
    .first<{ email: string }>();
  return json({ email: row?.email ?? null });
}

/** A username for a new account: teachers use their email (as before); students get their first name and digits. */
async function newUsername(env: Env, role: "teacher" | "student", email: string, displayName: string): Promise<string[]> {
  const base = role === "teacher" && USERNAME.test(email)
    ? email
    : (displayName.normalize("NFD").replace(/[^a-zA-Z]/g, "").toLowerCase().slice(0, 20) || email.split("@")[0].replace(/[^a-zA-Z0-9]/g, "").slice(0, 20) || "student");
  const candidates = role === "teacher" && base === email ? [email] : [];
  for (let i = 0; i < 6; i++) candidates.push(`${base.split("@")[0].slice(0, 20)}${1000 + (crypto.getRandomValues(new Uint16Array(1))[0] % 9000)}`);
  return candidates.filter((u) => USERNAME.test(u));
}

async function completeSignup(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ token?: string; role?: string; displayName?: string; listId?: number; over13?: boolean; code?: string }>(request);
  await limitSignup(request, env);
  const h = await loadHandoff(env, body.token, "signup");
  const role = body.role === "teacher" ? "teacher" : body.role === "student" ? "student" : null;
  if (!role) throw new HttpError(400, "Are you a teacher or a student?");
  const displayName = String(body.displayName ?? "").trim().replace(/\s+/g, " ");
  if (!displayName) throw new HttpError(400, role === "student" ? "Please enter your first name" : "Please enter your name");
  if (displayName.length > (role === "student" ? 40 : 60)) throw new HttpError(400, "Name is too long");
  let listId: number | null = null;
  if (role === "teacher") {
    if (env.TEACHER_CODE && body.code !== env.TEACHER_CODE) throw new HttpError(403, "That teacher code is not right");
  } else {
    if (body.over13 !== true) throw new HttpError(400, "You need to be 13 or over to make your own account — ask your teacher to add you instead");
    const list = await env.DB.prepare("SELECT id FROM word_lists WHERE id = ? AND status = 'published'").bind(Number(body.listId) || 0).first<{ id: number }>();
    if (!list) throw new HttpError(400, "Choose which summer you sit the exam");
    listId = list.id;
  }
  // Someone may have finished signing up in another tab meanwhile.
  const used = await env.DB.prepare("UPDATE auth_handoffs SET used_at = ? WHERE token_hash = ? AND used_at IS NULL").bind(iso(), h.hash).run();
  if (used.meta.changes !== 1) throw new HttpError(400, "This sign-in has expired — please start again");

  // No password ('' never matches): they sign in with this email, Google or Apple.
  let row: { id: number; username: string } | null = null;
  for (const username of await newUsername(env, role, h.email, displayName)) {
    row = await env.DB.prepare(
      "INSERT INTO users (username, display_name, password_hash, password_salt, role, own_account, list_id, email, email_verified_at) " +
        "VALUES (?, ?, '', '', ?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING RETURNING id, username",
    )
      .bind(username, displayName, role, role === "student" ? 1 : 0, listId, h.email, iso())
      .first<{ id: number; username: string }>();
    if (row) break;
  }
  if (!row) throw new HttpError(500, "Couldn’t make your account just now — please try again");
  const profile = profileOf(h);
  if (profile) await linkIdentity(env, row.id, profile).run();
  return signedIn(request, env, { id: row.id, username: row.username, displayName, role, tokenVersion: 0, unconfirmed: 0 }, { isNewUser: true });
}

// ---------- Google and Apple ----------

interface ProviderConfig {
  authorize: string;
  token: string;
  jwks: string;
  issuer: string | string[];
  clientId: string;
}

/** Local tests only: a stand-in Google/Apple (test/oidc-mock.js) instead of the real ones. */
const mockBase = (env: Env) => (env.LOCAL_DEV === "1" && env.MOCK_OIDC ? env.MOCK_OIDC.replace(/\/$/, "") : null);

function providerConfig(env: Env, provider: Provider): ProviderConfig | null {
  const mock = mockBase(env);
  if (provider === "google") {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
    return mock
      ? { authorize: `${mock}/google/authorize`, token: `${mock}/google/token`, jwks: `${mock}/google/jwks`, issuer: `${mock}/google`, clientId: env.GOOGLE_CLIENT_ID }
      : { authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token",
          jwks: "https://www.googleapis.com/oauth2/v3/certs", issuer: ["https://accounts.google.com", "accounts.google.com"], clientId: env.GOOGLE_CLIENT_ID };
  }
  if (!env.APPLE_SERVICES_ID || !env.APPLE_TEAM_ID || !env.APPLE_KEY_ID || !env.APPLE_PRIVATE_KEY) return null;
  return mock
    ? { authorize: `${mock}/apple/authorize`, token: `${mock}/apple/token`, jwks: `${mock}/apple/jwks`, issuer: `${mock}/apple`, clientId: env.APPLE_SERVICES_ID }
    : { authorize: "https://appleid.apple.com/auth/authorize", token: "https://appleid.apple.com/auth/token",
        jwks: "https://appleid.apple.com/auth/keys", issuer: "https://appleid.apple.com", clientId: env.APPLE_SERVICES_ID };
}

export const providersOn = (env: Env) => ({ google: Boolean(providerConfig(env, "google")), apple: Boolean(providerConfig(env, "apple")) });

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
/** Google's and Apple's signing keys, cached by jose. The tests' stand-in server gets a new key each run, so no cache there. */
const jwks = (url: string, env: Env) => {
  if (mockBase(env)) return createRemoteJWKSet(new URL(url));
  let set = jwksCache.get(url);
  if (!set) jwksCache.set(url, (set = createRemoteJWKSet(new URL(url))));
  return set;
};

/** Where Google/Apple send people back: always the site's own address (registered with them). */
const redirectUri = (request: Request, env: Env, provider: Provider) =>
  `${env.LOCAL_DEV === "1" ? new URL(request.url).origin : SITE}/auth/callback/${provider}`;

/** Apple's client secret: a short-lived ES256 JWT signed with the Sign in with Apple key (.p8). */
async function appleClientSecret(env: Env, clientId: string) {
  const key = await importPKCS8(env.APPLE_PRIVATE_KEY!.replace(/\\n/g, "\n"), "ES256");
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: env.APPLE_KEY_ID! })
    .setIssuer(env.APPLE_TEAM_ID!)
    .setSubject(clientId)
    .setAudience("https://appleid.apple.com")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key);
}

class OAuthFailure extends Error {
  constructor(public code: "cancelled" | "failed" | "no_email" | "expired" | "link_conflict" | "already_linked") {
    super(code);
  }
}

async function exchange(request: Request, env: Env, provider: Provider, cfg: ProviderConfig, code: string, verifier: string, nonce: string, appleUser: string | null): Promise<Profile> {
  const form: Record<string, string> = {
    code,
    client_id: cfg.clientId,
    client_secret: provider === "google" ? env.GOOGLE_CLIENT_SECRET! : await appleClientSecret(env, cfg.clientId),
    redirect_uri: redirectUri(request, env, provider),
    grant_type: "authorization_code",
  };
  if (provider === "google") form.code_verifier = verifier;
  const res = await fetch(cfg.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(form).toString(),
  });
  const tokens = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
  if (!res.ok || typeof tokens.id_token !== "string") {
    logError(`oauth token ${provider} ${res.status}`, tokens.error ?? "no id_token");
    throw new OAuthFailure("failed");
  }
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(tokens.id_token, jwks(cfg.jwks, env), { issuer: cfg.issuer, audience: cfg.clientId }));
  } catch (err) {
    logError(`oauth id_token ${provider}`, err);
    throw new OAuthFailure("failed");
  }
  if (payload.nonce !== nonce) throw new OAuthFailure("failed");
  const verified = payload.email_verified === true || payload.email_verified === "true";
  let name: string | null = null;
  if (provider === "google") name = typeof payload.given_name === "string" ? payload.given_name : typeof payload.name === "string" ? payload.name : null;
  else if (appleUser) {
    try { name = (JSON.parse(appleUser) as { name?: { firstName?: string } }).name?.firstName?.trim() || null; } catch { /* only sent the first time */ }
  }
  return { provider, subject: String(payload.sub), email: typeof payload.email === "string" ? payload.email : null, emailVerified: verified, name };
}

const stateCookie = (value: string, request: Request, env: Env, maxAge = STATE_MINUTES * 60) =>
  `${STATE_COOKIE}=${value}; Path=/auth/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isSecure(request, env) ? "; Secure" : ""}`;

const redirect = (location: string, cookies: string[] = []) => {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
};

/** GET /auth/start/:provider?intent=signin|link — off to Google/Apple. */
async function oauthStart(request: Request, env: Env, provider: Provider): Promise<Response> {
  const cfg = providerConfig(env, provider);
  if (!cfg) throw new HttpError(404, "Not found");
  const intent = new URL(request.url).searchParams.get("intent") === "link" ? "link" : "signin";
  await limitSignInIp(request, env);
  // Linking adds the provider to the signed-in account.
  const linker = intent === "link" ? await requireUser(request, env).catch(() => null) : null;
  if (intent === "link" && !linker) return redirect("/app#/login");
  // Adding a way to sign in needs a recent sign-in (see requireRecentSignIn).
  if (linker && !signedInRecently(linker)) return redirect("/app#/account/link-error-reauth");
  const userId = linker?.id ?? null;
  const state = randomHex(24);
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const nonce = randomHex(16);
  await env.DB.prepare("INSERT INTO oauth_states (state_hash, provider, intent, user_id, verifier, nonce, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(await sha256(state), provider, intent, userId, verifier, nonce, iso(STATE_MINUTES * MINUTE))
    .run();
  const q = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirectUri(request, env, provider), response_type: "code", state, nonce });
  if (provider === "google") {
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    q.set("scope", "openid email profile");
    q.set("code_challenge", challenge);
    q.set("code_challenge_method", "S256");
    q.set("prompt", "select_account");
  } else {
    q.set("scope", "name email");
    q.set("response_mode", "form_post");
  }
  // The state is tied to this browser by a cookie, so a sign-in started elsewhere can't be finished here.
  return redirect(`${cfg.authorize}?${q}`, [stateCookie(state, request, env)]);
}

/** /auth/callback/:provider — back from Google (GET) or Apple (POST form). */
async function oauthCallback(request: Request, env: Env, provider: Provider): Promise<Response> {
  if (request.method === "POST") {
    // Apple posts the result from its own site. Turn it into a GET on this site so the cookies
    // (SameSite=Lax) come with it.
    // Apple's answer is a short form; anything else, or anything big, isn't from Apple.
    const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/x-www-form-urlencoded") throw new HttpError(415, "Expected a form");
    const form = new URLSearchParams(await readBodyText(request, 16 * 1024));
    const q = new URLSearchParams();
    for (const k of ["code", "state", "user", "error"]) {
      const v = form.get(k);
      if (typeof v === "string" && v) q.set(k, v.slice(0, 4000));
    }
    return new Response(null, { status: 303, headers: { Location: `/auth/callback/${provider}?${q}`, "Cache-Control": "no-store" } });
  }
  const url = new URL(request.url);
  const clear = stateCookie("", request, env, 0);
  let intent: "signin" | "link" = "signin";
  try {
    const cfg = providerConfig(env, provider);
    if (!cfg) throw new OAuthFailure("failed");
    const error = url.searchParams.get("error");
    const state = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    const cookie = readCookie(request, STATE_COOKIE) ?? "";
    const row = state
      ? await env.DB.prepare("DELETE FROM oauth_states WHERE state_hash = ? RETURNING provider, intent, user_id AS userId, verifier, nonce, expires_at AS expiresAt")
          .bind(await sha256(state))
          .first<{ provider: string; intent: "signin" | "link"; userId: number | null; verifier: string; nonce: string; expiresAt: string }>()
      : null;
    if (row) intent = row.intent;
    if (error) throw new OAuthFailure(error === "access_denied" || error === "user_cancelled_authorize" ? "cancelled" : "failed");
    if (!row || row.provider !== provider || row.expiresAt < iso() || !cookie || !equalHex(cookie, state) || !code) throw new OAuthFailure("expired");
    const profile = await exchange(request, env, provider, cfg, code, row.verifier, row.nonce, url.searchParams.get("user"));

    if (row.intent === "link") {
      const owner = await accountForIdentity(env, provider, profile.subject);
      if (owner && owner.id !== row.userId) throw new OAuthFailure("link_conflict");
      if (!owner) {
        const res = await env.DB.prepare("INSERT INTO user_identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
          .bind(provider, profile.subject, row.userId, profile.email)
          .run();
        if (res.meta.changes !== 1) throw new OAuthFailure("already_linked");
      }
      return redirect(`/app#/account/linked-${provider}`, [clear]);
    }

    if (!profile.email || !profile.emailVerified) {
      // Without a confirmed email only an already-linked account can be used.
      const linked = await accountForIdentity(env, provider, profile.subject);
      if (!linked) throw new OAuthFailure("no_email");
      const token = await signToken(linked.id, linked.displayName, linked.tokenVersion, env.JWT_SECRET);
      return redirect("/app#/", [clear, sessionCookie(token, isSecure(request, env))]);
    }
    const outcome = await resolve(env, profile.email, profile);
    if (outcome.status === "signed_in") {
      const token = await signToken(outcome.account.id, outcome.account.displayName, outcome.account.tokenVersion, env.JWT_SECRET);
      return redirect("/app#/", [clear, sessionCookie(token, isSecure(request, env))]);
    }
    return redirect(`/app#/${outcome.status === "needs_profile" ? "complete-signup" : "choose-account"}/${outcome.token}`, [clear]);
  } catch (err) {
    const code = err instanceof OAuthFailure ? err.code : "failed";
    if (!(err instanceof OAuthFailure)) logError(`oauth callback ${provider}`, err);
    return redirect(intent === "link" ? `/app#/account/link-error-${code}` : `/app#/signin-error/${code}`, [clear]);
  }
}

// ---------- Housekeeping ----------

/**
 * Daily: one-time codes, links and sign-in handovers hold email addresses, so they go once they're no use
 * (a day after expiring; confirmation and reset links a week after, so "this link has expired" still makes sense).
 */
export async function purgeExpired(env: Env) {
  const day = iso(-24 * 60 * MINUTE);
  const week = iso(-7 * 24 * 60 * MINUTE);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM login_codes WHERE expires_at < ?").bind(day),
    env.DB.prepare("DELETE FROM auth_handoffs WHERE expires_at < ?").bind(day),
    env.DB.prepare("DELETE FROM oauth_states WHERE expires_at < ?").bind(day),
    env.DB.prepare("DELETE FROM email_tokens WHERE expires_at < ?").bind(week),
    env.DB.prepare("DELETE FROM app_state WHERE key LIKE 'join-fails:%' AND updated_at < ?").bind(day),
  ]);
}

// ---------- Your sign-in methods ----------

export async function signInMethods(env: Env, userId: number) {
  const [row, { results }] = await Promise.all([
    env.DB.prepare("SELECT password_hash != '' AS hasPassword FROM users WHERE id = ?").bind(userId).first<{ hasPassword: number }>(),
    env.DB.prepare("SELECT provider, email, created_at AS createdAt FROM user_identities WHERE user_id = ? ORDER BY provider").bind(userId).all<{ provider: string; email: string | null; createdAt: string }>(),
  ]);
  return { hasPassword: Boolean(row?.hasPassword), identities: results, ...providersOn(env) };
}

async function unlink(request: Request, env: Env, provider: Provider): Promise<Response> {
  const user = await requireUser(request, env);
  requireRecentSignIn(user);
  const row = await env.DB.prepare(
    "SELECT u.password_hash != '' AS hasPassword, (u.email IS NOT NULL AND (u.email_verified_at IS NOT NULL " +
      "OR (u.role = 'student' AND u.own_account = 0 AND u.teacher_id IS NOT NULL))) AS hasEmail, " +
      "(SELECT COUNT(*) FROM user_identities WHERE user_id = u.id AND provider != ?2) AS others FROM users u WHERE u.id = ?1",
  )
    .bind(user.id, provider)
    .first<{ hasPassword: number; hasEmail: number; others: number }>();
  const canStillSignIn = Boolean(row?.hasPassword) || (Boolean(row?.hasEmail) && emailEnabled(env)) || (row?.others ?? 0) > 0;
  // A teacher-made student can always be given a new password by their teacher.
  if (!canStillSignIn && (user.role === "teacher" || user.ownAccount)) {
    throw new HttpError(409, "This is your only way to sign in — add an email or another way first");
  }
  await env.DB.prepare("DELETE FROM user_identities WHERE user_id = ? AND provider = ?").bind(user.id, provider).run();
  return json({ ok: true });
}

export function signinRoute(request: Request, env: Env, path: string): Promise<Response> | null {
  const m = request.method;
  let x: RegExpMatchArray | null;
  if (m === "POST" && path === "/api/auth/email/start") return emailStart(request, env);
  if (m === "POST" && path === "/api/auth/email/verify") return emailVerify(request, env);
  if (m === "POST" && path === "/api/auth/handoff") return handoffDetails(request, env);
  if (m === "POST" && path === "/api/auth/choose") return chooseAccount(request, env);
  if (m === "POST" && path === "/api/auth/choose-new") return chooseNew(request, env);
  if (m === "POST" && path === "/api/auth/email/link-info") return emailLinkInfo(request, env);
  if (m === "POST" && path === "/api/auth/complete-signup") return completeSignup(request, env);
  if (m === "DELETE" && (x = path.match(/^\/api\/account\/identities\/(google|apple)$/))) return unlink(request, env, x[1] as Provider);
  if (m === "GET" && (x = path.match(/^\/auth\/start\/(google|apple)$/))) return oauthStart(request, env, x[1] as Provider);
  if ((m === "GET" || m === "POST") && (x = path.match(/^\/auth\/callback\/(google|apple)$/))) return oauthCallback(request, env, x[1] as Provider);
  return null;
}
