// Signing in without a password: emailed code and link, Google and Apple (src/signin.ts).
// Run against `npx wrangler dev --port 8787` with LOCAL_DEV=1 (the code comes back in the answer). The Google
// and Apple tests need MOCK_OIDC and the provider settings in .dev.vars (see .github/workflows/deploy.yml);
// without them they are skipped.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { BASE, LIST_2027, TEACHER_CODE, client, fakeIp, newClass, newStudent, newTeacher, uname } from "./helpers.js";
import { nextUser, startMock } from "./oidc-mock.js";

const signup = await client()("/signup");
const providers = { google: signup.data.google, apple: signup.data.apple };
const emailOn = signup.data.email;
const email = () => `${uname()}@example.com`;

let mock;
before(async () => { if (providers.google || providers.apple) mock = await startMock(); });
after(() => mock?.close());

/** Ask for a code and sign in with it; returns the outcome (and the client is signed in if it says so). */
async function withCode(c, address) {
  const start = await c("/auth/email/start", { method: "POST", body: { email: address } });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.match(start.data.devCode, /^\d{6}$/);
  const r = await c("/auth/email/verify", { method: "POST", body: { email: address, code: start.data.devCode } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return Object.assign(r.data, { link: start.data.devLink });
}

test("existing passwords keep working alongside the new ways in", async () => {
  const t = await newTeacher();
  const s = await newStudent(t, (await newClass(t)).id);
  assert.equal((await client()("/login", { method: "POST", body: { username: s.username, password: s.password } })).status, 200);
});

test("a new person signs up with an emailed code: no password, email confirmed", { skip: !emailOn && "email isn't configured" }, async () => {
  const c = client();
  const address = email();
  const r = await withCode(c, address);
  assert.equal(r.status, "needs_profile");
  const h = await c("/auth/handoff", { method: "POST", body: { token: r.token } });
  assert.equal(h.data.email, address);
  assert.equal((await c("/auth/complete-signup", { method: "POST", body: { token: r.token, role: "student", displayName: "Zoe" } })).status, 400, "must be 13+");
  const done = await c("/auth/complete-signup", { method: "POST", body: { token: r.token, role: "student", displayName: "Zoe", listId: LIST_2027, over13: true } });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  const me = (await c("/me")).data.user;
  assert.deepEqual([me.role, me.ownAccount, me.emailConfirmed], ["student", true, true]);
  assert.equal((await c("/account")).data.signIn.hasPassword, false);
  assert.equal((await c("/auth/complete-signup", { method: "POST", body: { token: r.token, role: "student", displayName: "Again", listId: LIST_2027, over13: true } })).status, 400, "the sign-up link works once");

  // Next time the same email signs straight in.
  const again = client();
  assert.equal((await withCode(again, address.toUpperCase())).status, "signed_in", "email case doesn't matter");
  assert.equal((await again("/me")).data.user.id, me.id);
});

test("codes: wrong guesses are limited, and a code works once", { skip: !emailOn && "email isn't configured" }, async () => {
  const c = client();
  const address = email();
  const start = await c("/auth/email/start", { method: "POST", body: { email: address } });
  const wrong = start.data.devCode === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await client()("/auth/email/verify", { method: "POST", body: { email: address, code: wrong } })).status, 400);
  // After five wrong guesses even the right code is refused.
  assert.equal((await client()("/auth/email/verify", { method: "POST", body: { email: address, code: start.data.devCode } })).status, 400);
  const fresh = await withCode(client(), address);
  assert.equal(fresh.status, "needs_profile");
  assert.equal((await client()("/auth/email/verify", { method: "POST", body: { token: fresh.link } })).status, 400, "the link went with the code");
  assert.equal((await client()("/auth/email/start", { method: "POST", body: { email: "not-an-email" } })).status, 400);
});

test("the emailed link signs in once", { skip: !emailOn && "email isn't configured" }, async () => {
  const address = email();
  const start = await client()("/auth/email/start", { method: "POST", body: { email: address } });
  const r = await client()("/auth/email/verify", { method: "POST", body: { token: start.data.devLink } });
  assert.equal(r.data.status, "needs_profile");
  assert.equal((await client()("/auth/email/verify", { method: "POST", body: { token: start.data.devLink } })).status, 400);
});

test("an email someone typed but never confirmed doesn't sign in to their account", { skip: !emailOn && "email isn't configured" }, async () => {
  // A teacher signs up with an email as their username but never confirms it.
  const squatter = client();
  const address = email();
  const reg = await squatter("/register", { method: "POST", body: { displayName: "Squatter", email: address, password: "secret123", code: TEACHER_CODE } });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const r = await withCode(client(), address);
  assert.equal(r.status, "needs_profile", "the real owner gets a new account, not the squatter's");
  const done = await client()("/auth/complete-signup", { method: "POST", body: { token: r.token, role: "teacher", displayName: "Owner", code: TEACHER_CODE } });
  assert.equal(done.status, 200, JSON.stringify(done.data));
});

test("an email shared by two accounts asks which one", { skip: !emailOn && "email isn't configured" }, async () => {
  // Two children with a parent's email, both added by their teacher.
  const t = await newTeacher();
  const cls = await newClass(t);
  const address = email();
  const r = await t(`/teacher/classes/${cls.id}/students`, { method: "POST", body: { students: [
    { displayName: "Ann", username: uname(), email: address }, { displayName: "Ben", username: uname(), email: address }] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const ids = r.data.students.map((x) => x.id);
  const out = await withCode(client(), address);
  assert.equal(out.status, "choose_account");
  const h = await client()("/auth/handoff", { method: "POST", body: { token: out.token } });
  assert.deepEqual(h.data.accounts.map((a) => a.id).sort(), [...ids].sort());
  const pick = client();
  assert.equal((await pick("/auth/choose", { method: "POST", body: { token: out.token, userId: 999999999 } })).status, 400, "only the accounts shown");
  assert.equal((await pick("/auth/choose", { method: "POST", body: { token: out.token, userId: ids[1] } })).status, 200);
  assert.equal((await pick("/me")).data.user.id, ids[1]);
  assert.equal((await client()("/auth/choose", { method: "POST", body: { token: out.token, userId: ids[0] } })).status, 400, "works once");
});

test("a teacher can give a student a school email instead of a password", { skip: !emailOn && "email isn't configured" }, async () => {
  const t = await newTeacher();
  const cls = await newClass(t);
  const address = email();
  const r = await t(`/teacher/classes/${cls.id}/students`, { method: "POST", body: { students: [{ displayName: "Kit", username: uname(), email: address }] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.students[0].id;
  assert.equal((await t(`/teacher/classes/${cls.id}/students`, { method: "POST", body: { students: [{ displayName: "No way in", username: uname() }] } })).status, 422, "a password or an email");
  // The student signs in with a code sent to that address. The first time, they confirm the account is
  // theirs (it shows whose class it's in); then they're in their teacher's class.
  const s = client();
  const first = await withCode(s, address);
  assert.equal(first.status, "choose_account");
  const h = (await s("/auth/handoff", { method: "POST", body: { token: first.token } })).data;
  assert.deepEqual(h.accounts.map((a) => a.id), [id]);
  assert.equal((await s("/auth/choose", { method: "POST", body: { token: first.token, userId: id } })).status, 200);
  assert.equal((await withCode(client(), address)).status, "signed_in", "after that, straight in");
  const me = (await s("/me")).data.user;
  assert.equal(me.id, id);
  assert.equal(me.inClass, true);
  const view = (await t(`/teacher/students/${id}`)).data.student;
  assert.equal(view.email, address);
  assert.equal(view.hasPassword, 0);

  // Changing the address signs them out; the old address no longer works.
  assert.equal((await t(`/teacher/students/${id}`, { method: "PATCH", body: { email: email() } })).status, 200);
  assert.equal((await s("/me")).status, 401);
  assert.equal((await withCode(client(), address)).status, "needs_profile");
});

test("no password: one can be set straight after signing in", { skip: !emailOn && "email isn't configured" }, async () => {
  const c = client();
  const r = await withCode(c, email());
  await c("/auth/complete-signup", { method: "POST", body: { token: r.token, role: "student", displayName: "Nia", listId: LIST_2027, over13: true } });
  const me = (await c("/me")).data.user;
  assert.equal((await c("/account/password", { method: "POST", body: { password: "newpass1" } })).status, 200, "just signed in, so no current password needed");
  assert.equal((await client()("/login", { method: "POST", body: { username: me.username, password: "newpass1" } })).status, 200);
});

// ---------- Google and Apple (with the stand-in server) ----------

/** A browser-ish client: keeps every cookie, follows nothing by itself. */
function browser() {
  const jar = new Map();
  const ip = fakeIp();
  const go = async (url, init = {}) => {
    const res = await fetch(url, { ...init, redirect: "manual", headers: { ...(init.headers ?? {}), "CF-Connecting-IP": ip, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (const c of res.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const [k, v] = kv.split("=");
      if (attrs.some((a) => /max-age=0/i.test(a))) jar.delete(k.trim()); else jar.set(k.trim(), v);
    }
    return res;
  };
  /** The Worker's own address in a redirect (wrangler dev rewrites it to the production host). */
  const local = (u) => { const x = new URL(u, BASE); return BASE + x.pathname + x.search; };
  return { go, local, jar };
}

/** Sign in with a provider; returns the final app address (e.g. /app#/ or /app#/complete-signup/...). */
async function viaProvider(provider, b, person, intent = "signin") {
  nextUser(provider, person);
  const start = await b.go(`${BASE}/auth/start/${provider}${intent === "link" ? "?intent=link" : ""}`);
  assert.equal(start.status, 302);
  const auth = await fetch(start.headers.get("location"), { redirect: "manual" });
  let back;
  if (provider === "apple") {
    const { action, fields } = await auth.json();
    // Apple posts back; the Worker turns that into a GET on its own site.
    const posted = await b.go(b.local(action), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
    assert.equal(posted.status, 303);
    back = await b.go(b.local(posted.headers.get("location")));
  } else {
    back = await b.go(b.local(auth.headers.get("location")));
  }
  assert.equal(back.status, 302);
  return back.headers.get("location");
}

const api = (b) => async (path, init = {}) => {
  const res = await b.go(BASE + "/api" + path, { ...init, headers: { ...(init.body ? { "Content-Type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
  return { status: res.status, data: await res.json() };
};

for (const provider of ["google", "apple"]) {
  test(`${provider}: a new person signs up, then signs straight back in`, { skip: !providers[provider] && `${provider} isn't configured` }, async () => {
    const person = { sub: `${provider}-${uname()}`, email: email(), name: "Rhea" };
    const b = browser();
    const to = await viaProvider(provider, b, person);
    const token = to.match(/#\/complete-signup\/([0-9a-f]+)$/)?.[1];
    assert.ok(token, to);
    const h = await api(b)("/auth/handoff", { method: "POST", body: { token } });
    assert.deepEqual([h.data.email, h.data.provider, h.data.suggestedName], [person.email, provider, "Rhea"]);
    assert.equal((await api(b)("/auth/complete-signup", { method: "POST", body: { token, role: "teacher", displayName: "Ms Rhea", code: TEACHER_CODE } })).status, 200);
    const me = (await api(b)("/me")).data.user;
    assert.equal(me.role, "teacher");

    const again = browser();
    assert.equal(await viaProvider(provider, again, { ...person, name: null }), "/app#/");
    assert.equal((await api(again)("/me")).data.user.id, me.id);
    assert.deepEqual((await api(again)("/account")).data.signIn.identities.map((i) => i.provider), [provider]);
  });

  test(`${provider}: an existing account with that confirmed email is used, keeping its password`, { skip: !providers[provider] && `${provider} isn't configured` }, async () => {
    // A student made with an email, confirmed by signing in with a code.
    const address = email();
    const c = client();
    const r = await withCode(c, address);
    await c("/auth/complete-signup", { method: "POST", body: { token: r.token, role: "student", displayName: "Ola", listId: LIST_2027, over13: true } });
    await c("/account/password", { method: "POST", body: { password: "keepme1" } });
    const me = (await c("/me")).data.user;

    const b = browser();
    assert.equal(await viaProvider(provider, b, { sub: `${provider}-${uname()}`, email: address }), "/app#/");
    assert.equal((await api(b)("/me")).data.user.id, me.id);
    assert.equal((await client()("/login", { method: "POST", body: { username: me.username, password: "keepme1" } })).status, 200, "the password still works");
  });

  test(`${provider}: linking from the account page, and unlinking`, { skip: !providers[provider] && `${provider} isn't configured` }, async () => {
    const t = await newTeacher();
    const b = browser();
    // Sign this browser in with the teacher's password.
    const username = (await t("/me")).data.user.username;
    assert.equal((await api(b)("/login", { method: "POST", body: { username, password: "secret123" } })).status, 200);
    const person = { sub: `${provider}-${uname()}`, email: email() };
    assert.equal(await viaProvider(provider, b, person, "link"), `/app#/account/linked-${provider}`);
    // Now that account signs in to the teacher, from anywhere.
    const elsewhere = browser();
    assert.equal(await viaProvider(provider, elsewhere, person), "/app#/");
    assert.equal((await api(elsewhere)("/me")).data.user.username, username);
    // Another account can't take it.
    const other = await newTeacher();
    const b2 = browser();
    await api(b2)("/login", { method: "POST", body: { username: (await other("/me")).data.user.username, password: "secret123" } });
    assert.equal(await viaProvider(provider, b2, person, "link"), "/app#/account/link-error-link_conflict");
    // The teacher has a password, so they can remove it.
    assert.equal((await api(b)(`/account/identities/${provider}`, { method: "DELETE" })).status, 200);
    assert.match(await viaProvider(provider, browser(), person), /complete-signup/, "no longer linked");
  });

  test(`${provider}: a sign-in that was cancelled or started elsewhere goes nowhere`, { skip: !providers[provider] && `${provider} isn't configured` }, async () => {
    assert.equal(await viaProvider(provider, browser(), null), "/app#/signin-error/cancelled");
    // The callback without this browser's state cookie.
    nextUser(provider, { sub: uname(), email: email() });
    const b = browser();
    const start = await b.go(`${BASE}/auth/start/${provider}`);
    const stranger = browser();
    const auth = await fetch(start.headers.get("location"), { redirect: "manual" });
    const back = provider === "apple"
      ? await (async () => { const { action, fields } = await auth.json(); const p = await stranger.go(stranger.local(action), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() }); return stranger.go(stranger.local(p.headers.get("location"))); })()
      : await stranger.go(stranger.local(auth.headers.get("location")));
    assert.equal(back.headers.get("location"), "/app#/signin-error/expired");
    assert.equal(stranger.jar.has("session"), false);
  });
}
