// End-to-end tests for the teacher API (run against `npx wrangler dev --port 8787`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { LIST_2027, TEACHER_CODE, client, newClass, newStudent, newTeacher, student, uname, vocab } from "./helpers.js";

const byGreek = new Map(vocab.map((w) => [w.greek, w]));
// A random but well-formed Greek word, so reruns don't collide.
const letters = "βγδκλμνπστφχ";
const fakeGreek = () => "δοκι" + Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join("") + "ός";

test("students cannot use teacher endpoints", async () => {
  const api = await student();
  for (const path of ["/teacher/classes", "/teacher/classes/1", "/teacher/classes/1/heatmap", "/teacher/words", "/teacher/students/1", "/teacher/rounds/1"]) {
    assert.equal((await api(path)).status, 403, path);
  }
  assert.equal((await api("/teacher/classes", { method: "POST", body: { name: "Mine" } })).status, 403);
  assert.equal((await api("/teacher/words/1", { method: "PUT", body: { greek: "λόγος", english: "x", pos: "noun" } })).status, 403);
  assert.equal((await client()("/teacher/classes")).status, 401);
});

test("teacher sign-up: needs a name and the teacher code", async () => {
  assert.ok(TEACHER_CODE, "TEACHER_CODE must be set in .dev.vars");
  const api = client();
  assert.equal((await api("/signup")).data.codeRequired, true);
  const body = { username: uname(), password: "secret123", displayName: "Mrs P" };
  assert.equal((await api("/register", { method: "POST", body: { ...body, displayName: "" } })).status, 400);
  assert.equal((await api("/register", { method: "POST", body: { ...body, code: "wrong" } })).status, 403);
  const ok = await api("/register", { method: "POST", body: { ...body, username: `${body.username}@school.org`, code: TEACHER_CODE } });
  assert.equal(ok.status, 201, "an email address works as a username");
  assert.equal(ok.data.user.role, "teacher");
});

test("classes: create, rename, list with progress, delete only when empty", async () => {
  const t = await newTeacher();
  assert.deepEqual((await t("/teacher/classes")).data.classes, []);
  assert.equal((await t("/teacher/classes", { method: "POST", body: { name: "  " } })).status, 400);
  const y10 = await newClass(t, "Year 10");
  const y11 = await newClass(t, "Year 11");
  assert.equal((await t(`/teacher/classes/${y10.id}`, { method: "PATCH", body: { name: "Year 11 (2027)" } })).status, 200);
  await newStudent(t, y11.id, "Ann");
  await newStudent(t, y11.id, "Ben");

  const { data } = await t("/teacher/classes");
  assert.deepEqual(data.classes.map((c) => [c.name, c.students]), [["Year 11", 2], ["Year 11 (2027)", 0]]);
  const c = data.classes[0];
  assert.equal(c.listId, LIST_2027);
  assert.equal(c.totalWords, vocab.length);
  assert.equal(c.bands.length, 6);
  assert.equal(c.bands.reduce((a, b) => a + b, 0), 2 * c.totalWords, "every word of every student is in a band");
  assert.equal((await t("/teacher/classes", { method: "POST", body: { name: "No list" } })).status, 400, "a class needs a word list");

  assert.equal((await t(`/teacher/classes/${y11.id}`, { method: "DELETE" })).status, 409, "class with students");
  assert.equal((await t(`/teacher/classes/${y10.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await t(`/teacher/classes/${y10.id}`)).status, 404);
});

test("students: added by the teacher, with usernames checked, then moved, renamed, re-passworded and removed", async () => {
  const t = await newTeacher();
  const a = await newClass(t, "A");
  const b = await newClass(t, "B");
  const s = await newStudent(t, a.id, "Leo");

  // Usernames are unique across the whole site; the check reports taken ones.
  const free = uname();
  const check = await t("/teacher/usernames", { method: "POST", body: { usernames: [s.username.toUpperCase(), free] } });
  assert.deepEqual(check.data.taken, [s.username.toUpperCase()]);
  const clash = await t(`/teacher/classes/${a.id}/students`, { method: "POST", body: { students: [
    { displayName: "Ok", username: free, password: "secret123" },
    { displayName: "Dup", username: s.username, password: "secret123" },
    { displayName: "Short", username: uname(), password: "abc" },
  ] } });
  assert.equal(clash.status, 422);
  assert.deepEqual(clash.data.errors.map((e) => [e.index, e.field]).sort(), [[1, "username"], [2, "password"]]);
  assert.equal((await t("/teacher/usernames", { method: "POST", body: { usernames: [free] } })).data.taken.length, 0, "nothing created when any row fails");
  const tooMany = Array.from({ length: 6 }, () => ({ displayName: "X", username: uname(), password: "secret123" }));
  assert.equal((await t(`/teacher/classes/${a.id}/students`, { method: "POST", body: { students: tooMany } })).status, 400);

  // The student plays; the teacher sees it in the class.
  const { data } = await s("/rounds", { method: "POST", body: { size: 5, mode: "random" } });
  for (const q of data.questions) {
    const w = byGreek.get(q.greek);
    const body = q.kind === "typed" ? { text: "zzzz" } : { choice: q.position <= 3 ? w.id : q.options.find((o) => o.id !== w.id).id };
    await s(`/rounds/${data.roundId}/answer`, { method: "POST", body: { position: q.position, ...body } });
  }
  const ov = await t(`/teacher/classes/${a.id}`);
  assert.equal(ov.status, 200);
  assert.equal(ov.data.class.name, "A");
  const row = ov.data.students.find((x) => x.id === s.id);
  assert.equal(row.rounds, 1);
  assert.equal(row.correct, 3);
  assert.equal(row.wordsTried, 5);
  assert.equal(row.bands.reduce((x, y) => x + y, 0), ov.data.totalWords);
  assert.ok(!ov.data.students.some((x) => x.displayName === "Miss T"), "teachers are not listed as students");
  const hm = await t(`/teacher/classes/${a.id}/heatmap`);
  assert.deepEqual(hm.data.students.map((x) => x.id), [s.id]);
  assert.equal(hm.data.stats.filter(([uid]) => uid === s.id).length, 5);
  const detail = await t(`/teacher/students/${s.id}`);
  assert.equal(detail.data.student.className, "A");
  assert.equal(detail.data.rounds.length, 1);
  const round = await t(`/teacher/rounds/${data.roundId}`);
  assert.equal(round.data.round.studentName, "Leo");

  // Move and rename.
  assert.equal((await t(`/teacher/students/${s.id}`, { method: "PATCH", body: { classId: b.id, displayName: "Leonidas" } })).status, 200);
  assert.equal((await t(`/teacher/classes/${a.id}`)).data.students.length, 0);
  assert.equal((await t(`/teacher/classes/${b.id}`)).data.students[0].displayName, "Leonidas");
  assert.equal((await s("/me")).data.user.displayName, "Leonidas");

  // A new password ends the student's existing session; the new one works.
  assert.equal((await t(`/teacher/students/${s.id}/password`, { method: "POST", body: { password: "abc" } })).status, 400);
  assert.equal((await t(`/teacher/students/${s.id}/password`, { method: "POST", body: { password: "olive42" } })).status, 200);
  assert.equal((await s("/me")).status, 401, "old session ended");
  assert.equal((await s("/login", { method: "POST", body: { username: s.username, password: s.password } })).status, 401);
  assert.equal((await s("/login", { method: "POST", body: { username: s.username, password: "olive42" } })).status, 200);

  // Removing deletes the account and its history.
  assert.equal((await t(`/teacher/students/${s.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await s("/me")).status, 401);
  assert.equal((await t(`/teacher/students/${s.id}`)).status, 404);
  assert.equal((await t(`/teacher/rounds/${data.roundId}`)).status, 404);
});

test("word list: edits are validated, logged and only reach the teacher's own students", async () => {
  const t = await newTeacher();
  const mine = await newStudent(t, (await newClass(t)).id);
  const other = await newTeacher("Mr O");
  const theirs = await newStudent(other, (await newClass(other)).id);

  // Validation preview repairs lookalikes and reports problems.
  const v = await t("/teacher/words/validate", { method: "POST", body: { greek: "᾿Аθῆναι", english: "Athens" } });
  assert.equal(v.data.greek, "Ἀθῆναι");
  assert.deepEqual(v.data.errors, []);
  const mixed = await t("/teacher/words", { method: "POST", body: { greek: "λoγος", english: "word", pos: "noun", listId: LIST_2027 } });
  assert.equal(mixed.status, 422);
  assert.ok(mixed.data.errors.some((e) => e.includes("mixes Greek and Latin")));
  const greek = fakeGreek();
  const warned = await t("/teacher/words", { method: "POST", body: { greek: greek.replace("δοκι", "δόκι"), english: "test word", pos: "noun", listId: LIST_2027 } });
  assert.equal(warned.status, 422);
  assert.equal(warned.data.needsConfirm, true);

  // A new word: on this teacher's list only.
  const entry = `${greek}, ${greek.replace(/ός$/, "οῦ")}, ὁ`;
  const created = await t("/teacher/words", { method: "POST", body: { greek: entry, english: "test word", pos: "noun", listId: LIST_2027 } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.word.id;
  assert.ok(id >= 100000, "teachers' own words are numbered clear of the official list");
  assert.equal((await t("/teacher/words", { method: "POST", body: { greek: entry, english: "again", pos: "noun", listId: LIST_2027 } })).status, 409);
  assert.equal((await other("/teacher/words", { method: "POST", body: { greek: entry, english: "theirs", pos: "noun", listId: LIST_2027 } })).status, 201,
    "another teacher may add the same word to their own list");
  assert.ok((await mine("/stats")).data.words.some((w) => w.id === id), "visible to my students");
  assert.ok(!(await theirs("/stats")).data.words.some((w) => w.id === id), "not visible to another teacher's students");
  assert.equal((await other(`/teacher/words/${id}`, { method: "PUT", body: { greek: entry, english: "x", pos: "noun" } })).status, 404);

  // Editing an official word changes it for this teacher's students only.
  const official = vocab.find((w) => w.english === "messenger");
  const edit = await t(`/teacher/words/${official.id}`, { method: "PUT", body: { greek: official.greek, english: "messenger, herald", pos: official.pos } });
  assert.equal(edit.status, 200);
  const english = async (api) => (await api("/stats")).data.words.find((w) => w.id === official.id)?.english;
  assert.equal(await english(mine), "messenger, herald");
  assert.equal(await english(theirs), "messenger", "other teachers' students keep the OCR entry");
  const listed = (await t("/teacher/words")).data.words.find((w) => w.id === official.id);
  assert.equal(listed.originalEnglish, "messenger");
  assert.ok(listed.updatedAt);
  assert.equal((await other("/teacher/words")).data.words.find((w) => w.id === official.id).updatedAt, null);

  // Removing an official word hides it for this teacher's students only.
  assert.equal((await t(`/teacher/words/${official.id}/active`, { method: "POST", body: { active: false } })).status, 200);
  assert.equal(await english(mine), undefined);
  assert.equal(await english(theirs), "messenger");
  const round = await mine("/rounds", { method: "POST", body: { size: 5, include: [official.id] } });
  assert.ok(!round.data.questions.some((q) => q.greek === official.greek), "removed word not quizzed");
  assert.equal((await t(`/teacher/words/${official.id}/active`, { method: "POST", body: { active: true } })).status, 200);

  // Undo my changes: back to the OCR entry.
  assert.equal((await t(`/teacher/words/${official.id}/reset`, { method: "POST", body: {} })).status, 200);
  assert.equal(await english(mine), "messenger");
  assert.equal((await t(`/teacher/words/${official.id}/reset`, { method: "POST", body: {} })).status, 409);

  // History shows only this teacher's own changes.
  const hist = await t(`/teacher/words/${official.id}/history`);
  assert.deepEqual(hist.data.edits.map((e) => e.action), ["reset", "restore", "remove", "update"]);
  assert.equal(hist.data.edits[3].after.english, "messenger, herald");
  assert.equal(hist.data.edits[0].by, "Miss T");
  assert.deepEqual((await other(`/teacher/words/${official.id}/history`)).data.edits, []);
});

test("teacher sign-up: the hidden bot field must stay empty", async () => {
  const r = await client()("/register", { method: "POST", body: { username: uname(), password: "secret123", displayName: "Bot", code: TEACHER_CODE, website: "http://spam.example" } });
  assert.equal(r.status, 400);
});
