// Students who sign up themselves, and join (or leave) a teacher's class with a code.
// Run against `npx wrangler dev --port 8787`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LIST_2027, TEACHER_CODE, client, newClass, newStudent, newTeacher, uname, vocab } from "./helpers.js";

async function ownStudent(name = "Sol") {
  const s = client();
  const username = uname();
  const r = await s("/register/student", { method: "POST", body: { displayName: name, username, password: "secret123", listId: LIST_2027, over13: true } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return Object.assign(s, { id: r.data.user.id, username, password: "secret123" });
}

test("students can sign up on their own: 13+, a word list, no teacher", async () => {
  const s = client();
  const body = { displayName: "Ana", username: uname(), password: "secret123", listId: LIST_2027, over13: true };
  assert.equal((await s("/register/student", { method: "POST", body: { ...body, over13: false } })).status, 400, "must confirm 13 or over");
  assert.equal((await s("/register/student", { method: "POST", body: { ...body, listId: 999999 } })).status, 400, "must pick a published list");
  assert.equal((await s("/register/student", { method: "POST", body: { ...body, website: "spam" } })).status, 400, "bot trap");
  const r = await s("/register/student", { method: "POST", body });
  assert.equal(r.status, 201);
  const me = (await s("/me")).data.user;
  assert.deepEqual([me.role, me.ownAccount, me.inClass], ["student", true, false]);
  assert.equal((await s("/stats")).data.words.length, vocab.length, "practises the list they chose");
  const acct = (await s("/account")).data;
  assert.equal(acct.listId, LIST_2027);
  assert.equal(acct.className, null);
  // They manage their own sign-in.
  assert.equal((await s("/account/password", { method: "POST", body: { current: "secret123", password: "newpass1" } })).status, 200);
});

test("joining a class needs the student to enter the teacher's code; teachers can't see them before", async () => {
  const t = await newTeacher("Ms Hart");
  const cls = await newClass(t, "Year 10");
  const s = await ownStudent("Sol");
  assert.equal((await t(`/teacher/students/${s.id}`)).status, 404, "not visible before joining");
  assert.equal((await t(`/teacher/classes/${cls.id}`)).data.students.length, 0);

  // Joining is off until the teacher turns it on.
  assert.equal((await t(`/teacher/classes/${cls.id}`)).data.class.joinCode, null);
  const { joinCode } = (await t(`/teacher/classes/${cls.id}/join-code`, { method: "POST", body: { on: true } })).data;
  assert.match(joinCode, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  assert.equal((await s("/classes/join?code=ZZZ-ZZZ")).status, 404, "a wrong code reveals nothing");

  const preview = await s(`/classes/join?code=${joinCode.toLowerCase().replace("-", "")}`);
  assert.equal(preview.status, 200, "codes ignore case and the dash");
  assert.deepEqual([preview.data.className, preview.data.teacherName], ["Year 10", "Ms Hart"]);
  assert.equal((await t(`/teacher/students/${s.id}`)).status, 404, "looking a code up doesn't join");
  assert.equal((await s("/classes/join", { method: "POST", body: { code: joinCode } })).status, 200);

  const row = (await t(`/teacher/classes/${cls.id}`)).data.students.find((x) => x.id === s.id);
  assert.ok(row, "now in the class");
  assert.equal(row.ownAccount, 1);
  assert.equal((await s("/me")).data.user.inClass, true);
  assert.equal((await s("/account")).data.teacherName, "Ms Hart");

  // The teacher can move them, but not rename them or set their password.
  assert.equal((await t(`/teacher/students/${s.id}`, { method: "PATCH", body: { displayName: "Renamed" } })).status, 403);
  assert.equal((await t(`/teacher/students/${s.id}`, { method: "PATCH", body: { username: uname() } })).status, 403);
  const other = await newClass(t, "Year 11");
  assert.equal((await t(`/teacher/students/${s.id}`, { method: "PATCH", body: { classId: other.id } })).status, 200);
  // Their sign-in is theirs: the teacher can't set a new password (they can reset it by email themselves).
  assert.equal((await t(`/teacher/students/${s.id}/password`, { method: "POST", body: { password: "olive42" } })).status, 403);
  assert.equal((await s("/login", { method: "POST", body: { username: s.username, password: "olive42" } })).status, 401);
  assert.equal((await s("/login", { method: "POST", body: { username: s.username, password: s.password } })).status, 200, "their own password still works");

  // "Remove" only takes them out of the class: their account and history stay theirs.
  const removed = await t(`/teacher/students/${s.id}`, { method: "DELETE" });
  assert.equal(removed.data.removed, "left-class");
  assert.equal((await t(`/teacher/students/${s.id}`)).status, 404);
  assert.equal((await s("/me")).status, 200);
  assert.equal((await s("/me")).data.user.inClass, false);

  // Turning the code off (or making a new one) stops the old code working.
  await t(`/teacher/classes/${cls.id}/join-code`, { method: "POST", body: { on: false } });
  assert.equal((await s(`/classes/join?code=${joinCode}`)).status, 404);
});

test("students leave classes themselves; teacher-made accounts can't join other classes", async () => {
  const t = await newTeacher();
  const cls = await newClass(t);
  const { joinCode } = (await t(`/teacher/classes/${cls.id}/join-code`, { method: "POST", body: { on: true } })).data;
  const s = await ownStudent();
  await s("/classes/join", { method: "POST", body: { code: joinCode } });
  assert.equal((await s("/classes/leave", { method: "POST", body: {} })).status, 200);
  assert.equal((await t(`/teacher/students/${s.id}`)).status, 404, "teacher no longer sees them");

  const managed = await newStudent(t, cls.id);
  assert.equal((await managed(`/classes/join?code=${joinCode}`)).status, 403);
  assert.equal((await managed("/classes/leave", { method: "POST", body: {} })).status, 403);
  assert.equal((await managed("/account/password", { method: "POST", body: { current: "secret123", password: "newpass1" } })).status, 403);
  assert.equal((await managed("/account/delete", { method: "POST", body: { password: "secret123" } })).status, 403);
  assert.equal((await t(`/teacher/students/${managed.id}`, { method: "DELETE" })).data.removed, "deleted", "teacher-made accounts are still deleted");
});

test("too many wrong join codes are blocked for an hour", async () => {
  const s = await ownStudent();
  for (let i = 0; i < 10; i++) assert.equal((await s(`/classes/join?code=ZZZ-ZZ${i}`)).status, 404);
  assert.equal((await s("/classes/join?code=ZZZ-ZZZ")).status, 429);
});

test("students with their own account can delete it, with all their history", async () => {
  const s = await ownStudent();
  assert.equal((await s("/account/delete", { method: "POST", body: { password: "wrong" } })).status, 403);
  assert.equal((await s("/account/delete", { method: "POST", body: { password: s.password } })).status, 200);
  assert.equal((await s("/me")).status, 401);
  assert.equal((await s("/login", { method: "POST", body: { username: s.username, password: s.password } })).status, 401);
});

test("deleting a teacher releases students who own their account", async () => {
  const admin = await newTeacher("Neil", { admin: true });
  const t = await newTeacher();
  const cls = await newClass(t);
  const { joinCode } = (await t(`/teacher/classes/${cls.id}/join-code`, { method: "POST", body: { on: true } })).data;
  const s = await ownStudent();
  await s("/classes/join", { method: "POST", body: { code: joinCode } });
  const managed = await newStudent(t, cls.id);
  const del = await admin(`/admin/users/${t.user.id}/delete`, { method: "POST", body: { confirm: t.user.username } });
  assert.equal(del.status, 200);
  assert.equal(del.data.students, 1, "only the teacher-made account is counted as deleted");
  assert.equal((await managed("/me")).status, 401);
  assert.equal((await s("/me")).status, 200);
  assert.equal((await s("/me")).data.user.inClass, false);
  assert.ok((await admin("/admin/users?role=independent")).data.users.some((u) => u.id === s.id));
});

test("password reset by email never reveals whether an account exists", async () => {
  const s = client();
  assert.equal((await s("/password/forgot", { method: "POST", body: { username: "no-such-user-" + uname() } })).status, 200);
  assert.equal((await s("/password/reset", { method: "POST", body: { token: "bogus", password: "secret123" } })).status, 400);
  // An email on sign-up is stored unconfirmed until its link is followed.
  const u = client();
  await u("/register/student", { method: "POST", body: { displayName: "Em", username: uname(), password: "secret123", listId: LIST_2027, over13: true, email: "student@example.com" } });
  const acct = (await u("/account")).data;
  assert.equal(acct.email, acct.emailEnabled ? "student@example.com" : null);
  assert.equal(acct.emailVerified, false);
});

test("email sign-in: teachers sign up with an email; unconfirmed emails can't be used to sign in", async () => {
  const email = `${uname()}@school.example`;
  const t = client();
  const r = await t("/register", { method: "POST", body: { displayName: "Mrs Email", email, password: "secret123", code: TEACHER_CODE } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.user.username, email, "the email is the username");
  assert.equal(r.data.user.emailConfirmed, false);
  assert.equal((await t("/register", { method: "POST", body: { displayName: "Again", email, password: "secret123", code: TEACHER_CODE } })).status, 409);
  assert.equal((await client()("/register", { method: "POST", body: { displayName: "X", email: "not-an-email", password: "secret123", code: TEACHER_CODE } })).status, 400);

  // A student's email that hasn't been confirmed is not a way in.
  const s = client();
  const studentEmail = `${uname()}@home.example`;
  const reg = await s("/register/student", { method: "POST", body: { displayName: "Ed", username: uname(), password: "secret123", listId: LIST_2027, over13: true, email: studentEmail } });
  assert.equal(reg.status, 201);
  assert.equal((await client()("/login", { method: "POST", body: { username: studentEmail, password: "secret123" } })).status, 401);
});

test("admins can set someone's email, which waits for its owner to confirm it", async () => {
  const admin = await newTeacher("Neil", { admin: true });
  const t = await newTeacher();
  const s = await newStudent(t, (await newClass(t)).id, "Leo");
  const email = `${uname()}@outlook.example`;
  assert.equal((await t(`/admin/users/${s.id}/email`, { method: "POST", body: { email } })).status, 403);
  assert.equal((await admin(`/admin/users/${s.id}/email`, { method: "POST", body: { email: "nope" } })).status, 400);
  assert.equal((await admin(`/admin/users/${s.id}/email`, { method: "POST", body: { email } })).status, 200);
  const row = (await admin(`/admin/users?q=${s.username}`)).data.users[0];
  assert.deepEqual([row.email, row.emailConfirmed], [email, 0]);
  assert.equal((await client()("/login", { method: "POST", body: { username: email, password: s.password } })).status, 401, "not until confirmed");
  assert.equal((await admin(`/admin/users/${s.id}/email`, { method: "POST", body: { email: "" } })).status, 200);
  assert.equal((await admin(`/admin/users?q=${s.username}`)).data.users[0].email, null);
});
