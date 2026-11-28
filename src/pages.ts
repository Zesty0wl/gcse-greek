// Public, indexable pages about the vocabulary lists, rendered from the published word lists:
//   /vocabulary                  every published OCR list, and which one a class needs
//   /vocabulary/<slug>           every word on a list, grouped by letter, searchable
//   /vocabulary/<slug>/changes   what's new, changed and gone since the previous list
//   /sitemap.xml                 the landing page plus all of the above
// A newly published list (Admin → Word lists) gets its pages automatically. Only the official words are
// shown — never a teacher's own edits — and OCR is credited with a link to the original.
import type { Env } from "./http";
import { OCR_PAGE } from "./admin";
import { KNOWN_FIXES } from "./vocabImport";

const SITE = "https://gcsegreek.co.uk";
const POS: Record<string, [string, string]> = {
  noun: ["Noun", "Nouns"], verb: ["Verb", "Verbs"], adjective: ["Adjective", "Adjectives"],
  pronoun: ["Pronoun", "Pronouns"], preposition: ["Preposition", "Prepositions"], other: ["Other", "Other words"],
};
const GREEK_ALPHABET = "αβγδεζηθικλμνξοπρστυφχψω";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ς/g, "σ");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const json = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");

interface List {
  id: number;
  name: string;
  title: string;
  slug: string;
  sourceUrl: string | null;
  publishedAt: string;
  words: number;
}
interface Word {
  id: number;
  greek: string;
  headword: string;
  english: string;
  pos: string;
  letter: string;
}

/** "OCR GCSE — exams from summer 2028" → "Exams from summer 2028". */
const examsLabel = (l: List) => {
  const part = l.name.split("—")[1]?.trim() ?? l.name;
  return part.charAt(0).toUpperCase() + part.slice(1);
};

/** The spreadsheet's file name and OCR's version number, e.g. ["gcse_class_greek_dvl_rvl_v1.4.xlsx", "1.4"]. */
function sourceFile(l: List): [string, string | null] | null {
  if (!l.sourceUrl) return null;
  const file = decodeURIComponent(new URL(l.sourceUrl).pathname.split("/").pop() ?? l.sourceUrl);
  return [file, file.match(/v(\d+(?:\.\d+)?)\.xlsx$/i)?.[1] ?? null];
}

/** Where a list comes from, said plainly: OCR's page, the exact file, and what we did (and didn't) change. */
function sourceBox(l: List, corrections: number, heading = "Where this list comes from") {
  const file = sourceFile(l);
  return `<aside class="source" aria-labelledby="src-${l.id}">
    <h2 id="src-${l.id}">${esc(heading)}</h2>
    <p>This is <b>OCR’s</b> Defined Vocabulary List for GCSE (9–1) Classical Greek (J292): <i>${esc(l.title)}</i>.
      OCR publishes it for teachers on its
      <a href="${OCR_PAGE}" rel="noopener">GCSE Classical Greek planning and teaching page</a>${file ? `, and we imported it from
      <a href="${esc(l.sourceUrl)}" rel="noopener">OCR’s spreadsheet <span class="file">${esc(file[0])}</span></a>${file[1] ? ` (version ${esc(file[1])})` : ""}` : ""}.</p>
    <ul>
      <li><b>OCR’s words and meanings</b> are shown as OCR published them.</li>
      <li><b>What we changed:</b> ${corrections ? `${plural(corrections, "correction")} to the Greek where OCR’s spreadsheet has a mistake (listed further down this page), and` : ""}
        text-encoding repairs where the spreadsheet uses look-alike characters (for example a Cyrillic А in Ἀθῆναι), so the Greek displays and searches correctly.</li>
      <li><b>What we added:</b> the word types (noun, verb and so on), and the grouping by letter.</li>
    </ul>
    <p class="small">GCSE Greek is not affiliated with or endorsed by OCR. The Defined Vocabulary Lists are © OCR; always check
      OCR’s own page for the current, official version.</p>
  </aside>`;
}

const slugify = (name: string) =>
  name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "list";

/** Published lists, oldest first, each with its page address (given one the first time it's needed). */
async function publishedLists(env: Env): Promise<List[]> {
  const { results } = await env.DB.prepare(
    "SELECT l.id, l.name, l.title, l.slug, l.source_url AS sourceUrl, l.published_at AS publishedAt, " +
      "(SELECT COUNT(*) FROM list_words lw JOIN words w ON w.id = lw.word_id WHERE lw.list_id = l.id AND w.teacher_id IS NULL) AS words " +
      "FROM word_lists l WHERE l.status = 'published' ORDER BY l.published_at, l.id",
  ).all<List & { slug: string | null }>();
  for (const l of results) {
    if (l.slug) continue;
    const base = slugify(l.name);
    let slug = base;
    for (let n = 2; await env.DB.prepare("SELECT 1 FROM word_lists WHERE slug = ?").bind(slug).first(); n++) slug = `${base}-${n}`;
    await env.DB.prepare("UPDATE word_lists SET slug = ? WHERE id = ? AND slug IS NULL").bind(slug, l.id).run();
    l.slug = slug;
  }
  return results as List[];
}

async function listWords(env: Env, listId: number): Promise<Word[]> {
  const { results } = await env.DB.prepare(
    "SELECT w.id, w.greek, w.headword, w.english, w.pos, w.letter FROM list_words lw JOIN words w ON w.id = lw.word_id " +
      "WHERE lw.list_id = ? AND w.teacher_id IS NULL ORDER BY w.sort_key, w.id",
  )
    .bind(listId)
    .all<Word>();
  return results;
}

// ---------- Page shell ----------

interface Page {
  title: string;
  description: string;
  path: string;
  crumbs: [string, string][];
  body: string;
  jsonLd?: unknown[];
  script?: string;
}

function shell(p: Page): Response {
  const url = `${SITE}${p.path}`;
  const crumbs = [["Home", "/"], ...p.crumbs] as [string, string][];
  const ld = [
    {
      "@type": "BreadcrumbList",
      itemListElement: crumbs.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: `${SITE}${path}` })),
    },
    ...(p.jsonLd ?? []),
  ];
  const html = `<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(p.title)}</title>
  <meta name="description" content="${esc(p.description)}">
  <link rel="canonical" href="${esc(url)}">
  <meta name="theme-color" content="#f6f5f1" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#0f0f0e" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="GCSE Greek">
  <meta property="og:title" content="${esc(p.title)}">
  <meta property="og:description" content="${esc(p.description)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${SITE}/og.png">
  <meta property="og:locale" content="en_GB">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="preload" href="/fonts/gentium-normal-400-greek-ext.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/gentium-normal-400-greek.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/fonts/fonts.css">
  <link rel="stylesheet" href="/landing.css">
  <script type="application/ld+json">${json({ "@context": "https://schema.org", "@graph": ld })}</script>
  <script defer data-site="gcsegreek.co.uk" data-api="/p/event" data-manual data-no-outbound data-no-downloads src="/p/script.js"></script>
  <script src="/analytics.js"></script>
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="top">
    <div class="wrap top-in">
      <a class="brand" href="/" aria-label="GCSE Greek home"><span class="mark" lang="grc" aria-hidden="true">λ</span><span>GCSE Greek</span></a>
      <nav class="links" aria-label="Site">
        <a href="/vocabulary"${p.path.startsWith("/vocabulary") ? ' aria-current="page"' : ""}>Vocabulary lists</a>
        <a href="/#students">Students</a>
        <a href="/#teachers">Teachers</a>
        <a href="/#faq">FAQ</a>
      </nav>
      <div class="top-cta">
        <a class="btn ghost" href="/app#/login" data-cta="nav">Sign in</a>
        <a class="btn" href="/app#/register" data-cta="nav">Teachers: start here</a>
      </div>
    </div>
  </header>
  <main id="main">
    <nav class="crumbs wrap" aria-label="Breadcrumb"><ol>${crumbs
      .map(([name, path], i) => (i === crumbs.length - 1 ? `<li aria-current="page">${esc(name)}</li>` : `<li><a href="${esc(path)}">${esc(name)}</a></li>`))
      .join("")}</ol></nav>
    ${p.body}
  </main>
  <footer class="foot">
    <div class="wrap foot-in">
      <span><b>GCSE Greek</b> — free vocabulary practice for OCR GCSE Classical Greek (J292). <a href="/vocabulary">Vocabulary lists</a> · <a href="/privacy">Privacy</a> · <a href="/security">Security</a></span>
      <span>Not affiliated with or endorsed by OCR. The Defined Vocabulary Lists are © OCR and published by OCR; reproduced here to help students revise.</span>
    </div>
    <div class="wrap"><div class="credit"><a class="gh-badge" href="https://github.com/Zesty0wl/gcse-greek" rel="noopener"><svg class="gh-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.06-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg><span>Open source on GitHub</span></a><a class="bzwrd-credit bzwrd-credit--light" href="https://bzwrd.co.uk" rel="noopener" aria-label="Designed by bzwrd">Designed by <span class="bzwrd-credit__wm">bzwrd<span class="bzwrd-credit__caret" aria-hidden="true"></span></span></a></div></div>
  </footer>
  <script>
    analytics.page(location.pathname);
    document.querySelectorAll("a[data-cta]").forEach((a) => a.addEventListener("click", () =>
      analytics.event(a.getAttribute("href").includes("register") ? "Signup click" : "Sign in click", { place: a.dataset.cta })));
  </script>
  ${p.script ?? ""}
</body>
</html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}

const notFound = (request: Request, env: Env) => env.ASSETS.fetch(new Request(new URL("/__not_found__", request.url)));

// ---------- /vocabulary ----------

async function hub(env: Env): Promise<Response> {
  const lists = await publishedLists(env);
  const newest = [...lists].reverse();
  return shell({
    title: "OCR GCSE Classical Greek Vocabulary Lists (J292) — 2027 and 2028 | GCSE Greek",
    description: "Every word on OCR’s GCSE Classical Greek (J292) Defined Vocabulary Lists, for exams up to summer 2027 and from summer 2028, with meanings and what’s changed between them.",
    path: "/vocabulary",
    crumbs: [["Vocabulary lists", "/vocabulary"]],
    body: `
    <section class="vhero"><div class="wrap narrow">
      <p class="eyebrow">OCR GCSE Classical Greek · J292</p>
      <h1>GCSE Classical Greek vocabulary lists</h1>
      <p class="lead">OCR’s Defined Vocabulary List is every word students must know for the Classical Greek GCSE language paper.
        Here is each list in full, with every meaning, checked accent by accent.</p>
    </div></section>
    <section class="wrap list-hub">
      ${newest.map((l) => {
        const i = lists.indexOf(l);
        return `<article class="hub-card">
          <p class="eyebrow">${esc(examsLabel(l))}</p>
          <h2><a href="/vocabulary/${esc(l.slug)}">${esc(l.title)}</a></h2>
          <p>${l.words} words, with their meanings and word types, grouped by letter and searchable.</p>
          <div class="row-links">
            <a class="btn" href="/vocabulary/${esc(l.slug)}">See all ${l.words} words</a>
            ${i > 0 ? `<a class="btn secondary" href="/vocabulary/${esc(l.slug)}/changes">What’s changed</a>` : ""}
          </div>
        </article>`;
      }).join("")}
    </section>
    <section class="wrap narrow sources">
      <h2>Where these lists come from</h2>
      <p>Both lists are <b>OCR’s</b>, published for teachers on OCR’s
        <a href="${OCR_PAGE}" rel="noopener">GCSE Classical Greek planning and teaching page</a>. We imported each one from OCR’s own spreadsheet:</p>
      <ul>${newest.map((l) => { const f = sourceFile(l); return `<li><b>${esc(examsLabel(l))}:</b> ${f ? `<a href="${esc(l.sourceUrl)}" rel="noopener"><span class="file">${esc(f[0])}</span></a>${f[1] ? ` (OCR version ${esc(f[1])})` : ""}` : esc(l.title)}</li>`; }).join("")}</ul>
      <p class="small">We show OCR’s words and meanings as published, apart from a handful of corrections to the Greek (listed on each
        list’s page) and text-encoding repairs. Word types are our addition. GCSE Greek is not affiliated with or endorsed by OCR;
        the lists are © OCR, and OCR’s page always has the official version.</p>
    </section>
    <section class="band alt"><div class="wrap narrow">
      <h2>Which list do my students need?</h2>
      <p class="lead">It depends on the summer they sit the exam.</p>
      <ul class="which">${newest.map((l) => `<li><b>${esc(examsLabel(l))}:</b> <a href="/vocabulary/${esc(l.slug)}">${esc(l.title)}</a> (${l.words} words)</li>`).join("")}</ul>
      <p>On GCSE Greek, each class practises the list for its exam year. Words that are on both lists count as the same word,
        so a class that moves to the newer list keeps its progress on everything that hasn’t changed.</p>
      <div class="cta-row"><a class="btn lg" href="/app#/register" data-cta="vocabulary">Create a free teacher account</a></div>
    </div></section>`,
    jsonLd: [{
      "@type": "ItemList",
      name: "OCR GCSE Classical Greek vocabulary lists",
      itemListElement: newest.map((l, i) => ({ "@type": "ListItem", position: i + 1, name: l.title, url: `${SITE}/vocabulary/${l.slug}` })),
    }],
  });
}

// ---------- /vocabulary/<slug> ----------

function letterSections(words: Word[]) {
  const groups = new Map<string, Word[]>();
  for (const w of words) groups.set(w.letter, [...(groups.get(w.letter) ?? []), w]);
  return [...groups].sort(([a], [b]) => GREEK_ALPHABET.indexOf(a) - GREEK_ALPHABET.indexOf(b));
}

async function listPage(env: Env, list: List, previous: List | undefined): Promise<Response> {
  const words = await listWords(env, list.id);
  const counts = Object.keys(POS).map((k) => [k, words.filter((w) => w.pos === k).length] as const).filter(([, n]) => n);
  const sections = letterSections(words);
  const onList = new Set(words.map((w) => w.greek));
  const corrections = Object.entries(KNOWN_FIXES).filter(([, [after, reason]]) => onList.has(after) && !reason.startsWith("punctuation"));
  const label = examsLabel(list);
  return shell({
    title: `OCR GCSE Classical Greek Vocabulary List — ${label} (all ${words.length} words) | GCSE Greek`,
    description: `All ${words.length} words on OCR’s GCSE Classical Greek (J292) Defined Vocabulary List for ${label.toLowerCase()}, with meanings and word types, grouped by letter. Every accent checked; practise them free.`,
    path: `/vocabulary/${list.slug}`,
    crumbs: [["Vocabulary lists", "/vocabulary"], [label, `/vocabulary/${list.slug}`]],
    body: `
    <section class="vhero"><div class="wrap">
      <p class="eyebrow">OCR GCSE Classical Greek · J292</p>
      <h1>GCSE Classical Greek vocabulary list <span class="h1-sub">${esc(label)}</span></h1>
      <p class="lead">All ${words.length} words on OCR’s <i>${esc(list.title)}</i>, with their meanings, grouped by letter.
        Every accent and breathing has been checked, and errors in OCR’s spreadsheet corrected.</p>
      <ul class="stat-row" aria-label="Words by type">
        <li><b>${words.length}</b> words</li>
        ${counts.map(([k, n]) => `<li><b>${n}</b> ${esc(POS[k][1].toLowerCase())}</li>`).join("")}
      </ul>
      <div class="cta-row">
        <a class="btn lg" href="/app#/register" data-cta="list">Practise these words free</a>
        ${previous ? `<a class="btn lg secondary" href="/vocabulary/${esc(list.slug)}/changes">What’s changed since ${esc(examsLabel(previous).replace(/^Exams /, "").replace(/^up to /, ""))}</a>` : ""}
      </div>
      ${sourceBox(list, corrections.length)}
    </div></section>

    <div class="vtools" id="tools">
      <div class="wrap vtools-in">
        <label class="sr-only" for="q">Search the list</label>
        <input id="q" type="search" placeholder="Search Greek or English…" autocomplete="off" spellcheck="false">
        <div class="type-chips" role="group" aria-label="Word type">
          <button type="button" data-pos="" aria-pressed="true">All</button>
          ${counts.map(([k]) => `<button type="button" data-pos="${k}" aria-pressed="false">${esc(POS[k][1])}</button>`).join("")}
        </div>
        <span class="vcount" id="vcount" aria-live="polite">${words.length} words</span>
      </div>
      <nav class="wrap alpha" aria-label="Jump to a letter">${sections
        .map(([letter], i) => `<a href="#letter-${i}" lang="grc">${esc(letter.toUpperCase())}</a>`)
        .join("")}</nav>
    </div>

    <div class="wrap wordlist">
      ${sections.map(([letter, ws], i) => `
      <section class="letter" id="letter-${i}" aria-labelledby="letter-${i}-h">
        <h2 id="letter-${i}-h"><span lang="grc">${esc(letter.toUpperCase())}${esc(letter)}</span><small>${plural(ws.length, "word")}</small></h2>
        <dl class="words">${ws.map((w) => `
          <div class="w" data-pos="${esc(w.pos)}" data-g="${esc(fold(w.greek))}" data-e="${esc(w.english.toLowerCase())}">
            <dt lang="grc">${esc(w.greek)}</dt>
            <dd>${esc(w.english)} <span class="pos">${esc(POS[w.pos]?.[0] ?? w.pos)}</span></dd>
          </div>`).join("")}
        </dl>
      </section>`).join("")}
      <p class="nomatch" id="nomatch" hidden>No words match your search.</p>
    </div>

    <section class="band alt"><div class="wrap narrow">
      ${corrections.length ? `
        <h2 id="corrections">Corrections to OCR’s spreadsheet</h2>
        <p>OCR’s published spreadsheet has a few mistakes in the Greek. They are corrected here (and in the practice rounds),
          each one checked by hand:</p>
        <ul class="corrections">${corrections.map(([before, [after, reason]]) => `
          <li><span lang="grc"><s>${esc(before)}</s> → <b>${esc(after)}</b></span><span class="why">${esc(reason)}</span></li>`).join("")}</ul>` : ""}
      <h2>About this list</h2>
      <p>These are the words students are expected to know for the GCSE Classical Greek language paper, ${esc(label.toLowerCase())};
        other words in exam passages are glossed. The list is OCR’s — see <a href="#src-${list.id}">where it comes from</a>, and
        <a href="${OCR_PAGE}" rel="noopener">OCR’s page</a> for the official version.</p>
      <div class="practise-card">
        <div><h3>Learn them, don’t just read them</h3>
          <p>GCSE Greek gives students short rounds of these words, weakest first, and a heatmap of the whole list.
            Teachers see their class’s progress at a glance. Free for teachers and students.</p></div>
        <a class="btn lg" href="/app#/register" data-cta="list-bottom">Create a free teacher account</a>
      </div>
    </div></section>`,
    jsonLd: [{
      "@type": "DefinedTermSet",
      "@id": `${SITE}/vocabulary/${list.slug}#list`,
      name: `${list.title} — OCR GCSE Classical Greek (J292)`,
      description: `OCR’s Defined Vocabulary List for GCSE Classical Greek, ${label.toLowerCase()}.`,
      inLanguage: ["grc", "en-GB"],
      hasDefinedTerm: words.map((w) => ({ "@type": "DefinedTerm", name: w.greek, description: w.english })),
    }],
    script: `<script>
      (() => {
        const fold = (s) => s.normalize("NFD").replace(/\\p{M}/gu, "").toLowerCase().replace(/ς/g, "σ");
        const q = document.getElementById("q"), count = document.getElementById("vcount"), none = document.getElementById("nomatch");
        const rows = [...document.querySelectorAll(".w")], sections = [...document.querySelectorAll(".letter")];
        const jump = [...document.querySelectorAll(".alpha a")];
        let pos = "";
        const draw = () => {
          const t = q.value.trim(), g = fold(t), e = t.toLowerCase();
          let shown = 0;
          for (const r of rows) {
            const ok = (!pos || r.dataset.pos === pos) && (!t || r.dataset.g.includes(g) || r.dataset.e.includes(e));
            r.hidden = !ok; if (ok) shown++;
          }
          sections.forEach((s, i) => { const any = !!s.querySelector(".w:not([hidden])"); s.hidden = !any; jump[i].classList.toggle("off", !any); });
          count.textContent = shown + (shown === 1 ? " word" : " words");
          none.hidden = shown > 0;
        };
        let timer;
        q.addEventListener("input", () => { draw(); clearTimeout(timer); timer = setTimeout(() => q.value.trim() && analytics.event("Vocabulary search"), 1500); });
        document.querySelectorAll("[data-pos]").forEach((b) => b.tagName === "BUTTON" && b.addEventListener("click", () => {
          pos = b.dataset.pos;
          document.querySelectorAll(".type-chips button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
          draw();
        }));
      })();
    </script>`,
  });
}

// ---------- /vocabulary/<slug>/changes ----------

async function changesPage(env: Env, list: List, previous: List): Promise<Response> {
  const [now, before] = await Promise.all([listWords(env, list.id), listWords(env, previous.id)]);
  const beforeByGreek = new Map(before.map((w) => [w.greek, w]));
  const nowGreek = new Set(now.map((w) => w.greek));
  const changed: { from: Word; to: Word }[] = [];
  const added: Word[] = [];
  let same = 0;
  const unmatchedBefore = new Map(before.filter((w) => !nowGreek.has(w.greek)).map((w) => [w.headword, w]));
  for (const w of now) {
    const old = beforeByGreek.get(w.greek);
    if (old) {
      if (old.english === w.english) same++;
      else changed.push({ from: old, to: w });
      continue;
    }
    const sameHead = unmatchedBefore.get(w.headword);
    if (sameHead) {
      changed.push({ from: sameHead, to: w });
      unmatchedBefore.delete(w.headword);
    } else added.push(w);
  }
  const removed = [...unmatchedBefore.values()];
  const label = examsLabel(list);
  const prevLabel = examsLabel(previous).toLowerCase();
  const entry = (w: Word) => `<li><span class="g" lang="grc">${esc(w.greek)}</span><span class="e">${esc(w.english)}</span></li>`;
  return shell({
    title: `What’s Changed in the OCR GCSE Classical Greek Vocabulary List — ${label} | GCSE Greek`,
    description: `The OCR GCSE Classical Greek (J292) vocabulary list for ${label.toLowerCase()} compared with the list for ${prevLabel}: ${added.length} new words, ${changed.length} changed and ${removed.length} removed.`,
    path: `/vocabulary/${list.slug}/changes`,
    crumbs: [["Vocabulary lists", "/vocabulary"], [label, `/vocabulary/${list.slug}`], ["What’s changed", `/vocabulary/${list.slug}/changes`]],
    body: `
    <section class="vhero"><div class="wrap narrow">
      <p class="eyebrow">OCR GCSE Classical Greek · J292</p>
      <h1>What’s changed in the GCSE Classical Greek vocabulary list <span class="h1-sub">${esc(label)}</span></h1>
      <p class="lead">Compared with the list for ${esc(prevLabel)}: <b>${plural(added.length, "new word")}</b>,
        <b>${changed.length} changed</b> and <b>${removed.length} removed</b>. The other ${same} words are exactly the same.</p>
      <ul class="change-summary">
        <li class="add"><b>${added.length}</b> new</li>
        <li class="chg"><b>${changed.length}</b> changed</li>
        <li class="del"><b>${removed.length}</b> removed</li>
        <li class="same"><b>${same}</b> unchanged</li>
      </ul>
    </div></section>
    <div class="wrap changes">
      <section class="chg-col add" aria-labelledby="new-h">
        <h2 id="new-h">New to the list <small>${added.length}</small></h2>
        <ul class="chg-list">${added.map(entry).join("") || "<li>None</li>"}</ul>
      </section>
      <section class="chg-col chg" aria-labelledby="changed-h">
        <h2 id="changed-h">Changed <small>${changed.length}</small></h2>
        <p class="hint">Different forms or a different meaning.</p>
        <ul class="chg-list pairs">${changed.map(({ from, to }) => `<li>
          <span class="was${from.greek === to.greek ? " same-g" : ""}${from.english === to.english ? " same-e" : ""}"><span class="g" lang="grc">${esc(from.greek)}</span><span class="e">${esc(from.english)}</span></span>
          <span class="now"><span class="g" lang="grc">${esc(to.greek)}</span><span class="e">${esc(to.english)}</span></span></li>`).join("") || "<li>None</li>"}</ul>
      </section>
      <section class="chg-col del" aria-labelledby="removed-h">
        <h2 id="removed-h">No longer on the list <small>${removed.length}</small></h2>
        <ul class="chg-list">${removed.map(entry).join("") || "<li>None</li>"}</ul>
      </section>
    </div>
    <section class="wrap narrow sources">
      <h2>Where these lists come from</h2>
      <p>Both lists are <b>OCR’s</b>, from OCR’s <a href="${OCR_PAGE}" rel="noopener">GCSE Classical Greek planning and teaching page</a>.
        This comparison is ours: we matched the two lists entry by entry.</p>
      <ul>${[list, previous].map((l) => { const f = sourceFile(l); return `<li><b>${esc(examsLabel(l))}:</b> ${f ? `<a href="${esc(l.sourceUrl)}" rel="noopener"><span class="file">${esc(f[0])}</span></a>${f[1] ? ` (OCR version ${esc(f[1])})` : ""}` : esc(l.title)}</li>`; }).join("")}</ul>
      <p class="small">GCSE Greek is not affiliated with or endorsed by OCR. The lists are © OCR; OCR’s page always has the official version.</p>
    </section>
    <section class="band alt"><div class="wrap narrow">
      <h2>Moving a class to the new list</h2>
      <p>On GCSE Greek, a teacher can copy a class onto the new list in a couple of clicks. Students keep their progress on
        the ${same} words that haven’t changed, and the new words start showing up in their rounds straight away.</p>
      <div class="cta-row">
        <a class="btn lg" href="/app#/register" data-cta="changes">Create a free teacher account</a>
        <a class="btn lg secondary" href="/vocabulary/${esc(list.slug)}">See all ${now.length} words</a>
      </div>
    </div></section>`,
  });
}

// ---------- Sitemap ----------

async function sitemap(env: Env): Promise<Response> {
  const lists = await publishedLists(env);
  const day = (iso: string | null) => (iso ?? new Date().toISOString()).slice(0, 10);
  const newest = lists.reduce((d, l) => (l.publishedAt > d ? l.publishedAt : d), "2026-10-07");
  const urls: [string, string][] = [["/", "2026-10-07"], ["/vocabulary", day(newest)], ["/privacy", "2026-11-28"], ["/security", "2026-11-28"]];
  lists.forEach((l, i) => {
    urls.push([`/vocabulary/${l.slug}`, day(l.publishedAt)]);
    if (i > 0) urls.push([`/vocabulary/${l.slug}/changes`, day(l.publishedAt)]);
  });
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(([path, mod]) => `  <url><loc>${SITE}${path}</loc><lastmod>${mod}</lastmod></url>`).join("\n")}
</urlset>
`;
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

/** The public pages this module serves, or null for any other path. */
export async function publicPage(request: Request, env: Env, path: string): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (path === "/sitemap.xml") return sitemap(env);
  if (path === "/vocabulary" || path === "/vocabulary/") return hub(env);
  const m = path.match(/^\/vocabulary\/([a-z0-9-]+)(\/changes)?\/?$/);
  if (!m) return path.startsWith("/vocabulary/") ? notFound(request, env) : null;
  const lists = await publishedLists(env);
  const i = lists.findIndex((l) => l.slug === m[1]);
  if (i < 0) return notFound(request, env);
  if (m[2]) return i > 0 ? changesPage(env, lists[i], lists[i - 1]) : notFound(request, env);
  return listPage(env, lists[i], lists[i - 1]);
}
