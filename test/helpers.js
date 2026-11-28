// Shared helpers for the end-to-end tests (run against `npx wrangler dev --port 8787`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const devVars = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
export const TEACHER_CODE = devVars.match(/^TEACHER_CODE=(.*)$/m)?.[1];
export const ADMIN_CODE = devVars.match(/^ADMIN_CODE=(.*)$/m)?.[1];
/** The original OCR list (exams up to 2027); data/vocab.json holds the same words. */
export const LIST_2027 = 1;
export const vocab = JSON.parse(readFileSync(new URL("../data/vocab.json", import.meta.url), "utf8")).words;

/** A made-up client address, so each test client has its own rate limits (Cloudflare sets this header in production). */
export const fakeIp = () => `10.${(Math.random() * 255) | 0}.${(Math.random() * 255) | 0}.${(Math.random() * 254 + 1) | 0}`;

/**
 * A cookie-keeping API client: `api(path, { method, body, headers })` -> { status, data, headers }.
 * Each client gets its own address unless `ip` is given.
 */
export function client({ ip = fakeIp() } = {}) {
  let cookie = "";
  return async (path, { method = "GET", body, headers = {} } = {}) => {
    const res = await fetch(BASE + "/api" + path, {
      method,
      headers: { "CF-Connecting-IP": ip, ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, data: await res.json(), headers: res.headers };
  };
}

export const uname = () => "t" + Math.random().toString(36).slice(2, 10);

/** A signed-in teacher (an admin with `admin`). `t.user` is their account. */
export async function newTeacher(displayName = "Miss T", { admin = false } = {}) {
  const t = client();
  const code = admin ? ADMIN_CODE : TEACHER_CODE;
  const r = await t("/register", { method: "POST", body: { username: uname(), password: "secret123", displayName, code } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.user.role, "teacher");
  t.user = r.data.user;
  return t;
}

export async function newClass(t, name = "Year 11", listId = LIST_2027) {
  const r = await t("/teacher/classes", { method: "POST", body: { name, listId } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.class;
}

/** A student added by teacher `t` to class `classId`, signed in. `s.id`, `s.username`, `s.password`. */
export async function newStudent(t, classId, displayName = "Stu") {
  const username = uname();
  const password = "secret123";
  const r = await t(`/teacher/classes/${classId}/students`, { method: "POST", body: { students: [{ displayName, username, password }] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const s = client();
  assert.equal((await s("/login", { method: "POST", body: { username, password } })).status, 200);
  return Object.assign(s, { id: r.data.students[0].id, username, password });
}

/** A signed-in student with their own new teacher and class. */
export async function student() {
  const t = await newTeacher();
  return newStudent(t, (await newClass(t)).id);
}
