// End-to-end tests for admin routes and word lists (run against `npx wrangler dev --port 8787`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { LIST_2027, client, newClass, newStudent, newTeacher, student, vocab } from "./helpers.js";

// OCR's spreadsheet isn't in the repository (© OCR): scripts/fetch_ocr_lists.sh downloads it. Without it, the list test is skipped.
const V14_FILE = new URL("../source/gcse_class_greek_dvl_rvl_v1.4.xlsx", import.meta.url);
const v14 = existsSync(V14_FILE) ? readFileSync(V14_FILE) : null;
const NO_OCR = !v14 && "OCR's spreadsheet isn't in source/ (run scripts/fetch_ocr_lists.sh)";
/** OCR's v1.4 file with random bytes after the zip, so every run imports a "new" file. */
const uniqueV14 = () => Buffer.concat([v14, Buffer.from(crypto.getRandomValues(new Uint8Array(8)))]).toString("base64");

test("only admins can use admin routes", async () => {
  const t = await newTeacher();
  const s = await student();
  for (const api of [t, s]) {
    for (const path of ["/admin/overview", "/admin/users", "/admin/lists", "/admin/lists/1"]) assert.equal((await api(path)).status, 403, path);
    assert.equal((await api("/admin/lists/import", { method: "POST", body: { url: "https://example.org/x.xlsx" } })).status, 403);
  }
  assert.equal((await client()("/admin/overview")).status, 401);
  assert.equal(t.user.isAdmin, false);
});

test("admin: overview, accounts, passwords, admin access and deleting a teacher with their students", async () => {
  const admin = await newTeacher("Neil", { admin: true });
  assert.equal(admin.user.isAdmin, true);
  assert.equal((await admin("/me")).data.user.isAdmin, true);
  const t = await newTeacher("Mrs Delete");
  const cls = await newClass(t, "Year 9");
  const s1 = await newStudent(t, cls.id, "Ann");
  const s2 = await newStudent(t, cls.id, "Ben");

  const ov = await admin("/admin/overview");
  assert.equal(ov.status, 200);
  assert.ok(ov.data.totals.teachers >= 2 && ov.data.totals.students >= 2);
  const row = ov.data.teachers.find((x) => x.id === t.user.id);
  assert.deepEqual([row.classes, row.students], [1, 2]);
  assert.ok(ov.data.lists.some((l) => l.id === LIST_2027 && l.status === "published"));

  const mine = await admin(`/admin/users?teacher=${t.user.id}`);
  assert.deepEqual(mine.data.users.map((u) => u.displayName).sort(), ["Ann", "Ben", "Mrs Delete"]);
  assert.equal((await admin(`/admin/users?q=${s1.username}`)).data.users.length, 1);

  // New password: the student's session ends and the new password works.
  assert.equal((await admin(`/admin/users/${s1.id}/password`, { method: "POST", body: { password: "olive42" } })).status, 200);
  assert.equal((await s1("/me")).status, 401);
  assert.equal((await s1("/login", { method: "POST", body: { username: s1.username, password: "olive42" } })).status, 200);
  assert.equal((await admin(`/admin/users/${admin.user.id}/password`, { method: "POST", body: { password: "olive42" } })).status, 400, "not your own");

  // Admins run the service: they never act as teachers, and aren't counted as teachers.
  for (const path of ["/teacher/classes", "/teacher/lists", "/teacher/words"]) assert.equal((await admin(path)).status, 403, path);
  assert.equal((await admin("/teacher/classes", { method: "POST", body: { name: "Mine", listId: LIST_2027 } })).status, 403);
  assert.ok(!ov.data.teachers.some((x) => x.id === admin.user.id), "admins aren't in the teachers table");
  assert.ok(!(await admin("/admin/users?role=teacher")).data.users.some((u) => u.isAdmin), "nor in the teacher filter");

  // Another admin is a separate account, made from the Accounts page.
  const name = `ops${Date.now()}`;
  const added = await admin("/admin/admins", { method: "POST", body: { displayName: "Ops", username: name, password: "secret123" } });
  assert.equal(added.status, 201);
  assert.equal((await admin("/admin/admins", { method: "POST", body: { displayName: "Ops", username: name, password: "secret123" } })).status, 409);
  const ops = client();
  const opsLogin = await ops("/login", { method: "POST", body: { username: name, password: "secret123" } });
  assert.deepEqual([opsLogin.data.user.isAdmin, (await ops("/admin/overview")).status, (await ops("/teacher/classes")).status], [true, 200, 403]);
  assert.ok((await admin("/admin/users?role=admin")).data.users.some((u) => u.id === added.data.id));
  assert.equal((await t("/admin/admins", { method: "POST", body: { displayName: "Me", username: `x${name}`, password: "secret123" } })).status, 403);
  assert.equal((await admin(`/admin/users/${added.data.id}/delete`, { method: "POST", body: { confirm: name } })).status, 200);

  // Deleting a teacher needs their username typed, and takes their classes and students with them.
  assert.equal((await admin(`/admin/users/${t.user.id}/delete`, { method: "POST", body: { confirm: "nope" } })).status, 400);
  const del = await admin(`/admin/users/${t.user.id}/delete`, { method: "POST", body: { confirm: t.user.username } });
  assert.equal(del.status, 200);
  assert.equal(del.data.students, 2);
  for (const api of [t, s1, s2]) assert.equal((await api("/me")).status, 401);
  assert.equal((await admin(`/admin/users?teacher=${t.user.id}`)).data.users.length, 0);
  assert.equal((await admin(`/admin/users/${admin.user.id}/delete`, { method: "POST", body: { confirm: admin.user.username } })).status, 400);
});

test("teachers change their own password; students can't", async () => {
  const t = await newTeacher();
  assert.equal((await t("/account/password", { method: "POST", body: { current: "wrong", password: "newpass1" } })).status, 403);
  assert.equal((await t("/account/password", { method: "POST", body: { current: "secret123", password: "newpass1" } })).status, 200);
  assert.equal((await t("/me")).status, 200, "this session carries on");
  assert.equal((await t("/login", { method: "POST", body: { username: t.user.username, password: "newpass1" } })).status, 200);
  const s = await student();
  assert.equal((await s("/account/password", { method: "POST", body: { current: "secret123", password: "newpass1" } })).status, 403);
});

test("word lists: import OCR's 2028 list, review, publish, start a class on it, copy a class across", { skip: NO_OCR }, async () => {
  const admin = await newTeacher("Neil", { admin: true });

  // Import as a draft. Nothing is published yet, and teachers can't pick it.
  const imp = await admin("/admin/lists/import", { method: "POST", body: { file: uniqueV14() } });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  const id = imp.data.id;
  let { data } = await admin(`/admin/lists/${id}`);
  assert.equal(data.list.status, "draft");
  assert.equal(data.list.name, "OCR GCSE — exams from summer 2028");
  assert.equal(data.entries.length, 411);
  assert.ok(data.entries.filter((e) => e.existing).length >= 380, "most words are shared with the 2027 list");
  assert.ok(data.entries.find((e) => e.greek.startsWith("Ἀθῆναι")).fixes.length, "encoding repaired automatically");
  const flagged = data.entries.filter((e) => e.errors.length || e.warnings.length);
  assert.deepEqual(flagged, [], "nothing left to check: OCR's known typos are corrected on import");
  const typo = data.entries.find((e) => e.source === "τάχιστος, τάχιστη, τάχιστον");
  assert.equal(typo.greek, "τάχιστος, ταχίστη, τάχιστον", "OCR's τάχιστη typo is fixed automatically");
  assert.ok(typo.fixes[0].includes("ταχίστη"));
  // An admin can still edit a row and leave a word out.
  const anyRow = data.entries[0].row;
  const t = await newTeacher();
  assert.ok(!(await t("/teacher/lists")).data.lists.some((l) => l.id === id));
  assert.equal((await t("/teacher/classes", { method: "POST", body: { name: "X", listId: id } })).status, 400);

  // A word edited to break an accent rule must be checked before publishing.
  const row = typo.row;
  const broken = await admin(`/admin/lists/${id}/entries/${row}`, { method: "PUT", body: { greek: "τάχιστος, τάχιστη, τάχιστον" } });
  assert.ok(broken.data.entry.warnings.length);
  assert.equal((await admin(`/admin/lists/${id}/publish`, { method: "POST", body: {} })).status, 409);
  const fixed = await admin(`/admin/lists/${id}/entries/${row}`, { method: "PUT", body: { greek: "τάχιστος, ταχίστη, τάχιστον" } });
  assert.deepEqual([fixed.data.entry.warnings, fixed.data.entry.pos], [[], "adjective"]);
  assert.ok(anyRow);
  const pub = await admin(`/admin/lists/${id}/publish`, { method: "POST", body: {} });
  assert.equal(pub.status, 200, JSON.stringify(pub.data));
  assert.equal(pub.data.words, 411);
  assert.ok(pub.data.shared >= 380);
  assert.equal((await admin(`/admin/lists/${id}/entries/${row}`, { method: "PUT", body: { exclude: true } })).status, 409, "published lists are fixed");

  // A teacher starts a class on it; its students practise exactly that list.
  assert.ok((await t("/teacher/lists")).data.lists.some((l) => l.id === id));
  const y10 = await newClass(t, "Year 10", id);
  const s = await newStudent(t, y10.id);
  const words = (await s("/stats")).data.words;
  assert.equal(words.length, 411);
  assert.ok(words.some((w) => w.greek === "τάχιστος, ταχίστη, τάχιστον"));
  assert.ok(!words.some((w) => w.greek === "ἐάν"), "dropped from the 2028 list");
  assert.equal((await t(`/teacher/classes/${y10.id}`)).data.totalWords, 411);
  assert.equal((await t(`/teacher/classes/${y10.id}`, { method: "PATCH", body: { name: "Year 10 Greek", listId: LIST_2027 } })).status, 200);
  assert.equal((await t(`/teacher/classes/${y10.id}`)).data.class.listId, id, "a class's list never changes");

  // Copy a 2027 class onto the 2028 list: students move, progress on shared words carries over.
  const old = await newClass(t, "Year 11", LIST_2027);
  const a = await newStudent(t, old.id, "Ann");
  const b = await newStudent(t, old.id, "Ben");
  const shared = vocab.find((w) => w.english === "good");
  const round = await a("/rounds", { method: "POST", body: { size: 5, mode: "random", include: [shared.id] } });
  const q = round.data.questions.find((x) => x.greek === shared.greek);
  await a(`/rounds/${round.data.roundId}/answer`, { method: "POST", body: { position: q.position, choice: shared.id } });

  const partial = await t(`/teacher/classes/${old.id}/copy`, { method: "POST", body: { name: "Year 11 (2028 list)", listId: id, studentIds: [a.id], deleteOld: true } });
  assert.equal(partial.status, 201);
  assert.equal(partial.data.oldDeleted, false, "Ben is still in the old class");
  const copy = partial.data.class;
  assert.equal(copy.listId, id);
  const after = (await a("/stats")).data.words;
  assert.equal(after.length, 411, "Ann now practises the 2028 list");
  assert.equal(after.find((w) => w.id === shared.id).attempts, 1, "her progress on a shared word carried over");
  assert.equal((await b("/stats")).data.words.length, vocab.length, "Ben stayed on the 2027 list");
  const rest = await t(`/teacher/classes/${old.id}/copy`, { method: "POST", body: { name: "Y11 again", listId: id, studentIds: [b.id], deleteOld: true } });
  assert.equal(rest.data.oldDeleted, true, "emptied, so the old class goes");
  assert.equal((await t(`/teacher/classes/${old.id}`)).status, 404);
  // Other teachers' students can't be pulled in.
  const other = await newTeacher();
  const oc = await newClass(other);
  const theirs = await newStudent(other, oc.id);
  assert.equal((await t(`/teacher/classes/${copy.id}/copy`, { method: "POST", body: { name: "Z", listId: id, studentIds: [theirs.id] } })).status, 400);

  // A list in use can't be deleted; the same file can't be imported twice.
  assert.equal((await admin(`/admin/lists/${id}`, { method: "DELETE" })).status, 409);
  const draft = await admin("/admin/lists/import", { method: "POST", body: { file: uniqueV14() } });
  assert.equal(draft.status, 201);
  assert.equal((await admin(`/admin/lists/${draft.data.id}`, { method: "DELETE" })).status, 200, "a draft can be discarded");
  assert.equal((await admin("/admin/lists/import", { method: "POST", body: { file: Buffer.from("not a spreadsheet").toString("base64") } })).status, 400);
});

test("usage: visits and rounds show who used the site and how often", async () => {
  const admin = await newTeacher("Neil", { admin: true });
  const t = await newTeacher();
  const s = await newStudent(t, (await newClass(t)).id, "Uma");
  await s("/me"); // a visit
  const { data } = await s("/rounds", { method: "POST", body: { size: 5, mode: "random" } });
  for (const q of data.questions) {
    const body = q.kind === "typed" ? { text: "zzzz" } : { choice: q.options[0].id };
    await s(`/rounds/${data.roundId}/answer`, { method: "POST", body: { position: q.position, ...body } });
  }
  assert.equal((await t("/admin/usage")).status, 403);
  const u = await admin("/admin/usage?days=7");
  assert.equal(u.status, 200);
  assert.equal(u.data.days, 7);
  assert.equal(u.data.daily.length, 7);
  const today = new Date().toISOString().slice(0, 10);
  const me = u.data.people.find((p) => p.id === s.id);
  assert.deepEqual([me.daysActive, me.visits, me.rounds, me.questions, me.active], [1, 1, 1, 5, [today]]);
  assert.ok(me.lastSeen && me.minutes >= 0 && me.teacherName === "Miss T");
  assert.ok(u.data.daily.at(-1).students >= 1);
  assert.equal((await admin("/admin/usage?days=999")).data.days, 30, "unknown periods fall back to 30 days");
});
