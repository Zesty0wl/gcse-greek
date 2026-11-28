// A stand-in Google and Apple for the tests (the Worker uses it when .dev.vars has LOCAL_DEV=1 and
// MOCK_OIDC=http://127.0.0.1:8790). It signs real RS256 id_tokens and checks PKCE, so the Worker's own
// checks run exactly as they do against the real providers.
import { createServer } from "node:http";
import { createHash, generateKeyPairSync, createSign, randomBytes } from "node:crypto";

export const MOCK_PORT = 8790;
const BASE = `http://127.0.0.1:${MOCK_PORT}`;

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
// A new key id each run, so a Worker that cached an earlier run's keys fetches them again.
const KID = `test-${randomBytes(4).toString("hex")}`;
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };
const b64url = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

function sign(payload) {
  const head = b64url({ alg: "RS256", kid: KID, typ: "JWT" });
  const body = b64url(payload);
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

/** Who "signs in" next at each provider: { sub, email, email_verified, name } (set by the tests). */
const next = { google: null, apple: null };
const codes = new Map();

export function nextUser(provider, user) {
  next[provider] = user;
}

const readBody = (req) => new Promise((resolve) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => resolve(data));
});

export function startMock() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, BASE);
    const [, provider, action] = url.pathname.split("/");
    if (!["google", "apple"].includes(provider)) { res.writeHead(404).end(); return; }
    if (action === "jwks") { res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ keys: [jwk] })); return; }
    if (action === "authorize") {
      const q = url.searchParams;
      const user = next[provider];
      if (!user && q.get("response_mode") === "form_post") {
        res.writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ action: q.get("redirect_uri"), fields: { error: "user_cancelled_authorize", state: q.get("state") } }));
        return;
      }
      if (!user) {
        const back = new URL(q.get("redirect_uri"));
        back.searchParams.set("error", "access_denied");
        back.searchParams.set("state", q.get("state"));
        res.writeHead(302, { Location: back.toString() }).end();
        return;
      }
      const code = randomBytes(12).toString("hex");
      codes.set(code, { provider, user, nonce: q.get("nonce"), challenge: q.get("code_challenge"), clientId: q.get("client_id"), redirectUri: q.get("redirect_uri") });
      if (q.get("response_mode") === "form_post") {
        // Apple posts a form back from its own site; the tests post these fields themselves.
        const fields = { code, state: q.get("state"), ...(user.name ? { user: JSON.stringify({ name: { firstName: user.name } }) } : {}) };
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ action: q.get("redirect_uri"), fields }));
        return;
      }
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state"));
      res.writeHead(302, { Location: back.toString() }).end();
      return;
    }
    if (action === "token" && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      const c = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      const bad = (why) => res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: why }));
      if (!c || c.provider !== provider) return bad("invalid_grant");
      if (form.get("client_id") !== c.clientId || form.get("redirect_uri") !== c.redirectUri) return bad("invalid_client");
      if (!form.get("client_secret")) return bad("invalid_client");
      if (provider === "google") {
        const verifier = form.get("code_verifier") ?? "";
        if (createHash("sha256").update(verifier).digest("base64url") !== c.challenge) return bad("invalid_grant");
      } else if (form.get("client_secret").split(".").length !== 3) return bad("invalid_client"); // Apple's is an ES256 JWT
      const now = Math.floor(Date.now() / 1000);
      const idToken = sign({
        iss: `${BASE}/${provider}`, aud: c.clientId, sub: c.user.sub, iat: now, exp: now + 600, nonce: c.nonce,
        ...(c.user.email ? { email: c.user.email, email_verified: provider === "apple" ? String(c.user.email_verified ?? true) : c.user.email_verified ?? true } : {}),
        ...(provider === "google" && c.user.name ? { given_name: c.user.name } : {}),
      });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ id_token: idToken, access_token: "x", token_type: "Bearer" }));
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(MOCK_PORT, "127.0.0.1", () => resolve(server)));
}
