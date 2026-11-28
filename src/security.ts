// Transport and browser security: HTTPS only, security headers, request origin checks,
// rate limits and Turnstile (the bot check on the sign-up forms).
import { HttpError, readBodyText, type Env } from "./http";
import { clean, logError } from "./log";

/**
 * Local development and the test server (wrangler dev) run over plain http. wrangler dev rewrites
 * request URLs to the production hostname, so it is recognised by LOCAL_DEV=1 in .dev.vars
 * (never set on Cloudflare) as well as by a local hostname.
 */
export const isLocal = (request: Request, env: Env) => {
  const { hostname } = new URL(request.url);
  return env.LOCAL_DEV === "1" || hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
};

/**
 * Plain http on the real site moves to https: 301 for page loads, 308 for everything else
 * (keeps the method and body, so nothing is ever processed unencrypted).
 */
export function httpsRedirect(request: Request, env: Env): Response | null {
  const url = new URL(request.url);
  if (url.protocol !== "http:" || isLocal(request, env)) return null;
  url.protocol = "https:";
  const status = request.method === "GET" || request.method === "HEAD" ? 301 : 308;
  return new Response(null, { status, headers: { Location: url.toString(), "Cache-Control": "no-store" } });
}

/** Rules that can't affect how the site works: no framing (clickjacking), no <base>, no plugins. */
const CSP_ENFORCED = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'";

/**
 * The full policy, reported but not yet enforced. Browsers report what it would block to /p/csp
 * (see Workers Logs), so it can be enforced once nothing legitimate shows up there.
 */
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src https://challenges.cloudflare.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "report-uri /p/csp",
].join("; ");

/**
 * HSTS starts short (a mistake would undo itself within minutes) and is raised once the site has
 * run on https only for a while. Never with includeSubDomains or preload without checking first.
 */
const HSTS_MAX_AGE = 300;

/** Security headers on every response (pages, assets, API and redirects alike). */
export function withSecurityHeaders(request: Request, env: Env, res: Response): Response {
  // Responses from fetch() and Response.redirect() have read-only headers.
  const out = new Response(res.body, res);
  const h = out.headers;
  const url = new URL(request.url);
  if (url.protocol === "https:" && !isLocal(request, env)) h.set("Strict-Transport-Security", `max-age=${HSTS_MAX_AGE}`);
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  h.set("Content-Security-Policy", CSP_ENFORCED);
  if ((h.get("Content-Type") ?? "").startsWith("text/html")) h.set("Content-Security-Policy-Report-Only", CSP_REPORT_ONLY);
  return out;
}

/** Violation reports from the report-only policy, logged (trimmed) for Workers Logs. */
export async function cspReport(request: Request, env: Env): Promise<Response> {
  if (await limited(env.RL_EMAIL, `csp:${clientIp(request)}`)) return new Response(null, { status: 204 });
  // Only what was blocked and where (no page addresses beyond the path, nothing personal).
  let report: Record<string, unknown> = {};
  try { report = (JSON.parse(await readBodyText(request, 16 * 1024)) as { "csp-report"?: Record<string, unknown> })["csp-report"] ?? {}; } catch { /* too big, or not JSON */ }
  const path = (u: unknown) => { try { return new URL(String(u)).pathname; } catch { return clean(u); } };
  console.warn("csp-report", JSON.stringify({
    page: path(report["document-uri"]), directive: clean(report["violated-directive"]), blocked: clean(report["blocked-uri"]),
    line: report["line-number"] ?? null,
  }));
  return new Response(null, { status: 204 });
}

/**
 * Requests that change something must come from this site's own pages. SameSite cookies already
 * stop other sites using a signed-in session; this is a second line of defence. Requests with no
 * Origin (not from a browser, e.g. the tests) are left to the session checks.
 */
export function checkOrigin(request: Request) {
  if (request.method === "GET" || request.method === "HEAD") return;
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, "This request came from another website");
}

export const clientIp = (request: Request) => request.headers.get("CF-Connecting-IP") ?? "unknown";

/**
 * Cloudflare's rate limiter (wrangler.jsonc ratelimits). Counts are per Cloudflare location and
 * approximate, which is fine for slowing down guessing and spam. Missing binding = no limit.
 */
async function limited(binding: RateLimit | undefined, key: string): Promise<boolean> {
  if (!binding) return false;
  try {
    return !(await binding.limit({ key })).success;
  } catch (err) {
    // A limiter fault must never stop people signing in.
    logError("rate limit", err);
    return false;
  }
}

const SLOW_DOWN = "Too many attempts — please wait a minute and try again";

/**
 * Signing in: per account being tried (stops guessing one account's password or emailed code) and,
 * more generously, per IP address. A whole school class signs in from one address, so the IP limit
 * must stay well above a class signing in at once. Each kind of key has its own prefix, so a typed
 * username can never use up another kind's allowance.
 */
export async function limitLogin(request: Request, env: Env, kind: "password" | "code", who: string) {
  if (await limited(env.RL_LOGIN_USER, `${kind}:${who.trim().toLowerCase()}`)) throw new HttpError(429, SLOW_DOWN);
  await limitSignInIp(request, env);
}

/** Starting or finishing any sign-in, per IP address (the generous, class-sized limit). */
export async function limitSignInIp(request: Request, env: Env) {
  if (await limited(env.RL_LOGIN_IP, `login:${clientIp(request)}`)) throw new HttpError(429, SLOW_DOWN);
}

/** Creating accounts (teacher or student sign-up), per IP address. */
export async function limitSignup(request: Request, env: Env) {
  if (await limited(env.RL_SIGNUP_IP, `signup:${clientIp(request)}`)) throw new HttpError(429, SLOW_DOWN);
}

/** Anything that sends an email or checks a one-time link, per IP address. */
export async function limitEmail(request: Request, env: Env) {
  if (await limited(env.RL_EMAIL, `email:${clientIp(request)}`)) throw new HttpError(429, SLOW_DOWN);
}

// ---------- Turnstile ----------

/** On when both keys are set (production); local development and the tests run without it. */
export const turnstileSiteKey = (env: Env) => (env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET ? env.TURNSTILE_SITE_KEY : null);

/** The sign-up forms send the widget's token; Cloudflare confirms it came from a person on this site. */
export async function checkTurnstile(request: Request, env: Env, token: unknown) {
  if (!turnstileSiteKey(env)) return;
  if (typeof token !== "string" || !token || token.length > 2048) throw new HttpError(400, "Please complete the check that you’re not a robot");
  let outcome: { success?: boolean; hostname?: string; "error-codes"?: string[]; metadata?: { result_with_testing_key?: boolean } };
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, remoteip: request.headers.get("CF-Connecting-IP") ?? undefined }),
    });
    outcome = await res.json();
  } catch (err) {
    logError("turnstile siteverify", err);
    throw new HttpError(503, "We couldn’t check that just now — please try again");
  }
  // Cloudflare's public test keys (used only for local testing) always report the hostname example.com.
  const testing = env.LOCAL_DEV === "1" && outcome.metadata?.result_with_testing_key === true;
  if (!outcome.success || (!testing && outcome.hostname !== new URL(request.url).hostname)) {
    console.warn("turnstile rejected", outcome["error-codes"], outcome.hostname);
    throw new HttpError(400, "The check that you’re not a robot didn’t work — please try again");
  }
}
