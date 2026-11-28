// GCSE Greek (gcsegreek.co.uk) — the app: single-page front end, no build step.

const app = document.getElementById("app");
const tip = document.getElementById("tip");
const sheet = document.getElementById("sheet");
let user = null;
let quiz = null; // { roundId, questions, index, results[], streak }
let onKey = null;

const POS_LABELS = {
  "": "All", noun: "Nouns", verb: "Verbs", adjective: "Adjectives",
  pronoun: "Pronouns", preposition: "Prepositions", other: "Other",
};
const POS_SINGULAR = {
  noun: "Noun", verb: "Verb", adjective: "Adjective", pronoun: "Pronoun", preposition: "Preposition", other: "Other",
};
const MODE_LABELS = {
  smart: ["Smart", "Mostly words you find hard or haven’t met yet"],
  weakest: ["Weakest", "Your lowest-scoring words"],
  new: ["New", "Words you haven’t tried yet"],
  random: ["Random", "Any words from the list"],
};
// Strength bands, weak -> strong. Colours are the validated diverging scale in styles.css.
const BANDS = [
  { cls: "h1", label: "Weak", max: 0.35 },
  { cls: "h2", label: "Shaky", max: 0.5 },
  { cls: "h3", label: "Getting there", max: 0.65 },
  { cls: "h4", label: "Good", max: 0.79 },
  { cls: "h5", label: "Strong", max: Infinity },
];
const NOT_TRIED = { cls: "h0", label: "Not tried" };
const ALL_BANDS = [...BANDS, NOT_TRIED];
const STRONG_FROM = 0.79;
const band = (s) => (s === null || s === undefined ? NOT_TRIED : BANDS.find((b) => s < b.max));
const isTeacher = () => user?.role === "teacher";
/** Admin accounts run the service; they never teach or practise. */
const isAdmin = () => Boolean(user?.isAdmin);
/** Analytics (public/analytics.js); a no-op if the script didn't load. */
const track = (name, props) => window.analytics?.event(name, props);
/** Route templates only: #/class/95 is reported as /app/class. Admins aren't tracked. */
function trackPage(route, a) {
  if (!window.analytics) return;
  window.analytics.off = isAdmin();
  const path = route === "class" && a ? (location.hash.endsWith("/heatmap") ? "/app/class/word-map" : "/app/class")
    : ["round", "review", "student"].includes(route) ? `/app/${route}`
    : route ? `/app/${route}` : "/app";
  window.analytics.page(path, user ? { role: user.role } : undefined);
}
/** Where practice lives: the home page for students, "Try it" for teachers. */
const practiseHref = () => (isTeacher() ? "#/practise" : "#/");

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const greek = (s, cls = "greek", tag = "span") => `<${tag} lang="grc" class="${cls}">${esc(s)}</${tag}>`;
const pct = (n) => `${Math.round(n * 100)}%`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const fold = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/ς/g, "σ");
const fmtDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const fmtDateTime = (iso) =>
  new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); }
function relDay(iso) {
  if (!iso) return "Never";
  const days = Math.round((startOfDay(Date.now()) - startOfDay(iso)) / 86400000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? `${days} days ago` : fmtDate(iso);
}
function duration(a, b) {
  const s = Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}
// Round size and word type are remembered; "Which words" always starts on Smart.
function loadPrefs() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("roundPrefs") || "{}"); } catch {}
  return { size: 10, pos: "", ...saved, mode: "smart" };
}
function savePrefs({ size, pos }) { try { localStorage.setItem("roundPrefs", JSON.stringify({ size, pos })); } catch {} }
function loadState(key) { try { return JSON.parse(sessionStorage.getItem(key) || "{}"); } catch { return {}; } }
function saveState(key, v) { try { sessionStorage.setItem(key, JSON.stringify(v)); } catch {} }

class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data; }
}
async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json" } : {},
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "/login") {
    user = null;
    location.hash = "#/login";
  }
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data);
  return data;
}

async function startRound(body) {
  const round = await api("/rounds", { method: "POST", body });
  quiz = { ...round, index: 0, results: [], streak: 0, mode: body.include?.length ? "mistakes" : body.mode ?? "smart" };
  location.hash = "#/quiz";
}

// ---------- shared pieces ----------
const swatch = (b) => `<span class="sw ${b.cls}"></span>`;
function bandCounts(words) {
  const counts = new Map(ALL_BANDS.map((b) => [b, 0]));
  for (const w of words) counts.set(band(w.strength), counts.get(band(w.strength)) + 1);
  return [...counts.values()];
}
/** Stacked bar of word counts per band (weak..strong, then not tried) with a counted legend. */
function distBar(counts, { legend = true, mini = false } = {}) {
  const summary = ALL_BANDS.map((b, i) => `${counts[i]} ${b.label.toLowerCase()}`).join(", ");
  const bar = ALL_BANDS.map((b, i) => (counts[i] ? `<span class="${b.cls}" style="flex-grow:${counts[i]}"></span>` : "")).join("");
  const keys = legend ? `<div class="legend">${ALL_BANDS.map((b, i) => `<span class="k">${swatch(b)}${esc(b.label)} <b>${counts[i]}</b></span>`).join("")}</div>` : "";
  return `<div class="dist ${mini ? "mini" : ""}" role="img" aria-label="${esc(summary)}">${bar}</div>${keys}`;
}

function showTip(target, build) {
  tip.replaceChildren();
  build(tip);
  tip.classList.add("show");
  const r = target.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const x = Math.max(8, Math.min(r.left + r.width / 2 - t.width / 2, innerWidth - t.width - 8));
  let y = r.top - t.height - 10;
  if (y < 70) y = r.bottom + 10;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}
function hideTip() { tip.classList.remove("show"); }
addEventListener("scroll", hideTip, { passive: true });
// Tooltip text goes in with textContent, never innerHTML.
function tipLine(parent, cls, text) {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}
function wordTip(w) {
  return (t) => {
    const b = band(w.strength);
    const v = tipLine(t, "v", "");
    const key = document.createElement("i");
    key.className = b.cls;
    if (b === NOT_TRIED) key.style.boxShadow = "inset 0 0 0 1px var(--h0-ring)";
    v.append(key, document.createTextNode(w.attempts ? `${b.label} · ${w.correct}/${w.attempts} correct` : "Not tried yet"));
    tipLine(t, "g", w.greek).lang = "grc";
    tipLine(t, "e", w.english);
  };
}

function openWordSheet(w, { readOnly = false } = {}) {
  const b = band(w.strength);
  const recent = [...(w.recent || "")]
    .map((c) => (c === "1" ? `<i class="y" aria-label="right">✓</i>` : `<i class="n" aria-label="wrong">✗</i>`)).join("");
  sheet.className = "sheet";
  sheet.innerHTML = `
    <div class="sheet-body">
      <div class="sheet-head">
        <span class="badge">${esc(POS_SINGULAR[w.pos] || "Word")}</span>
        <button class="close-x" data-close aria-label="Close">✕</button>
      </div>
      ${greek(w.greek, "greek-lg", "p")}
      <div class="en">${esc(w.english)}</div>
      <div class="stats-row">
        <div><span>Strength</span><b class="pill ${w.attempts ? "" : "none"}">${swatch(b)}${esc(b.label)}</b></div>
        <div><span>Correct</span><b>${w.attempts ? `${w.correct} / ${w.attempts}` : "–"}</b></div>
        <div><span>Last seen</span><b>${w.lastSeen ? esc(relDay(w.lastSeen)) : "–"}</b></div>
      </div>
      ${recent ? `<div class="recent">Recent answers: ${recent}</div>` : ""}
      ${w.nextKind ? `<p class="hint">Next time: ${w.nextKind === "typed" ? "⌨ typed answer" : "multiple choice"}</p>` : ""}
      <p class="error" data-err role="alert"></p>
      <div class="row" style="margin-top:12px">
        ${readOnly ? "" : `<button class="btn" data-practise>Practise this word</button>`}
        <button class="btn secondary" data-close>Close</button>
      </div>
    </div>`;
  sheet.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => sheet.close()));
  sheet.querySelector("[data-practise]")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try { await startRound({ size: 5, mode: "smart", include: [w.id] }); }
    catch (err) { sheet.querySelector("[data-err]").textContent = err.message; btn.disabled = false; }
  });
  sheet.showModal();
}
sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });

/**
 * Single-series column chart drawn at the container's real width.
 * items: [{ v (0..max), axis (x label), tip: [value line, detail line], href? }]
 */
function columnChart(el, items, { max = 1, ticks = [0, 0.5, 1], fmt = (v) => `${Math.round(v * 100)}%`, label = "Chart" } = {}) {
  const draw = () => {
    const W = el.clientWidth, H = 180, padL = 40, padB = 22, padT = 8;
    if (!W) return;
    const plotW = W - padL, plotH = H - padB - padT;
    const n = items.length;
    const slot = plotW / Math.max(n, 1);
    const bw = Math.max(3, Math.min(28, slot * 0.64));
    const y = (v) => padT + plotH * (1 - v / max);
    const bar = (x, v) => {
      const h = Math.max(plotH * (v / max), v > 0 ? 2 : 0), top = padT + plotH - h, r = Math.min(4, bw / 2, h);
      return h ? `M${x},${top + h}V${top + r}Q${x},${top} ${x + r},${top}H${x + bw - r}Q${x + bw},${top} ${x + bw},${top + r}V${top + h}Z` : "";
    };
    let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}">`;
    for (const v of ticks) {
      s += `<line class="gridline" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/>`;
      s += `<text class="axis" x="${padL - 8}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v))}</text>`;
    }
    items.forEach((it, i) => {
      const x = padL + i * slot + (slot - bw) / 2;
      s += `<rect class="hit ${it.href ? "link" : ""}" data-i="${i}" x="${padL + i * slot}" y="${padT}" width="${slot}" height="${plotH}" tabindex="0" aria-label="${esc(it.tip.join(", "))}"/>`;
      s += `<path class="bar" d="${bar(x, it.v)}"/>`;
    });
    if (n) {
      s += `<text class="axis" x="${padL}" y="${H - 4}">${esc(items[0].axis)}</text>`;
      if (n > 1) s += `<text class="axis" x="${W}" y="${H - 4}" text-anchor="end">${esc(items[n - 1].axis)}</text>`;
    }
    el.innerHTML = `${s}</svg>`;
    el.querySelectorAll(".hit").forEach((hit) => {
      const it = items[Number(hit.dataset.i)];
      const show = () => showTip(hit, (t) => { tipLine(t, "v", it.tip[0]); if (it.tip[1]) tipLine(t, "e", it.tip[1]); });
      const open = () => { if (it.href) location.hash = it.href; };
      hit.addEventListener("pointerenter", show);
      hit.addEventListener("focus", show);
      hit.addEventListener("pointerleave", hideTip);
      hit.addEventListener("blur", hideTip);
      hit.addEventListener("click", open);
      hit.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
    });
  };
  let lastW = 0;
  new ResizeObserver(() => { if (el.clientWidth !== lastW) { lastW = el.clientWidth; draw(); } }).observe(el);
}
function scoreChart(el, rounds, hrefFor) {
  columnChart(el, rounds.map((r) => ({
    v: r.correct / r.size,
    axis: fmtDate(r.completedAt),
    tip: [`${pct(r.correct / r.size)} · ${r.correct}/${r.size}`, `${fmtDateTime(r.completedAt)} · ${MODE_LABELS[r.mode]?.[0] ?? r.mode}${r.pos ? ` · ${POS_LABELS[r.pos]}` : ""}`],
    href: hrefFor(r),
  })), { label: `Scores for the last ${plural(rounds.length, "round")}` });
}

function streakDays(rounds) {
  const days = new Set(rounds.map((r) => startOfDay(r.completedAt)));
  let d = startOfDay(Date.now());
  if (!days.has(d)) d = startOfDay(d - 43200000);
  let n = 0;
  while (days.has(d)) { n++; d = startOfDay(d - 43200000); }
  return n;
}

function seg(name, options, checked) {
  return `<div class="opts">${options.map(([value, label]) => `
    <input type="radio" name="${name}" id="${name}-${value || "all"}" value="${value}" ${String(value) === String(checked) ? "checked" : ""}>
    <label for="${name}-${value || "all"}">${esc(label)}</label>`).join("")}</div>`;
}

function roundsTable(rounds, hrefFor) {
  return `<div class="card flush"><div class="table-wrap"><table>
    <thead><tr><th scope="col">When</th><th scope="col">Round</th><th scope="col">Score</th><th scope="col"><span class="sr-only">Review</span></th></tr></thead>
    <tbody>${rounds.map((r) => `
      <tr class="clickable" data-href="${hrefFor(r)}">
        <td>${esc(fmtDateTime(r.completedAt))}</td>
        <td>${r.size} questions · ${esc(MODE_LABELS[r.mode]?.[0] ?? r.mode)}${r.pos ? ` · ${esc(POS_LABELS[r.pos])}` : ""}</td>
        <td class="num"><b>${pct(r.correct / r.size)}</b> <span class="muted">${r.correct}/${r.size}</span></td>
        <td style="text-align:right"><a href="${hrefFor(r)}">Review →</a></td>
      </tr>`).join("")}
    </tbody></table></div></div>`;
}
function bindRowLinks(root) {
  root.querySelectorAll("tr[data-href]").forEach((tr) =>
    tr.addEventListener("click", (e) => { if (!e.target.closest("a, button")) location.hash = tr.dataset.href; }));
}

// ---------- Heatmap (a student's own, one student for a teacher, or a class combination) ----------
function mountHeatmap(root, words, {
  readOnly = false, stateKey = "heatState", intro = "", tipFor = wordTip,
  onWord = (w) => openWordSheet(w, { readOnly }), strongLabel = "strong",
} = {}) {
  words.forEach((w, i) => (w.idx = i));
  const byId = new Map(words.map((w) => [w.id, w]));
  const state = { pos: "", q: "", view: "map", sort: "weakest", ...loadState(stateKey) };
  root.innerHTML = `
    ${intro}
    <div class="toolbar">
      <fieldset class="seg" aria-label="Word type">${seg(`${stateKey}-pos`, Object.entries(POS_LABELS), state.pos)}</fieldset>
      <div class="row" style="flex:1; justify-content:flex-end">
        <input class="search" type="search" placeholder="Search Greek or English" value="${esc(state.q)}" aria-label="Search words">
        <fieldset class="seg joined" aria-label="View">${seg(`${stateKey}-view`, [["map", "Map"], ["table", "Table"]], state.view)}</fieldset>
      </div>
    </div>
    <div class="card" data-overview></div>
    <div class="section" data-body></div>`;
  const query = () => state.q.trim();
  const matches = (w) => !query() || fold(w.greek).includes(fold(query())) || w.english.toLowerCase().includes(query().toLowerCase());
  const bindWord = (el, w, withTip) => {
    if (withTip) {
      el.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") showTip(el, tipFor(w)); });
      el.addEventListener("focus", () => showTip(el, tipFor(w)));
      el.addEventListener("pointerleave", hideTip);
      el.addEventListener("blur", hideTip);
    }
    el.addEventListener("click", () => { hideTip(); onWord(w); });
  };

  const drawMap = (body, shown) => {
    const byLetter = new Map();
    for (const w of shown.filter(matches)) {
      if (!byLetter.has(w.letter)) byLetter.set(w.letter, []);
      byLetter.get(w.letter).push(w);
    }
    const groups = [...byLetter].sort(([a], [b]) => a.localeCompare(b, "el"));
    body.innerHTML = `<div class="card"><div class="letters">${groups.map(([letter, ws]) => `
      <div class="letter-row">
        <div class="letter-label"><span class="g" lang="grc">${esc(letter.toUpperCase())}${esc(letter)}</span>
          <span class="c">${ws.filter((w) => w.strength >= STRONG_FROM).length}/${ws.length} strong</span></div>
        <div class="cells">${ws.map((w) => {
          const b = band(w.strength);
          const label = `${w.greek}: ${w.english}. ${w.attempts ? `${b.label}, ${w.correct} of ${w.attempts} correct` : "Not tried"}`;
          return `<button class="cell ${b.cls}" lang="grc" data-id="${w.id}" aria-label="${esc(label)}">${esc(w.headword)}</button>`;
        }).join("")}</div>
      </div>`).join("") || `<div class="empty">No words match “${esc(query())}”.</div>`}</div></div>`;
    body.querySelectorAll(".cell").forEach((cell) => bindWord(cell, byId.get(Number(cell.dataset.id)), true));
  };

  const SORTS = {
    weakest: (a, b) => (a.strength ?? 2) - (b.strength ?? 2) || b.attempts - a.attempts || a.idx - b.idx,
    strongest: (a, b) => (b.strength ?? -1) - (a.strength ?? -1) || b.attempts - a.attempts || a.idx - b.idx,
    alpha: (a, b) => a.idx - b.idx,
    practised: (a, b) => b.attempts - a.attempts || a.idx - b.idx,
  };
  const drawTable = (body, shown) => {
    const rows = shown.filter(matches).sort(SORTS[state.sort] ?? SORTS.weakest);
    const th = (keys, label) => {
      const active = keys.includes(state.sort);
      const nextKey = active && keys.length > 1 ? keys[(keys.indexOf(state.sort) + 1) % keys.length] : keys[0];
      const asc = state.sort === "weakest" || state.sort === "alpha";
      return `<th scope="col" aria-sort="${active ? (asc ? "ascending" : "descending") : "none"}">
        <button data-sort="${nextKey}">${label}${active ? (asc ? " ↑" : " ↓") : ""}</button></th>`;
    };
    body.innerHTML = `<div class="card flush"><div class="table-wrap"><table>
      <thead><tr>${th(["alpha"], "Greek")}<th scope="col">Meaning</th><th scope="col">Type</th>${th(["practised"], "Tried")}${th(["weakest", "strongest"], "Strength")}</tr></thead>
      <tbody>${rows.map((w) => {
        const b = band(w.strength);
        return `<tr class="clickable" data-id="${w.id}" tabindex="0">
          <td>${greek(w.greek)}</td><td>${esc(w.english)}</td><td class="muted">${esc(POS_SINGULAR[w.pos])}</td>
          <td class="num">${w.attempts ? `${w.correct}/${w.attempts}` : "–"}</td>
          <td><span class="pill ${w.attempts ? "" : "none"}">${swatch(b)}${esc(b.label)}${w.attempts ? ` <span class="muted">${pct(w.strength)}</span>` : ""}</span></td>
        </tr>`;
      }).join("") || `<tr><td colspan="5" class="empty">No words match.</td></tr>`}</tbody></table></div></div>`;
    body.querySelectorAll("tr[data-id]").forEach((tr) => {
      const w = byId.get(Number(tr.dataset.id));
      bindWord(tr, w, false);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") onWord(w); });
    });
    body.querySelectorAll("th button").forEach((b) => b.addEventListener("click", () => { state.sort = b.dataset.sort; saveState(stateKey, state); draw(); }));
  };

  const draw = () => {
    const shown = words.filter((w) => !state.pos || w.pos === state.pos);
    const strong = shown.filter((w) => w.strength >= STRONG_FROM).length;
    const tried = shown.filter((w) => w.attempts > 0).length;
    root.querySelector("[data-overview]").innerHTML = `
      <div class="overview-head">
        <div><span class="big">${strong}</span> <span class="muted">of ${shown.length} ${state.pos ? esc(POS_LABELS[state.pos].toLowerCase()) : "words"} ${esc(strongLabel)}</span></div>
        <span class="muted">${tried} tried · ${shown.length - tried} not yet</span>
      </div>
      ${distBar(bandCounts(shown))}`;
    const body = root.querySelector("[data-body]");
    if (state.view === "table") drawTable(body, shown);
    else drawMap(body, shown);
  };

  root.querySelector(".toolbar").addEventListener("change", (e) => {
    if (e.target.name === `${stateKey}-pos`) state.pos = e.target.value;
    if (e.target.name === `${stateKey}-view`) state.view = e.target.value;
    saveState(stateKey, state); draw();
  });
  root.querySelector(".search").addEventListener("input", (e) => { state.q = e.target.value; saveState(stateKey, state); draw(); });
  draw();
}

// ---------- Sign in, sign up, forgotten passwords ----------
const AUTH_ART = {
  login: "Practise the OCR GCSE Classical Greek Defined Vocabulary List and see exactly which words need work.",
  register: "Create classes, add your students, and see exactly which words each of them knows — ready for the OCR GCSE Classical Greek exam.",
  student: "Practise every word on your exam’s vocabulary list, weakest first, and watch your word map fill up. If your teacher uses GCSE Greek, you can join their class later.",
  forgot: "Forgotten your password? If your account has a confirmed email address, we’ll send you a link to choose a new one.",
  reset: "Choose a new password for your GCSE Greek account.",
};
const PRIVACY_LINK = `<a href="/privacy" target="_blank" rel="noopener">privacy notice</a>`;

/** Cloudflare Turnstile (the "not a robot" check on sign-up), loaded only when a sign-up form is shown. */
let turnstileScript = null;
function loadTurnstile() {
  turnstileScript ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve(window.turnstile);
    s.onerror = () => { turnstileScript = null; reject(new Error("The check that you’re not a robot couldn’t load — please refresh the page")); };
    document.head.append(s);
  });
  return turnstileScript;
}

// ---------- Other ways to sign in: Google, Apple, an emailed code ----------
const GOOGLE_G = `<svg class="pv-logo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;
const APPLE_LOGO = `<svg class="pv-logo" viewBox="0 0 384 512" aria-hidden="true"><path fill="currentColor" d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z"/></svg>`;
const MAIL_ICON = `<svg class="pv-logo" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm-1 1 9 7 9-7"/></svg>`;

const SIGNIN_ERRORS = {
  cancelled: "Sign-in was cancelled.",
  expired: "That sign-in took too long or was opened in another browser — please try again.",
  no_email: "We need an email address from that account. Please try another way to sign in.",
  failed: "Something went wrong signing you in — please try again.",
};

/** The Google / Apple / email buttons. `role` (teacher | student) is remembered for the sign-up page. */
function providerButtons(info, role = "") {
  const buttons = [
    info.google ? `<a class="btn provider google" href="/auth/start/google" data-role="${role}">${GOOGLE_G}<span>Continue with Google</span></a>` : "",
    info.apple ? `<a class="btn provider apple" href="/auth/start/apple" data-role="${role}">${APPLE_LOGO}<span>Continue with Apple</span></a>` : "",
    info.email ? `<a class="btn provider" href="#/email-signin" data-role="${role}">${MAIL_ICON}<span>Email me a sign-in code</span></a>` : "",
  ].filter(Boolean);
  return buttons.length ? `<div class="providers">${buttons.join("")}</div>` : "";
}
function bindProviderButtons(root) {
  root.querySelectorAll(".provider").forEach((a) => a.addEventListener("click", () => {
    try { if (a.dataset.role) sessionStorage.setItem("signupRole", a.dataset.role); else sessionStorage.removeItem("signupRole"); } catch {}
    track("Sign-in method", { method: a.classList.contains("google") ? "google" : a.classList.contains("apple") ? "apple" : "email" });
  }));
}

/** After proving an email: signed in, or on to finishing sign-up, or choosing which account. */
async function afterProof(result) {
  if (result.status === "signed_in") {
    ({ user } = await api("/me"));
    if (window.analytics) window.analytics.off = isAdmin();
    track("Login", { role: user.role, method: "passwordless" });
    location.hash = "#/";
  } else if (result.status === "needs_profile") location.hash = `#/complete-signup/${result.token}`;
  else location.hash = `#/choose-account/${result.token}`;
}

/** A simple card in the sign-in style. */
function authCard(title, sub, body, art = "Sign in once, practise anywhere.") {
  app.innerHTML = `
    <div class="card auth fade-in">
      <div class="auth-art">
        <div><div class="quote" lang="grc">γνῶθι σεαυτόν</div><div class="tr">“Know yourself” — and know your vocab.</div></div>
        <div class="meta">${esc(art)}</div>
      </div>
      <div class="auth-form stack"><div><h1>${esc(title)}</h1><p class="sub">${sub}</p></div>${body}</div>
    </div>`;
}

async function renderEmailSignin() {
  authCard("Sign in with your email", "We’ll email you a 6-digit code. New here? The same code starts your free account.", `
    <form class="stack" id="em-start" novalidate>
      <div><label class="field" for="em-addr">Email</label><input id="em-addr" type="email" autocomplete="email" autocapitalize="none" spellcheck="false"></div>
      <p class="error" id="em-err" role="alert"></p>
      <div class="row"><button class="btn lg" type="submit">Email me a code</button></div>
    </form>
    <form class="stack" id="em-code" novalidate hidden>
      <p class="sub" id="em-sent" role="status"></p>
      <div><label class="field" for="em-digits">Code</label><input id="em-digits" class="mono code-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123 456"></div>
      <p class="error" id="em-err2" role="alert"></p>
      <div class="row"><button class="btn lg" type="submit">Sign in</button><button class="btn ghost" type="button" id="em-again">Use a different email</button></div>
    </form>
    <p class="auth-foot"><a href="#/login">Other ways to sign in</a></p>`);
  const $ = (id) => document.getElementById(id);
  $("em-addr").focus();
  let email = "";
  $("em-start").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    $("em-err").textContent = "";
    btn.disabled = true;
    try {
      email = $("em-addr").value.trim();
      await api("/auth/email/start", { method: "POST", body: { email } });
      track("Sign-in code sent");
      $("em-start").hidden = true;
      $("em-code").hidden = false;
      $("em-sent").textContent = `We’ve sent a code to ${email}. It works for 15 minutes — check your spam folder if it isn’t there. You can also use the button in the email.`;
      $("em-digits").focus();
    } catch (x) { $("em-err").textContent = x.message; }
    btn.disabled = false;
  });
  $("em-again").addEventListener("click", () => { $("em-code").hidden = true; $("em-start").hidden = false; $("em-addr").focus(); });
  $("em-code").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button[type=submit]");
    $("em-err2").textContent = "";
    btn.disabled = true;
    try { await afterProof(await api("/auth/email/verify", { method: "POST", body: { email, code: $("em-digits").value } })); }
    catch (x) { $("em-err2").textContent = x.message; btn.disabled = false; }
  });
}

/** The button in the sign-in email. A click (not just opening the page) uses the link, so mail scanners can't. */
async function renderEmailLink(token) {
  // Say which address this signs in as, so nobody is signed in to someone else's account by a forwarded link.
  const { email } = await api("/auth/email/link-info", { method: "POST", body: { token } }).catch(() => ({ email: null }));
  authCard("Sign in to GCSE Greek", email ? `You’re signing in as <b>${esc(email)}</b>. If that isn’t your email, don’t continue.`
    : "This sign-in link has expired or was already used.", `
    <p class="error" id="el-err" role="alert"></p>
    <div class="row"><button class="btn lg" id="el-go">Continue</button></div>
    <p class="auth-foot"><a href="#/email-signin">Get a new code</a> · <a href="#/login">Other ways to sign in</a></p>`);
  document.getElementById("el-go").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { await afterProof(await api("/auth/email/verify", { method: "POST", body: { token } })); }
    catch (x) { document.getElementById("el-err").textContent = x.message; }
  });
}

/** A new person after Google, Apple or an emailed code: teacher or student, and their name. */
async function renderCompleteSignup(token) {
  let h;
  try { h = await api("/auth/handoff", { method: "POST", body: { token } }); }
  catch (x) { return authCard("Let’s start again", esc(x.message), `<a class="btn lg" href="#/login">Back to sign in</a>`); }
  let role = "";
  try { role = sessionStorage.getItem("signupRole") || ""; } catch {}
  const via = h.provider ? ` with ${({ google: "Google", apple: "Apple" })[h.provider]}` : "";
  authCard("Create your account", `You’re signing in${via} as <b>${esc(h.email)}</b>. A few details and you’re in.`, `
    <form class="stack" id="cs" novalidate>
      <fieldset class="roles"><legend class="field">I’m…</legend>
        <label class="confirm"><input type="radio" name="role" value="student" ${role === "student" ? "checked" : ""}> a student (13 or over)</label>
        <label class="confirm"><input type="radio" name="role" value="teacher" ${role === "teacher" ? "checked" : ""}> a teacher</label>
      </fieldset>
      <p class="hint" data-under13>Under 13? Ask your teacher to add you to their class instead.</p>
      <div><label class="field" for="cs-name" data-name-label>Your name</label><input id="cs-name" type="text" autocomplete="given-name" maxlength="60" value="${esc(h.suggestedName ?? "")}"></div>
      <div data-student-only><label class="field" for="cs-list">Which summer do you sit your GCSE?</label><select id="cs-list">${h.lists.map((l) => `<option value="${l.id}">${esc(l.name.replace(/^OCR GCSE — /, "").replace(/^./, (c) => c.toUpperCase()))}</option>`).join("")}</select>
        <p class="hint">This picks your word list. You can change it later.</p></div>
      ${h.codeRequired ? `<div data-teacher-only><label class="field" for="cs-code">Teacher code</label><input id="cs-code" type="text" autocomplete="off" spellcheck="false"></div>` : ""}
      <label class="confirm" data-student-only><input type="checkbox" id="cs-13"> I’m 13 or over, and I’ve read the ${PRIVACY_LINK}</label>
      <p class="hint" data-teacher-only>Your classes and students are private to you. See our ${PRIVACY_LINK}.</p>
      <p class="error" id="cs-err" role="alert"></p>
      <div class="row"><button class="btn lg" type="submit">Create account</button></div>
    </form>`);
  const form = document.getElementById("cs");
  const sync = () => {
    const r = form.querySelector("input[name=role]:checked")?.value ?? "";
    form.querySelectorAll("[data-student-only]").forEach((el) => (el.hidden = r !== "student"));
    form.querySelectorAll("[data-teacher-only]").forEach((el) => (el.hidden = r !== "teacher"));
    form.querySelector("[data-under13]").hidden = r === "teacher";
    form.querySelector("[data-name-label]").textContent = r === "student" ? "Your first name" : "Your name";
  };
  form.querySelectorAll("input[name=role]").forEach((el) => el.addEventListener("change", sync));
  sync();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = document.getElementById("cs-err");
    err.textContent = "";
    const r = form.querySelector("input[name=role]:checked")?.value;
    if (!r) { err.textContent = "Choose whether you’re a student or a teacher"; return; }
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      await api("/auth/complete-signup", { method: "POST", body: {
        token, role: r, displayName: document.getElementById("cs-name").value, listId: Number(document.getElementById("cs-list")?.value),
        over13: document.getElementById("cs-13").checked, code: document.getElementById("cs-code")?.value ?? "" } });
      try { sessionStorage.removeItem("signupRole"); } catch {}
      ({ user } = await api("/me"));
      track(r === "teacher" ? "Signup" : "Student signup", { method: h.provider ?? "email" });
      location.hash = "#/";
    } catch (x) { err.textContent = x.message; btn.disabled = false; }
  });
}

/** An email on several accounts (e.g. a parent's, for two children): which one? */
async function renderChooseAccount(token) {
  let h;
  try { h = await api("/auth/handoff", { method: "POST", body: { token } }); }
  catch (x) { return authCard("Let’s start again", esc(x.message), `<a class="btn lg" href="#/login">Back to sign in</a>`); }
  const one = h.accounts.length === 1;
  const whose = (a) => a.teacherName ? `<br><span class="muted">${a.className ? `${esc(a.className)}, ` : ""}${esc(a.teacherName)}’s class</span>` : "";
  authCard(one ? "Is this your account?" : "Which account?", one
    ? `Your teacher added <b>${esc(h.email)}</b> to this account. If it’s yours, choose it to sign in.`
    : `<b>${esc(h.email)}</b> is used by more than one account. Choose the one to sign in to.`, `
    <div class="stack choose">${h.accounts.map((a) => `<button class="btn secondary lg" data-id="${a.id}">${esc(a.displayName)} <span class="muted mono">${esc(a.username)}</span>${whose(a)}</button>`).join("")}</div>
    <p class="auth-foot">${one ? "Not you?" : "None of these?"} <button class="link-btn" type="button" data-new>Make a new account instead</button></p>
    <p class="error" id="ch-err" role="alert"></p>`);
  const fail = (x, b) => { document.getElementById("ch-err").textContent = x.message; if (b) b.disabled = false; };
  app.querySelectorAll("[data-id]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await afterProof(await api("/auth/choose", { method: "POST", body: { token, userId: Number(b.dataset.id) } })); }
    catch (x) { fail(x, b); }
  }));
  app.querySelector("[data-new]").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { await afterProof(await api("/auth/choose-new", { method: "POST", body: { token } })); }
    catch (x) { fail(x, e.target); }
  });
}

/** mode: login | register (teacher) | student (student sign-up) | forgot | reset (token from the email link) */
async function renderLogin(mode = "login", token = "", error = "") {
  const info = mode === "login" || mode === "register" || mode === "student"
    ? await api("/signup").catch(() => ({ codeRequired: false, email: false, lists: [] })) : {};
  const head = {
    login: ["Welcome back", "Sign in to practise, or to see your classes."],
    register: ["Create a teacher account", "Free for teachers. Your classes and students are private to you."],
    student: ["Create your student account", "Free. Learning with a teacher who uses GCSE Greek? Ask them to add you instead — or join their class later with a code."],
    forgot: ["Forgotten your password?", "Enter your username or email. If your account has a confirmed email address, we’ll email you a link."],
    reset: ["Choose a new password", "At least 6 characters."],
  }[mode];
  const methods = { login: providerButtons(info), register: providerButtons(info, "teacher"), student: providerButtons(info, "student") }[mode] ?? "";
  const field = (id, label, attrs = "", hint = "") => `<div><label class="field" for="${id}">${label}</label><input id="${id}" ${attrs}>${hint ? `<p class="hint">${hint}</p>` : ""}</div>`;
  const fields = {
    login: field("username", "Username or email", `type="text" autocomplete="username" autocapitalize="none" spellcheck="false"`)
      + field("password", "Password", `type="password" autocomplete="current-password"`),
    register: field("displayName", "Your name", `type="text" autocomplete="name" placeholder="e.g. Eleni Papadopoulou"`)
      + (info.email
        ? field("email", "Your email", `type="email" autocomplete="email" autocapitalize="none" spellcheck="false"`, "You’ll sign in with this. We’ll send a link to confirm it.")
        : field("username", "Choose a username", `type="text" autocomplete="username" autocapitalize="none" spellcheck="false"`, "Your email address works well."))
      + field("password", "Password", `type="password" autocomplete="new-password"`, "At least 6 characters.")
      + (info.codeRequired ? field("code", "Teacher code", `type="text" autocomplete="off" spellcheck="false"`, "Ask the colleague who shared this site with you.") : ""),
    student: field("displayName", "Your first name", `type="text" autocomplete="given-name" maxlength="40"`)
      + field("username", "Choose a username", `type="text" autocomplete="username" autocapitalize="none" spellcheck="false"`, "Letters and numbers. Don’t use your full name.")
      + field("password", "Password", `type="password" autocomplete="new-password"`, "At least 6 characters.")
      + `<div><label class="field" for="list">Which summer do you sit your GCSE?</label><select id="list">${(info.lists ?? []).map((l) => `<option value="${l.id}">${esc(l.name.replace(/^OCR GCSE — /, "").replace(/^./, (c) => c.toUpperCase()))}</option>`).join("")}</select>
          <p class="hint">This picks your word list. You can change it later.</p></div>`
      + (info.email ? field("email", "Email (optional)", `type="email" autocomplete="email"`, "Only used if you forget your password. A parent’s email is fine.") : "")
      + `<label class="confirm"><input type="checkbox" id="over13"> I’m 13 or over, and I’ve read the ${PRIVACY_LINK}</label>`,
    forgot: field("username", "Username or email", `type="text" autocomplete="username" autocapitalize="none" spellcheck="false"`),
    reset: field("password", "New password", `type="password" autocomplete="new-password"`) + field("password2", "New password again", `type="password" autocomplete="new-password"`),
  }[mode];
  const submit = { login: "Sign in", register: "Create account", student: "Create account", forgot: "Email me a link", reset: "Save new password" }[mode];
  const below = {
    login: `<p class="auth-foot">${info.email ? `<a href="#/forgot">Forgotten your password?</a><br>` : ""}
      Learning on your own? <a href="#/student-signup">Create a free student account</a><br>
      Are you a teacher? <a href="#/register">Create a teacher account</a></p>`,
    register: `<p class="auth-foot"><a href="#/login">I already have an account</a> · <a href="/privacy" target="_blank" rel="noopener">Privacy</a> · <a href="/security" target="_blank" rel="noopener">Security for schools</a></p>`,
    student: `<p class="auth-foot"><a href="#/login">I already have an account</a></p>`,
    forgot: `<p class="auth-foot"><a href="#/login">Back to sign in</a><br>No email on your account? Ask your teacher to set a new password.</p>`,
    reset: `<p class="auth-foot"><a href="#/login">Back to sign in</a></p>`,
  }[mode];
  app.innerHTML = `
    <div class="card auth fade-in">
      <div class="auth-art">
        <div><div class="quote" lang="grc">γνῶθι σεαυτόν</div><div class="tr">“Know yourself” — and know your vocab.</div></div>
        <div class="meta">${AUTH_ART[mode]}</div>
      </div>
      <form class="auth-form stack" id="auth" novalidate>
        <div><h1>${head[0]}</h1><p class="sub">${head[1]}</p></div>
        ${error ? `<p class="check err">${esc(SIGNIN_ERRORS[error] ?? SIGNIN_ERRORS.failed)}</p>` : ""}
        ${methods ? `${methods}<p class="or"><span>${mode === "login" ? "or use your username and password" : "or sign up with a password"}</span></p>` : ""}
        ${fields}
        ${mode === "register" || mode === "student" ? `<div class="trap" aria-hidden="true"><label for="website">Website</label><input id="website" type="text" tabindex="-1" autocomplete="off"></div>` : ""}
        ${(mode === "register" || mode === "student") && info.turnstile ? `<div id="turnstile"></div>` : ""}
        <p class="error" id="err" role="alert"></p>
        <p class="ok-msg" id="okmsg" role="status" hidden></p>
        <div class="row"><button class="btn lg" type="submit">${submit}</button></div>
        ${below}
      </form>
    </div>`;
  if (!methods) app.querySelector("#auth input")?.focus();
  bindProviderButtons(app);
  // Sign-up forms: the Turnstile widget's token goes with the form (each token works once).
  let turnstileToken = "";
  let turnstileWidget = null;
  const turnstileBox = document.getElementById("turnstile");
  if (turnstileBox) {
    loadTurnstile()
      .then((ts) => {
        turnstileWidget = ts.render(turnstileBox, {
          sitekey: info.turnstile,
          action: "turnstile-spin-v1",
          callback: (t) => { turnstileToken = t; },
          "expired-callback": () => { turnstileToken = ""; },
          "error-callback": () => { turnstileToken = ""; },
        });
      })
      .catch((ex) => { document.getElementById("err").textContent = ex.message; });
  }
  document.getElementById("auth").addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = (id) => document.getElementById(id)?.value ?? "";
    const btn = e.target.querySelector("button[type=submit]");
    const err = document.getElementById("err");
    err.textContent = "";
    btn.disabled = true;
    try {
      if (mode === "forgot") {
        await api("/password/forgot", { method: "POST", body: { username: val("username") } });
        track("Password reset requested");
        const ok = document.getElementById("okmsg");
        ok.hidden = false;
        ok.textContent = "If that account has a confirmed email address, a link is on its way. It works for one hour — check the spam folder too.";
        return;
      }
      if (mode === "reset") {
        if (val("password") !== val("password2")) throw new Error("The two passwords don’t match");
        await api("/password/reset", { method: "POST", body: { token, password: val("password") } });
        app.querySelector(".auth-form").innerHTML = `<div><h1>Password changed</h1><p class="sub">You can sign in with your new password now.</p></div>
          <a class="btn lg" href="#/login">Sign in</a>`;
        return;
      }
      const body = { username: val("username"), password: val("password") };
      if (turnstileBox) {
        if (!turnstileToken) throw new Error("Please complete the check that you’re not a robot");
        body.turnstile = turnstileToken;
      }
      if (mode === "register") Object.assign(body, { displayName: val("displayName"), code: val("code"), website: val("website"),
        ...(document.getElementById("email") ? { email: val("email"), username: val("email") } : {}) });
      if (mode === "student") Object.assign(body, { displayName: val("displayName"), listId: Number(val("list")), email: val("email"),
        over13: document.getElementById("over13").checked, website: val("website") });
      ({ user } = await api({ login: "/login", register: "/register", student: "/register/student" }[mode], { method: "POST", body }));
      if (window.analytics) window.analytics.off = isAdmin();
      track({ login: "Login", register: "Signup", student: "Student signup" }[mode], mode === "login" ? { role: user.role } : undefined);
      location.hash = "#/";
    } catch (ex) {
      err.textContent = ex.message;
      // A token is used up once the server has checked it, so get a fresh one for the next try.
      if (turnstileWidget !== null && turnstileToken && ex instanceof ApiError) { turnstileToken = ""; window.turnstile?.reset(turnstileWidget); }
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------- Dashboard ----------
async function renderHome() {
  const [{ words, summary }, { rounds }] = await Promise.all([api("/stats"), api("/rounds")]);
  const tried = words.filter((w) => w.attempts > 0);
  const strong = tried.filter((w) => w.strength >= STRONG_FROM).length;
  const weakest = tried.filter((w) => w.strength < 0.65).sort((a, b) => a.strength - b.strength).slice(0, 6);
  const prefs = loadPrefs();
  const streak = streakDays(rounds);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  app.innerHTML = `
    <div class="fade-in">
    <div class="page-head">
      <div>
        <p class="eyebrow">${esc(greeting)}</p>
        <h1><span lang="grc" class="greek">Χαῖρε</span>, ${esc(user.displayName)}</h1>
        <p class="sub">${tried.length === 0 ? "Play your first round to start building your word map." : `${plural(words.length - strong, "word")} still to master.`}</p>
      </div>
      <button class="btn lg" id="quick">Start ${prefs.size}-question round →</button>
    </div>
    ${user.role === "student" && user.ownAccount && !user.inClass ? `<div class="card note-card"><span>Practising on your own. Got a class code from your teacher?</span> <a href="#/account">Join their class →</a></div>` : ""}
    ${isTeacher() ? `<div class="card note-card"><span>This is what your students see — try a round yourself. Your own answers never count towards a class.</span> <a href="#/">← My classes</a></div>` : ""}

    <div class="card hero">
      <div>
        <p class="eyebrow">Mastery</p>
        <div class="hero-num">${strong}<small>/ ${words.length} strong</small></div>
      </div>
      <div>${distBar(bandCounts(words))}</div>
    </div>

    <div class="tiles">
      <div class="tile"><div class="v">${summary.rounds}</div><div class="l">Rounds played</div></div>
      <div class="tile"><div class="v">${summary.questions ? pct(summary.correct / summary.questions) : "–"}</div><div class="l">Answers correct</div></div>
      <div class="tile"><div class="v">${plural(streak, "day")}</div><div class="l">Practice streak</div></div>
      <div class="tile"><div class="v">${tried.length}</div><div class="l">Words tried</div></div>
    </div>

    <div class="grid-2 section">
      <form class="card stack" id="start">
        <div><h2>New round</h2><p class="hint" style="margin-top:4px">Words you know well are asked as typed answers; newer ones are multiple choice.</p></div>
        <fieldset class="seg joined"><legend>Questions</legend>${seg("size", [[5, "5"], [10, "10"], [15, "15"], [20, "20"]], prefs.size)}</fieldset>
        <fieldset class="seg"><legend>Which words</legend>${seg("mode", Object.entries(MODE_LABELS).map(([k, [l]]) => [k, l]), prefs.mode)}
          <p class="hint" id="mode-hint">${esc(MODE_LABELS[prefs.mode]?.[1] ?? "")}</p></fieldset>
        <fieldset class="seg"><legend>Word type</legend>${seg("pos", Object.entries(POS_LABELS), prefs.pos)}</fieldset>
        <p class="error" id="err" role="alert"></p>
        <button class="btn lg" type="submit" style="width:100%">Start round</button>
      </form>
      <div class="card">
        <div class="section-head"><h2>Words to focus on</h2><a href="#/heatmap">Heatmap →</a></div>
        ${weakest.length ? `
          <ul class="focus-list">${weakest.map((w) => `
            <li><span class="dot ${band(w.strength).cls}" aria-label="${esc(band(w.strength).label)}"></span>
              <span>${greek(w.headword)}<div class="en">${esc(w.english)}</div></span>
              <span class="muted" style="font-size:.85rem">${w.correct}/${w.attempts}</span></li>`).join("")}
          </ul>
          <button class="btn secondary" id="focus" style="width:100%">Practise these ${weakest.length}</button>`
        : `<div class="empty">${tried.length ? "No weak words right now — nice work." : "Your weakest words will show here after your first round."}</div>`}
      </div>
    </div>

    ${rounds.length ? `
      <div class="section">
        <div class="section-head"><h2>Recent scores</h2><a href="#/history">All rounds →</a></div>
        <div class="card"><div class="chart" id="chart"></div></div>
      </div>` : ""}
    </div>`;

  const form = document.getElementById("start");
  form.addEventListener("change", () => {
    document.getElementById("mode-hint").textContent = MODE_LABELS[form.mode.value][1];
  });
  const go = async (body, btn) => {
    btn.disabled = true;
    try { await startRound(body); }
    catch (err) { document.getElementById("err").textContent = err.message; btn.disabled = false; }
  };
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const p = { size: Number(form.size.value), mode: form.mode.value, pos: form.pos.value };
    savePrefs(p);
    go({ ...p, pos: p.pos || null }, form.querySelector("button[type=submit]"));
  });
  document.getElementById("quick").addEventListener("click", (e) => go({ ...prefs, pos: prefs.pos || null }, e.currentTarget));
  document.getElementById("focus")?.addEventListener("click", (e) =>
    go({ size: 10, mode: "weakest", include: weakest.map((w) => w.id) }, e.currentTarget));
  if (rounds.length) scoreChart(document.getElementById("chart"), rounds.slice(0, 20).reverse(), (r) => `#/round/${r.id}`);
}

// ---------- Quiz ----------
function renderQuiz() {
  if (!quiz) { location.hash = practiseHref(); return; }
  const q = quiz.questions[quiz.index];
  const total = quiz.questions.length;
  const typed = q.kind === "typed";
  const keys = ["A", "B", "C", "D"];
  app.innerHTML = `
    <div class="quiz">
      <div class="quiz-top">
        <button class="btn ghost" id="quit">✕ Quit</button>
        <div class="meter" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${quiz.results.length}">
          <span style="width:${(quiz.results.length / total) * 100}%"></span></div>
        <div class="quiz-count">${quiz.index + 1} / ${total}<span class="ok" aria-label="correct so far">✓ ${quiz.results.filter(Boolean).length}</span></div>
      </div>
      <div class="card prompt-card fade-in">
        <span class="badge">${esc(POS_SINGULAR[q.pos] || "Word")}</span>${typed ? ` <span class="badge type-badge">⌨ Type it</span>` : ""}
        <p class="prompt-q">${typed ? "Type the English meaning" : "What does this mean?"}</p>
        ${greek(q.greek, "prompt-greek", "p")}
      </div>
      ${typed ? `
        <form class="typed fade-in" id="typed" autocomplete="off">
          <label class="sr-only" for="answer">English meaning</label>
          <input id="answer" class="answer-input" type="text" placeholder="Type the English meaning…" autocomplete="off"
            autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done" maxlength="200">
          <button class="btn lg" type="submit" id="check">Check</button>
        </form>
        <div class="feedback placeholder" id="feedback">You know this one — type it. Any one of its meanings is enough.</div>`
      : `
        <div class="options" role="group" aria-label="Choose the English meaning">
          ${q.options.map((o, i) => `
            <button class="option fade-in" style="animation-delay:${40 * i}ms" data-id="${o.id}">
              <span class="key">${keys[i]}</span><span>${esc(o.english)}</span><span class="icon" aria-hidden="true"></span>
            </button>`).join("")}
        </div>
        <div class="feedback placeholder" id="feedback">Tap an answer, or press <span class="kbd">A</span>–<span class="kbd">D</span></div>`}
    </div>`;

  document.getElementById("quit").addEventListener("click", () => { quiz = null; location.hash = practiseHref(); });
  const fb = document.getElementById("feedback");
  const buttons = [...app.querySelectorAll(".option")];
  const input = document.getElementById("answer");
  let answered = false;
  let next = null;
  const last = quiz.index === total - 1;

  const refreshScore = () => {
    app.querySelector(".meter span").style.width = `${(quiz.results.length / total) * 100}%`;
    app.querySelector(".meter").setAttribute("aria-valuenow", quiz.results.length);
    app.querySelector(".quiz-count .ok").textContent = `✓ ${quiz.results.filter(Boolean).length}`;
  };
  const continueButton = `<button class="btn" id="next">${last ? "See results" : "Continue"} <span class="kbd">Enter</span></button>`;
  const bindNext = () => {
    next = () => {
      if (last) {
        const n = quiz.results.filter(Boolean).length / total;
        track("Round finished", { size: String(total), mode: quiz.mode, score: n >= 0.9 ? "90–100%" : n >= 0.7 ? "70–89%" : n >= 0.5 ? "50–69%" : "under 50%", role: user.role });
        const id = quiz.roundId; quiz = null; location.hash = `#/round/${id}`;
      }
      else { quiz.index++; renderQuiz(); }
    };
    document.getElementById("next").addEventListener("click", next);
    document.getElementById("next").focus({ preventScroll: true });
  };
  const praise = () => (quiz.streak >= 3 ? `Correct — ${quiz.streak} in a row!` : "Correct!");

  const submit = async (body, onResult) => {
    if (answered) return;
    answered = true;
    buttons.forEach((b) => (b.disabled = true));
    if (input) { input.disabled = true; document.getElementById("check").hidden = true; }
    try {
      const res = await api(`/rounds/${quiz.roundId}/answer`, { method: "POST", body: { position: q.position, ...body } });
      quiz.results[quiz.index] = res.correct;
      quiz.streak = res.correct ? quiz.streak + 1 : 0;
      onResult(res);
      refreshScore();
      bindNext();
    } catch (err) {
      fb.className = "feedback no";
      fb.innerHTML = `<div class="title">${esc(err.message)}</div><span class="detail-line">Please try again.</span>`;
      answered = false;
      buttons.forEach((b) => (b.disabled = false));
      if (input) { input.disabled = false; document.getElementById("check").hidden = false; input.focus(); }
    }
  };

  if (!typed) {
    const choose = (btn) => submit({ choice: Number(btn.dataset.id) }, (res) => {
      for (const b of buttons) {
        if (Number(b.dataset.id) === res.answerId) { b.classList.add("correct", "pop"); b.querySelector(".icon").textContent = "✓"; }
        else if (b === btn) { b.classList.add("wrong", "shake"); b.querySelector(".icon").textContent = "✗"; }
        else b.classList.add("dim");
      }
      fb.className = `feedback fade-in ${res.correct ? "ok" : "no"}`;
      fb.innerHTML = `
        <div>
          <div class="title">${res.correct ? praise() : "Not quite"}</div>
          ${res.correct ? "" : `<div class="detail-line">It means <b>${esc(res.answer)}</b></div>`}
        </div>${continueButton}`;
    });
    buttons.forEach((b) => b.addEventListener("click", () => choose(b)));
    onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (answered) {
        if (next && (e.key === "Enter" || e.key === " ") && document.activeElement?.id !== "next") { e.preventDefault(); next(); }
        return;
      }
      const k = e.key.toUpperCase();
      const i = ["1", "2", "3", "4"].includes(k) ? Number(k) - 1 : keys.indexOf(k);
      if (i >= 0 && i < buttons.length) choose(buttons[i]);
    };
    return;
  }

  // Typed answer
  input.focus({ preventScroll: true });
  document.getElementById("typed").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    submit({ text }, (res) => {
      input.classList.add(res.correct ? "correct" : "wrong", res.correct ? "pop" : "shake");
      fb.className = `feedback fade-in ${res.correct ? "ok" : "no"}`;
      fb.innerHTML = res.correct
        ? `<div>
             <div class="title">${res.close ? "Correct — check the spelling" : praise()}</div>
             <div class="detail-line">${[
               res.close ? `Accepted as <b>${esc(res.matched)}</b>.` : "",
               res.answer.toLowerCase() !== String(res.matched) ? `Full meaning: ${esc(res.answer)}` : "",
             ].filter(Boolean).join(" ")}</div>
           </div>${continueButton}`
        : `<div>
             <div class="title">Not quite</div>
             <div class="detail-line">It means <b>${esc(res.answer)}</b></div>
           </div>
           <div class="row"><button class="btn secondary" id="override" title="Use this if your answer means the same thing">I was right</button>${continueButton}</div>`;
      document.getElementById("override")?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          await api(`/rounds/${quiz.roundId}/override`, { method: "POST", body: { position: q.position } });
          quiz.results[quiz.index] = true;
          refreshScore();
          input.classList.remove("wrong");
          input.classList.add("correct");
          fb.className = "feedback ok";
          fb.innerHTML = `<div><div class="title">Marked as right</div>
            <div class="detail-line">Counted as correct and shown to your teacher as self-marked.</div></div>${continueButton}`;
          bindNext();
        } catch (err) { btn.disabled = false; btn.textContent = err.message; }
      });
    });
  });
  onKey = (e) => {
    if (!answered || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const focusedButton = ["next", "override"].includes(document.activeElement?.id);
    if (next && e.key === "Enter" && !focusedButton) { e.preventDefault(); next(); }
  };
}

// ---------- Round review (own round, or a student's round for a teacher) ----------
function answerNote(q, teacher) {
  const who = teacher ? "" : "You ";
  if (q.kind === "typed") {
    if (q.typed === null) return `<div class="mine">Not answered</div>`;
    const tag = `<span class="tag-typed">typed</span>`;
    if (q.overridden) return `<div class="mine neutral">${tag} “${esc(q.typed)}” <span class="tag-self">self-marked</span></div>`;
    return `<div class="mine ${q.correct ? "neutral" : ""}">${tag} “${esc(q.typed)}”</div>`;
  }
  if (q.correct === 0) return `<div class="mine">${who ? "You chose" : "Chose"}: ${esc(q.chosen)}</div>`;
  if (q.chosen === null) return `<div class="mine">Not answered</div>`;
  return "";
}

async function renderRound(id, { teacher = false } = {}) {
  const { round, questions } = await api(teacher ? `/teacher/rounds/${id}` : `/rounds/${id}`);
  const ratio = round.size ? round.correct / round.size : 0;
  const mistakes = questions.filter((q) => q.correct === 0);
  const title = teacher ? `${round.studentName}’s round`
    : !round.completedAt ? "Unfinished round"
    : ratio >= 0.9 ? "Excellent work" : ratio >= 0.7 ? "Great job" : ratio >= 0.5 ? "Good effort" : "Keep practising";
  const C = 2 * Math.PI * 56;
  app.innerHTML = `
    <div class="fade-in">
    ${teacher ? `<a class="back" href="#/student/${round.userId}">← ${esc(round.studentName)}</a>` : ""}
    <div class="page-head">
      <div>
        <p class="eyebrow">${round.completedAt ? "Round complete" : "Round"}</p>
        <h1>${esc(title)}</h1>
        <p class="sub">${esc(fmtDateTime(round.startedAt))} · ${esc(MODE_LABELS[round.mode]?.[0] ?? round.mode)}${round.pos ? ` · ${esc(POS_LABELS[round.pos])}` : ""}${round.completedAt ? ` · took ${duration(round.startedAt, round.completedAt)}` : ""}</p>
      </div>
    </div>
    <div class="card result-hero">
      <div class="ring" role="img" aria-label="${pct(ratio)} correct">
        <svg width="132" height="132" viewBox="0 0 132 132" aria-hidden="true">
          <circle class="track" cx="66" cy="66" r="56" fill="none" stroke-width="12"/>
          <circle class="val" cx="66" cy="66" r="56" fill="none" stroke-width="12" stroke-dasharray="${C}" stroke-dashoffset="${C}"/>
        </svg>
        <div class="pct">${pct(ratio)}</div>
      </div>
      <div>
        <div class="hero-num" style="font-size:2.2rem">${round.correct}<small>of ${round.size} correct</small></div>
        ${teacher ? "" : `
          <p class="sub">${mistakes.length ? `${plural(mistakes.length, "word")} to go over — practising them straight away is the quickest way to fix them.` : "Every answer right."}</p>
          <p class="error" id="err" role="alert"></p>
          <div class="row">
            ${mistakes.length ? `<button class="btn" id="mistakes">Practise my mistakes</button>` : ""}
            <button class="btn ${mistakes.length ? "secondary" : ""}" id="again">New round</button>
            <a class="btn ghost" href="#/heatmap">View heatmap</a>
          </div>`}
      </div>
    </div>
    <div class="section">
      <div class="section-head"><h2>Answers</h2><span class="muted">${round.correct} right · ${round.size - round.correct} wrong</span></div>
      <div class="card flush"><ul class="review">
        ${questions.map((q) => `
          <li>
            <span class="${q.correct ? "mark-ok" : "mark-no"}" aria-label="${q.correct ? "right" : "wrong"}">${q.correct ? "✓" : "✗"}</span>
            ${greek(q.greek)}
            <div><div>${esc(q.english)}</div>${answerNote(q, teacher)}</div>
          </li>`).join("")}
      </ul></div>
    </div>
    </div>`;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const ring = app.querySelector(".ring .val");
    if (ring) ring.style.strokeDashoffset = String(C * (1 - ratio));
  }));
  if (teacher) return;
  const go = async (body, btn) => {
    btn.disabled = true;
    try { await startRound(body); }
    catch (err) { document.getElementById("err").textContent = err.message; btn.disabled = false; }
  };
  const prefs = loadPrefs();
  document.getElementById("again").addEventListener("click", (e) => go({ ...prefs, pos: prefs.pos || null }, e.currentTarget));
  document.getElementById("mistakes")?.addEventListener("click", (e) => {
    track("Practise mistakes");
    const size = [5, 10, 15, 20].find((n) => n >= mistakes.length) ?? 20;
    go({ size, mode: "weakest", include: mistakes.map((q) => q.wordId).slice(0, 20) }, e.currentTarget);
  });
}

// ---------- Student heatmap & history ----------
async function renderHeatmap() {
  const { words } = await api("/stats");
  app.innerHTML = `<div class="fade-in" id="hm"></div>`;
  mountHeatmap(document.getElementById("hm"), words, {
    intro: `<div class="page-head"><div><h1>Word strength</h1><p class="sub">All ${words.length} words on the list, coloured by how well you know them. Select a word for details.</p></div></div>`,
  });
}

// ---------- Teacher: class heatmap ----------
async function renderClassHeatmap(classId) {
  const { class: cls, students, words, stats } = await api(`/teacher/classes/${classId}/heatmap`);
  const selKey = `classHeatSel:${classId}`;
  const byStudent = new Map(students.map((s) => [s.id, s]));
  const triedCount = new Map();
  for (const [uid] of stats) triedCount.set(uid, (triedCount.get(uid) ?? 0) + 1);
  const saved = loadState(selKey).ids;
  let selected = new Set((Array.isArray(saved) ? saved : students.map((s) => s.id)).filter((id) => byStudent.has(id)));
  if (!Array.isArray(saved)) selected = new Set(students.map((s) => s.id));

  app.innerHTML = `
    <div class="fade-in">
    <a class="back" href="#/class/${cls.id}">← ${esc(cls.name)}</a>
    <div class="page-head">
      <div><p class="eyebrow">${esc(cls.name)}</p><h1>Word map</h1>
        <p class="sub">Every word on the list, coloured by how well these students know it. Choose who to include; select a word to see each student’s result.</p></div>
    </div>
    ${students.length ? `
      <div class="card pills-card">
        <div class="pills-head"><h2>Students</h2>
          <div class="row"><button class="btn ghost sm" data-all>Select all</button><button class="btn ghost sm" data-none>Clear</button></div></div>
        <div class="pills" role="group" aria-label="Students to include">${students.map((s) => `
          <button class="pill-toggle" data-id="${s.id}" aria-pressed="false">
            <span class="avatar">${esc(s.displayName.slice(0, 1).toUpperCase())}</span>
            <span>${esc(s.displayName)}</span><span class="n">${triedCount.get(s.id) ?? 0}</span>
          </button>`).join("")}</div>
        <p class="hint">The number is how many words each student has tried. Double-click a student to show only them.</p>
      </div>
      <div class="section" id="hm"></div>`
    : `<div class="card empty">No students in this class yet. <a href="#/class/${cls.id}">Add students</a></div>`}
    </div>`;
  if (!students.length) return;

  const hm = document.getElementById("hm");
  const pills = [...app.querySelectorAll(".pill-toggle")];
  const draw = () => {
    saveState(selKey, { ids: [...selected] });
    for (const p of pills) p.setAttribute("aria-pressed", String(selected.has(Number(p.dataset.id))));
    if (!selected.size) {
      hm.innerHTML = `<div class="card empty">Select at least one student to see their heatmap.</div>`;
      return;
    }
    const rows = new Map();
    for (const [uid, wid, attempts, correct, recent, lastSeen, strength] of stats) {
      if (!selected.has(uid)) continue;
      if (!rows.has(wid)) rows.set(wid, []);
      rows.get(wid).push({ student: byStudent.get(uid), attempts, correct, recent, lastSeen, strength });
    }
    const single = selected.size === 1;
    const combined = words.map((w) => {
      const per = rows.get(w.id) ?? [];
      return {
        ...w,
        per,
        attempts: per.reduce((n, r) => n + r.attempts, 0),
        correct: per.reduce((n, r) => n + r.correct, 0),
        strength: per.length ? per.reduce((n, r) => n + r.strength, 0) / per.length : null,
        recent: single ? per[0]?.recent ?? "" : "",
        lastSeen: per.reduce((m, r) => (r.lastSeen > (m ?? "") ? r.lastSeen : m), null),
      };
    });
    const names = [...selected].map((id) => byStudent.get(id).displayName);
    mountHeatmap(hm, combined, {
      readOnly: true,
      stateKey: "classHeat",
      strongLabel: single ? "strong" : "strong on average",
      intro: `<div class="section-head"><h2>${single ? `${esc(names[0])}’s heatmap` : `Combined heatmap · ${plural(selected.size, "student")}`}</h2>
        ${single ? `<a href="#/student/${[...selected][0]}">Full progress →</a>` : `<span class="muted">average strength per word</span>`}</div>`,
      tipFor: (w) => classWordTip(w, selected.size),
      onWord: (w) => openClassWordSheet(w, [...selected].map((id) => byStudent.get(id))),
    });
  };
  for (const p of pills) {
    const id = Number(p.dataset.id);
    p.addEventListener("click", () => { selected.has(id) ? selected.delete(id) : selected.add(id); draw(); });
    p.addEventListener("dblclick", () => { selected = new Set([id]); draw(); });
  }
  app.querySelector("[data-all]").addEventListener("click", () => { selected = new Set(students.map((s) => s.id)); draw(); });
  app.querySelector("[data-none]").addEventListener("click", () => { selected = new Set(); draw(); });
  draw();
}

function classWordTip(w, of) {
  return (t) => {
    const b = band(w.strength);
    const v = tipLine(t, "v", "");
    const key = document.createElement("i");
    key.className = b.cls;
    if (b === NOT_TRIED) key.style.boxShadow = "inset 0 0 0 1px var(--h0-ring)";
    const value = !w.per.length ? "Not tried yet"
      : of === 1 ? `${b.label} · ${w.correct}/${w.attempts} correct`
      : `${b.label} on average · tried by ${w.per.length} of ${of}`;
    v.append(key, document.createTextNode(value));
    tipLine(t, "g", w.greek).lang = "grc";
    tipLine(t, "e", w.english);
    if (of > 1 && w.per.length) tipLine(t, "e", `${w.correct}/${w.attempts} correct in total`);
  };
}

function openClassWordSheet(w, students) {
  const b = band(w.strength);
  const results = new Map(w.per.map((r) => [r.student.id, r]));
  const rows = students
    .map((s) => ({ s, r: results.get(s.id) }))
    .sort((x, y) => (x.r ? x.r.strength : 2) - (y.r ? y.r.strength : 2) || x.s.displayName.localeCompare(y.s.displayName));
  sheet.className = "sheet wide";
  sheet.innerHTML = `
    <div class="sheet-body">
      <div class="sheet-head">
        <span class="badge">${esc(POS_SINGULAR[w.pos] || "Word")}</span>
        <button class="close-x" data-close aria-label="Close">✕</button>
      </div>
      ${greek(w.greek, "greek-lg", "p")}
      <div class="en">${esc(w.english)}</div>
      <div class="stats-row">
        <div><span>${students.length > 1 ? "Average" : "Strength"}</span><b class="pill ${w.per.length ? "" : "none"}">${swatch(b)}${esc(b.label)}</b></div>
        <div><span>Correct</span><b>${w.attempts ? `${w.correct} / ${w.attempts}` : "–"}</b></div>
        <div><span>Tried by</span><b>${w.per.length} / ${students.length}</b></div>
      </div>
      <table class="per-student">
        <thead><tr><th scope="col">Student</th><th scope="col">Strength</th><th scope="col">Correct</th><th scope="col">Last seen</th></tr></thead>
        <tbody>${rows.map(({ s, r }) => {
          const sb = band(r?.strength);
          return `<tr>
            <td><a href="#/student/${s.id}">${esc(s.displayName)}</a></td>
            <td><span class="pill ${r ? "" : "none"}">${swatch(sb)}${esc(sb.label)}</span></td>
            <td class="num">${r ? `${r.correct}/${r.attempts}` : "–"}</td>
            <td>${r ? esc(relDay(r.lastSeen)) : "–"}</td>
          </tr>`;
        }).join("")}</tbody>
      </table>
      <div class="row" style="margin-top:16px"><button class="btn secondary" data-close>Close</button></div>
    </div>`;
  sheet.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => sheet.close()));
  sheet.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => sheet.close()));
  sheet.showModal();
}

async function renderHistory() {
  const { rounds } = await api("/rounds");
  const avg = rounds.length ? rounds.reduce((s, r) => s + r.correct / r.size, 0) / rounds.length : 0;
  app.innerHTML = `
    <div class="fade-in">
    <div class="page-head">
      <div><h1>History</h1><p class="sub">${rounds.length ? `${plural(rounds.length, "round")} · average ${pct(avg)}` : "Your finished rounds will appear here."}</p></div>
      <a class="btn" href="${practiseHref()}">New round</a>
    </div>
    ${rounds.length ? `
      <div class="card"><div class="section-head"><h2>Scores over time</h2><span class="muted">last ${Math.min(rounds.length, 40)} rounds</span></div><div class="chart" id="chart"></div></div>
      <div class="section">${roundsTable(rounds, (r) => `#/round/${r.id}`)}</div>`
    : `<div class="card empty">No rounds yet. <a href="${practiseHref()}">Start one</a>.</div>`}
    </div>`;
  if (rounds.length) scoreChart(document.getElementById("chart"), rounds.slice(0, 40).reverse(), (r) => `#/round/${r.id}`);
  bindRowLinks(app);
}

// ---------- Teacher: shared pieces ----------
const PRIVACY_NOTE = "Your classes are private: no other teacher can see your students or their results.";

function bindClose(root = sheet) {
  root.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => sheet.close()));
}

/** A small form in the dialog. `onSubmit(form)` does the work; a thrown error is shown in the form. */
function formSheet({ eyebrow = "", title, body, submit, danger = false, wide = false, onSubmit }) {
  sheet.className = `sheet${wide ? " wide" : ""}`;
  sheet.innerHTML = `
    <form class="sheet-body stack" novalidate autocomplete="off">
      <div class="sheet-head">
        <div>${eyebrow ? `<p class="eyebrow">${esc(eyebrow)}</p>` : ""}<h2 class="sheet-title">${esc(title)}</h2></div>
        <button type="button" class="close-x" data-close aria-label="Close">✕</button>
      </div>
      ${body}
      <p class="error" data-err role="alert"></p>
      <div class="row">
        <button class="btn ${danger ? "danger-solid" : ""}" type="submit">${esc(submit)}</button>
        <button class="btn secondary" type="button" data-close>Cancel</button>
      </div>
    </form>`;
  const form = sheet.querySelector("form");
  bindClose();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("[type=submit]");
    btn.disabled = true;
    form.querySelector("[data-err]").textContent = "";
    try { await onSubmit(form); }
    catch (err) { form.querySelector("[data-err]").textContent = err.message; btn.disabled = false; }
  });
  if (!sheet.open) sheet.showModal();
  const first = form.querySelector("input, select, textarea");
  first?.focus();
  first?.select?.();
  return form;
}

/** Students' details aren't the teacher's own login, so keep password managers out of these fields. */
const NO_AUTOFILL = `autocomplete="off" data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other"`;

// Suggested login details: easy for a child to type, and themed.
const PASSWORD_WORDS = ["alpha", "gamma", "delta", "sigma", "omega", "theta", "kappa", "lambda", "athena", "apollo", "hermes",
  "helios", "atlas", "hydra", "sparta", "athens", "delphi", "olympia", "corinth", "ithaca", "crete", "rhodes", "naxos",
  "temple", "column", "amphora", "trireme", "hoplite", "oracle", "laurel", "olive", "agora", "odyssey", "iliad", "pegasus",
  "phoenix", "titan", "nectar", "marble", "scroll", "lyre", "owl"];
const randInt = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const suggestPassword = () => `${PASSWORD_WORDS[randInt(PASSWORD_WORDS.length)]}${10 + randInt(90)}`;
// Names typed in Greek letters get a Latin-letter username (Ελένη → eleni).
const GREEK_LATIN = { α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k", λ: "l", μ: "m", ν: "n",
  ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o" };
function suggestUsername(name) {
  const parts = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[α-ω]/g, (c) => GREEK_LATIN[c] ?? "")
    .replace(/[^a-z\s'-]/g, "")
    .replace(/'/g, "").split(/[\s-]+/).filter(Boolean);
  const base = parts.length ? parts[0].slice(0, 16) + (parts.length > 1 ? parts[parts.length - 1][0] : "") : "student";
  return `${base}${10 + randInt(90)}`;
}

/** Login details just created or reset: shown once, with print and copy. */
function showLoginDetails(people, { title, intro, after }) {
  const site = location.host;
  const anyEmail = people.some((p) => p.email);
  sheet.className = "sheet wide";
  sheet.innerHTML = `
    <div class="sheet-body stack">
      <div class="sheet-head">
        <div><p class="eyebrow">Login details</p><h2 class="sheet-title">${esc(title)}</h2></div>
        <button class="close-x" data-close aria-label="Close">✕</button>
      </div>
      <p class="sub" style="margin:0">${intro} They sign in at <b>${esc(site)}</b>.</p>
      <div class="table-wrap logins-wrap"><table class="per-student logins">
        <thead><tr><th scope="col">Name</th><th scope="col">Username</th>${anyEmail ? `<th scope="col">Signs in with</th>` : ""}<th scope="col">Password</th></tr></thead>
        <tbody>${people.map((p) => `<tr><td>${esc(p.displayName)}</td><td class="mono">${esc(p.username)}</td>${anyEmail ? `<td class="mono">${esc(p.email ?? "")}</td>` : ""}<td class="mono">${p.password ? esc(p.password) : "—"}</td></tr>`).join("")}</tbody>
      </table></div>
      ${anyEmail ? `<p class="hint">Students with an email sign in with <b>Continue with Google</b> (or Apple) using that address, or with a code we email to it.</p>` : ""}
      <p class="check warn">Print or copy these now. To keep them private, passwords are not shown again — but you can always set a new one.</p>
      <div class="row">
        <button class="btn" data-print>🖨 Print login slips</button>
        <button class="btn secondary" data-copy>Copy</button>
        <button class="btn ghost" data-close>Done</button>
      </div>
    </div>`;
  bindClose();
  sheet.querySelector("[data-print]").addEventListener("click", () => printSlips(people));
  sheet.querySelector("[data-copy]").addEventListener("click", async (e) => {
    const text = `GCSE Greek — sign in at ${site}\n\n` + people.map((p) => [p.displayName, `  Username: ${p.username}`,
      ...(p.email ? [`  Sign in with Google (or an emailed code) using: ${p.email}`] : []), ...(p.password ? [`  Password: ${p.password}`] : [])].join("\n")).join("\n\n");
    try { await navigator.clipboard.writeText(text); e.target.textContent = "✓ Copied"; }
    catch { e.target.textContent = "Couldn’t copy — please print instead"; }
  });
  if (after) sheet.addEventListener("close", after, { once: true });
  if (!sheet.open) sheet.showModal();
}

function printSlips(people) {
  track("Login slips printed", { count: window.analytics?.band(people.length) });
  const area = document.getElementById("print-area");
  area.innerHTML = people.map((p) => `
    <div class="slip">
      <div class="slip-head"><span class="mark" lang="grc">λ</span> GCSE Greek</div>
      <p>Go to <b>${esc(location.host)}</b> and sign in:</p>
      <dl><dt>Name</dt><dd>${esc(p.displayName)}</dd>
        <dt>Username</dt><dd class="mono">${esc(p.username)}</dd>
        ${p.email ? `<dt>Email</dt><dd class="mono">${esc(p.email)}</dd>` : ""}
        ${p.password ? `<dt>Password</dt><dd class="mono">${esc(p.password)}</dd>` : ""}</dl>
      ${p.email ? `<p>Choose <b>Continue with Google</b> and use your school account, or ask for a sign-in code by email.</p>` : ""}
    </div>`).join("");
  print();
}

// ---------- Teacher: My classes ----------
/** <option>s for the published word lists, newest first. */
const listOptions = (lists, selected = lists[0]?.id) =>
  lists.map((l) => `<option value="${l.id}" ${l.id === selected ? "selected" : ""}>${esc(l.name)}</option>`).join("");
const LIST_HINT = "Choose the list for the summer these students sit the exam. It can’t be changed later, but you can copy the class onto another list.";

async function newClassSheet() {
  const { lists } = await api("/teacher/lists");
  formSheet({
    title: "New class",
    body: `<div><label class="field" for="c-name">Class name</label>
      <input id="c-name" type="text" maxlength="60" autocomplete="off" placeholder="e.g. Year 10 Greek">
      <p class="hint">You can rename it any time — for example when the school year moves on.</p></div>
      <div><label class="field" for="c-list">Word list</label><select id="c-list">${listOptions(lists)}</select>
      <p class="hint">${LIST_HINT}</p></div>`,
    submit: "Create class",
    onSubmit: async (form) => {
      const { class: c } = await api("/teacher/classes", { method: "POST", body: {
        name: form.querySelector("#c-name").value, listId: Number(form.querySelector("#c-list").value) } });
      track("Class created", { list: form.querySelector("#c-list").selectedOptions[0]?.textContent ?? "" });
      sheet.close();
      location.hash = `#/class/${c.id}`;
    },
  });
}

async function renderClasses() {
  const { classes } = await api("/teacher/classes");
  const students = classes.reduce((n, c) => n + c.students, 0);
  const active = classes.reduce((n, c) => n + c.active7, 0);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const first = esc(user.displayName.split(" ")[0]);
  app.innerHTML = `
    <div class="fade-in">
    <div class="page-head">
      <div><p class="eyebrow">${esc(greeting)}, ${first}</p><h1>My classes</h1>
        <p class="sub">${classes.length
          ? `${plural(students, "student")} in ${plural(classes.length, "class", "classes")} · ${active} practised in the last 7 days`
          : "Set up your first class to get started."}</p></div>
      ${classes.length ? `<button class="btn" data-new>+ New class</button>` : ""}
    </div>
    ${!user.emailConfirmed ? `<div class="card note-card"><span>Add your email so you can sign in with it and reset your password if you ever forget it.</span> <a href="#/account">Add your email →</a></div>` : ""}
    ${classes.length ? `
      <div class="class-grid">
        ${classes.map((c) => `
          <a class="class-card" href="#/class/${c.id}">
            <div class="cc-head"><h2>${esc(c.name)}</h2><span class="muted">${plural(c.students, "student")}</span></div>
            <div class="cc-list">${esc(c.listName ?? "")}</div>
            ${c.students ? `
              <div class="cc-big"><span class="big">${c.avgStrong}</span><span class="muted">of ${c.totalWords} words strong, on average</span></div>
              ${distBar(c.bands, { legend: false, mini: true })}
              <div class="cc-stats">
                <span><b>${c.active7}/${c.students}</b> practised this week</span>
                <span><b>${c.rounds7d}</b> ${c.rounds7d === 1 ? "round" : "rounds"}</span>
                <span><b>${c.questions7d ? pct(c.correct7d / c.questions7d) : "–"}</b> correct</span>
              </div>`
            : `<p class="muted cc-empty">No students yet — open the class to add them.</p>`}
            <span class="cc-go" aria-hidden="true">Open →</span>
          </a>`).join("")}
        <button class="class-card add" data-new><span class="plus" aria-hidden="true">+</span>New class</button>
      </div>
      <div class="legend">${ALL_BANDS.map((b) => `<span class="k">${swatch(b)}${esc(b.label)}</span>`).join("")}</div>
      <p class="privacy">🔒 ${PRIVACY_NOTE}</p>`
    : `
      <div class="card onboard">
        <h2>Welcome! Three steps to get your students practising</h2>
        <ol class="steps">
          <li><b>Create a class</b><span>For example “Year 10” or “Year 11 Greek”.</span></li>
          <li><b>Add your students</b><span>Type their names — we suggest usernames and passwords, which you can change.</span></li>
          <li><b>Hand out their login details</b><span>Print a slip for each student, or copy them into an email.</span></li>
        </ol>
        <button class="btn lg" data-new>Create your first class</button>
        <p class="privacy">🔒 ${PRIVACY_NOTE}</p>
      </div>`}
    </div>`;
  app.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", newClassSheet));
}

// ---------- Teacher: join codes ----------
/** Students who already have their own account join a class with its code. Off until the teacher turns it on. */
function joinCardHtml(cls) {
  return cls.joinCode
    ? `<div><p class="eyebrow">Join code</p><p class="join-code mono">${esc(cls.joinCode)}</p>
        <p class="hint" style="margin:0">Students who already have their own GCSE Greek account enter this on their account page to join ${esc(cls.name)}.
          They’re told you’ll see their practice history.</p></div>
       <div class="row"><button class="btn secondary sm" data-jc-copy>Copy</button><button class="btn ghost sm" data-jc-new>New code</button><button class="btn ghost sm" data-jc-off>Turn off</button></div>`
    : `<div><p class="eyebrow">Join code</p><p class="hint" style="margin:0">Got students who already use GCSE Greek on their own? Turn on a join code and they can join
        ${esc(cls.name)} themselves, keeping their progress.</p></div>
       <div class="row"><button class="btn secondary sm" data-jc-on>Turn on join code</button></div>`;
}
function bindJoinCard(card, cls) {
  const set = async (on) => {
    const { joinCode } = await api(`/teacher/classes/${cls.id}/join-code`, { method: "POST", body: { on } });
    cls.joinCode = joinCode;
    card.innerHTML = joinCardHtml(cls);
    bindJoinCard(card, cls);
  };
  card.querySelector("[data-jc-on]")?.addEventListener("click", () => set(true));
  card.querySelector("[data-jc-new]")?.addEventListener("click", () => set(true));
  card.querySelector("[data-jc-off]")?.addEventListener("click", () => set(false));
  card.querySelector("[data-jc-copy]")?.addEventListener("click", async (e) => {
    try { await navigator.clipboard.writeText(cls.joinCode); e.target.textContent = "✓ Copied"; } catch { e.target.textContent = cls.joinCode; }
  });
}

// ---------- Teacher: one class ----------
async function renderClassPage(id) {
  const { class: cls, classes, students, hardest, activity, totalWords } = await api(`/teacher/classes/${id}`);
  const since = Date.now() - 7 * 86400000;
  const isActive = (s) => s.lastActive && new Date(s.lastActive) >= since;
  const active7 = students.filter(isActive).length;
  const quiet = students.filter((s) => !isActive(s));
  const rounds7 = students.reduce((n, s) => n + s.rounds7d, 0);
  const q7 = students.reduce((n, s) => n + s.questions7d, 0);
  const c7 = students.reduce((n, s) => n + s.correct7d, 0);
  const avgStrong = students.length ? Math.round(students.reduce((n, s) => n + s.wordsStrong, 0) / students.length) : 0;

  // Rounds per day for the last 28 days, including empty days.
  const byDay = new Map(activity.map((a) => [a.day, a]));
  const days = [];
  for (let i = 27; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const a = byDay.get(d);
    days.push({ d, rounds: a?.rounds ?? 0, pct: a ? a.correct / a.questions : null });
  }
  const maxRounds = Math.max(4, ...days.map((d) => d.rounds));

  app.innerHTML = `
    <div class="fade-in">
    <a class="back" href="#/">← My classes</a>
    <div class="page-head">
      <div><p class="eyebrow">Class</p><h1>${esc(cls.name)}</h1>
        <p class="sub">${students.length ? `${plural(students.length, "student")} · ${active7} practised in the last 7 days` : "No students yet"}</p>
        <p class="list-tag">Word list: <b>${esc(cls.listName ?? "")}</b></p></div>
      <div class="row">
        <button class="btn secondary" data-rename>Rename</button>
        <button class="btn secondary" data-copy>Copy class</button>
        ${students.length ? `<a class="btn secondary" href="#/class/${cls.id}/heatmap">Word map</a>` : ""}
        <button class="btn" data-add>+ Add students</button>
      </div>
    </div>

    <div class="card join-card" data-joincard>${joinCardHtml(cls)}</div>
    ${students.length ? `
      <div class="tiles" style="margin-top:0">
        <div class="tile"><div class="v">${active7}<span class="of"> / ${students.length}</span></div><div class="l">Practised this week</div></div>
        <div class="tile"><div class="v">${rounds7}</div><div class="l">Rounds this week</div></div>
        <div class="tile"><div class="v">${q7 ? pct(c7 / q7) : "–"}</div><div class="l">Correct this week</div></div>
        <div class="tile"><div class="v">${avgStrong}<span class="of"> / ${totalWords}</span></div><div class="l">Words strong, on average</div></div>
      </div>

      ${quiet.length ? `
        <div class="card nudge section">
          <div class="section-head"><h2>Not practised this week</h2><span class="muted">${quiet.length} of ${students.length}</span></div>
          <div class="pills">${quiet.map((s) => `
            <a class="pill-toggle" href="#/student/${s.id}"><span class="avatar">${esc(s.displayName.slice(0, 1).toUpperCase())}</span>
              <span>${esc(s.displayName)}</span><span class="n">${s.lastActive ? esc(relDay(s.lastActive)) : "not started"}</span></a>`).join("")}</div>
        </div>` : ""}

      <div class="section">
        <div class="section-head"><h2>Students</h2><span class="muted">Select a student for their progress and login details</span></div>
        <div class="card flush"><div class="table-wrap"><table class="students">
          <thead><tr><th scope="col">Student</th><th scope="col">Last practised</th><th scope="col">This week</th><th scope="col">Correct</th><th scope="col" style="min-width:220px">Words</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead>
          <tbody>${students.map((s) => `
            <tr class="clickable" data-href="#/student/${s.id}" tabindex="0">
              <td><div class="who"><span class="avatar">${esc(s.displayName.slice(0, 1).toUpperCase())}</span>
                <span><b>${esc(s.displayName)}</b><br><span class="muted">${esc(s.username)}</span>${s.ownAccount ? ` <span class="tag-edited" title="Signed up themselves and joined with your class code">own account</span>` : ""}</span></div></td>
              <td>${esc(relDay(s.lastActive))}</td>
              <td class="num">${plural(s.rounds7d, "round")}</td>
              <td class="num">${s.questions ? pct(s.correct / s.questions) : "–"}</td>
              <td>${distBar(s.bands, { legend: false, mini: true })}<div class="mini-cap">${s.wordsStrong} strong · ${s.wordsTried} tried</div></td>
              <td class="row-act"><button class="btn ghost sm remove" data-remove="${s.id}" aria-label="Remove ${esc(s.displayName)}">Remove</button></td>
            </tr>`).join("")}
          </tbody></table></div></div>
        <div class="legend">${ALL_BANDS.map((b) => `<span class="k">${swatch(b)}${esc(b.label)}</span>`).join("")}</div>
      </div>

      <div class="section card">
        <div class="section-head"><h2>Class activity</h2><span class="muted">rounds per day, last 4 weeks</span></div>
        <div class="chart" id="activity"></div>
      </div>

      <div class="section card">
        <div class="section-head"><h2>Words this class finds hardest</h2><span class="muted">lowest accuracy, answered at least 3 times</span></div>
        ${hardest.length ? `<ul class="focus-list cols">${hardest.map((w) => `
          <li><span class="dot ${band(w.correct / w.attempts).cls}"></span>
            <span>${greek(w.headword)}<div class="en">${esc(w.english)}</div></span>
            <span class="right-stat"><b>${pct(w.correct / w.attempts)}</b><span class="muted">${w.struggling} of ${plural(w.students, "student")} struggling</span></span></li>`).join("")}</ul>`
        : `<div class="empty">Words appear here once students have answered them a few times.</div>`}
      </div>`
    : `
      <div class="card onboard">
        <h2>Add the students in ${esc(cls.name)}</h2>
        <p class="sub">Type their names and we’ll suggest a username and password for each. You can print a login slip for every student.</p>
        <button class="btn lg" data-add>+ Add students</button>
      </div>`}

    <div class="danger-zone">
      <button class="btn ghost sm" data-delete>Delete this class…</button>
    </div>
    </div>`;

  bindRowLinks(app);
  app.querySelectorAll("tr[data-href]").forEach((tr) => tr.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === tr) location.hash = tr.dataset.href; }));
  app.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => addStudentsSheet(cls)));
  app.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", () => {
    const s = students.find((x) => x.id === Number(b.dataset.remove));
    studentActions({ ...s, classId: cls.id }, classes).remove();
  }));
  app.querySelector("[data-copy]").addEventListener("click", () => copyClassSheet(cls, students));
  bindJoinCard(app.querySelector("[data-joincard]"), cls);
  app.querySelector("[data-rename]").addEventListener("click", () => formSheet({
    title: "Rename class",
    body: `<div><label class="field" for="c-name">Class name</label><input id="c-name" type="text" maxlength="60" value="${esc(cls.name)}"></div>`,
    submit: "Save",
    onSubmit: async (form) => {
      await api(`/teacher/classes/${cls.id}`, { method: "PATCH", body: { name: form.querySelector("#c-name").value } });
      await router();
    },
  }));
  app.querySelector("[data-delete]").addEventListener("click", () => {
    if (students.length) {
      const others = classes.filter((c) => c.id !== cls.id);
      formSheet({
        title: "Delete this class?",
        body: `<p class="sub" style="margin:0">${esc(cls.name)} still has ${plural(students.length, "student")}. Before deleting it, move them to
          ${others.length ? "another class" : "a new class"} or remove them — open a student and use <b>Edit details</b> or <b>Remove student</b>.</p>`,
        submit: "OK",
        onSubmit: async () => sheet.close(),
      });
      sheet.querySelector("[type=button][data-close]").hidden = true;
      return;
    }
    formSheet({
      title: "Delete this class?",
      body: `<p class="sub" style="margin:0">${esc(cls.name)} has no students, so nothing else is affected.</p>`,
      submit: "Delete class",
      danger: true,
      onSubmit: async () => {
        await api(`/teacher/classes/${cls.id}`, { method: "DELETE" });
        sheet.close();
        location.hash = "#/";
      },
    });
  });
  if (students.length) {
    const step = Math.ceil(maxRounds / 4);
    columnChart(document.getElementById("activity"), days.map((d) => ({
      v: d.rounds,
      axis: fmtDate(d.d),
      tip: [plural(d.rounds, "round"), `${new Date(d.d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}${d.pct !== null ? ` · ${pct(d.pct)} correct` : ""}`],
    })), { max: step * 4, ticks: [0, step * 2, step * 4], fmt: (v) => String(v), label: "Rounds per day for the last four weeks" });
  }
}

// ---------- Teacher: copying a class ----------
/** A new class on any word list; the chosen students move into it with all their progress. */
async function copyClassSheet(cls, students) {
  const { lists } = await api("/teacher/lists");
  const other = lists.find((l) => l.id !== cls.listId) ?? lists[0];
  const form = formSheet({
    eyebrow: cls.name,
    title: "Copy this class",
    wide: true,
    body: `
      <p class="sub" style="margin:0">Makes a new class — for example on a different word list, or for the next school year.
        The students you choose move into it and keep all their progress; words on both lists keep their scores.</p>
      <div><label class="field" for="k-name">New class name</label>
        <input id="k-name" type="text" maxlength="60" value="${esc(cls.name)}" ${NO_AUTOFILL}></div>
      <div><label class="field" for="k-list">Word list</label><select id="k-list">${listOptions(lists, other?.id)}</select>
        <p class="hint">Now on: ${esc(cls.listName ?? "")}. The new class’s list can’t be changed later.</p></div>
      ${students.length ? `
        <fieldset class="pick">
          <legend class="field">Students to move <button type="button" class="link" data-all>All</button> · <button type="button" class="link" data-none>None</button></legend>
          <div class="pick-grid">${students.map((s) => `
            <label class="confirm"><input type="checkbox" value="${s.id}" checked> ${esc(s.displayName)}</label>`).join("")}</div>
        </fieldset>
        <label class="confirm" id="k-del-row"><input type="checkbox" id="k-del" checked> Delete “${esc(cls.name)}” afterwards (it will be empty)</label>` : ""}`,
    submit: "Copy class",
    onSubmit: async (f) => {
      const studentIds = [...f.querySelectorAll(".pick input:checked")].map((c) => Number(c.value));
      const allMoved = studentIds.length === students.length;
      const res = await api(`/teacher/classes/${cls.id}/copy`, { method: "POST", body: {
        name: f.querySelector("#k-name").value, listId: Number(f.querySelector("#k-list").value), studentIds,
        deleteOld: allMoved && Boolean(f.querySelector("#k-del")?.checked) } });
      track("Class copied");
      sheet.close();
      location.hash = `#/class/${res.class.id}`;
    },
  });
  const boxes = [...form.querySelectorAll(".pick input")];
  const delRow = form.querySelector("#k-del-row");
  const sync = () => { if (delRow) delRow.hidden = !boxes.every((b) => b.checked); };
  boxes.forEach((b) => b.addEventListener("change", sync));
  form.querySelector("[data-all]")?.addEventListener("click", () => { boxes.forEach((b) => (b.checked = true)); sync(); });
  form.querySelector("[data-none]")?.addEventListener("click", () => { boxes.forEach((b) => (b.checked = false)); sync(); });
  const name = form.querySelector("#k-name");
  name.focus();
  name.select();
}

// ---------- Teacher: adding students ----------
const CREATE_BATCH = 5; // the server creates a few accounts per request

function addStudentsSheet(cls) {
  formSheet({
    eyebrow: cls.name,
    title: "Add students",
    wide: true,
    body: `<div><label class="field" for="names">Students’ names</label>
      <textarea id="names" rows="8" ${NO_AUTOFILL} placeholder="One name per line, for example:&#10;Leo Smith&#10;Maria Georgiou, m.georgiou@school.example"></textarea>
      <p class="hint">You can paste a list from a spreadsheet or register. Add a student’s school email after their name if they’ll sign in
        with Google (or an emailed code) — then they don’t need a password. Next you’ll see a suggested username and password for each student, which you can change.</p></div>`,
    submit: "Next",
    onSubmit: async (form) => {
      const rows = parseStudentList(form.querySelector("#names").value)
        .map(({ displayName, email }) => ({ displayName, email, username: suggestUsername(displayName), password: email ? "" : suggestPassword() }));
      if (!rows.length) throw new Error("Type at least one name");
      if (rows.length > 100) throw new Error("Please add up to 100 students at a time");
      await freshUsernames(rows);
      reviewStudentsSheet(cls, rows);
    },
  });
}

/**
 * Names, one per line (or separated by tabs or semicolons), each with an optional email:
 * "Leo Smith", "Maria Georgiou, m.georgiou@school.example", or a name and email in two spreadsheet columns.
 */
function parseStudentList(text) {
  const out = [];
  for (const part of text.split(/\n|;/)) {
    const email = part.match(/[^\s,;\t<>()]+@[^\s,;\t<>()]+\.[^\s,;\t<>()]+/)?.[0] ?? "";
    const rest = part.replace(email, " ").split(/\t/).map((n) => n.replace(/[,<>()]/g, " ").trim().replace(/\s+/g, " ")).filter(Boolean);
    if (email) out.push({ displayName: rest.join(" ") || email.split("@")[0], email });
    else out.push(...rest.map((displayName) => ({ displayName, email: "" })));
  }
  return out;
}

/** Swap any suggested usernames that are already in use for new suggestions. */
async function freshUsernames(rows, tries = 3) {
  for (let i = 0; i < tries; i++) {
    const { taken } = await api("/teacher/usernames", { method: "POST", body: { usernames: rows.map((r) => r.username) } });
    const clash = new Set(taken.map((t) => t.toLowerCase()));
    const seen = new Set();
    let changed = false;
    for (const r of rows) {
      const key = r.username.toLowerCase();
      if (clash.has(key) || seen.has(key)) { r.username = suggestUsername(r.displayName); changed = true; }
      seen.add(r.username.toLowerCase());
    }
    if (!changed) return;
  }
}

function reviewStudentsSheet(cls, rows, created = []) {
  const form = formSheet({
    eyebrow: cls.name,
    title: `Check the login details`,
    wide: true,
    body: `
      <p class="sub" style="margin:0">Change anything you like. Usernames must be unique; passwords need at least 6 characters.
        A student with a school email can leave the password empty and sign in with Google or an emailed code.</p>
      ${created.length ? `<p class="check ok">✓ ${plural(created.length, "account")} already created. Fix the rows below to finish.</p>` : ""}
      <div class="table-wrap logins-wrap"><table class="per-student logins edit">
        <thead><tr><th scope="col">Name</th><th scope="col">Username</th><th scope="col">School email <span class="muted">(optional)</span></th><th scope="col">Password</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead>
        <tbody>${rows.map((r, i) => `
          <tr data-i="${i}">
            <td><input type="text" data-f="displayName" value="${esc(r.displayName)}" aria-label="Name" maxlength="60" ${NO_AUTOFILL}></td>
            <td><input type="text" data-f="username" class="mono" value="${esc(r.username)}" aria-label="Username" autocapitalize="none" spellcheck="false" maxlength="64" ${NO_AUTOFILL}></td>
            <td><input type="email" data-f="email" class="mono" value="${esc(r.email ?? "")}" aria-label="School email" autocapitalize="none" spellcheck="false" ${NO_AUTOFILL}></td>
            <td><input type="text" data-f="password" class="mono" value="${esc(r.password)}" aria-label="Password" autocapitalize="none" spellcheck="false" ${NO_AUTOFILL}></td>
            <td><button type="button" class="close-x sm" data-drop="${i}" aria-label="Leave out ${esc(r.displayName)}">✕</button></td>
          </tr>
          <tr class="row-err" data-err-for="${i}" hidden><td colspan="5"></td></tr>`).join("")}</tbody>
      </table></div>`,
    submit: `Create ${plural(rows.length, "account")}`,
    onSubmit: async () => {
      read();
      const live = rows.filter((r) => !r.dropped);
      if (!live.length) throw new Error("There are no students left to add");
      // Check every row first, so a problem never leaves the list half-created.
      const { taken } = await api("/teacher/usernames", { method: "POST", body: { usernames: live.map((r) => r.username) } });
      const takenSet = new Set(taken.map((t) => t.toLowerCase()));
      const seen = new Set();
      for (const r of live) {
        const key = r.username.toLowerCase();
        r.error = !r.displayName ? "Enter a name"
          : !/^[a-zA-Z0-9_.@+-]{3,64}$/.test(r.username) ? "Usernames are 3 or more letters or numbers, with no spaces"
          : seen.has(key) ? "This username is used twice in the list"
          : takenSet.has(key) ? "This username is already taken — try another"
          : r.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(r.email) ? "That email address doesn’t look right"
          : !r.email && r.password.length < 6 ? "The password needs at least 6 characters (or add a school email)"
          : r.email && r.password && r.password.length < 6 ? "The password needs at least 6 characters, or leave it empty" : "";
        seen.add(key);
      }
      if (live.some((r) => r.error)) { showErrors(); throw new Error("Please fix the highlighted rows"); }
      for (let i = 0; i < live.length; i += CREATE_BATCH) {
        const chunk = live.slice(i, i + CREATE_BATCH);
        try {
          await api(`/teacher/classes/${cls.id}/students`, { method: "POST", body: { students: chunk } });
          chunk.forEach((r) => { r.done = true; created.push(r); });
        } catch (err) {
          const remaining = rows.filter((r) => !r.dropped && !r.done);
          const errs = new Map((err.data?.errors ?? []).map((e) => [chunk[e.index], e.message]));
          remaining.forEach((r) => (r.error = errs.get(r) ?? ""));
          if (!created.length) { showErrors(); throw err; }
          reviewStudentsSheet(cls, remaining, created).querySelector("[data-err]").textContent = err.message;
          return;
        }
      }
      track("Students added", { count: window.analytics?.band(created.length) });
      showLoginDetails(created, {
        title: `${plural(created.length, "student")} added to ${cls.name}`,
        intro: created.some((r) => r.email) ? "Give each student their login details." : "Give each student their username and password.",
        after: () => router(),
      });
    },
  });
  const read = () => form.querySelectorAll("tr[data-i]").forEach((tr) => {
    const r = rows[Number(tr.dataset.i)];
    tr.querySelectorAll("input").forEach((inp) => (r[inp.dataset.f] = inp.value.trim()));
  });
  const showErrors = () => rows.forEach((r, i) => {
    const tr = form.querySelector(`[data-err-for="${i}"]`);
    tr.hidden = !r.error || r.dropped;
    form.querySelector(`tr[data-i="${i}"]`).classList.toggle("has-err", Boolean(r.error) && !r.dropped);
    tr.firstElementChild.textContent = r.error ? `${r.displayName || "This student"}: ${r.error}` : "";
  });
  const label = () => {
    const n = rows.filter((r) => !r.dropped).length;
    form.querySelector("[type=submit]").textContent = `Create ${plural(n, "account")}`;
  };
  form.querySelectorAll("[data-drop]").forEach((b) => b.addEventListener("click", () => {
    const i = Number(b.dataset.drop);
    rows[i].dropped = true;
    form.querySelector(`tr[data-i="${i}"]`).hidden = true;
    form.querySelector(`[data-err-for="${i}"]`).hidden = true;
    label();
  }));
  showErrors();
  return form;
}

// ---------- Teacher: one student ----------
/** How a student signs in, when it isn't just a password. */
function signInNote(s) {
  const ways = (s.providers ?? "").split(" ").filter(Boolean).map((p) => ({ google: "Google", apple: "Apple" })[p]);
  if (ways.length) return ` · signs in with ${ways.join(" or ")}${s.hasPassword ? " or a password" : ""}`;
  if (!s.hasPassword && !s.ownAccount) return " · no password (signs in with their email)";
  return "";
}
function studentActions(student, classes) {
  // A student who made their own account: the teacher can move them, but the name, username, sign-in
  // and the account itself are the student's.
  const own = Boolean(student.ownAccount);
  return {
    edit: () => formSheet({
      eyebrow: student.displayName,
      title: own ? "Move to another class" : "Edit details",
      body: own ? `<p class="sub" style="margin:0">${esc(student.displayName)} made their own account, so only they can change their name or username.</p>` : `
        <div><label class="field" for="s-name">Name</label><input id="s-name" type="text" maxlength="60" value="${esc(student.displayName)}" ${NO_AUTOFILL}></div>
        <div><label class="field" for="s-user">Username</label><input id="s-user" type="text" class="mono" maxlength="64" autocapitalize="none" spellcheck="false" value="${esc(student.username)}" ${NO_AUTOFILL}>
          <p class="hint">If you change it, let the student know — it’s what they sign in with.</p></div>
        <div><label class="field" for="s-email">School email <span class="muted">(optional)</span></label><input id="s-email" type="email" class="mono" autocapitalize="none" spellcheck="false" value="${esc(student.email ?? "")}" ${NO_AUTOFILL}>
          <p class="hint">With an email, they can sign in with Google (or Apple, or a code we email them) instead of a password. Changing it signs them out.</p></div>
        <div><label class="field" for="s-class">Class</label><select id="s-class">${classes.map((c) => `<option value="${c.id}" ${c.id === student.classId ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></div>`,
      submit: "Save",
      onSubmit: async (form) => {
        await api(`/teacher/students/${student.id}`, { method: "PATCH", body: own
          ? { classId: Number(form.querySelector("#s-class").value) }
          : { displayName: form.querySelector("#s-name").value, username: form.querySelector("#s-user").value, email: form.querySelector("#s-email").value,
              classId: Number(form.querySelector("#s-class").value) } });
        await router();
      },
    }),
    password: () => formSheet({
      eyebrow: student.displayName,
      title: "Set a new password",
      body: `<div><label class="field" for="s-pass">New password</label>
        <input id="s-pass" type="text" class="mono" autocapitalize="none" spellcheck="false" value="${esc(suggestPassword())}" ${NO_AUTOFILL}>
        <p class="hint">We’ve suggested one — change it if you like (at least 6 characters). ${esc(student.displayName.split(" ")[0])} will be signed out of any other devices.</p></div>`,
      submit: "Set password",
      onSubmit: async (form) => {
        const password = form.querySelector("#s-pass").value;
        await api(`/teacher/students/${student.id}/password`, { method: "POST", body: { password } });
        track("Password reset");
        showLoginDetails([{ ...student, password }], { title: `New password for ${student.displayName}`, intro: "Their new login details." });
      },
    }),
    remove: () => formSheet({
      eyebrow: student.displayName,
      title: own ? "Remove from your class?" : "Remove this student?",
      danger: !own,
      body: own
        ? `<p class="sub" style="margin:0">${esc(student.displayName)} made their own account, so it isn’t deleted: they leave your class and keep
            their account and history. You’ll no longer see their progress.</p>`
        : `<p class="sub" style="margin:0">This deletes ${esc(student.displayName)}’s account and all of their practice history. It can’t be undone.</p>
        <label class="confirm"><input type="checkbox" id="s-sure"> Yes, delete ${esc(student.displayName)} and their results</label>`,
      submit: own ? "Remove from class" : "Remove student",
      onSubmit: async (form) => {
        if (!own && !form.querySelector("#s-sure").checked) throw new Error("Tick the box to confirm");
        await api(`/teacher/students/${student.id}`, { method: "DELETE" });
        track("Student removed");
        sheet.close();
        const next = student.classId ? `#/class/${student.classId}` : "#/";
        if (location.hash === next) await router();
        else location.hash = next;
      },
    }),
  };
}

async function renderStudent(id) {
  const { student, classes, words, summary, rounds } = await api(`/teacher/students/${id}`);
  const tried = words.filter((w) => w.attempts > 0);
  const strong = tried.filter((w) => w.strength >= STRONG_FROM).length;
  const weakest = tried.filter((w) => w.strength < 0.5).sort((a, b) => a.strength - b.strength || b.attempts - a.attempts).slice(0, 10);
  const lastActive = rounds[0]?.completedAt;
  const hrefFor = (r) => `#/review/${r.id}`;
  app.innerHTML = `
    <div class="fade-in">
    <a class="back" href="${student.classId ? `#/class/${student.classId}` : "#/"}">← ${esc(student.className ?? "My classes")}</a>
    <div class="page-head">
      <div><p class="eyebrow">Student</p><h1>${esc(student.displayName)}</h1>
        <p class="sub">${student.ownAccount ? `<span class="tag-edited" title="Signed up themselves and joined with your class code">own account</span> ` : ""}Username <b class="mono">${esc(student.username)}</b>${student.email ? ` · email <b class="mono">${esc(student.email)}</b>` : ""}${signInNote(student)} · added ${esc(fmtDate(student.createdAt))} · last practised ${esc(relDay(lastActive).toLowerCase())}</p></div>
      <div class="row">
        <button class="btn secondary" data-act="edit">${student.ownAccount ? "Move class" : "Edit details"}</button>
        ${student.ownAccount ? "" : `<button class="btn" data-act="password">Set a new password</button>`}
        <button class="btn danger" data-act="remove">${student.ownAccount ? "Remove from class" : "Remove student"}</button>
      </div>
    </div>
    <div class="tiles" style="margin-top:0">
      <div class="tile"><div class="v">${summary.rounds}</div><div class="l">Rounds played</div></div>
      <div class="tile"><div class="v">${summary.questions ? pct(summary.correct / summary.questions) : "–"}</div><div class="l">Answers correct</div></div>
      <div class="tile"><div class="v">${plural(streakDays(rounds), "day")}</div><div class="l">Current streak</div></div>
      <div class="tile"><div class="v">${strong}<span class="of"> / ${tried.length} tried</span></div><div class="l">Words strong</div></div>
    </div>
    <div class="grid-2 section">
      <div class="card">
        <div class="section-head"><h2>Struggling with</h2><span class="muted">${plural(tried.filter((w) => w.strength < 0.5).length, "word")}</span></div>
        ${weakest.length ? `<ul class="focus-list">${weakest.map((w) => `
          <li><span class="dot ${band(w.strength).cls}"></span>
            <span>${greek(w.headword)}<div class="en">${esc(w.english)}</div></span>
            <span class="muted" style="font-size:.85rem">${w.correct}/${w.attempts}</span></li>`).join("")}</ul>`
        : `<div class="empty">${tried.length ? "No words below 50% right now." : "Nothing yet — this student hasn’t played a round."}</div>`}
      </div>
      <div class="card">
        <div class="section-head"><h2>Scores over time</h2><span class="muted">${rounds.length ? `last ${Math.min(rounds.length, 40)} rounds` : ""}</span></div>
        ${rounds.length ? `<div class="chart" id="chart"></div>` : `<div class="empty">No rounds yet.</div>`}
      </div>
    </div>
    <div class="section" id="hm"></div>
    ${rounds.length ? `<div class="section"><div class="section-head"><h2>Rounds</h2><span class="muted">${plural(rounds.length, "round")}</span></div>${roundsTable(rounds, hrefFor)}</div>` : ""}
    </div>`;
  const actions = studentActions(student, classes);
  app.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => actions[b.dataset.act]()));
  if (rounds.length) scoreChart(document.getElementById("chart"), rounds.slice(0, 40).reverse(), hrefFor);
  mountHeatmap(document.getElementById("hm"), words, {
    readOnly: true, stateKey: "teacherHeat",
    intro: `<div class="section-head"><h2>Word map</h2><span class="muted">Select a word for detail</span></div>`,
  });
  bindRowLinks(app);
}

// ---------- Teacher: vocabulary editor ----------
async function renderVocab() {
  const state = { pos: "", q: "", status: "active", ...loadState("vocabState") };
  const { lists } = await api("/teacher/lists");
  const { list, words } = await api(`/teacher/words${lists.some((l) => l.id === state.list) ? `?list=${state.list}` : ""}`);
  state.list = list.id;
  app.innerHTML = `
    <div class="fade-in">
    <div class="page-head">
      <div><h1>Word list</h1>
        ${lists.length > 1 ? `<label class="sr-only" for="vlist">Word list</label><select id="vlist" class="list-select">${listOptions(lists, list.id)}</select>` : ""}
        <p class="sub">${words.filter((w) => w.active).length} words in use on ${esc(list.name)}, plus any changes you make.
          Your changes only affect your own classes. Every edit is checked for Greek accuracy.</p></div>
      <button class="btn" id="add">+ Add word</button>
    </div>
    <div class="toolbar">
      <fieldset class="seg" aria-label="Word type">${seg("vpos", Object.entries(POS_LABELS), state.pos)}</fieldset>
      <div class="row" style="flex:1; justify-content:flex-end">
        <input class="search" type="search" id="vq" placeholder="Search Greek or English" value="${esc(state.q)}" aria-label="Search words">
        <fieldset class="seg joined" aria-label="Status">${seg("vstatus", [["active", "In use"], ["removed", "Removed"]], state.status)}</fieldset>
      </div>
    </div>
    <div id="vbody"></div>
    </div>`;
  const draw = () => {
    const q = state.q.trim();
    const rows = words.filter((w) => (state.status === "active" ? w.active : !w.active)
      && (!state.pos || w.pos === state.pos)
      && (!q || fold(w.greek).includes(fold(q)) || w.english.toLowerCase().includes(q.toLowerCase())));
    document.getElementById("vbody").innerHTML = `<div class="card flush"><div class="table-wrap"><table>
      <thead><tr><th scope="col">Greek</th><th scope="col">Meaning</th><th scope="col">Type</th><th scope="col">Your students</th><th scope="col"><span class="sr-only">Edit</span></th></tr></thead>
      <tbody>${rows.map((w) => `
        <tr class="clickable" data-id="${w.id}" tabindex="0">
          <td>${greek(w.greek)}${w.own ? ` <span class="tag-edited">added by you</span>` : w.updatedAt ? ` <span class="tag-edited">edited</span>` : ""}</td>
          <td>${esc(w.english)}</td>
          <td class="muted">${esc(POS_SINGULAR[w.pos])}</td>
          <td class="num">${w.attempts ? `${pct(w.correct / w.attempts)} <span class="muted">(${w.attempts})</span>` : `<span class="muted">–</span>`}</td>
          <td style="text-align:right"><button class="btn ghost sm" data-edit="${w.id}">Edit</button></td>
        </tr>`).join("") || `<tr><td colspan="5" class="empty">No words match.</td></tr>`}
      </tbody></table></div></div>
      <p class="hint">${plural(rows.length, "word")} shown.</p>`;
    document.querySelectorAll("#vbody tr[data-id]").forEach((tr) => {
      const w = words.find((x) => x.id === Number(tr.dataset.id));
      tr.addEventListener("click", () => openEditor(w, list));
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") openEditor(w, list); });
    });
  };
  app.querySelector(".toolbar").addEventListener("change", (e) => {
    if (e.target.name === "vpos") state.pos = e.target.value;
    if (e.target.name === "vstatus") state.status = e.target.value;
    saveState("vocabState", state); draw();
  });
  document.getElementById("vq").addEventListener("input", (e) => { state.q = e.target.value; saveState("vocabState", state); draw(); });
  document.getElementById("add").addEventListener("click", () => openEditor(null, list));
  document.getElementById("vlist")?.addEventListener("change", (e) => { state.list = Number(e.target.value); saveState("vocabState", state); renderVocab(); });
  draw();
}

function openEditor(w, list) {
  const isNew = !w;
  sheet.className = "sheet wide";
  sheet.innerHTML = `
    <form class="sheet-body stack" id="edit" novalidate>
      <div class="sheet-head">
        <div><p class="eyebrow">${isNew ? `New word · ${esc(list.name)}` : `Word #${w.id}`}</p><h2 style="font-size:1.3rem">${isNew ? "Add a word" : "Edit word"}</h2></div>
        <button type="button" class="close-x" data-close aria-label="Close">✕</button>
      </div>
      <div><label class="field" for="e-greek">Greek <span class="muted">— as it should appear, e.g. <span lang="grc" class="greek">ἄγω, ἄξω, ἤγαγον</span> or <span lang="grc" class="greek">λόγος, λόγου, ὁ</span></span></label>
        <input id="e-greek" class="greek-input" lang="grc" type="text" autocomplete="off" spellcheck="false" value="${esc(w?.greek ?? "")}"></div>
      <div><label class="field" for="e-english">English meaning</label>
        <input id="e-english" type="text" autocomplete="off" value="${esc(w?.english ?? "")}"></div>
      <div><label class="field" for="e-pos">Word type</label>
        <select id="e-pos">${!w ? `<option value="">Choose…</option>` : ""}${Object.entries(POS_SINGULAR).map(([k, l]) => `<option value="${k}" ${w?.pos === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      ${w?.originalGreek ? `<div class="check info original">You’ve changed this word. The OCR original is
        <span lang="grc" class="greek">${esc(w.originalGreek)}</span> — ${esc(w.originalEnglish)}.
        <button type="button" class="btn ghost sm" id="e-reset">Undo my changes</button></div>` : ""}
      <div class="preview" id="e-preview" aria-live="polite"></div>
      <label class="confirm" id="e-confirm" hidden><input type="checkbox" id="e-force"> I’ve checked these warnings and the Greek is correct</label>
      <p class="error" id="e-err" role="alert"></p>
      <div class="row" style="justify-content:space-between">
        <div class="row">
          <button class="btn" type="submit" id="e-save">${isNew ? "Add word" : "Save changes"}</button>
          <button class="btn secondary" type="button" data-close>Cancel</button>
        </div>
        ${isNew ? "" : w.active
          ? `<button class="btn danger" type="button" id="e-active">Remove from list</button>`
          : `<button class="btn secondary" type="button" id="e-active">Restore to list</button>`}
      </div>
      ${isNew ? "" : `<details class="history"><summary>Change history</summary><div id="e-history" class="muted">Loading…</div></details>`}
    </form>`;
  const $ = (id) => sheet.querySelector(`#${id}`);
  sheet.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => sheet.close()));
  let checked = null;
  let timer = null;

  const renderPreview = () => {
    const box = $("e-preview");
    if (!checked || !checked.greek) { box.innerHTML = `<span class="muted">A preview and accuracy checks appear here as you type.</span>`; $("e-confirm").hidden = true; updateSave(); return; }
    const tidied = checked.greek !== $("e-greek").value.trim();
    box.innerHTML = `
      <div class="preview-head"><span class="eyebrow">Preview</span><span class="muted">Heatmap label: <span lang="grc" class="greek">${esc(checked.headword)}</span> · filed under <span lang="grc" class="greek">${esc(checked.letter.toUpperCase())}</span></span></div>
      ${greek(checked.greek, "greek-lg", "p")}
      <div class="en">${esc(checked.english)}</div>
      ${tidied ? `<p class="check info">Normalised to standard Unicode (this is what will be saved).</p>` : ""}
      ${checked.errors.map((e) => `<p class="check err">✗ ${esc(e)}</p>`).join("")}
      ${checked.warnings.map((e) => `<p class="check warn">⚠ ${esc(e)}</p>`).join("")}
      ${!checked.errors.length && !checked.warnings.length ? `<p class="check ok">✓ Greek passes all accuracy checks</p>` : ""}
      ${checked.warnings.length ? `<p class="hint">Accent rules have genuine exceptions (e.g. enclitic compounds like <span lang="grc" class="greek">ὥστε</span>). If you’re sure the Greek is right, tick the box to save anyway.</p>` : ""}`;
    $("e-confirm").hidden = !checked.warnings.length;
    updateSave();
  };
  const updateSave = () => {
    $("e-save").disabled = !checked || checked.errors.length > 0 || (checked.warnings.length > 0 && !$("e-force").checked);
  };
  $("e-force").addEventListener("change", updateSave);
  const validate = async () => {
    try {
      checked = await api("/teacher/words/validate", { method: "POST", body: { greek: $("e-greek").value, english: $("e-english").value } });
      renderPreview();
    } catch (err) { $("e-err").textContent = err.message; }
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(validate, 250); };
  $("e-greek").addEventListener("input", schedule);
  $("e-english").addEventListener("input", schedule);
  renderPreview();
  if (!isNew) validate();

  $("edit").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("e-err").textContent = "";
    const btn = $("e-save");
    btn.disabled = true;
    const body = { greek: $("e-greek").value, english: $("e-english").value, pos: $("e-pos").value, force: $("e-force").checked, listId: list.id };
    try {
      await api(isNew ? "/teacher/words" : `/teacher/words/${w.id}`, { method: isNew ? "POST" : "PUT", body });
      track("Word edited", { action: isNew ? "added" : "changed" });
      sheet.close();
      await renderVocab();
    } catch (err) {
      if (err.data?.checked) { checked = err.data.checked; renderPreview(); }
      $("e-err").textContent = err.message;
      btn.disabled = false;
    }
  });
  $("e-reset")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api(`/teacher/words/${w.id}/reset`, { method: "POST", body: {} });
      sheet.close();
      await renderVocab();
    } catch (err) { $("e-err").textContent = err.message; btn.disabled = false; }
  });
  $("e-active")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api(`/teacher/words/${w.id}/active`, { method: "POST", body: { active: !w.active } });
      sheet.close();
      await renderVocab();
    } catch (err) { $("e-err").textContent = err.message; btn.disabled = false; }
  });
  if (!isNew) {
    api(`/teacher/words/${w.id}/history`).then(({ edits }) => {
      const verb = { create: "Added", update: "Edited", remove: "Removed", restore: "Restored" };
      $("e-history").innerHTML = edits.length ? `<ul class="edits">${edits.map((x) => `
        <li><b>${esc(verb[x.action])}</b> by ${esc(x.by)} · ${esc(fmtDateTime(x.createdAt))}
          ${x.action === "update" ? `<div>${x.before.greek !== x.after.greek ? `<span lang="grc" class="greek"><s>${esc(x.before.greek)}</s> → ${esc(x.after.greek)}</span><br>` : ""}${x.before.english !== x.after.english ? `<s>${esc(x.before.english)}</s> → ${esc(x.after.english)}<br>` : ""}${x.before.pos !== x.after.pos ? `${esc(POS_SINGULAR[x.before.pos])} → ${esc(POS_SINGULAR[x.after.pos])}` : ""}</div>` : ""}
        </li>`).join("")}</ul>` : w.own ? "No changes yet." : "No changes yet — this is the original OCR entry.";
    }).catch(() => { $("e-history").textContent = "Could not load history."; });
  }
  sheet.showModal();
  $("e-greek").focus();
}

// ---------- After clicking an email link (signed in or not) ----------
/** The link in a confirmation email. A click (not just opening the page) confirms, so mail scanners can't. */
function renderEmailConfirm(token) {
  app.innerHTML = `
    <div class="card narrow center email-result fade-in">
      <h1>Confirm your email</h1>
      <p class="sub">Press the button to confirm this email address for your GCSE Greek account. If you didn’t ask for this, just close this page.</p>
      <p class="error" id="ec-err" role="alert"></p>
      <div class="row" style="justify-content:center;margin-top:20px"><button class="btn" id="ec-go">Confirm my email</button></div>
    </div>`;
  document.getElementById("ec-go").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      const r = await fetch("/api/email/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "Something went wrong — please try again");
      renderEmailResult(data.confirmed ? "confirmed" : "expired");
    } catch (x) { document.getElementById("ec-err").textContent = x.message; e.target.disabled = false; }
  });
}

function renderEmailResult(result) {
  const ok = result === "confirmed";
  app.innerHTML = `
    <div class="card narrow center email-result fade-in">
      <div class="big-mark ${ok ? "ok" : "no"}" aria-hidden="true">${ok ? "✓" : "!"}</div>
      <h1>${ok ? "Email confirmed" : "This link has expired"}</h1>
      <p class="sub">${ok
        ? "Thanks — if you ever forget your password, you can now reset it with this email."
        : "Links in our emails work once, and only for a while. Sign in and send a new one from your account page."}</p>
      <div class="row" style="justify-content:center;margin-top:20px">
        ${user ? `<a class="btn" href="#/account">Go to your account</a><a class="btn secondary" href="#/">Start practising</a>`
          : `<a class="btn" href="#/login">Sign in</a>`}
      </div>
    </div>`;
}

// ---------- Your account (everyone) ----------

/**
 * Adding or removing a way to sign in needs a recent sign-in. With a password, typing it again counts;
 * without one, signing out and back in does. Resolves true once it's done (false if cancelled).
 */
function confirmItsYou(hasPassword) {
  return new Promise((resolve) => {
    sheet.addEventListener("close", () => resolve(false), { once: true });
    if (!hasPassword) {
      formSheet({ title: "Confirm it’s you", submit: "Sign out",
        body: `<p class="sub" style="margin:0">For your security, sign out and sign back in, then try again within 15 minutes.</p>`,
        onSubmit: async () => { await api("/logout", { method: "POST" }).catch(() => {}); user = null; sheet.close(); location.hash = "#/login"; } });
      return;
    }
    formSheet({ title: "Confirm it’s you", submit: "Continue",
      body: `<p class="sub" style="margin:0">For your security, type your password to carry on.</p>
        <div><label class="field" for="ra-pw">Password</label><input id="ra-pw" type="password" autocomplete="current-password"></div>`,
      onSubmit: async (f) => { await api("/account/reauth", { method: "POST", body: { password: f.querySelector("#ra-pw").value } }); resolve(true); sheet.close(); } });
  });
}
/** Run fn; if the server asks for a recent sign-in first, ask for it and run fn again. */
async function withReauth(hasPassword, fn) {
  try { return await fn(); }
  catch (x) {
    if (!x.data?.reauth) throw x;
    if (!(await confirmItsYou(hasPassword))) return undefined;
    return fn();
  }
}

async function renderAccount(notice = "") {
  const a = await api("/account");
  const me = a.user;
  const student = me.role === "student";
  const own = me.role === "teacher" || me.ownAccount; // manages their own sign-in
  const LINK_ERRORS = { link_conflict: "That account is already linked to a different GCSE Greek account.",
    already_linked: "You already have one of those linked. Remove it first to link a different one.",
    cancelled: "Linking was cancelled.", expired: "That took too long — please try again.", failed: "Something went wrong — please try again.",
    reauth: "For your security, confirm it’s you first, then connect it again." };
  const banner = { "email-confirmed": ["ok", "✓ Your email address is confirmed. You can use it to sign in and to reset your password."],
    "link-expired": ["err", "That link has expired or was already used. Ask for a new one below."],
    "linked-google": ["ok", "✓ Google is linked. You can now sign in with it."],
    "linked-apple": ["ok", "✓ Apple is linked. You can now sign in with it."] }[notice]
    ?? (notice.startsWith("link-error-") ? ["err", LINK_ERRORS[notice.slice(11)] ?? LINK_ERRORS.failed] : null);
  const si = a.signIn;
  const linked = (p) => si.identities.find((i) => i.provider === p);
  const listName = a.lists.find((l) => l.id === a.listId)?.name ?? "";
  app.innerHTML = `
    <div class="fade-in narrow">
    <div class="page-head"><div><p class="eyebrow">Your account</p><h1>${esc(me.displayName)}</h1>
      <p class="sub">Username <b class="mono">${esc(me.username)}</b>${me.isAdmin ? " · admin" : ""}</p></div></div>
    ${banner ? `<p class="check ${banner[0]}">${banner[1]}</p>` : ""}

    ${student ? `
      <section class="card stack acct">
        <h2>Your class</h2>
        ${a.className ? `<p>You’re in <b>${esc(a.className)}</b> with <b>${esc(a.teacherName)}</b>. They can see your practice history.</p>
          ${me.ownAccount ? `<div class="row"><button class="btn secondary" data-leave>Leave this class</button></div>` : `<p class="hint">Your teacher set up this account, so they manage it.</p>`}`
        : `<p>You’re practising on your own. If your teacher uses GCSE Greek, ask them for their class’s join code.</p>`}
        ${me.ownAccount ? `
          <form class="join" data-join novalidate>
            <label class="field" for="jcode">${a.className ? "Moving class? Enter the new class code" : "Join a class"}</label>
            <div class="row"><input id="jcode" type="text" class="mono code-input" placeholder="ABC-123" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="8">
              <button class="btn" type="submit">Find class</button></div>
            <div data-join-preview></div>
            <p class="error" data-join-err role="alert"></p>
          </form>` : ""}
      </section>
      <section class="card stack acct">
        <h2>Word list</h2>
        ${a.className || !me.ownAccount ? `<p>You’re practising <b>${esc(listName)}</b>${a.className ? ", chosen by your class" : ""}.</p>`
        : `<form class="row" data-list><label class="sr-only" for="mylist">Word list</label>
            <select id="mylist" class="list-select" style="margin:0">${listOptions(a.lists, a.listId)}</select>
            <button class="btn secondary" type="submit">Save</button><span class="muted" data-list-ok role="status"></span></form>
          <p class="hint">Choose the list for the summer you sit your GCSE.</p>`}
      </section>` : ""}

    ${si.google || si.apple || linked("google") || linked("apple") ? `
      <section class="card stack acct">
        <h2>Ways to sign in</h2>
        <ul class="ways">
          <li><span>Password</span><b>${si.hasPassword ? "✓ Set" : "Not set"}</b></li>
          ${["google", "apple"].filter((p) => si[p] || linked(p)).map((p) => {
            const name = { google: "Google", apple: "Apple" }[p];
            const l = linked(p);
            return `<li><span>${name}</span>${l ? `<b>✓ ${esc(l.email ?? "Linked")}</b><button class="btn ghost sm" data-unlink="${p}">Remove</button>`
              : `<a class="btn secondary sm" href="/auth/start/${p}?intent=link" data-connect>Connect ${name}</a>`}</li>`;
          }).join("")}
        </ul>
        <p class="error" data-unlink-err role="alert"></p>
      </section>` : ""}

    ${own && a.emailEnabled ? `
      <section class="card stack acct">
        <h2>Email</h2>
        <p class="sub" style="margin:0">${a.email ? `${a.emailVerified ? "✓ Confirmed:" : "Waiting for you to confirm:"} <b>${esc(a.email)}</b>` : "No email yet. Add one so you can sign in with an emailed code, and reset your password if you forget it."}</p>
        <form class="row" data-email novalidate><label class="sr-only" for="em">Email</label>
          <input id="em" type="email" autocomplete="email" placeholder="${student ? "Your (or a parent’s) email" : "Your email"}" value="${esc(a.email ?? "")}" style="max-width:340px">
          <button class="btn secondary" type="submit">${a.email && !a.emailVerified ? "Send the link again" : "Save"}</button>
          ${a.email ? `<button class="btn ghost" type="button" data-email-remove>Remove</button>` : ""}</form>
        <p class="error" data-email-err role="alert"></p><p class="muted" data-email-ok role="status"></p>
      </section>` : ""}

    ${own ? `
      <form class="card stack acct" id="pw" novalidate>
        <h2>${si.hasPassword ? "Change your password" : "Set a password"}</h2>
        ${si.hasPassword ? `<div><label class="field" for="pw-cur">Current password</label><input id="pw-cur" type="password" autocomplete="current-password"></div>`
          : `<p class="sub" style="margin:0">You sign in without a password. You can add one too${a.recentSignIn ? "" : " — for your security, sign out and back in first"}.</p>`}
        <div><label class="field" for="pw-new">New password</label><input id="pw-new" type="password" autocomplete="new-password">
          <p class="hint">At least 6 characters. You’ll stay signed in here; other devices are signed out.</p></div>
        <div><label class="field" for="pw-again">New password again</label><input id="pw-again" type="password" autocomplete="new-password"></div>
        <p class="error" id="pw-err" role="alert"></p>
        <div class="row"><button class="btn" type="submit">${si.hasPassword ? "Change password" : "Set password"}</button><span class="muted" id="pw-ok" role="status"></span></div>
      </form>` : `<section class="card acct"><h2>Password</h2><p>Forgotten it? Ask your teacher — they can set a new one.</p></section>`}

    ${student && me.ownAccount ? `
      <section class="card stack acct danger-card">
        <h2>Delete your account</h2>
        <p>This deletes your account and all your practice history for good. ${a.className ? "Your teacher will no longer see you." : ""}</p>
        <div class="row"><button class="btn danger" data-delete>Delete my account…</button></div>
      </section>` : ""}
    <p class="hint center">See our <a href="/privacy" target="_blank" rel="noopener">privacy notice</a> for what we store and why.</p>
    </div>`;

  // Join a class: look the code up first, show whose class it is and what they'll see, then confirm.
  const join = app.querySelector("[data-join]");
  join?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = join.querySelector("[data-join-preview]"), err = join.querySelector("[data-join-err]");
    err.textContent = ""; out.innerHTML = "";
    const code = join.querySelector("#jcode").value;
    try {
      const p = await api(`/classes/join?code=${encodeURIComponent(code)}`);
      if (p.already) { out.innerHTML = `<p class="check ok">You’re already in this class.</p>`; return; }
      out.innerHTML = `<div class="join-confirm">
        <p><b>${esc(p.className)}</b> with <b>${esc(p.teacherName)}</b></p>
        <p>${esc(p.teacherName)} will be able to see your practice history — your rounds, scores and which words you know.
          You can leave the class whenever you like.</p>
        ${p.leaving ? `<p class="check warn">You’ll leave ${esc(p.leaving.className ?? "your current class")} with ${esc(p.leaving.teacherName)}.</p>` : ""}
        <div class="row"><button class="btn" type="button" data-join-yes>Join this class</button><button class="btn ghost" type="button" data-join-no>Cancel</button></div></div>`;
      out.querySelector("[data-join-no]").addEventListener("click", () => (out.innerHTML = ""));
      out.querySelector("[data-join-yes]").addEventListener("click", async (ev) => {
        ev.target.disabled = true;
        try {
          await api("/classes/join", { method: "POST", body: { code } });
          track("Joined class");
          await renderAccount();
        } catch (x) { err.textContent = x.message; ev.target.disabled = false; }
      });
    } catch (x) { err.textContent = x.message; }
  });
  app.querySelector("[data-leave]")?.addEventListener("click", () => formSheet({
    title: "Leave this class?",
    body: `<p class="sub" style="margin:0">${esc(a.teacherName)} will no longer see your practice. You keep your account and all your history,
      and you can join a class again with a code.</p>`,
    submit: "Leave class",
    onSubmit: async () => { await api("/classes/leave", { method: "POST", body: {} }); track("Left class"); sheet.close(); await renderAccount(); },
  }));
  app.querySelectorAll("[data-unlink]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await withReauth(si.hasPassword, () => api(`/account/identities/${b.dataset.unlink}`, { method: "DELETE" })); await renderAccount(); }
    catch (x) { app.querySelector("[data-unlink-err]").textContent = x.message; b.disabled = false; }
  }));
  // Connecting Google or Apple goes off to their site, so confirm it's you before leaving.
  app.querySelectorAll("[data-connect]").forEach((link) => link.addEventListener("click", async (e) => {
    if (a.recentSignIn) return;
    e.preventDefault();
    if (await confirmItsYou(si.hasPassword)) location.href = link.href;
  }));
  const listForm = app.querySelector("[data-list]");
  listForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    await api("/account/list", { method: "POST", body: { listId: Number(listForm.querySelector("select").value) } });
    listForm.querySelector("[data-list-ok]").textContent = "✓ Saved";
  });
  const emailForm = app.querySelector("[data-email]");
  emailForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = app.querySelector("[data-email-err]"), ok = app.querySelector("[data-email-ok]");
    err.textContent = ""; ok.textContent = "";
    try {
      const done = await withReauth(si.hasPassword, () => api("/account/email", { method: "POST", body: { email: emailForm.querySelector("#em").value } }));
      if (done) ok.textContent = "✓ We’ve sent a link to confirm it — check your inbox (and spam folder).";
    } catch (x) { err.textContent = x.message; }
  });
  app.querySelector("[data-email-remove]")?.addEventListener("click", async () => {
    try {
      if (await withReauth(si.hasPassword, () => api("/account/email", { method: "POST", body: { email: "" } }))) await renderAccount();
    } catch (x) { app.querySelector("[data-email-err]").textContent = x.message; }
  });
  app.querySelector("[data-delete]")?.addEventListener("click", () => formSheet({
    title: "Delete your account?",
    danger: true,
    body: `<p class="sub" style="margin:0">Your account and all your practice history will be deleted for good. This can’t be undone.</p>
      ${si.hasPassword ? `<div><label class="field" for="del-pw">Type your password to confirm</label><input id="del-pw" type="password" autocomplete="current-password"></div>`
        : a.recentSignIn ? "" : `<p class="check warn">For your security, sign out and back in first, then delete your account within 15 minutes.</p>`}`,
    submit: "Delete my account",
    onSubmit: async (f) => {
      await api("/account/delete", { method: "POST", body: { password: f.querySelector("#del-pw")?.value ?? "" } });
      track("Account deleted");
      user = null;
      sheet.close();
      location.href = "/";
    },
  }));
  const form = document.getElementById("pw");
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const $ = (id) => document.getElementById(id);
    $("pw-err").textContent = "";
    $("pw-ok").textContent = "";
    if ($("pw-new").value !== $("pw-again").value) { $("pw-err").textContent = "The new passwords don’t match"; return; }
    const btn = form.querySelector("button");
    btn.disabled = true;
    try {
      await api("/account/password", { method: "POST", body: { current: $("pw-cur")?.value ?? "", password: $("pw-new").value } });
      form.reset();
      if (!si.hasPassword) return await renderAccount();
      $("pw-ok").textContent = "✓ Password changed";
    } catch (err) { $("pw-err").textContent = err.message; }
    btn.disabled = false;
  });
}

// ---------- Admin ----------
function ocrNotice(ocr) {
  if (!ocr) return `<div class="card notice"><span>OCR’s site hasn’t been checked for new word lists yet.</span><button class="btn secondary sm" data-ocr>Check now</button></div>`;
  const fresh = ocr.files.filter((f) => !f.listId && f.title);
  const when = `Checked ${esc(relDay(ocr.checkedAt).toLowerCase())}`;
  if (ocr.error) return `<div class="card notice warn"><span>⚠ Couldn’t check OCR’s site: ${esc(ocr.error)}. ${when}.</span><button class="btn secondary sm" data-ocr>Try again</button></div>`;
  if (fresh.length) return `<div class="card notice new"><span><b>New on OCR’s site:</b> ${fresh.map((f) => esc(f.title)).join("; ")}</span>
    <span class="row"><button class="btn sm" data-import-ocr>Import it</button><button class="btn ghost sm" data-ocr>Check again</button></span></div>`;
  return `<div class="card notice"><span>✓ Every word list on OCR’s site has been imported. ${when}; checked again every Monday.</span><button class="btn ghost sm" data-ocr>Check now</button></div>`;
}
function bindOcr(root, after, ocr) {
  root.querySelectorAll("[data-import-ocr]").forEach((b) => b.addEventListener("click", () => importSheet(ocr)));
  root.querySelectorAll("[data-ocr]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    b.textContent = "Checking…";
    try { await api("/admin/ocr-check", { method: "POST", body: {} }); await after(); }
    catch (err) { b.textContent = err.message; }
  }));
}

async function renderAdmin() {
  const { totals: t, activity, teachers, lists, ocr } = await api("/admin/overview");
  const byDay = new Map(activity.map((a) => [a.day, a]));
  const days = [];
  for (let i = 27; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    days.push({ d, ...(byDay.get(d) ?? { rounds: 0, people: 0, correct: 0, questions: 0 }) });
  }
  const maxRounds = Math.max(4, ...days.map((d) => d.rounds));
  app.innerHTML = `
    <div class="fade-in">
    <div class="page-head"><div><p class="eyebrow">Running the service</p><h1>Overview</h1>
      <p class="sub">${plural(t.teachers, "teacher")} · ${plural(t.students, "student")} · ${plural(t.classes, "class", "classes")} · ${t.newAccounts7} new accounts this week</p></div></div>
    ${ocrNotice(ocr)}
    <div class="tiles">
      <div class="tile"><div class="v">${t.active7}<span class="of"> / ${t.students}</span></div><div class="l">Students practised this week</div></div>
      <div class="tile"><div class="v">${t.rounds7}</div><div class="l">Rounds this week</div></div>
      <div class="tile"><div class="v">${t.answers7}</div><div class="l">Answers this week</div></div>
      <div class="tile"><div class="v">${t.answers}</div><div class="l">Answers ever</div></div>
    </div>
    <div class="section card">
      <div class="section-head"><h2>Activity</h2><span class="muted">rounds per day, everyone, last 4 weeks</span></div>
      <div class="chart" id="activity"></div>
    </div>
    <div class="section">
      <div class="section-head"><h2>Teachers</h2><span class="muted">Select a teacher to see their accounts</span></div>
      ${teachers.length ? `<div class="card flush"><div class="table-wrap"><table>
        <thead><tr><th scope="col">Teacher</th><th scope="col">Classes</th><th scope="col">Students</th><th scope="col">Practised this week</th><th scope="col">Rounds this week</th><th scope="col">Last activity</th><th scope="col">Joined</th></tr></thead>
        <tbody>${teachers.map((x) => `
          <tr class="clickable" data-teacher="${x.id}" tabindex="0">
            <td><b>${esc(x.displayName)}</b><br><span class="muted">${esc(x.username)}</span></td>
            <td class="num">${x.classes}</td><td class="num">${x.students}</td>
            <td class="num">${x.active7}${x.students ? ` <span class="muted">/ ${x.students}</span>` : ""}</td>
            <td class="num">${x.rounds7}</td><td>${esc(relDay(x.lastActive))}</td><td>${esc(fmtDate(x.createdAt))}</td>
          </tr>`).join("")}</tbody></table></div></div>` : `<div class="card empty">No teachers yet.</div>`}
    </div>
    <div class="section">
      <div class="section-head"><h2>Word lists</h2><a href="#/admin/lists">Manage →</a></div>
      <div class="card flush"><table>
        <tbody>${lists.map((l) => `<tr class="clickable" data-href="#/admin/list/${l.id}"><td><b>${esc(l.name)}</b></td>
          <td>${l.status === "draft" ? `<span class="tag-self">draft${l.toReview ? ` · ${l.toReview} to check` : ""}</span>` : "published"}</td>
          <td class="num">${l.words} words</td><td class="num">${plural(l.classes, "class", "classes")}</td></tr>`).join("")}</tbody></table></div>
    </div>
    </div>`;
  bindRowLinks(app);
  bindOcr(app, renderAdmin, ocr);
  app.querySelectorAll("tr[data-teacher]").forEach((tr) => {
    const open = () => { saveState("adminAccounts", { q: "", role: "", teacher: Number(tr.dataset.teacher) }); location.hash = "#/admin/accounts"; };
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
  });
  const step = Math.ceil(maxRounds / 4);
  columnChart(document.getElementById("activity"), days.map((d) => ({
    v: d.rounds,
    axis: fmtDate(d.d),
    tip: [`${plural(d.rounds, "round")} · ${plural(d.people, "person", "people")}`,
      `${new Date(d.d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}${d.questions ? ` · ${pct(d.correct / d.questions)} correct` : ""}`],
  })), { max: step * 4, ticks: [0, step * 2, step * 4], fmt: (v) => String(v), label: "Rounds per day for the last four weeks" });
}

// ---------- Admin: usage ----------
const FREQUENCY = [
  ["most", "Most days", "3 or more days a week"],
  ["weekly", "Every week", "1–2 days a week"],
  ["some", "Now and then", "less than weekly"],
  ["none", "Not in this period", "no visits"],
];
function frequency(p, days) {
  if (!p.daysActive) return "none";
  const perWeek = p.daysActive / (days / 7);
  return perWeek >= 3 ? "most" : perWeek >= 1 ? "weekly" : "some";
}
const fmtMinutes = (m) => { m = Math.round(m); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`; };

/** Which days in the period someone was active: one cell a day, or one a week for long periods (shaded by days). */
function activityStrip(p, from, days) {
  const on = new Set(p.active);
  const dayAt = (i) => new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10);
  if (days <= 31) {
    const cells = Array.from({ length: days }, (_, i) => `<i class="${on.has(dayAt(i)) ? "on" : ""}"></i>`).join("");
    return `<span class="strip" aria-label="Active ${p.daysActive} of ${days} days">${cells}</span>`;
  }
  const weeks = Math.ceil(days / 7);
  const cells = Array.from({ length: weeks }, (_, w) => {
    let n = 0;
    for (let d = w * 7; d < Math.min(days, w * 7 + 7); d++) if (on.has(dayAt(d))) n++;
    return `<i class="${n >= 5 ? "l3" : n >= 3 ? "l2" : n ? "l1" : ""}" title="${n} ${n === 1 ? "day" : "days"}"></i>`;
  }).join("");
  return `<span class="strip weeks" aria-label="Active ${p.daysActive} of ${days} days">${cells}</span>`;
}

async function renderAdminUsage() {
  const state = { days: 30, role: "", freq: "", q: "", sort: "days", ...loadState("adminUsage") };
  const data = await api(`/admin/usage?days=${state.days}`);
  const { days, from, daily, people } = data;
  const activePeople = people.filter((p) => p.daysActive > 0);
  const avgPerDay = daily.reduce((n, d) => n + d.students + d.teachers, 0) / days;
  const totalMinutes = people.reduce((n, p) => n + p.minutes, 0);
  const counts = Object.fromEntries(FREQUENCY.map(([k]) => [k, 0]));
  for (const p of people) counts[frequency(p, days)]++;
  const maxDaily = Math.max(4, ...daily.map((d) => d.students + d.teachers));

  app.innerHTML = `
    <div class="fade-in">
    <div class="page-head"><div><h1>Usage</h1>
      <p class="sub">Who is using the site, and how often. Visits are counted from 7 Oct 2026; before that, from finished rounds.</p></div></div>
    <div class="usage-bar"><span class="muted">Show the last</span>
      <fieldset class="seg joined" aria-label="Period">${seg("udays", [[7, "7 days"], [30, "30 days"], [90, "90 days"]], days)}</fieldset></div>
    <div class="tiles" style="margin-top:0">
      <div class="tile"><div class="v">${activePeople.length}<span class="of"> / ${people.length}</span></div><div class="l">People active</div></div>
      <div class="tile"><div class="v">${avgPerDay.toFixed(avgPerDay < 10 ? 1 : 0)}</div><div class="l">Active on an average day</div></div>
      <div class="tile"><div class="v">${people.reduce((n, p) => n + p.visits, 0)}</div><div class="l">Visits</div></div>
      <div class="tile"><div class="v">${fmtMinutes(totalMinutes)}</div><div class="l">Practising (${people.reduce((n, p) => n + p.rounds, 0)} rounds)</div></div>
    </div>
    <div class="section card">
      <div class="section-head"><h2>People active each day</h2><span class="muted">students and teachers, last ${days} days</span></div>
      <div class="chart" id="uchart"></div>
    </div>
    <div class="section">
      <div class="section-head"><h2>How often people come back</h2><span class="muted">select one to filter the list</span></div>
      <div class="freq" role="group" aria-label="Filter by how often">${FREQUENCY.map(([k, label, hint]) => `
        <button class="freq-card ${k}" data-freq="${k}" aria-pressed="${state.freq === k}">
          <span class="n">${counts[k]}</span><span class="t">${label}</span><span class="h">${hint}</span></button>`).join("")}</div>
    </div>
    <div class="section">
      <div class="toolbar">
        <fieldset class="seg" aria-label="Who">${seg("urole", [["", "Everyone"], ["student", "Students"], ["teacher", "Teachers"]], state.role)}</fieldset>
        <input class="search" type="search" id="uq" placeholder="Search names" value="${esc(state.q)}" aria-label="Search people">
      </div>
      <div id="ubody"></div>
    </div>
    </div>`;

  const step = Math.ceil(maxDaily / 4);
  columnChart(document.getElementById("uchart"), daily.map((d) => ({
    v: d.students + d.teachers,
    axis: fmtDate(d.day),
    tip: [plural(d.students + d.teachers, "person", "people"),
      `${new Date(d.day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} · ${plural(d.students, "student")}, ${plural(d.teachers, "teacher")} · ${plural(d.rounds, "round")}`],
  })), { max: step * 4, ticks: [0, step * 2, step * 4], fmt: (v) => String(v), label: `People active each day, last ${days} days` });

  const SORTS = {
    name: (a, b) => a.displayName.localeCompare(b.displayName),
    days: (a, b) => b.daysActive - a.daysActive || (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""),
    visits: (a, b) => b.visits - a.visits,
    rounds: (a, b) => b.rounds - a.rounds,
    minutes: (a, b) => b.minutes - a.minutes,
    last: (a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""),
  };
  const draw = () => {
    saveState("adminUsage", state);
    app.querySelectorAll("[data-freq]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.freq === state.freq)));
    const q = state.q.trim().toLowerCase();
    const rows = people
      .filter((p) => (!state.role || p.role === state.role) && (!state.freq || frequency(p, days) === state.freq)
        && (!q || p.displayName.toLowerCase().includes(q) || p.username.toLowerCase().includes(q)))
      .sort(SORTS[state.sort] ?? SORTS.days);
    const th = (key, label) => `<th scope="col" aria-sort="${state.sort === key ? "descending" : "none"}"><button data-sort="${key}">${label}${state.sort === key ? " ↓" : ""}</button></th>`;
    document.getElementById("ubody").innerHTML = `
      <div class="card flush"><div class="table-wrap"><table class="usage">
        <thead><tr>${th("name", "Name")}<th scope="col">Teacher · class</th>${th("days", "Days active")}${th("visits", "Visits")}${th("rounds", "Rounds")}${th("minutes", "Practising")}<th scope="col">Correct</th>${th("last", "Last seen")}</tr></thead>
        <tbody>${rows.map((p) => `
          <tr>
            <td><b>${esc(p.displayName)}</b> ${p.role === "teacher" ? `<span class="tag-edited">${p.isAdmin ? "admin" : "teacher"}</span>` : ""}<br><span class="muted mono">${esc(p.username)}</span></td>
            <td>${p.role === "teacher" ? `<span class="muted">—</span>` : p.teacherName ? `${esc(p.teacherName)}${p.className ? ` <span class="muted">· ${esc(p.className)}</span>` : ""}` : `<span class="muted">Independent</span>`}</td>
            <td>${activityStrip(p, from, days)}<div class="mini-cap">${p.daysActive} of ${days} days</div></td>
            <td class="num">${p.visits}</td><td class="num">${p.rounds}</td><td class="num">${p.minutes ? fmtMinutes(p.minutes) : "–"}</td>
            <td class="num">${p.questions ? pct(p.correct / p.questions) : "–"}</td>
            <td>${esc(relDay(p.lastSeen))}</td>
          </tr>`).join("") || `<tr><td colspan="8" class="empty">Nobody matches.</td></tr>`}</tbody></table></div></div>
      <p class="hint">${plural(rows.length, "person", "people")} shown. A visit is a spell of using the site; coming back after 30 minutes away counts as a new one.
        Practising is time in finished rounds (at most ${30} minutes a round).</p>`;
    document.querySelectorAll("#ubody th button").forEach((b) => b.addEventListener("click", () => { state.sort = b.dataset.sort; draw(); }));
  };
  app.querySelectorAll("[data-freq]").forEach((b) => b.addEventListener("click", () => { state.freq = state.freq === b.dataset.freq ? "" : b.dataset.freq; draw(); }));
  app.querySelector("fieldset[aria-label=Period]").addEventListener("change", (e) => { state.days = Number(e.target.value); saveState("adminUsage", state); renderAdminUsage(); });
  app.querySelector(".toolbar").addEventListener("change", (e) => { if (e.target.name === "urole") { state.role = e.target.value; draw(); } });
  document.getElementById("uq").addEventListener("input", (e) => { state.q = e.target.value; draw(); });
  draw();
}

async function renderAdminAccounts() {
  const state = { q: "", role: "", teacher: null, ...loadState("adminAccounts") };
  app.innerHTML = `
    <div class="fade-in">
    <div class="page-head"><div><h1>Accounts</h1>
      <p class="sub">Every teacher, student and admin on the site.</p></div>
      <button class="btn secondary" data-add-admin>+ Add an admin</button></div>
    <div class="toolbar">
      <fieldset class="seg" aria-label="Show">${seg("arole", [["", "Everyone"], ["teacher", "Teachers"], ["student", "Students"], ["independent", "Independent students"], ["admin", "Admins"]], state.role)}</fieldset>
      <input class="search" type="search" id="aq" placeholder="Search names or usernames" value="${esc(state.q)}" aria-label="Search accounts">
    </div>
    <div id="abody"><div class="card empty">Loading…</div></div>
    </div>`;
  let timer = null;
  const draw = async () => {
    saveState("adminAccounts", state);
    const qs = new URLSearchParams({ q: state.q, role: state.role, ...(state.teacher ? { teacher: state.teacher } : {}) });
    const { users } = await api(`/admin/users?${qs}`);
    const teacher = state.teacher && users.find((u) => u.id === state.teacher);
    document.getElementById("abody").innerHTML = `
      ${state.teacher ? `<p class="filter-chip">Showing ${teacher ? esc(teacher.displayName) : "one teacher"} and their students <button class="link" data-clear>Show everyone</button></p>` : ""}
      <div class="card flush"><div class="table-wrap"><table>
      <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Teacher · class</th><th scope="col">Last practised</th><th scope="col">Rounds</th><th scope="col">Joined</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${users.map((u) => `
        <tr data-id="${u.id}">
          <td><b>${esc(u.displayName)}</b><br><span class="muted mono">${esc(u.username)}</span>
            ${u.email ? `<br><span class="muted small-email">${esc(u.email)} ${u.emailConfirmed ? `<span class="ok-tick" title="Confirmed">✓</span>` : "(not confirmed yet)"}</span>` : ""}
            ${u.providers || !u.hasPassword ? `<br><span class="muted small-email">${[...(u.providers ?? "").split(" ").filter(Boolean).map((p) => ({ google: "Google", apple: "Apple" })[p]), ...(u.hasPassword ? [] : ["no password"])].join(" · ")}</span>` : ""}</td>
          <td>${u.isAdmin ? `<span class="tag-edited">Admin</span>` : u.role === "teacher" ? "Teacher" : `Student${u.ownAccount ? ` <span class="tag-edited">own account</span>` : ""}`}</td>
          <td>${u.isAdmin ? `<span class="muted">—</span>` : u.role === "teacher" ? `<span class="muted">${plural(u.students, "student")}</span>` : u.teacherName ? `${esc(u.teacherName)}${u.className ? ` <span class="muted">· ${esc(u.className)}</span>` : ""}` : `<span class="muted">Independent</span>`}</td>
          <td>${esc(relDay(u.lastActive))}</td><td class="num">${u.rounds}</td><td>${esc(fmtDate(u.createdAt))}</td>
          <td class="row-act">${u.id === user.id ? `<span class="muted">you</span>` : `
            <button class="btn ghost sm" data-act="password">Password</button>
            <button class="btn ghost sm" data-act="email">Email</button>
            <button class="btn ghost sm remove" data-act="delete">Delete</button>`}</td>
        </tr>`).join("") || `<tr><td colspan="7" class="empty">No accounts match.</td></tr>`}</tbody></table></div></div>
      <p class="hint">${plural(users.length, "account")} shown${users.length >= 500 ? " (the first 500 — search to narrow it down)" : ""}.</p>`;
    document.querySelector("[data-clear]")?.addEventListener("click", () => { state.teacher = null; draw(); });
    document.querySelectorAll("#abody tr[data-id] [data-act]").forEach((b) => b.addEventListener("click", () => {
      const u = users.find((x) => x.id === Number(b.closest("tr").dataset.id));
      adminActions[b.dataset.act](u, draw);
    }));
  };
  app.querySelector(".toolbar").addEventListener("change", (e) => { if (e.target.name === "arole") { state.role = e.target.value; draw(); } });
  app.querySelector("[data-add-admin]").addEventListener("click", () => addAdminSheet(draw));
  document.getElementById("aq").addEventListener("input", (e) => { state.q = e.target.value; clearTimeout(timer); timer = setTimeout(draw, 250); });
  await draw();
}

const adminActions = {
  password: (u, after) => formSheet({
    eyebrow: u.displayName,
    title: "Set a new password",
    body: `<div><label class="field" for="u-pass">New password</label>
      <input id="u-pass" type="text" class="mono" value="${esc(suggestPassword())}" ${NO_AUTOFILL}>
      <p class="hint">At least 6 characters. ${esc(u.displayName)} will be signed out everywhere.</p></div>`,
    submit: "Set password",
    onSubmit: async (form) => {
      const password = form.querySelector("#u-pass").value;
      await api(`/admin/users/${u.id}/password`, { method: "POST", body: { password } });
      showLoginDetails([{ ...u, password }], { title: `New password for ${u.displayName}`, intro: "Their new login details." });
    },
  }),
  email: (u, after) => formSheet({
    eyebrow: u.displayName,
    title: u.email ? "Change email" : "Add an email",
    body: `<p class="sub" style="margin:0">We’ll send a link to confirm it. It’s used for signing in and password resets only once ${esc(u.displayName)} follows that link.</p>
      <div><label class="field" for="u-email">Email</label><input id="u-email" type="email" value="${esc(u.email ?? "")}" ${NO_AUTOFILL}>
        <p class="hint">Leave it empty and save to remove the email.</p></div>`,
    submit: "Save",
    onSubmit: async (form) => {
      await api(`/admin/users/${u.id}/email`, { method: "POST", body: { email: form.querySelector("#u-email").value } });
      sheet.close();
      await after();
    },
  }),
  delete: (u, after) => formSheet({
    eyebrow: u.displayName,
    title: "Delete this account?",
    danger: true,
    body: `<p class="sub" style="margin:0">${u.role === "teacher"
      ? u.isAdmin ? `This deletes the admin account for ${esc(u.displayName)}. Nothing else is affected.`
      : `This deletes ${esc(u.displayName)}, their classes and <b>all ${plural(u.students, "student")}</b> with every result. It can’t be undone.`
      : `This deletes ${esc(u.displayName)} and all of their practice history. It can’t be undone.`}</p>
      <div><label class="field" for="u-confirm">Type <b class="mono">${esc(u.username)}</b> to confirm</label>
        <input id="u-confirm" type="text" class="mono" autocapitalize="none" spellcheck="false" ${NO_AUTOFILL}></div>`,
    submit: "Delete account",
    onSubmit: async (form) => {
      await api(`/admin/users/${u.id}/delete`, { method: "POST", body: { confirm: form.querySelector("#u-confirm").value } });
      sheet.close();
      await after();
    },
  }),
};

/** A separate login for someone else who runs the service. */
function addAdminSheet(after) {
  formSheet({
    title: "Add an admin",
    body: `<p class="sub" style="margin:0">Admins run the service: they see usage, manage every account and import word lists.
        They don’t have classes. Teachers should sign up as teachers instead.</p>
      <div><label class="field" for="ad-name">Name</label><input id="ad-name" type="text" maxlength="60" ${NO_AUTOFILL}></div>
      <div><label class="field" for="ad-user">Username</label><input id="ad-user" type="text" class="mono" autocapitalize="none" spellcheck="false" placeholder="e.g. their email address" ${NO_AUTOFILL}></div>
      <div><label class="field" for="ad-pass">Password</label><input id="ad-pass" type="text" class="mono" value="${esc(suggestPassword() + suggestPassword())}" ${NO_AUTOFILL}>
        <p class="hint">They can change it once they’ve signed in.</p></div>`,
    submit: "Add admin",
    onSubmit: async (f) => {
      const person = { displayName: f.querySelector("#ad-name").value.trim(), username: f.querySelector("#ad-user").value.trim(), password: f.querySelector("#ad-pass").value };
      await api("/admin/admins", { method: "POST", body: person });
      showLoginDetails([person], { title: `${person.displayName} is now an admin`, intro: "Their login details.", after });
    },
  });
}

async function renderAdminLists() {
  const [{ lists }, { ocr }] = await Promise.all([api("/admin/lists"), api("/admin/overview")]);
  app.innerHTML = `
    <div class="fade-in">
    <div class="page-head"><div><h1>Word lists</h1>
      <p class="sub">Teachers choose one of the published lists when they create a class.</p></div>
      <button class="btn" data-import>+ Import a list</button></div>
    ${ocrNotice(ocr)}
    <div class="card flush"><div class="table-wrap"><table>
      <thead><tr><th scope="col">List</th><th scope="col">Status</th><th scope="col">Words</th><th scope="col">Classes using it</th><th scope="col">Added</th></tr></thead>
      <tbody>${lists.map((l) => `
        <tr class="clickable" data-href="#/admin/list/${l.id}" tabindex="0">
          <td><b>${esc(l.name)}</b><br><span class="muted">${esc(l.title)}</span></td>
          <td>${l.status === "draft" ? `<span class="tag-self">Draft${l.toReview ? ` · ${l.toReview} to check` : " · ready to publish"}</span>` : "Published"}</td>
          <td class="num">${l.words}</td><td class="num">${l.classes}</td><td>${esc(fmtDate(l.publishedAt ?? l.createdAt))}</td>
        </tr>`).join("")}</tbody></table></div></div>
    </div>`;
  bindRowLinks(app);
  bindOcr(app, renderAdminLists, ocr);
  app.querySelector("[data-import]").addEventListener("click", () => importSheet(ocr));
}

function importSheet(ocr) {
  const fresh = (ocr?.files ?? []).filter((f) => !f.listId && f.title);
  formSheet({
    title: "Import a word list",
    wide: true,
    body: `
      <p class="sub" style="margin:0">Use OCR’s Defined Vocabulary List spreadsheet (.xlsx). It’s checked word by word and saved as a
        draft for you to review — nothing reaches teachers until you publish it.</p>
      ${fresh.length ? `<fieldset class="pick"><legend class="field">Found on OCR’s site</legend>${fresh.map((f, i) => `
        <label class="confirm"><input type="radio" name="src" value="${esc(f.url)}" ${i === 0 ? "checked" : ""}> ${esc(f.title)}</label>`).join("")}
        <label class="confirm"><input type="radio" name="src" value=""> Another file</label></fieldset>` : ""}
      <div data-other ${fresh.length ? "hidden" : ""}>
        <div><label class="field" for="i-url">Link to the spreadsheet</label>
          <input id="i-url" type="text" placeholder="https://www.ocr.org.uk/Images/….xlsx" ${NO_AUTOFILL}></div>
        <div style="margin-top:14px"><label class="field" for="i-file">…or upload it</label><input id="i-file" type="file" accept=".xlsx"></div>
      </div>`,
    submit: "Import",
    onSubmit: async (form) => {
      const picked = form.querySelector("input[name=src]:checked")?.value;
      const file = form.querySelector("#i-file").files[0];
      let body;
      if (picked) body = { url: picked };
      else if (file) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        body = { file: btoa(bin) };
      } else if (form.querySelector("#i-url").value.trim()) body = { url: form.querySelector("#i-url").value.trim() };
      else throw new Error("Choose a file, or paste a link");
      const btn = form.querySelector("[type=submit]");
      btn.textContent = "Importing…";
      try {
        const { id } = await api("/admin/lists/import", { method: "POST", body });
        sheet.close();
        location.hash = `#/admin/list/${id}`;
      } catch (err) {
        btn.textContent = "Import";
        if (err.data?.listId) { sheet.close(); location.hash = `#/admin/list/${err.data.listId}`; return; }
        throw err;
      }
    },
  });
  sheet.querySelectorAll("input[name=src]").forEach((r) => r.addEventListener("change", () => {
    sheet.querySelector("[data-other]").hidden = Boolean(sheet.querySelector("input[name=src]:checked").value);
  }));
}

const entryNeedsReview = (e) => !e.exclude && (e.errors.length > 0 || (e.warnings.length > 0 && !e.accepted));
function entryStatus(e) {
  if (e.exclude) return `<span class="chip muted-chip">Left out</span>`;
  const chips = [];
  if (e.errors.length) chips.push(`<span class="chip err">✗ ${esc(e.errors[0])}</span>`);
  else if (e.warnings.length) chips.push(e.accepted ? `<span class="chip ok">✓ Checked</span>` : `<span class="chip warn">⚠ ${esc(e.warnings[0])}</span>`);
  if (e.fixes.length) chips.push(`<span class="chip info" title="${esc(e.fixes.join("; "))}">Repaired</span>`);
  if (!e.existing) chips.push(`<span class="chip new">New word</span>`);
  return chips.join(" ");
}

async function renderAdminList(id) {
  const { list, entries } = await api(`/admin/lists/${id}`);
  const draft = list.status === "draft";
  const live = entries.filter((e) => !e.exclude);
  const toReview = live.filter(entryNeedsReview);
  const state = { show: toReview.length ? "review" : "all", q: "", ...loadState(`adminList:${id}`) };
  const FILTERS = {
    review: ["To check", entryNeedsReview],
    repaired: ["Repaired", (e) => e.fixes.length > 0],
    new: ["New words", (e) => !e.existing && !e.exclude],
    out: ["Left out", (e) => e.exclude],
    all: ["All", () => true],
  };
  app.innerHTML = `
    <div class="fade-in">
    <a class="back" href="#/admin/lists">← Word lists</a>
    <div class="page-head">
      <div><p class="eyebrow">${draft ? "Draft word list" : "Published word list"}</p><h1>${esc(list.name)}</h1>
        <p class="sub">${esc(list.title)}${list.sourceUrl ? ` · <a href="${esc(list.sourceUrl)}" rel="noopener">source</a>` : ""}${list.classes ? ` · used by ${plural(list.classes, "class", "classes")}` : ""}</p></div>
      <div class="row">
        <button class="btn secondary" data-rename>Rename</button>
        ${list.classes ? "" : `<button class="btn danger" data-delete>${draft ? "Discard draft" : "Delete list"}</button>`}
        ${draft ? `<button class="btn" data-publish ${toReview.length ? "disabled" : ""}>${toReview.length ? `Check ${plural(toReview.length, "word")} first` : "Publish"}</button>` : ""}
      </div>
    </div>
    <div class="tiles" style="margin-top:0">
      <div class="tile"><div class="v">${live.length}</div><div class="l">Words</div></div>
      <div class="tile"><div class="v">${live.filter((e) => e.existing).length}</div><div class="l">Already in use (progress carries over)</div></div>
      <div class="tile"><div class="v">${live.filter((e) => !e.existing).length}</div><div class="l">New words</div></div>
      <div class="tile"><div class="v">${draft ? toReview.length : live.filter((e) => e.fixes.length).length}</div><div class="l">${draft ? "To check" : "Repaired on import"}</div></div>
    </div>
    ${draft ? `<p class="hint">Rows marked <b>Repaired</b> were fixed automatically (encoding faults, and mistakes already found in OCR’s earlier lists).
      <b>To check</b> means the Greek broke an accent or breathing rule: correct it, confirm it’s right, or leave the word out.</p>` : ""}
    <div class="toolbar section">
      <fieldset class="seg" aria-label="Show">${seg("lshow", Object.entries(FILTERS).map(([k, [label, f]]) => [k, `${label} (${entries.filter(f).length})`]), state.show)}</fieldset>
      <input class="search" type="search" id="lq" placeholder="Search Greek or English" value="${esc(state.q)}" aria-label="Search words">
    </div>
    <div id="lbody"></div>
    </div>`;
  const draw = () => {
    saveState(`adminList:${id}`, state);
    const q = state.q.trim();
    const rows = entries.filter(FILTERS[state.show]?.[1] ?? (() => true))
      .filter((e) => !q || fold(e.greek).includes(fold(q)) || e.english.toLowerCase().includes(q.toLowerCase()));
    document.getElementById("lbody").innerHTML = `<div class="card flush"><div class="table-wrap"><table>
      <thead><tr><th scope="col">Row</th><th scope="col">Greek</th><th scope="col">Meaning</th><th scope="col">Type</th><th scope="col">Status</th></tr></thead>
      <tbody>${rows.map((e) => `
        <tr class="${draft ? "clickable" : ""} ${e.exclude ? "dimmed" : ""}" data-row="${e.row}" tabindex="${draft ? 0 : -1}">
          <td class="num muted">${e.row}</td><td>${greek(e.greek)}</td><td>${esc(e.english)}</td>
          <td class="muted">${esc(POS_SINGULAR[e.pos] ?? e.pos)}</td><td>${entryStatus(e)}</td>
        </tr>`).join("") || `<tr><td colspan="5" class="empty">${state.show === "review" ? "Nothing left to check." : "No words match."}</td></tr>`}</tbody></table></div></div>`;
    if (!draft) return;
    document.querySelectorAll("#lbody tr[data-row]").forEach((tr) => {
      const e = entries.find((x) => x.row === Number(tr.dataset.row));
      tr.addEventListener("click", () => entrySheet(list, e));
      tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter") entrySheet(list, e); });
    });
  };
  app.querySelector(".toolbar").addEventListener("change", (e) => { if (e.target.name === "lshow") { state.show = e.target.value; draw(); } });
  document.getElementById("lq").addEventListener("input", (e) => { state.q = e.target.value; draw(); });
  draw();

  app.querySelector("[data-rename]").addEventListener("click", () => formSheet({
    title: "Rename word list",
    body: `<div><label class="field" for="l-name">Name teachers see</label><input id="l-name" type="text" maxlength="80" value="${esc(list.name)}">
      <p class="hint">Say which exams it’s for, e.g. “OCR GCSE — exams from summer 2028”.</p></div>`,
    submit: "Save",
    onSubmit: async (form) => { await api(`/admin/lists/${id}`, { method: "PATCH", body: { name: form.querySelector("#l-name").value } }); await router(); },
  }));
  app.querySelector("[data-delete]")?.addEventListener("click", () => formSheet({
    title: draft ? "Discard this draft?" : "Delete this list?",
    danger: true,
    body: `<p class="sub" style="margin:0">${draft ? "The imported rows and your checks are thrown away. You can import the file again later."
      : "Teachers will no longer be able to choose it. No class uses it, and students’ progress isn’t affected."}</p>`,
    submit: draft ? "Discard draft" : "Delete list",
    onSubmit: async () => { await api(`/admin/lists/${id}`, { method: "DELETE" }); sheet.close(); location.hash = "#/admin/lists"; },
  }));
  app.querySelector("[data-publish]")?.addEventListener("click", () => formSheet({
    title: "Publish this word list?",
    body: `<p class="sub" style="margin:0">Teachers will be able to choose <b>${esc(list.name)}</b> when they create or copy a class.
      ${plural(live.length, "word")}: ${live.filter((e) => e.existing).length} already in use (students keep their progress on those) and ${live.filter((e) => !e.existing).length} new.</p>`,
    submit: "Publish",
    onSubmit: async () => { await api(`/admin/lists/${id}/publish`, { method: "POST", body: {} }); await router(); },
  }));
}

function entrySheet(list, e) {
  const form = formSheet({
    eyebrow: `${list.name} · row ${e.row}`,
    title: "Check this word",
    wide: true,
    body: `
      <p class="hint" style="margin:0">In OCR’s spreadsheet: ${greek(e.source)}</p>
      ${e.fixes.map((f) => `<p class="check info">Repaired: ${esc(f)}</p>`).join("")}
      ${e.errors.map((x) => `<p class="check err">✗ ${esc(x)}</p>`).join("")}
      ${e.warnings.map((x) => `<p class="check warn">⚠ ${esc(x)}</p>`).join("")}
      <div><label class="field" for="x-greek">Greek</label><input id="x-greek" class="greek-input" lang="grc" type="text" value="${esc(e.greek)}" ${NO_AUTOFILL}></div>
      <div><label class="field" for="x-english">English meaning</label><input id="x-english" type="text" value="${esc(e.english)}" ${NO_AUTOFILL}></div>
      <div><label class="field" for="x-pos">Word type</label><select id="x-pos">${Object.entries(POS_SINGULAR).map(([k, l]) => `<option value="${k}" ${e.pos === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      ${e.warnings.length ? `<label class="confirm"><input type="checkbox" id="x-accept" ${e.accepted ? "checked" : ""}> I’ve checked: the Greek is right as it is</label>` : ""}
      <label class="confirm"><input type="checkbox" id="x-exclude" ${e.exclude ? "checked" : ""}> Leave this word out of the list</label>`,
    submit: "Save",
    onSubmit: async (f) => {
      const body = { greek: f.querySelector("#x-greek").value, english: f.querySelector("#x-english").value, pos: f.querySelector("#x-pos").value,
        exclude: f.querySelector("#x-exclude").checked };
      if (f.querySelector("#x-accept")) body.accepted = f.querySelector("#x-accept").checked;
      const { entry } = await api(`/admin/lists/${list.id}/entries/${e.row}`, { method: "PUT", body });
      if (entryNeedsReview(entry) && !(entry.greek === e.greek && entry.english === e.english)) {
        // Edited, but the new Greek still breaks a rule: show the fresh checks.
        Object.assign(e, entry);
        entrySheet(list, e);
        return;
      }
      await router();
    },
  });
  form.querySelector("#x-greek").focus();
}

// ---------- Router ----------
/** Which nav tab a route belongs to. */
function navTarget(route, sub) {
  if (isAdmin()) return route === "admin" && sub ? `#/admin/${sub === "list" ? "lists" : sub}` : "#/";
  if (!isTeacher()) return `#/${route}`;
  if (route === "vocab") return "#/vocab";
  if (["practise", "heatmap", "history", "round", "quiz"].includes(route)) return "#/practise";
  return "#/";
}

function setChrome(route, sub) {
  const signedIn = !!user;
  document.getElementById("nav").hidden = !signedIn;
  document.getElementById("user").hidden = !signedIn;
  document.querySelectorAll("#nav [data-teacher]").forEach((a) => (a.hidden = !isTeacher() || isAdmin()));
  document.querySelectorAll("#nav [data-student]").forEach((a) => (a.hidden = isTeacher()));
  document.querySelectorAll("#nav [data-admin]").forEach((a) => (a.hidden = !isAdmin()));
  const avatar = document.getElementById("avatar");
  if (signedIn) { avatar.href = "#/account"; avatar.title = "Your account"; avatar.removeAttribute("aria-hidden"); avatar.setAttribute("aria-label", "Your account"); }
  else { avatar.removeAttribute("href"); avatar.setAttribute("aria-hidden", "true"); }
  if (signedIn) document.getElementById("avatar").textContent = (user.displayName || user.username || "?").slice(0, 1).toUpperCase();
  document.body.classList.toggle("focus", route === "quiz");
  const target = navTarget(route, sub);
  for (const a of document.querySelectorAll("#nav a")) a.classList.toggle("active", !a.hidden && a.getAttribute("href") === target);
}

async function router() {
  onKey = null;
  hideTip();
  if (sheet.open) sheet.close();
  const [, route = "", a, b] = location.hash.split("/");
  const publicRoutes = ["login", "register", "student-signup", "forgot", "reset", "email", "email-signin", "email-link", "complete-signup", "choose-account", "signin-error"];
  if (!user && !publicRoutes.includes(route)) {
    try { ({ user } = await api("/me")); } catch { user = null; }
    if (!user) { location.hash = "#/login"; return; }
  }
  setChrome(route, a);
  trackPage(route, a);
  scrollTo(0, 0);
  try {
    if (route === "login") return await renderLogin("login");
    if (route === "signin-error") return await renderLogin("login", "", a ?? "failed");
    if (route === "email-signin") return await renderEmailSignin();
    if (route === "email-link" && a) return await renderEmailLink(a);
    if (route === "complete-signup" && a) return await renderCompleteSignup(a);
    if (route === "choose-account" && a) return await renderChooseAccount(a);
    if (route === "register") return await renderLogin("register");
    if (route === "student-signup") return await renderLogin("student");
    if (route === "forgot") return await renderLogin("forgot");
    if (route === "reset") return await renderLogin("reset", a ?? "");
    if (route === "account") return await renderAccount(a ?? "");
    if (route === "email") {
      // A plain request: api() would send a signed-out visitor to the login page.
      if (!user) { user = (await fetch("/api/me").then((r) => (r.ok ? r.json() : null)).catch(() => null))?.user ?? null; setChrome(route, a); }
      if (a === "confirm" && b) return renderEmailConfirm(b);
      return renderEmailResult(a);
    }
    if (!isAdmin() && route === "quiz") return renderQuiz();
    if (!isAdmin() && route === "round" && a) return await renderRound(a);
    if (!isAdmin() && route === "heatmap") return await renderHeatmap();
    if (isAdmin()) {
      if (route === "admin" && a === "usage") return await renderAdminUsage();
      if (route === "admin" && a === "accounts") return await renderAdminAccounts();
      if (route === "admin" && a === "lists") return await renderAdminLists();
      if (route === "admin" && a === "list" && b) return await renderAdminList(b);
      return await renderAdmin();
    }
    if (route === "history") return await renderHistory();
    if (isTeacher()) {
      if (route === "class" && a && b === "heatmap") return await renderClassHeatmap(a);
      if (route === "class" && a) return await renderClassPage(a);
      if (route === "student" && a) return await renderStudent(a);
      if (route === "review" && a) return await renderRound(a, { teacher: true });
      if (route === "vocab") return await renderVocab();
      if (route === "practise") return await renderHome();
      return await renderClasses();
    }
    return await renderHome();
  } catch (err) {
    app.innerHTML = `<div class="card empty"><p class="error">${esc(err.message)}</p><a href="#/">Back to start</a></div>`;
  }
}

document.addEventListener("keydown", (e) => onKey?.(e));
document.getElementById("logout").addEventListener("click", async () => {
  await api("/logout", { method: "POST" }).catch(() => {});
  user = null;
  quiz = null;
  location.hash = "#/login";
});
addEventListener("hashchange", router);
router();
