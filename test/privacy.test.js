// Teacher privacy: one teacher can never see or change another teacher's classes, students,
// rounds or word list. Every teacher route is tried against another teacher's data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newClass, newStudent, newTeacher, vocab } from "./helpers.js";

test("a teacher cannot reach another teacher's classes, students or rounds", async () => {
  const alice = await newTeacher("Alice");
  const aClass = await newClass(alice, "Alice's Year 11");
  const aStudent = await newStudent(alice, aClass.id, "Alice's student");
  const { data } = await aStudent("/rounds", { method: "POST", body: { size: 5, mode: "random" } });
  const q = data.questions.find((x) => x.kind === "choice");
  await aStudent(`/rounds/${data.roundId}/answer`, { method: "POST", body: { position: q.position, choice: q.options[0].id } });

  const bob = await newTeacher("Bob");
  const bClass = await newClass(bob, "Bob's class");

  // Lists show nothing of Alice's.
  const bobList = await bob("/teacher/classes");
  assert.equal(bobList.status, 200, JSON.stringify(bobList.data));
  assert.deepEqual(bobList.data.classes.map((c) => c.id), [bClass.id]);
  const bobOverview = await bob(`/teacher/classes/${bClass.id}`);
  assert.equal(bobOverview.data.students.length, 0);
  assert.deepEqual(bobOverview.data.hardest, []);
  assert.deepEqual(bobOverview.data.activity, []);
  assert.deepEqual(bobOverview.data.classes.map((c) => c.id), [bClass.id]);
  const words = (await bob("/teacher/words")).data.words;
  assert.ok(words.every((w) => w.attempts === 0 && w.students === 0), "no stats from other teachers' students");
  assert.equal(words.length, vocab.length);

  // Every route on Alice's things is a 404 for Bob, and changes nothing.
  const reads = [
    `/teacher/classes/${aClass.id}`,
    `/teacher/classes/${aClass.id}/heatmap`,
    `/teacher/students/${aStudent.id}`,
    `/teacher/rounds/${data.roundId}`,
  ];
  for (const path of reads) assert.equal((await bob(path)).status, 404, path);
  const writes = [
    [`/teacher/classes/${aClass.id}`, "PATCH", { name: "Hacked" }],
    [`/teacher/classes/${aClass.id}`, "DELETE"],
    [`/teacher/classes/${aClass.id}/students`, "POST", { students: [{ displayName: "Spy", username: "spy" + Date.now(), password: "secret123" }] }],
    [`/teacher/students/${aStudent.id}`, "PATCH", { displayName: "Hacked" }],
    [`/teacher/students/${aStudent.id}`, "PATCH", { classId: bClass.id }],
    [`/teacher/students/${aStudent.id}/password`, "POST", { password: "hacked123" }],
    [`/teacher/students/${aStudent.id}`, "DELETE"],
  ];
  for (const [path, method, body] of writes) assert.equal((await bob(path, { method, body })).status, 404, `${method} ${path}`);
  // Bob can't move his own student into Alice's class either.
  const bStudent = await newStudent(bob, bClass.id, "Bob's student");
  assert.equal((await bob(`/teacher/students/${bStudent.id}`, { method: "PATCH", body: { classId: aClass.id } })).status, 404);

  // Alice's things are untouched.
  const after = await alice(`/teacher/classes/${aClass.id}`);
  assert.equal(after.data.class.name, "Alice's Year 11");
  assert.deepEqual(after.data.students.map((s) => [s.id, s.displayName]), [[aStudent.id, "Alice's student"]]);
  assert.equal((await aStudent("/me")).status, 200, "Alice's student still signed in");

  // A student can't see the other teacher's students' rounds either.
  assert.equal((await bStudent(`/rounds/${data.roundId}`)).status, 404);
});
