// Security headers, origin checks, rate limits and email caps (src/security.ts).
// Run against `npx wrangler dev --port 8787` (LOCAL_DEV=1, so no https redirect or HSTS locally).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE, LIST_2027, client, fakeIp, newClass, newStudent, newTeacher, uname } from "./helpers.js";

test("every response carries the security headers; pages also get the report-only policy", async () => {
  for (const path of ["/", "/app", "/vocabulary", "/robots.txt", "/api/signup", "/no-such-page"]) {
    const res = await fetch(BASE + path, { redirect: "manual" });
    assert.equal(res.headers.get("x-frame-options"), "DENY", path);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin", path);
    assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, path);
  }
  const page = await fetch(BASE + "/app");
  assert.match(page.headers.get("content-security-policy-report-only") ?? "", /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
  assert.equal(page.headers.get("strict-transport-security"), null, "no HSTS on the local http server");
  const api = await fetch(BASE + "/api/signup");
  assert.equal(api.headers.get("content-security-policy-report-only"), null, "JSON isn't a page");
});

test("CSP reports are accepted and nothing else happens", async () => {
  const res = await fetch(BASE + "/p/csp", { method: "POST", headers: { "Content-Type": "application/csp-report" }, body: JSON.stringify({ "csp-report": { "blocked-uri": "inline" } }) });
  assert.equal(res.status, 204);
});

test("changes must come from this site's own pages", async () => {
  const s = client();
  const body = { username: uname(), password: "nope" };
  assert.equal((await s("/login", { method: "POST", body, headers: { Origin: "https://evil.example" } })).status, 403);
  // The test server's own origin (wrangler dev rewrites the URL to the production host).
  const own = new URL(BASE).origin;
  assert.notEqual((await s("/login", { method: "POST", body, headers: { Origin: own } })).status, 403, "same origin is fine");
  assert.equal((await s("/login", { method: "POST", body })).status, 401, "no Origin (not a browser) is left to the session checks");
});

test("JSON is required exactly (not just mentioned in the content type)", async () => {
  const res = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "text/plain; application/json", "CF-Connecting-IP": fakeIp() },
    body: JSON.stringify({ username: "a", password: "b" }) });
  assert.equal(res.status, 415);
  const ok = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8", "CF-Connecting-IP": fakeIp() },
    body: JSON.stringify({ username: "a", password: "b" }) });
  assert.equal(ok.status, 401, "a charset is fine");
});

test("password guessing on one account is slowed down, and the right password still works afterwards", async () => {
  const t = await newTeacher();
  const s = await newStudent(t, (await newClass(t)).id);
  // From different addresses, so only the per-username limit applies.
  const statuses = [];
  for (let i = 0; i < 12; i++) {
    statuses.push((await client()("/login", { method: "POST", body: { username: s.username, password: "wrong" } })).status);
  }
  assert.ok(statuses.includes(429), `expected a 429 in ${statuses}`);
  assert.ok(statuses.slice(0, 8).every((x) => x === 401), "the first few wrong passwords are just wrong");
  // Another account isn't affected.
  const other = await newStudent(t, (await newClass(t)).id);
  assert.equal((await client()("/login", { method: "POST", body: { username: other.username, password: other.password } })).status, 200);
});

test("a school class signing in from one address isn't blocked", async () => {
  const t = await newTeacher();
  const cls = (await newClass(t)).id;
  const students = [];
  for (let i = 0; i < 30; i++) students.push(await newStudent(t, cls, `Pupil ${i}`));
  const ip = fakeIp();
  for (const s of students) {
    assert.equal((await client({ ip })("/login", { method: "POST", body: { username: s.username, password: s.password } })).status, 200);
  }
});

test("account sign-ups from one address are limited", async () => {
  const ip = fakeIp();
  const statuses = [];
  for (let i = 0; i < 24; i++) {
    const r = await client({ ip })("/register/student", { method: "POST", body: { displayName: "Bot", username: uname(), password: "secret123", listId: LIST_2027, over13: true } });
    statuses.push(r.status);
  }
  assert.ok(statuses.slice(0, 15).every((x) => x === 201), `the first sign-ups work: ${statuses}`);
  assert.ok(statuses.includes(429), `expected a 429 in ${statuses}`);
});

test("one account can't send endless confirmation emails", async () => {
  const s = client();
  assert.equal((await s("/register/student", { method: "POST", body: { displayName: "Em", username: uname(), password: "secret123", listId: LIST_2027, over13: true } })).status, 201);
  if (!(await s("/account")).data.emailEnabled) return; // email isn't configured on this test server
  const statuses = [];
  for (let i = 0; i < 7; i++) statuses.push((await s("/account/email", { method: "POST", body: { email: `em${i}@example.com` } })).status);
  assert.deepEqual(statuses.slice(0, 5), [200, 200, 200, 200, 200]);
  assert.equal(statuses[6], 429);
});
