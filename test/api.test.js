// End-to-end tests against a running dev server:
//   npx wrangler dev --port 8787   then   npm test
// Override the target with BASE_URL=... (e.g. to smoke-test production).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE, client, student, vocab } from "./helpers.js";

const byGreek = new Map(vocab.map((w) => [w.greek, w]));
const byId = new Map(vocab.map((w) => [w.id, w]));

const firstMeaning = (w) => w.english.replace(/\[[^\]]*\]|\([^)]*\)/g, "").split(",")[0].trim();

test("auth: me, logout, login, bad password; students cannot sign themselves up", async () => {
  assert.equal((await client()("/me")).status, 401);
  const api = await student();
  assert.equal((await api("/me")).data.user.displayName, "Stu");
  assert.equal((await api("/me")).data.user.role, "student");
  await api("/logout", { method: "POST" });
  assert.equal((await api("/me")).status, 401);
  assert.equal((await api("/login", { method: "POST", body: { username: api.username, password: "wrong-pass" } })).status, 401);
  assert.equal((await api("/login", { method: "POST", body: { username: api.username, password: api.password } })).status, 200);
  assert.equal((await api("/me")).status, 200);
  // Without the teacher code, sign-up is refused (and never makes a student).
  const r = await client()("/register", { method: "POST", body: { username: "x" + api.username, password: "secret123", displayName: "Kid" } });
  assert.equal(r.status, 403);
});

test("auth: forged or tampered token is rejected", async () => {
  const res = await fetch(BASE + "/api/me", {
    headers: { Cookie: "session=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjEsImV4cCI6OTk5OTk5OTk5OX0.bad" },
  });
  assert.equal(res.status, 401);
});

test("rounds: each size, Greek intact, options sound, scoring and stats", async () => {
  const api = await student();
  assert.equal((await api("/rounds", { method: "POST", body: { size: 7 } })).status, 400);

  for (const size of [5, 10, 15, 20]) {
    const { status, data } = await api("/rounds", { method: "POST", body: { size, mode: "smart" } });
    assert.equal(status, 201);
    assert.equal(data.questions.length, size);
    const seen = new Set();
    for (const q of data.questions) {
      // Greek sent to the browser is exactly the validated source text.
      const word = byGreek.get(q.greek);
      assert.ok(word, `unknown greek ${q.greek}`);
      assert.ok(!seen.has(word.id), "word repeated in a round");
      seen.add(word.id);
      // A word answered right twice in earlier rounds may come back as a typed question.
      if (q.kind === "typed") { assert.equal(q.options.length, 0); continue; }
      assert.equal(q.kind, "choice");
      assert.equal(q.options.length, 4);
      assert.equal(new Set(q.options.map((o) => o.english.toLowerCase())).size, 4, "duplicate option text");
      assert.ok(q.options.some((o) => o.id === word.id), "correct answer missing");
      for (const o of q.options) assert.equal(o.english, byId.get(o.id).english);
    }
    // Answer: right on odd positions, wrong on even.
    let expected = 0;
    for (const q of data.questions) {
      const word = byGreek.get(q.greek);
      const right = q.position % 2 === 1;
      const body = q.kind === "typed"
        ? { text: right ? firstMeaning(word) : "zzzz" }
        : { choice: right ? word.id : q.options.find((o) => o.id !== word.id).id };
      const res = await api(`/rounds/${data.roundId}/answer`, { method: "POST", body: { position: q.position, ...body } });
      assert.equal(res.status, 200);
      assert.equal(res.data.correct, right);
      assert.equal(res.data.answerId, word.id);
      if (right) expected++;
    }
    const again = await api(`/rounds/${data.roundId}/answer`, {
      method: "POST", body: { position: 1, choice: data.questions[0].options[0].id },
    });
    assert.equal(again.status, 409, "second answer must be refused");
    const round = await api(`/rounds/${data.roundId}`);
    assert.equal(round.data.round.correct, expected);
    assert.ok(round.data.round.completedAt);
  }

  const stats = await api("/stats");
  assert.equal(stats.data.words.length, vocab.length);
  assert.equal(stats.data.summary.rounds, 4);
  assert.equal(stats.data.summary.questions, 50);
  const tried = stats.data.words.filter((w) => w.attempts > 0);
  assert.equal(tried.reduce((n, w) => n + w.attempts, 0), 50);
  for (const w of tried) assert.ok(w.strength > 0 && w.strength < 1);
  assert.equal((await api("/rounds")).data.rounds.length, 4);
});

test("rounds: word-type filter and other users' rounds are private", async () => {
  const a = await student();
  const b = await student();
  const { data } = await a("/rounds", { method: "POST", body: { size: 20, mode: "random", pos: "verb" } });
  for (const q of data.questions) assert.equal(byGreek.get(q.greek).pos, "verb");
  assert.equal((await b(`/rounds/${data.roundId}`)).status, 404);
  const steal = await b(`/rounds/${data.roundId}/answer`, { method: "POST", body: { position: 1, choice: 1 } });
  assert.equal(steal.status, 404);
});

test("signed-in visitors to / go straight to the app", async () => {
  const s = await student();
  const login = await fetch(BASE + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: s.username, password: s.password }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const res = await fetch(BASE + "/", { headers: { Cookie: cookie }, redirect: "manual" });
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location"), /\/app$/);
  assert.equal((await fetch(BASE + "/", { headers: { Cookie: "session=forged.token.here" }, redirect: "manual" })).status, 200);
});

test("POST without JSON content type is refused (CSRF guard)", async () => {
  const res = await fetch(BASE + "/api/login", { method: "POST", body: "username=a&password=b",
    headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.equal(res.status, 415);
});

test("static: landing page, app, fonts, robots, sitemap and real 404s", async () => {
  const page = await fetch(BASE + "/");
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<h1>Learn every word on the GCSE Classical Greek vocabulary list<\/h1>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/gcsegreek\.co\.uk\/">/);
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(ld["@graph"].map((x) => x["@type"]), ["WebApplication", "FAQPage"]);
  const app = await (await fetch(BASE + "/app")).text();
  assert.match(app, /fonts\.css/);
  assert.match(app, /<meta name="robots" content="noindex">/);
  assert.match(await (await fetch(BASE + "/robots.txt")).text(), /Sitemap: https:\/\/gcsegreek\.co\.uk\/sitemap\.xml/);
  const sitemap = await (await fetch(BASE + "/sitemap.xml")).text();
  assert.match(sitemap, /<loc>https:\/\/gcsegreek\.co\.uk\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/gcsegreek\.co\.uk\/security<\/loc>/);
  // The security page for schools, linked from the landing page and the privacy notice.
  const security = await fetch(BASE + "/security");
  assert.equal(security.status, 200);
  const sec = await security.text();
  assert.match(sec, /<link rel="canonical" href="https:\/\/gcsegreek\.co\.uk\/security">/);
  assert.match(sec, /encrypted at rest/);
  assert.match(sec, /mailto:neil@bzwrd\.co\.uk/);
  assert.match(html, /href="\/security"/);
  assert.match(await (await fetch(BASE + "/privacy")).text(), /href="\/security"/);
  assert.equal((await fetch(BASE + "/no-such-page")).status, 404);
  for (const img of ["/og.png", "/img/heatmap.webp", "/img/class.webp"]) assert.equal((await fetch(BASE + img)).status, 200, img);
  const font = await fetch(BASE + "/fonts/gentium-normal-400-greek-ext.woff2");
  assert.equal(font.status, 200);
  assert.ok((await font.arrayBuffer()).byteLength > 1000);
});

test("rounds: included words come first; small word types cap the round size", async () => {
  const api = await student();
  const include = [1, 2, 3];
  const { data } = await api("/rounds", { method: "POST", body: { size: 5, mode: "random", include } });
  assert.equal(data.questions.length, 5);
  const ids = data.questions.map((q) => byGreek.get(q.greek).id);
  for (const id of include) assert.ok(ids.includes(id), `word ${id} missing`);
  for (const q of data.questions) assert.equal(q.pos, byGreek.get(q.greek).pos);

  const pronouns = vocab.filter((w) => w.pos === "pronoun").length; // 17
  const small = await api("/rounds", { method: "POST", body: { size: 20, pos: "pronoun" } });
  assert.equal(small.status, 201);
  assert.equal(small.data.questions.length, pronouns >= 20 ? 20 : 15);

  assert.equal((await api("/rounds", { method: "POST", body: { size: 5, include: [1, 2, 3, 4, 5, 6] } })).status, 400);
  assert.equal((await api("/rounds", { method: "POST", body: { size: 5, include: ["x"] } })).status, 400);
});

test("typed answers: strong words switch to typing, marking, and 'I was right'", async () => {
  const api = await student();
  const target = vocab.find((w) => w.english === "messenger");
  const play = async (answerFor) => {
    const { data } = await api("/rounds", { method: "POST", body: { size: 5, mode: "random", include: [target.id] } });
    const q = data.questions.find((x) => byGreek.get(x.greek).id === target.id);
    for (const other of data.questions.filter((x) => x !== q)) {
      const w = byGreek.get(other.greek);
      const body = other.kind === "typed" ? { text: firstMeaning(w) } : { choice: w.id };
      await api(`/rounds/${data.roundId}/answer`, { method: "POST", body: { position: other.position, ...body } });
    }
    return { roundId: data.roundId, q, res: await answerFor(data.roundId, q) };
  };
  const pick = (roundId, q) => api(`/rounds/${roundId}/answer`, { method: "POST", body: { position: q.position, choice: target.id } });

  // New, then met once: multiple choice.
  let r = await play(pick);
  assert.equal(r.q.kind, "choice");
  r = await play(pick);
  assert.equal(r.q.kind, "choice");
  // Two right answers: now it must be typed.
  r = await play(async (roundId, q) => {
    assert.equal(q.kind, "typed");
    assert.equal(q.options.length, 0);
    assert.equal((await api(`/rounds/${roundId}/answer`, { method: "POST", body: { position: q.position, choice: target.id } })).status, 400, "typed question needs text");
    return api(`/rounds/${roundId}/answer`, { method: "POST", body: { position: q.position, text: "Messanger" } });
  });
  assert.deepEqual([r.res.status, r.res.data.correct, r.res.data.close, r.res.data.matched], [200, true, true, "messenger"]);

  // Wrong typed answer, then "I was right".
  r = await play(async (roundId, q) => {
    assert.equal(q.kind, "typed");
    return api(`/rounds/${roundId}/answer`, { method: "POST", body: { position: q.position, text: "postman" } });
  });
  assert.equal(r.res.data.correct, false);
  let stats = (await api("/stats")).data.words.find((w) => w.id === target.id);
  assert.deepEqual([stats.attempts, stats.correct, stats.recent], [4, 3, "1110"]);
  const before = (await api(`/rounds/${r.roundId}`)).data.round.correct;
  const ov = await api(`/rounds/${r.roundId}/override`, { method: "POST", body: { position: r.q.position } });
  assert.equal(ov.status, 200);
  assert.equal((await api(`/rounds/${r.roundId}/override`, { method: "POST", body: { position: r.q.position } })).status, 409);
  stats = (await api("/stats")).data.words.find((w) => w.id === target.id);
  assert.deepEqual([stats.attempts, stats.correct, stats.recent, stats.nextKind], [4, 4, "1111", "typed"]);
  const detail = await api(`/rounds/${r.roundId}`);
  assert.equal(detail.data.round.correct, before + 1);
  const row = detail.data.questions.find((x) => x.wordId === target.id);
  assert.deepEqual([row.kind, row.typed, row.overridden, row.correct], ["typed", "postman", 1, 1]);

  // A multiple-choice answer can't be overridden.
  const { data } = await api("/rounds", { method: "POST", body: { size: 5, mode: "new" } });
  const mc = data.questions.find((x) => x.kind === "choice");
  const wrong = mc.options.find((o) => o.id !== byGreek.get(mc.greek).id).id;
  await api(`/rounds/${data.roundId}/answer`, { method: "POST", body: { position: mc.position, choice: wrong } });
  assert.equal((await api(`/rounds/${data.roundId}/override`, { method: "POST", body: { position: mc.position } })).status, 409);
});

test("public vocabulary pages: hub, full list with sources, changes, sitemap", async () => {
  const hub = await (await fetch(BASE + "/vocabulary")).text();
  assert.match(hub, /<h1>GCSE Classical Greek vocabulary lists<\/h1>/);
  assert.match(hub, /href="\/vocabulary\/ocr-gcse-exams-up-to-summer-2027"/);
  assert.match(hub, /planning-and-teaching/, "links to OCR's page");

  const res = await fetch(BASE + "/vocabulary/ocr-gcse-exams-up-to-summer-2027");
  assert.equal(res.status, 200);
  const page = await res.text();
  assert.equal((page.match(/<div class="w" /g) ?? []).length, vocab.length, "every word on the list");
  for (const w of vocab.slice(0, 20)) assert.ok(page.includes(w.greek.replace(/&/g, "&amp;")), w.greek);
  assert.match(page, /Where this list comes from/);
  assert.match(page, /href="https:\/\/www\.ocr\.org\.uk\/qualifications\/gcse\/classical-greek-j292-from-2016\/planning-and-teaching\/"/);
  assert.match(page, /href="https:\/\/www\.ocr\.org\.uk\/Images\/gcse_class_greek_dvl_rvl_v1\.5\.xlsx"/, "links to the exact spreadsheet");
  assert.match(page, /not affiliated with or endorsed by OCR/i);
  assert.match(page, /<s>τίμη, τιμῆς, ἡ<\/s> → <b>τιμή, τιμῆς, ἡ<\/b>/, "corrections are listed");
  const ld = JSON.parse(page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const set = ld["@graph"].find((x) => x["@type"] === "DefinedTermSet");
  assert.equal(set.hasDefinedTerm.length, vocab.length);
  assert.ok(!page.includes("teacher_id"), "no internals leak");

  assert.equal((await fetch(BASE + "/vocabulary/ocr-gcse-exams-up-to-summer-2027/changes")).status, 404, "the first list has nothing to compare with");
  assert.equal((await fetch(BASE + "/vocabulary/no-such-list")).status, 404);
  const sitemap = await (await fetch(BASE + "/sitemap.xml")).text();
  assert.match(sitemap, /<loc>https:\/\/gcsegreek\.co\.uk\/vocabulary\/ocr-gcse-exams-up-to-summer-2027<\/loc>/);
});
