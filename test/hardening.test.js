// Fixes from the security audit of 28 November 2026 (security-audit/2026-11-28/). Each test checks one
// finding stays fixed. Run against `npx wrangler dev --port 8787` with LOCAL_DEV=1, like the others.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { BASE, LIST_2027, client, fakeIp, newClass, newStudent, newTeacher, uname, vocab } from "./helpers.js";

const signup = await client()("/signup");
const emailOn = signup.data.email;
const email = () => `${uname()}@example.com`;
const JWT_SECRET = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").match(/^JWT_SECRET=(.*)$/m)?.[1];

/** A session cookie for `userId` that started `minutesAgo` minutes ago (as if the browser had stayed signed in). */
function oldSession(userId, minutesAgo, version = 0) {
  const b64 = (x) => Buffer.from(x).toString("base64url");
  const iat = Math.floor(Date.now() / 1000) - minutesAgo * 60;
  const body = `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(JSON.stringify({ sub: userId, name: "x", v: version, iat, exp: iat + 30 * 86400 }))}`;
  return `session=${body}.${createHmac("sha256", JWT_SECRET).update(body).digest("base64url")}`;
}

/** Ask for a code and sign in with it. */
async function withCode(c, address) {
  const start = await c("/auth/email/start", { method: "POST", body: { email: address } });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  const r = await c("/auth/email/verify", { method: "POST", body: { email: address, code: start.data.devCode } });
  return Object.assign(r.data, { httpStatus: r.status, link: start.data.devLink });
}

/** A new own-account student signed up by emailed code, with a password set: confirmed email, signed in. */
async function confirmedAccount(address = email()) {
  const c = client();
  const r = await withCode(c, address);
  assert.equal(r.status, "needs_profile");
  await c("/auth/complete-signup", { method: "POST", body: { token: r.token, role: "student", displayName: "Ana", listId: LIST_2027, over13: true } });
  assert.equal((await c("/account/password", { method: "POST", body: { password: "secret123" } })).status, 200);
  const me = (await c("/me")).data.user;
  return Object.assign(c, { id: me.id, username: me.username, email: address, password: "secret123" });
}

// ---------- Request sizes ----------

test("oversized request bodies are refused before they're read", async () => {
  const big = JSON.stringify({ username: "x", password: "y", pad: "A".repeat(70 * 1024) });
  const res = await fetch(`${BASE}/api/login`, { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": fakeIp() }, body: big });
  assert.equal(res.status, 413);
  const ev = await fetch(`${BASE}/p/event`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "A".repeat(8 * 1024) });
  assert.equal(ev.status, 413);
});

test("the Apple callback only takes a small form", async () => {
  const multipart = new FormData();
  multipart.set("state", "x");
  let res = await fetch(`${BASE}/auth/callback/apple`, { method: "POST", body: multipart, redirect: "manual" });
  assert.equal(res.status, 415);
  res = await fetch(`${BASE}/auth/callback/apple`, {
    method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `state=x&pad=${"A".repeat(20 * 1024)}`,
  });
  assert.equal(res.status, 413);
  res = await fetch(`${BASE}/auth/callback/apple`, { method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "state=abc&code=def" });
  assert.equal(res.status, 303, "a real-sized answer still goes through");
});

// ---------- Rate limits ----------

test("a typed username can't use up the Google/Apple start limit for an IP address", { skip: !signup.data.google && "Google isn't configured" }, async () => {
  const ip = fakeIp();
  const c = client({ ip });
  for (let i = 0; i < 11; i++) await c("/login", { method: "POST", body: { username: `oauth:${ip}`, password: "nope" } });
  const res = await fetch(`${BASE}/auth/start/google`, { redirect: "manual", headers: { "CF-Connecting-IP": ip } });
  assert.equal(res.status, 302);
  assert.doesNotMatch(res.headers.get("location") ?? "", /signin-error|login/);
});

// ---------- Counters that must hold under parallel requests ----------

test("parallel guesses can't get more than five tries at an emailed code", { skip: !emailOn && "email isn't configured" }, async () => {
  const address = email();
  await confirmedAccount(address);
  const c = client();
  const start = await c("/auth/email/start", { method: "POST", body: { email: address } });
  const wrong = start.data.devCode === "000000" ? "111111" : "000000";
  const results = await Promise.all(Array.from({ length: 8 }, () => client()("/auth/email/verify", { method: "POST", body: { email: address, code: wrong } })));
  assert.ok(results.every((r) => r.status === 400 || r.status === 429));
  const right = await client()("/auth/email/verify", { method: "POST", body: { email: address, code: start.data.devCode } });
  assert.notEqual(right.status, 200, "the code's tries were used up, even though the guesses came together");
});

test("parallel wrong join codes count every time", async () => {
  const t = await newTeacher("Ms Hart");
  const cls = await newClass(t);
  const { joinCode } = (await t(`/teacher/classes/${cls.id}/join-code`, { method: "POST", body: { on: true } })).data;
  const s = client();
  await s("/register/student", { method: "POST", body: { displayName: "Sol", username: uname(), password: "secret123", listId: LIST_2027, over13: true } });
  const results = await Promise.all(Array.from({ length: 14 }, () => s("/classes/join?code=ZZZ-ZZZ")));
  assert.ok(results.filter((r) => r.status === 404).length <= 10, "at most ten wrong codes an hour");
  assert.equal((await s(`/classes/join?code=${joinCode}`)).status, 429, "the limit holds for the right code too");
});

test("sign-in codes to one inbox are limited however the address is spelt", { skip: !emailOn && "email isn't configured" }, async () => {
  const name = uname();
  const statuses = [];
  for (let i = 1; i <= 6; i++) statuses.push((await client()("/auth/email/start", { method: "POST", body: { email: `${name}+${i}@example.com` } })).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

// ---------- Email confirmation needs a click ----------

test("opening a confirmation link doesn't confirm the email; pressing the button does", { skip: !emailOn && "email isn't configured" }, async () => {
  const t = await newTeacher();
  const r = await t("/account/email", { method: "POST", body: { email: email() } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const token = r.data.devToken;
  const opened = await fetch(`${BASE}/api/email/verify?token=${token}`, { redirect: "manual" });
  assert.equal(opened.status, 302);
  assert.equal(new URL(opened.headers.get("location"), BASE).hash, `#/email/confirm/${token}`);
  assert.equal((await t("/account")).data.emailVerified, false, "a mail scanner opening the link changes nothing");
  assert.equal((await client()("/email/verify", { method: "POST", body: { token } })).data.confirmed, true);
  assert.equal((await t("/account")).data.emailVerified, true);
});

// ---------- Adding or removing a way to sign in needs a recent sign-in ----------

test("an old session can't change the email until the password is typed again", { skip: !emailOn && "email isn't configured" }, async () => {
  const t = await newTeacher();
  const stale = client();
  const headers = { Cookie: oldSession(t.user.id, 60) };
  const r = await stale("/account/email", { method: "POST", body: { email: email() }, headers });
  assert.equal(r.status, 403);
  assert.equal(r.data.reauth, true);
  assert.equal((await stale("/account/email", { method: "POST", body: { email: "" }, headers })).status, 403, "removing it too");
  assert.equal((await stale("/account/reauth", { method: "POST", body: { password: "wrong" }, headers })).status, 403);
  const ok = await stale("/account/reauth", { method: "POST", body: { password: "secret123" }, headers });
  assert.equal(ok.status, 200);
  const fresh = ok.headers.get("set-cookie").split(";")[0];
  assert.equal((await stale("/account/email", { method: "POST", body: { email: email() }, headers: { Cookie: fresh } })).status, 200);
});

test("an old session can't connect Google or Apple, or remove one", async () => {
  const t = await newTeacher();
  const cookie = oldSession(t.user.id, 60);
  if (signup.data.google) {
    const res = await fetch(`${BASE}/auth/start/google?intent=link`, { redirect: "manual", headers: { Cookie: cookie, "CF-Connecting-IP": fakeIp() } });
    assert.equal(res.status, 302);
    assert.equal(new URL(res.headers.get("location"), BASE).hash, "#/account/link-error-reauth");
  }
  const del = await client()("/account/identities/google", { method: "DELETE", headers: { Cookie: cookie } });
  assert.equal(del.status, 403);
});

// ---------- Sign-in links and teacher-given emails ----------

test("a sign-in link page can say which address it's for, without using the link", { skip: !emailOn && "email isn't configured" }, async () => {
  const address = email();
  const start = await client()("/auth/email/start", { method: "POST", body: { email: address } });
  const info = await client()("/auth/email/link-info", { method: "POST", body: { token: start.data.devLink } });
  assert.equal(info.data.email, address);
  assert.equal((await client()("/auth/email/verify", { method: "POST", body: { token: start.data.devLink } })).status, 200, "still usable");
  assert.equal((await client()("/auth/email/link-info", { method: "POST", body: { token: start.data.devLink } })).data.email, null);
});

test("someone given an address by a teacher can make their own account instead", { skip: !emailOn && "email isn't configured" }, async () => {
  const t = await newTeacher("Mr Stranger");
  const cls = await newClass(t, "Not my class");
  const address = email();
  await t(`/teacher/classes/${cls.id}/students`, { method: "POST", body: { students: [{ displayName: "Kit", username: uname(), email: address }] } });
  const c = client();
  const r = await withCode(c, address);
  assert.equal(r.status, "choose_account", "not signed straight in to an account someone else made");
  const h = (await c("/auth/handoff", { method: "POST", body: { token: r.token } })).data;
  assert.equal(h.accounts[0].teacherName, "Mr Stranger");
  assert.equal(h.accounts[0].className, "Not my class");
  const n = await c("/auth/choose-new", { method: "POST", body: { token: r.token } });
  assert.equal(n.data.status, "needs_profile");
  assert.equal((await c("/auth/choose", { method: "POST", body: { token: r.token, userId: h.accounts[0].id } })).status, 400, "the choice is used up");
});

// ---------- A username that looks like someone else's email ----------

test("a username that is someone else's email doesn't lock them out", { skip: !emailOn && "email isn't configured" }, async () => {
  const victim = await confirmedAccount();
  const squat = await client()("/register", {
    method: "POST", body: { username: victim.email, displayName: "Squatter", password: "other-pass-1", code: (await import("./helpers.js")).TEACHER_CODE },
  });
  assert.equal(squat.status, 201);
  const r = await client()("/login", { method: "POST", body: { username: victim.email, password: victim.password } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.id, victim.id);
  const s = await client()("/login", { method: "POST", body: { username: victim.email, password: "other-pass-1" } });
  assert.equal(s.status, 200);
  assert.equal(s.data.user.displayName, "Squatter", "the squatter still only gets their own account");
});

// ---------- Admin ----------

test("an admin changing a teacher-made student's email ends their sessions", async () => {
  const admin = await newTeacher("Admin", { admin: true });
  const t = await newTeacher();
  const s = await newStudent(t, (await newClass(t)).id);
  assert.equal((await s("/me")).status, 200);
  assert.equal((await admin(`/admin/users/${s.id}/email`, { method: "POST", body: { email: "" } })).status, 200);
  assert.equal((await s("/me")).status, 401);
});

test("deleting a teacher works when a student who joined practised the teacher's own words", async () => {
  const admin = await newTeacher("Admin", { admin: true });
  const t = await newTeacher("Ms Gone");
  const cls = await newClass(t);
  const w = await t("/teacher/words", { method: "POST", body: { greek: "ὁ κάνθαρος", english: "beetle", pos: "noun", listId: LIST_2027 } });
  assert.equal(w.status, 201, JSON.stringify(w.data));
  const { joinCode } = (await t(`/teacher/classes/${cls.id}/join-code`, { method: "POST", body: { on: true } })).data;
  const s = client();
  const reg = await s("/register/student", { method: "POST", body: { displayName: "Sol", username: uname(), password: "secret123", listId: LIST_2027, over13: true } });
  assert.equal((await s("/classes/join", { method: "POST", body: { code: joinCode } })).status, 200);
  const round = await s("/rounds", { method: "POST", body: { size: 5, mode: "random", include: [w.data.word.id] } });
  assert.equal(round.status, 201, JSON.stringify(round.data));
  for (const q of round.data.questions) {
    await s(`/rounds/${round.data.roundId}/answer`, { method: "POST", body: { position: q.position, choice: w.data.word.id } });
  }
  const del = await admin(`/admin/users/${t.user.id}/delete`, { method: "POST", body: { confirm: t.user.username } });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  const me = (await s("/me")).data.user;
  assert.equal(me.id, reg.data.user.id, "the student keeps their account");
  assert.equal(me.inClass, false);
});

void vocab;
