"use strict";

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const shortUser = (u) => (u || "").split("@")[0] || "someone";
let toastTimer;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3000); }

// Reading is public; changes go to /edit, which Cloudflare Access guards with a login.
const EDIT = "/edit/api";
let canEdit = false;
let editorUser = "", editorPlayer = null;

// Ping-pong players; keep in sync with app/players.py. NHL is only ever Mišo vs Marek.
const PLAYERS = { michal: "Mišo", marek: "Marek", mato: "Maťo", pali: "Pali", tono: "Tono" };
const PLAYER_IDS = Object.keys(PLAYERS);
// The ping-pong pair on screen: [red, blue].
let pair = ["michal", "marek"];
try {
  const p = JSON.parse(localStorage.getItem("pair") || "null");
  if (Array.isArray(p) && p.length === 2 && p[0] !== p[1] && p.every((x) => x in PLAYERS)) pair = p;
} catch { /* storage off */ }

async function api(method, url, body) {
  // "manual": when the Access login is missing or expired, Cloudflare answers with a redirect to its login page.
  const opts = { method, headers: {}, redirect: "manual" };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers["Content-Type"] = "application/json"; }
  const r = await fetch(url, opts);
  if (r.type === "opaqueredirect" || r.status === 401) {
    if (canEdit) { canEdit = false; applyLogin(); }
    const e = new Error("Your login has expired. Tap the person icon to log in again."); e.errors = [e.message]; throw e;
  }
  let data = null;
  try { data = await r.json(); } catch { /* empty body */ }
  if (!r.ok) {
    const d = data && data.detail;
    const errors = d && d.errors ? d.errors : [typeof d === "string" ? d : `Request failed (${r.status}).`];
    const e = new Error(errors.join(" ")); e.errors = errors; throw e;
  }
  return data;
}

// ---------- shared table pieces ----------
function row(label, a, b, lead) {
  const tr = el("tr");
  tr.append(el("td", "l" + (lead === "a" ? " lead" : ""), a), el("td", "c", label), el("td", "r" + (lead === "b" ? " lead" : ""), b));
  return tr;
}
function head(table) {
  const tr = el("tr");
  tr.append(el("th", "l", NAME.m), el("th", "", ""), el("th", "r", NAME.k));
  const thead = el("thead"); thead.append(tr); table.append(thead);
}
const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const fmtNum = (v, kind) => kind === "pct" ? v.toFixed(1) + "%" : kind === "time" ? fmtTime(v) : (Number.isInteger(v) ? String(v) : v.toFixed(1));
function totalsRow(tb, label, a, b, kind) { tb.append(row(label, fmtNum(a, kind), fmtNum(b, kind), a === b ? null : (a > b ? "a" : "b"))); }
function sheet(headEl, tbody, item, sport, extra) {
  const c = el("article", "sheet");
  c.id = `${sport}-card-${item.id}`;
  const t = el("table"); head(t); t.append(tbody);
  const scroll = el("div"); scroll.style.overflowX = "auto"; scroll.append(t);
  const foot = el("div", "sheet-foot");
  foot.append(el("span", "by", `added by ${shortUser(item.created_by)}`));
  if (extra) foot.append(extra);
  if (sport === "pingpong" && item.first_serve) foot.append(el("span", "muted", "● served first"));
  if (item.photo) { const a = el("a", "", "Photo"); a.href = `/photos/${item.photo}`; a.target = "_blank"; a.rel = "noopener"; foot.append(a); }
  if (canEdit) {
    // Ping-pong cards show the match turned to the pair on screen; edit the match as it was saved.
    const edit = el("button", "btn small", "Edit"); edit.type = "button"; edit.addEventListener("click", () => openEditor(sport, item.raw || item));
    const del = el("button", "btn small", "Delete"); del.type = "button";
    del.addEventListener("click", () => confirmDelete(foot, sport, item));
    foot.append(edit, del);
  }
  c.append(headEl, scroll, foot);
  return c;
}
function confirmDelete(foot, sport, item) {
  const keep = [...foot.children];
  const q = el("span", "", "Delete this for good?");
  const yes = el("button", "btn small danger", "Delete"); yes.type = "button";
  const no = el("button", "btn small", "Keep"); no.type = "button";
  no.addEventListener("click", () => foot.replaceChildren(...keep));
  yes.addEventListener("click", async () => {
    yes.disabled = true;
    try { await api("DELETE", `${EDIT}/${sport}/${item.id}`); toast("Deleted"); await load(sport); }
    catch (e) { toast(e.message); foot.replaceChildren(...keep); }
  });
  foot.replaceChildren(q, yes, no);
}
function headBlock(result, metaText, winner, badges) {
  const h = el("div", "sheet-head");
  const left = el("div"); left.append(el("span", "res", result));
  const right = el("div", "meta");
  right.append(el("span", "", metaText + " "));
  if (winner) right.append(el("span", "chip " + winner, NAME[winner] + " won"));
  h.append(left, right);
  if (badges && badges.length) {
    const b = el("div", "badges");
    for (const t of badges) b.append(el("span", "badge", t));
    h.append(b);
  }
  return h;
}

// ---------- NHL ----------
const STATS = [
  ["shots", "Total shots", "int"], ["hits", "Hits", "int"], ["toa", "Time on attack", "time"],
  ["passing", "Passing %", "pct"], ["faceoffs", "Faceoffs won", "int"], ["pim", "Penalty minutes", "time-low"],
  ["pp", "Powerplays", "pp"], ["ppMin", "Powerplay minutes", "time"], ["shg", "Shorthanded goals", "int"],
];
const secs = (t) => { const [m, s] = String(t).split(":").map(Number); return m * 60 + s; };
const ppGoals = (v) => Number(String(v).split("/")[0]);
const nhlVal = (kind, v) => kind.startsWith("time") ? secs(v) : kind === "pp" ? ppGoals(v) : Number(v);
function leader(kind, a, b) {
  const x = nhlVal(kind, a), y = nhlVal(kind, b);
  if (x === y || Number.isNaN(x) || Number.isNaN(y)) return null;
  return (x > y) !== (kind === "time-low") ? "a" : "b";
}
const nhlWon = (g) => g.michal.goals > g.marek.goals;
const nhlLabel = (g) => `<b>#${g.n}</b> · ${esc(g.michal.team)} ${g.michal.goals}:${g.marek.goals} ${esc(g.marek.team)} · ${nhlWon(g) ? "Mišo" : "Marek"} won`;
function nhlCard(g) {
  const mi = g.michal, ma = g.marek;
  const end = g.end_type !== "regulation" ? ` · ${g.end_type === "overtime" ? "OT" : "SO"}` : "";
  const tb = el("tbody");
  tb.append(row("Team", mi.team, ma.team, null));
  tb.append(row("Goals", String(mi.goals), String(ma.goals), leader("int", mi.goals, ma.goals)));
  for (const [k, label, kind] of STATS) tb.append(row(label.replace(" %", ""), kind === "pct" ? `${mi[k]}%` : String(mi[k]), kind === "pct" ? `${ma[k]}%` : String(ma[k]), leader(kind, mi[k], ma[k])));
  return sheet(headBlock(`${mi.team} ${mi.goals} : ${ma.goals} ${ma.team}`, `#${g.n} · ${g.played_on}${end}`, nhlWon(g) ? "m" : "k", nhlBadges(g)), tb, g, "nhl");
}
function nhlTotals(games) {
  const t = $("nhl-totals"); t.replaceChildren(); head(t);
  const n = games.length;
  const sum = (who, k, f = Number) => games.reduce((s, g) => s + f(g[who][k]), 0);
  const tb = el("tbody");
  totalsRow(tb, "Goals", sum("michal", "goals"), sum("marek", "goals"));
  totalsRow(tb, "Shots", sum("michal", "shots"), sum("marek", "shots"));
  totalsRow(tb, "Shots per game", sum("michal", "shots") / n, sum("marek", "shots") / n);
  totalsRow(tb, "Hits", sum("michal", "hits"), sum("marek", "hits"));
  totalsRow(tb, "Avg passing", sum("michal", "passing") / n, sum("marek", "passing") / n, "pct");
  totalsRow(tb, "Avg time on attack", sum("michal", "toa", secs) / n, sum("marek", "toa", secs) / n, "time");
  totalsRow(tb, "Faceoffs won", sum("michal", "faceoffs"), sum("marek", "faceoffs"));
  totalsRow(tb, "Powerplay goals", sum("michal", "pp", ppGoals), sum("marek", "pp", ppGoals));
  const ppOpp = (who) => games.reduce((s, g) => s + Number(String(g[who].pp).split("/")[1] || 0), 0);
  totalsRow(tb, "Shooting % (goals / shots)", pct1(sum("michal", "goals"), sum("michal", "shots")), pct1(sum("marek", "goals"), sum("marek", "shots")), "pct");
  totalsRow(tb, "Save % (shots stopped)", 100 - pct1(sum("marek", "goals"), sum("marek", "shots")), 100 - pct1(sum("michal", "goals"), sum("michal", "shots")), "pct");
  totalsRow(tb, "Powerplay %", pct1(sum("michal", "pp", ppGoals), ppOpp("michal")), pct1(sum("marek", "pp", ppGoals), ppOpp("marek")), "pct");
  t.append(tb);
}
function nhlBoard(games) {
  const m = games.filter(nhlWon).length;
  const gm = games.reduce((s, g) => s + g.michal.goals, 0), gk = games.reduce((s, g) => s + g.marek.goals, 0);
  return { a: m, b: games.length - m, sub: `goals ${gm} : ${gk}` };
}

// ---------- Ping-pong ----------
// A saved match: {player_a, player_b, sets: [[a, b], ...], first_serve}. First to 3 sets wins; the serve swaps every set.
// On screen a match is turned to the chosen pair (see ppPair): sets[i][0] is always the red player ("m"),
// sets[i][1] the blue one ("k"); mt.a / mt.b are their ids and mt.raw the match as saved.
const TARGET = 3;
function ppWins(mt) { return mt.sets.reduce((w, [m, k]) => (m > k ? w[0]++ : w[1]++, w), [0, 0]); }
function ppWinner(mt) { const [a, b] = ppWins(mt); return a >= TARGET ? "m" : b >= TARGET ? "k" : null; }
const serverOf = (mt, i) => !mt.first_serve ? null : ((i % 2 === 0) === (mt.first_serve === mt.a) ? "m" : "k");
const matchLabel = (mt) => { const [a, b] = ppWins(mt); return `<b>Match #${mt.n}</b> · ${esc(mt.played_on)} · sets ${a}:${b} · ${PLAYERS[ppWinner(mt) === "m" ? mt.a : mt.b]} won`; };
function ppPair(all) {
  const [L, R] = pair;
  return all
    .filter((mt) => (mt.player_a === L && mt.player_b === R) || (mt.player_a === R && mt.player_b === L))
    .map((mt, i) => ({ ...mt, raw: mt, n: i + 1, a: L, b: R, sets: mt.player_a === L ? mt.sets : mt.sets.map(([x, y]) => [y, x]) }));
}
function ppCard(mt) {
  const [a, b] = ppWins(mt), w = ppWinner(mt);
  const tb = el("tbody");
  mt.sets.forEach(([m, k], i) => {
    const srv = serverOf(mt, i);
    const tr = row(`Set ${i + 1}`, String(m), String(k), m === k ? null : (m > k ? "a" : "b"));
    if (srv) {
      // Dot on the inner side of the server's score: after the left score (left-aligned), before the right one
      // (right-aligned), so neither the scores nor the set labels move.
      const ball = el("span", "serve " + srv, "●"); ball.title = `${NAME[srv]} served first`; ball.setAttribute("aria-label", `${NAME[srv]} served first`);
      if (srv === "m") tr.children[0].append(ball); else tr.children[2].prepend(ball);
    }
    tb.append(tr);
  });
  const pa = mt.sets.reduce((s, x) => s + x[0], 0), pb = mt.sets.reduce((s, x) => s + x[1], 0);
  tb.append(row("Points", String(pa), String(pb), pa === pb ? null : (pa > pb ? "a" : "b")));
  const h = headBlock(`Sets ${a} : ${b}`, `Match #${mt.n} · ${mt.played_on}${w ? "" : ` · first to ${TARGET}, in progress`}`, w, ppBadges(mt));
  return sheet(h, tb, mt, "pingpong", eloChange(mt));
}
// "Elo +14 · −14" for the pair on screen, from the ratings worked out over every match.
function eloChange(mt) {
  const d = VIEWS.pingpong.elo && VIEWS.pingpong.elo.delta.get(mt.id);
  if (!d) return null;
  const box = el("span", "elo-change");
  box.title = "Change in Elo rating after this match";
  box.append(el("span", "muted", "Elo "));
  for (const [side, id] of [["m", mt.a], ["k", mt.b]]) {
    const v = d[id];
    box.append(el("span", "who " + side, `${NAME[side]} ${signedPlain(v)}`));
    if (side === "m") box.append(el("span", "muted", " · "));
  }
  return box;
}
function ppTotals(matches) {
  const t = $("pp-totals"); t.replaceChildren(); head(t);
  const tb = el("tbody");
  const done = matches.filter(ppWinner);
  totalsRow(tb, "Matches won", done.filter((m) => ppWinner(m) === "m").length, done.filter((m) => ppWinner(m) === "k").length);
  const sets = matches.flatMap((m) => m.sets);
  totalsRow(tb, "Sets won", sets.filter(([m, k]) => m > k).length, sets.filter(([m, k]) => k > m).length);
  totalsRow(tb, "Points won", sets.reduce((s, x) => s + x[0], 0), sets.reduce((s, x) => s + x[1], 0));
  const close = sets.filter(([m, k]) => Math.abs(m - k) === 2);
  totalsRow(tb, "Close sets won (by 2)", close.filter(([m, k]) => m > k).length, close.filter(([m, k]) => k > m).length);
  let ms = 0, mw = 0, ks = 0, kw = 0;
  for (const mt of matches) mt.sets.forEach(([m, k], i) => {
    const srv = serverOf(mt, i);
    if (srv === "m") { ms++; if (m > k) mw++; } else if (srv === "k") { ks++; if (k > m) kw++; }
  });
  tb.append(row("Sets won when serving first", `${mw} of ${ms}`, `${kw} of ${ks}`, null));
  t.append(tb);
}
function ppBoard(matches) {
  const done = matches.filter(ppWinner);
  const m = done.filter((x) => ppWinner(x) === "m").length;
  const sets = matches.flatMap((x) => x.sets);
  const sm = sets.filter(([a, b]) => a > b).length;
  return { a: m, b: done.length - m, sub: `sets ${sm} : ${sets.length - sm}` };
}
// Elo rating over every finished match, oldest first. Everyone starts at 1000; a 3:0 counts a bit more than a 3:2.
// K is larger for a player's first 10 matches so new players find their level quickly.
const ELO_START = 1000;
function ppElo(all) {
  const rating = Object.fromEntries(PLAYER_IDS.map((id) => [id, ELO_START]));
  const games = Object.fromEntries(PLAYER_IDS.map((id) => [id, 0]));
  const delta = new Map(); // match id -> {[player id]: change}
  for (const mt of all) {
    const w = ppWinner(mt), A = mt.player_a, B = mt.player_b;
    if (!w || !(A in rating) || !(B in rating)) continue;
    const [sa, sb] = ppWins(mt);
    const margin = { 0: 1.25, 1: 1.1, 2: 1 }[Math.min(sa, sb)];
    const expA = 1 / (1 + 10 ** ((rating[B] - rating[A]) / 400));
    const scoreA = w === "m" ? 1 : 0;
    const k = (id) => (games[id] < 10 ? 40 : 24) * margin;
    const dA = Math.round(k(A) * (scoreA - expA)), dB = Math.round(k(B) * ((1 - scoreA) - (1 - expA)));
    rating[A] += dA; rating[B] += dB; games[A]++; games[B]++;
    delta.set(mt.id, { [A]: dA, [B]: dB });
  }
  return { rating, delta };
}
const signedPlain = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n);
// Table columns: [key, label, class, tooltip, value used for sorting]. Tap a header to sort; tap again to flip.
const TABLE_COLS = [
  ["pl", "Player", "pl", "", (r) => PLAYERS[r.id]],
  ["elo", "Elo", "", "Rating: beating a stronger player gives more", (r, rt) => r.played ? rt[r.id] : -1],
  ["played", "P", "", "Matches played", (r) => r.played],
  ["won", "W", "", "Won", (r) => r.won],
  ["lost", "L", "", "Lost", (r) => r.played - r.won],
  ["pct", "Win %", "", "", (r) => r.played ? r.won / r.played : -1],
  ["sets", "Sets", "", "Sets won : lost (sorted by the difference)", (r) => r.sw - r.sl],
  ["form", "Form", "form-col", "Last 5, newest first (sorted by wins in them)", (r) => r.form.slice(-5).filter((f) => f.won).length],
];
const tableSort = { key: "pct", dir: -1 };
try { Object.assign(tableSort, JSON.parse(localStorage.getItem("tableSort") || "{}")); } catch { /* storage off */ }
function standingsTable(rows, rating) {
  const col = TABLE_COLS.find((c) => c[0] === tableSort.key) || TABLE_COLS[5];
  const val = col[4], pct = (r) => r.played ? r.won / r.played : -1;
  const cmp = (x, y) => { const a = val(x, rating), b = val(y, rating); return typeof a === "string" ? a.localeCompare(b) : a - b; };
  // Players without a finished match always go last; ties fall back to win %, then wins.
  const sorted = [...rows].sort((x, y) => (y.played > 0) - (x.played > 0) || tableSort.dir * cmp(x, y) || pct(y) - pct(x) || y.won - x.won || x.id.localeCompare(y.id));
  const t = el("table", "standings");
  const hr = el("tr");
  hr.append(el("th", "rank", "#"));
  for (const [key, txt, cls, title] of TABLE_COLS) {
    const th = el("th", cls + " sortable");
    const on = key === tableSort.key;
    th.setAttribute("aria-sort", on ? (tableSort.dir < 0 ? "descending" : "ascending") : "none");
    const b = el("button", "sort-btn" + (on ? " on" : ""), txt); b.type = "button";
    if (title) b.title = title;
    b.append(el("span", "arrow", on ? (tableSort.dir < 0 ? "▼" : "▲") : ""));
    b.addEventListener("click", () => {
      // Names start A→Z; numbers start with the biggest.
      if (on) tableSort.dir = -tableSort.dir; else { tableSort.key = key; tableSort.dir = key === "pl" ? 1 : -1; }
      try { localStorage.setItem("tableSort", JSON.stringify(tableSort)); } catch { /* storage off */ }
      standingsTable.redraw();
    });
    th.append(b); hr.append(th);
  }
  const thead = el("thead"); thead.append(hr); t.append(thead);
  const tb = el("tbody");
  sorted.forEach((r, i) => {
    const tr = el("tr", i === 0 && r.played ? "top" : "");
    // Every player in their own colour; the pair on screen is also marked with a dot.
    const name = el("td", "pl");
    const nm = el("span", "pl-name", PLAYERS[r.id]); nm.style.setProperty("--c", `var(--p-${r.id})`);
    name.append(nm);
    if (pair.includes(r.id)) { const dot = el("span", "on-screen", "●"); dot.style.color = `var(--p-${r.id})`; dot.title = "On the scoreboard"; name.append(dot); }
    const form = el("td", "form-col");
    const dots = el("span", "mini-dots");
    for (const { won, mt } of r.form.slice(-5).reverse()) {
      const opp = mt.player_a === r.id ? mt.player_b : mt.player_a;
      const b = el("button", won ? "w" : "l", won ? "W" : "L"); b.type = "button";
      b.title = `${won ? "Won" : "Lost"} vs ${PLAYERS[opp]}, ${mt.played_on}`;
      b.addEventListener("click", () => openMatch("pingpong", mt));
      dots.append(b);
    }
    form.append(dots);
    const on = (k) => k === tableSort.key ? "sorted" : "";
    tr.append(el("td", "rank muted", r.played ? String(i + 1) : "–"), name, el("td", "elo " + on("elo"), r.played ? String(rating[r.id]) : "–"), el("td", on("played"), String(r.played)), el("td", on("won"), String(r.won)),
      el("td", on("lost"), String(r.played - r.won)), el("td", on("pct"), r.played ? `${Math.round(r.won / r.played * 100)}%` : "–"),
      el("td", on("sets"), `${r.sw}:${r.sl}`), form);
    tb.append(tr);
  });
  t.append(tb);
  return t;
}
// Everyone against everyone: one row per player from all saved matches.
function ppTable(all) {
  const rows = PLAYER_IDS.map((id) => ({ id, played: 0, won: 0, sw: 0, sl: 0, pw: 0, pl: 0, form: [] }));
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  for (const mt of all) {
    const A = by[mt.player_a], B = by[mt.player_b];
    if (!A || !B) continue;
    for (const [x, y] of mt.sets) {
      A.pw += x; A.pl += y; B.pw += y; B.pl += x;
      if (x > y) { A.sw++; B.sl++; } else { B.sw++; A.sl++; }
    }
    const w = ppWinner(mt); if (!w) continue;
    A.played++; B.played++; (w === "m" ? A : B).won++;
    A.form.push({ won: w === "m", mt }); B.form.push({ won: w === "k", mt });
  }
  const { rating } = ppElo(all);
  const wrap = el("div", "sheet table-scroll");
  const draw = () => { wrap.replaceChildren(standingsTable(rows, rating)); };
  standingsTable.redraw = draw;
  draw();
  const sec = el("section"); sec.dataset.sec = "table";
  sec.append(el("h2", "sr-only", "Table"), el("p", "tile-sub", "Everyone against everyone. Tap a column to sort by it. Elo also weighs who you beat: everyone starts at 1000, and beating a stronger player earns more."), wrap,
    subhead("Head to head"), el("p", "tile-sub", "Wins–losses of the player on the left against the one on top. Tap a pairing to put it on the scoreboard."), h2hMatrix(all));
  return sec;
}
function h2hMatrix(all) {
  const ids = PLAYER_IDS.filter((id) => all.some((mt) => mt.player_a === id || mt.player_b === id));
  const rec = (a, b) => {
    let w = 0, l = 0;
    for (const mt of all) {
      const win = ppWinner(mt); if (!win) continue;
      if (mt.player_a === a && mt.player_b === b) win === "m" ? w++ : l++;
      else if (mt.player_a === b && mt.player_b === a) win === "k" ? w++ : l++;
    }
    return [w, l];
  };
  const t = el("table", "matrix h2h");
  const htr = el("tr"); htr.append(el("th", ""));
  for (const c of ids) { const th = el("th", "team", PLAYERS[c]); th.style.color = `var(--p-${c})`; htr.append(th); }
  const th = el("thead"); th.append(htr); t.append(th);
  const tb = el("tbody");
  for (const r of ids) {
    const tr = el("tr");
    const rh = el("th", "", PLAYERS[r]); rh.style.color = `var(--p-${r})`; tr.append(rh);
    for (const c of ids) {
      const td = el("td");
      if (r === c) { td.className = "self"; tr.append(td); continue; }
      const [w, l] = rec(r, c);
      if (!w && !l) { td.className = "none"; tr.append(td); continue; }
      const b = el("button", "h2h-cell", `${w}–${l}`); b.type = "button";
      b.title = `${PLAYERS[r]} vs ${PLAYERS[c]}: ${w}–${l}. Tap to show this pair.`;
      if (w !== l) b.style.setProperty("--c", `var(--p-${w > l ? r : c})`);
      td.className = w > l ? "lead" : l > w ? "trail" : "even";
      b.addEventListener("click", () => { setPair(r, c); setSection("pingpong", "overview"); });
      td.append(b); tr.append(td);
    }
    tb.append(tr);
  }
  t.append(tb);
  const wrap = el("div", "sheet matrix-wrap");
  const sc = el("div"); sc.style.overflowX = "auto"; sc.append(t);
  wrap.append(sc);
  return wrap;
}


// ---------- insights: form, streaks, comebacks, teams, months ----------
// Names of the red ("m") and blue ("k") side for the view being drawn: Mišo and Marek in NHL,
// the chosen pair in ping-pong. Labels with data-name="m|k" in the page follow them.
const NAME = { m: "Mišo", k: "Marek" };
const SIDE_ID = { m: "michal", k: "marek" }; // player id on each side, for photos
function setNames(key) {
  [NAME.m, NAME.k] = key === "pingpong" ? pair.map((p) => PLAYERS[p]) : ["Mišo", "Marek"];
  [SIDE_ID.m, SIDE_ID.k] = key === "pingpong" ? pair : ["michal", "marek"];
  document.querySelectorAll(`#view-${key} [data-name]`).forEach((e) => { e.textContent = NAME[e.dataset.name]; });
  if (key === active) {
    document.querySelectorAll(".board [data-name]").forEach((e) => { e.textContent = NAME[e.dataset.name]; });
    const ids = key === "pingpong" ? pair : ["michal", "marek"];
    ["m", "k"].forEach((side, i) => showFace($("face-" + side), ids[i]));
    // Every player has their own colour (--p-<id> in style.css); the left and right side take theirs.
    const root = document.documentElement.style;
    root.setProperty("--michal", `var(--p-${ids[0]})`);
    root.setProperty("--marek", `var(--p-${ids[1]})`);
  }
}
// Photo from static/players/<id>.jpg; stays hidden when there is none.
function showFace(img, id) {
  const src = `/static/players/${id}.jpg`;
  if (img.dataset.src === src) return;
  img.dataset.src = src; img.hidden = true;
  img.onload = () => { if (img.dataset.src === src) img.hidden = false; };
  img.onerror = () => { img.hidden = true; };
  img.src = src;
}
function tile(label, big, sub, cls) {
  const t = el("div", "tile" + (cls ? " " + cls : ""));
  t.append(el("div", "tile-label", label));
  if (big instanceof Node) t.append(big); else t.append(el("div", "tile-big", big));
  if (sub) t.append(el("div", "tile-sub", sub));
  return t;
}
function who(w) { const s = el("span", "who " + w, NAME[w]); return s; }
function streaks(results) {
  // results: chronological "m"/"k"
  let cur = null, len = 0;
  const best = { m: 0, k: 0 };
  for (const r of results) { len = r === cur ? len + 1 : 1; cur = r; best[r] = Math.max(best[r], len); }
  return { cur, len, best };
}
const formRange = { nhl: 10, pingpong: 10 };
// Form: one small face per game, the face of whoever won, ringed in their colour (initial when there is no photo).
// Faces, not letters: Mišo, Marek and Maťo all start with M. Newest first; tap one to see that game.
function formDots(results, items, sport) {
  const box = el("div", "dots");
  results.forEach((r, i) => {
    const id = SIDE_ID[r];
    const d = el(items ? "button" : "span", "dot face-dot " + r, PLAYERS[id][0]);
    d.title = `${NAME[r]} won`; d.setAttribute("aria-label", `${NAME[r]} won`);
    const img = el("img"); img.alt = ""; img.src = `/static/players/${id}.jpg`;
    img.addEventListener("error", () => img.remove());
    d.append(img);
    if (items) { d.type = "button"; d.title += " · tap for the details"; d.addEventListener("click", () => openMatch(sport, items[i])); }
    box.prepend(d);
  });
  if (!results.length) box.append(el("span", "muted", "–"));
  return box;
}
function streakTiles(results) {
  const s = streaks(results);
  const big = el("div", "tile-big");
  if (s.cur) big.append(who(s.cur), document.createTextNode(` ×${s.len}`));
  else big.textContent = "–";
  const fire = !s.cur ? "" : s.len >= 3 ? `${NAME[s.cur]} is on fire!` : `${s.len} in a row.`;
  return [
    tile("Current streak", big, fire, s.len >= 3 ? "hot" : ""),
    tile("Longest streak ever", `${s.best.m} : ${s.best.k}`, `${NAME.m} : ${NAME.k}`),
  ];
}
function formBlock(results, key, items) {
  const sec = el("section"); sec.dataset.sec = "overview";
  const hd = el("div", "sec-head");
  const seg = el("div", "seg"); seg.setAttribute("role", "group"); seg.setAttribute("aria-label", "Form range");
  const panel = el("div", "form-panel");
  const draw = () => {
    const n = formRange[key];
    const last = n === "all" ? results : results.slice(-n);
    const lastItems = n === "all" ? items : items.slice(-n);
    const m = last.filter((r) => r === "m").length, k = last.length - m;
    const rec = el("div", "form-record");
    rec.append(el("span", "who m", `${NAME.m} ${m}`), el("span", "muted", " – "), el("span", "who k", `${k} ${NAME.k}`));
    const pm = last.length ? Math.round(m / last.length * 100) : 0;
    const pct = last.length ? ` · ${pm}% : ${100 - pm}%` : "";
    rec.append(el("span", "muted", pct));
    const split = el("div", "mini-split");
    const sm = el("span", "m"), sk = el("span", "k");
    sm.style.flexGrow = m || (last.length ? 0 : 1); sk.style.flexGrow = k || (last.length ? 0 : 1);
    split.append(sm, sk);
    const label = n === "all" || last.length < n ? `All ${last.length}` : `Last ${n}`;
    panel.replaceChildren(el("div", "tile-label", `${label} · winner of each, newest first · tap for details`), formDots(last, lastItems, key), rec, split);
    seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(String(n) === b.dataset.n)));
  };
  for (const n of [5, 10, 30, "all"]) {
    const b = el("button", "", n === "all" ? "All" : `Last ${n}`); b.type = "button"; b.dataset.n = String(n);
    b.addEventListener("click", () => { formRange[key] = n; draw(); });
    seg.append(b);
  }
  hd.append(el("h2", "", "Form"), seg);
  const tiles = el("div", "tiles"); tiles.append(...streakTiles(results));
  sec.append(hd, panel, tiles);
  draw();
  return sec;
}

// Player ratings (NHL): an EA-style overall from the game stats, 40–99.
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const scale = (x, lo, hi) => clamp01((x - lo) / (hi - lo));
function nhlRatings(games) {
  const n = games.length;
  const sum = (who, k, f = Number) => games.reduce((s, g) => s + f(g[who][k]), 0);
  const out = {};
  for (const [w, o] of [["michal", "marek"], ["marek", "michal"]]) {
    const goals = sum(w, "goals"), shots = sum(w, "shots"), against = sum(o, "goals"), shotsAgainst = sum(o, "shots");
    const wins = games.filter((g) => (w === "michal") === nhlWon(g)).length;
    const ppG = sum(w, "pp", ppGoals), ppO = games.reduce((s, g) => s + Number(String(g[w].pp).split("/")[1] || 0), 0);
    const toaMine = sum(w, "toa", secs), toaTheirs = sum(o, "toa", secs);
    const fo = sum(w, "faceoffs"), foT = sum(o, "faceoffs");
    const parts = {
      SHO: 0.6 * scale(goals / n, 0, 5) + 0.4 * scale(shots ? goals / shots : 0, 0.05, 0.35),
      DEF: 0.7 * scale(shotsAgainst ? 1 - against / shotsAgainst : 1, 0.7, 0.95) + 0.3 * scale(against / n, 5, 0),
      PAS: scale(sum(w, "passing") / n, 55, 90),
      PHY: 0.6 * scale(sum(w, "hits") / n, 3, 18) + 0.4 * scale(fo + foT ? fo / (fo + foT) : 0.5, 0.3, 0.7),
      CTL: 0.7 * scale(toaMine + toaTheirs ? toaMine / (toaMine + toaTheirs) : 0.5, 0.35, 0.65) + 0.3 * scale(ppO ? ppG / ppO : 0, 0, 0.5),
      WIN: wins / n,
    };
    const weights = { SHO: 0.22, DEF: 0.2, PAS: 0.13, PHY: 0.1, CTL: 0.15, WIN: 0.2 };
    // Few games -> pull towards 70 so one lucky game doesn't give a 95.
    const trust = n / (n + 3);
    const rate = (x) => Math.round(70 + (40 + 59 * x - 70) * trust);
    const subs = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, rate(v)]));
    const ovr = Math.round(Object.entries(parts).reduce((s, [k, v]) => s + weights[k] * rate(v), 0));
    out[w] = { ovr, subs };
  }
  return out;
}
const RATING_NAMES = { SHO: "Shooting", DEF: "Defence", PAS: "Passing", PHY: "Physical", CTL: "Control", WIN: "Winning" };
function ratingsBlock(games) {
  const r = nhlRatings(games);
  const sec = el("section"); sec.dataset.sec = "ratings";
  sec.append(el("h2", "", "Player ratings"));
  const cards = el("div", "rating-cards");
  for (const [w, side] of [["michal", "m"], ["marek", "k"]]) {
    const c = el("div", "rating-card " + side);
    const top = el("div", "rating-top");
    const ovr = el("div", "ovr"); ovr.append(el("span", "ovr-num", String(r[w].ovr)), el("span", "ovr-lbl", "OVR"));
    top.append(ovr, el("div", "rating-name", NAME[side]));
    c.append(top);
    const list = el("div", "rating-subs");
    for (const [k, v] of Object.entries(r[w].subs)) {
      const other = r[w === "michal" ? "marek" : "michal"].subs[k];
      const rowEl = el("div", "rating-sub" + (v > other ? " better" : ""));
      const track = el("div", "track"); const fill = el("span", "fill " + side); fill.style.width = `${(v - 40) / 59 * 100}%`; track.append(fill);
      rowEl.append(el("span", "rs-name", RATING_NAMES[k]), track, el("span", "rs-val", String(v)));
      list.append(rowEl);
    }
    c.append(list);
    cards.append(c);
  }
  sec.append(cards);
  sec.append(el("p", "tile-sub", `Worked out from all ${games.length} games: goals and shooting %, shots stopped, passing, hits and faceoffs, time on attack and powerplays, and wins. 40 is the floor, 99 the top. With only a few games the ratings stay close to 70.`));
  return sec;
}
function monthTable(items, winnerOf) {
  const months = new Map();
  for (const it of items) {
    const w = winnerOf(it); if (!w) continue;
    const key = it.played_on.slice(0, 7);
    if (!months.has(key)) months.set(key, { m: 0, k: 0 });
    months.get(key)[w]++;
  }
  const t = el("table"); head(t);
  const tb = el("tbody");
  for (const [key, c] of [...months.entries()].reverse()) {
    const [y, mo] = key.split("-").map(Number);
    const name = new Date(y, mo - 1, 1).toLocaleString("en", { month: "long", year: "numeric" });
    const lead = c.m === c.k ? null : c.m > c.k ? "a" : "b";
    tb.append(row(name + (lead ? ` · ${lead === "a" ? NAME.m : NAME.k} wins` : " · tied"), String(c.m), String(c.k), lead));
  }
  t.append(tb);
  const wrap = el("div", "sheet"); wrap.append(t);
  return wrap;
}
function insightsBlock(title, tiles, extra, tab) {
  const sec = el("section");
  sec.dataset.sec = tab;
  sec.append(el("h2", "", title));
  const g = el("div", "tiles"); g.append(...tiles); sec.append(g);
  for (const x of extra || []) sec.append(x);
  return sec;
}
function subhead(text) { return el("h3", "subhead", text); }


// ---------- storylines: a few plain sentences about the rivalry, generated from the results ----------
// Each story is a list of parts: strings, or ["m"|"k", text] for text in that side's colour.
function storyBlock(stories, tab, more) {
  const sec = el("section"); sec.dataset.sec = tab;
  if (!stories.length) { sec.hidden = true; return sec; }
  const hd = el("div", "sec-head"); hd.append(el("h2", "", "Storylines"));
  if (more && more.total > stories.length) {
    const b = el("button", "btn small", `All ${more.total} →`); b.type = "button";
    b.addEventListener("click", () => setSection(more.key, more.sec));
    hd.append(b);
  }
  sec.append(hd);
  const list = el("ul", "stories");
  for (const parts of stories) {
    const li = el("li", "story");
    for (const p of parts) li.append(Array.isArray(p) ? el("b", "who " + p[0], p[1]) : document.createTextNode(p));
    list.append(li);
  }
  sec.append(list);
  return sec;
}
// Stories every rivalry has: the series, the streak, form against the long run, the last meeting.
function commonStories(results, noun, dates = []) {
  const out = [], n = results.length;
  const many = (k) => k === 1 ? noun : noun === "match" ? "matches" : noun + "s";
  if (!n) return out;
  const s = streaks(results);
  if (s.cur && s.len >= 2) {
    const rec = s.len >= 3 && s.len === s.best[s.cur] && s.best[s.cur] > s.best[s.cur === "m" ? "k" : "m"];
    out.push([[s.cur, NAME[s.cur]], ` has won the last ${s.len} ${many(s.len)}${rec ? ", the longest run in this rivalry" : ""}.`]);
  }
  let d = 0, maxLead = { m: 0, k: 0 }, lastLevel = -1;
  results.forEach((r, i) => { d += r === "m" ? 1 : -1; if (d > maxLead.m) maxLead.m = d; if (-d > maxLead.k) maxLead.k = -d; if (d === 0) lastLevel = i; });
  if (d === 0) out.push([`The series is level at ${n / 2} : ${n / 2}.`]);
  else {
    const w = d > 0 ? "m" : "k", by = Math.abs(d);
    const gap = n - 1 - lastLevel;
    const since = lastLevel >= 0 && gap >= 3 ? ` It was last level ${gap} ${many(gap)} ago.` : lastLevel < 0 && n >= 5 ? " It has never been level." : "";
    out.push([[w, NAME[w]], ` leads the series by ${by}${by === maxLead[w] && by >= 3 ? ", the biggest lead yet" : ""}.${since}`]);
  }
  if (n >= 12) {
    const last = results.slice(-10), p10 = last.filter((r) => r === "m").length * 10, pAll = Math.round(results.filter((r) => r === "m").length / n * 100);
    if (Math.abs(p10 - pAll) >= 15) {
      const w = p10 > pAll ? "m" : "k", pw = w === "m" ? p10 : 100 - p10, pa = w === "m" ? pAll : 100 - pAll;
      out.push([[w, NAME[w]], ` is in form: ${pw}% of the last 10, ${pa}% over all ${n}.`]);
    }
  }
  // The last result broke a losing run of 3 or more.
  if (s.len === 1 && n >= 4) {
    let run = 0;
    for (let i = n - 2; i >= 0 && results[i] !== s.cur; i--) run++;
    if (run >= 3) out.push([[s.cur, NAME[s.cur]], ` ended a run of ${run} straight losses.`]);
  }
  // This month, when there are at least 2 results in it.
  if (dates.length === n) {
    const month = dates[n - 1].slice(0, 7);
    const inMonth = results.filter((_, i) => dates[i].startsWith(month));
    if (inMonth.length >= 2) {
      const m = inMonth.filter((r) => r === "m").length, k = inMonth.length - m;
      const name = new Date(month + "-15T12:00").toLocaleString("en", { month: "long" });
      out.push(m === k ? [`${name} is level so far at ${m}–${k}.`] : [`${name} so far: `, [m > k ? "m" : "k", NAME[m > k ? "m" : "k"]], ` leads ${Math.max(m, k)}–${Math.min(m, k)}.`]);
    }
  }
  // Longest run ever, unless the current streak story already said it.
  const bw = s.best.m === s.best.k ? null : s.best.m > s.best.k ? "m" : "k";
  if (n >= 5 && bw && !(s.cur === bw && s.len === s.best[bw] && s.len >= 3)) out.push(["Longest run ever: ", [bw, NAME[bw]], `, ${s.best[bw]} ${many(s.best[bw])} in a row.`]);
  return out;
}
function ppStories(matches) {
  const done = matches.filter(ppWinner);
  const out = commonStories(done.map(ppWinner), "match", done.map((mt) => mt.played_on));
  const last = done[done.length - 1];
  if (last) {
    const w = ppWinner(last), [a, b] = ppWins(last), cb = ppComeback(last);
    const how = cb && cb.reverseSweep ? " from 0:2 down" : cb ? " after trailing" : a + b === 5 ? " in five sets" : Math.min(a, b) === 0 ? " without dropping a set" : "";
    out.push(["Last time ", [w, NAME[w]], ` won ${Math.max(a, b)}:${Math.min(a, b)}${how}.`]);
  }
  const deuce = matches.flatMap((mt) => mt.sets).filter(([m, k]) => Math.max(m, k) > 11);
  if (deuce.length >= 3) {
    const dm = deuce.filter(([m, k]) => m > k).length, w = dm * 2 === deuce.length ? null : dm * 2 > deuce.length ? "m" : "k";
    if (w) out.push(["Under pressure: ", [w, NAME[w]], ` has won ${w === "m" ? dm : deuce.length - dm} of ${deuce.length} deuce sets.`]);
  }
  const fifth = done.filter((mt) => mt.sets.length === 5);
  if (fifth.length >= 2) {
    const fm = fifth.filter((mt) => ppWinner(mt) === "m").length, w = fm * 2 === fifth.length ? null : fm * 2 > fifth.length ? "m" : "k";
    if (w) out.push([[w, NAME[w]], ` is ${w === "m" ? fm : fifth.length - fm}–${w === "m" ? fifth.length - fm : fm} in deciding fifth sets.`]);
  }
  const rev = done.map(ppComeback).filter((c) => c && c.reverseSweep);
  for (const side of ["m", "k"]) {
    const c = rev.filter((x) => x.winner === side).length;
    if (c) out.push([[side, NAME[side]], ` has come back from 0:2 down ${c === 1 ? "once" : c === 2 ? "twice" : c + " times"}.`]);
  }
  const sweeps = { m: 0, k: 0 };
  for (const mt of done) if (Math.min(...ppWins(mt)) === 0) sweeps[ppWinner(mt)]++;
  if (sweeps.m + sweeps.k >= 2) out.push(["3:0 sweeps: ", ["m", `${NAME.m} ${sweeps.m}`], ", ", ["k", `${NAME.k} ${sweeps.k}`], "."]);
  const sets = matches.flatMap((mt) => mt.sets);
  const long = sets.reduce((b, x) => x[0] + x[1] > b[0] + b[1] ? x : b, [0, 0]);
  if (long[0] + long[1] > 22) { const w = long[0] > long[1] ? "m" : "k"; out.push(["Longest set ever: ", `${Math.max(...long)}:${Math.min(...long)}, won by `, [w, NAME[w]], "."]); }
  const elo = VIEWS.pingpong.elo && VIEWS.pingpong.elo.rating;
  if (elo && done.length) {
    const [a, b] = [elo[SIDE_ID.m], elo[SIDE_ID.k]];
    if (a !== b) { const w = a > b ? "m" : "k"; out.push(["Elo rating: ", [w, `${NAME[w]} ${Math.max(a, b)}`], ", ", [w === "m" ? "k" : "m", `${NAME[w === "m" ? "k" : "m"]} ${Math.min(a, b)}`], "."]); }
  }
  return out;
}
function nhlStories(games) {
  const results = games.map((g) => nhlWon(g) ? "m" : "k");
  const out = commonStories(results, "game", games.map((g) => g.played_on));
  const close = games.filter((g) => Math.abs(g.michal.goals - g.marek.goals) === 1);
  if (close.length >= 3) {
    const m = close.filter(nhlWon).length, k = close.length - m;
    if (m !== k) { const w = m > k ? "m" : "k"; out.push([[w, NAME[w]], ` is ${Math.max(m, k)}–${Math.min(m, k)} in one-goal games.`]); }
  }
  const extra = games.filter((g) => g.end_type !== "regulation");
  if (extra.length >= 2) {
    const m = extra.filter(nhlWon).length, k = extra.length - m;
    if (m !== k) { const w = m > k ? "m" : "k"; out.push(["After 60 minutes ", [w, NAME[w]], ` is better: ${Math.max(m, k)}–${Math.min(m, k)} in overtime and shootouts.`]); }
  }
  const last = games[games.length - 1];
  if (last) {
    const w = nhlWon(last) ? "m" : "k", hi = Math.max(last.michal.goals, last.marek.goals), lo = Math.min(last.michal.goals, last.marek.goals);
    const end = last.end_type === "overtime" ? " in overtime" : last.end_type === "shootout" ? " in a shootout" : lo === 0 ? ", a shutout" : "";
    const maxMargin = Math.max(...games.map((g) => Math.abs(g.michal.goals - g.marek.goals)));
    const big = hi - lo >= 3 && hi - lo === maxMargin ? ", the biggest win yet" : "";
    out.push(["Last game: ", [w, NAME[w]], ` won ${hi}:${lo} with ${last[w === "m" ? "michal" : "marek"].team}${end}${big}.`]);
  }
  const SIDES = [["m", "michal"], ["k", "marek"]];
  // Best team per player: at least 4 games, winning 60% or more.
  for (const [side, w] of SIDES) {
    const best = teamStats(games, w).filter((t) => t.gp >= 4 && t.w / t.gp >= 0.6)[0];
    if (best) out.push([[side, NAME[side]], ` wins ${Math.round(best.w / best.gp * 100)}% with ${best.team} (${best.w}–${best.gp - best.w}).`]);
  }
  for (const [side, w] of SIDES) {
    const l = w === "michal" ? "marek" : "michal";
    const c = games.filter((g) => (w === "michal") === nhlWon(g) && g[w].shots < g[l].shots).length;
    if (c >= 3) out.push([[side, NAME[side]], ` has won ${c} games with fewer shots.`]);
  }
  const sh = { m: 0, k: 0 };
  for (const g of games) { if (g.marek.goals === 0) sh.m++; if (g.michal.goals === 0) sh.k++; }
  if (sh.m + sh.k >= 2) out.push(["Shutouts: ", ["m", `${NAME.m} ${sh.m}`], ", ", ["k", `${NAME.k} ${sh.k}`], "."]);
  if (games.length) {
    let top = null;
    for (const g of games) for (const [side, w] of SIDES) if (!top || g[w].goals > top.goals) top = { side, goals: g[w].goals, team: g[w].team, on: g.played_on };
    if (top.goals >= 5) out.push(["Most goals in one game: ", [top.side, NAME[top.side]], `, ${top.goals} with ${top.team}.`]);
  }
  if (games.length >= 5) {
    const pct = (w) => { const gl = games.reduce((a, g) => a + g[w].goals, 0), sh2 = games.reduce((a, g) => a + g[w].shots, 0); return sh2 ? Math.round(gl / sh2 * 1000) / 10 : 0; };
    const a = pct("michal"), b = pct("marek");
    if (a !== b) out.push(["Shooting: ", ["m", `${NAME.m} ${a}%`], " of shots go in, ", ["k", `${NAME.k} ${b}%`], "."]);
  }
  return out;
}
// Ping-pong
function ppTrail(mt) { // set score after each set, from the left (red) side
  const out = []; let a = 0, b = 0;
  for (const [m, k] of mt.sets) { m > k ? a++ : b++; out.push([a, b]); }
  return out;
}
function ppComeback(mt) {
  const w = ppWinner(mt); if (!w) return null;
  const trail = ppTrail(mt);
  let worst = 0; // biggest deficit the winner faced
  for (const [a, b] of trail) worst = Math.max(worst, w === "m" ? b - a : a - b);
  return worst > 0 ? { winner: w, from: worst, reverseSweep: worst === 2 } : null;
}
function ppBadges(mt) {
  const out = [], w = ppWinner(mt); if (!w) return out;
  const [a, b] = ppWins(mt), cb = ppComeback(mt);
  if (cb && cb.reverseSweep) out.push("Comeback from 0:2");
  else if (cb) out.push("Comeback");
  if (Math.min(a, b) === 0) out.push("Sweep 3:0");
  if (a + b === 5) out.push("Five-setter");
  if (mt.sets.some(([m, k]) => Math.max(m, k) > 11)) out.push("Deuce");
  return out;
}
function ppInsights(matches) {
  const done = matches.filter(ppWinner);
  const results = done.map(ppWinner);
  const blocks = [(() => { const st = ppStories(matches); return storyBlock(st.slice(0, 3), "overview", { key: "pingpong", sec: "drama", total: st.length }); })(), formBlock(results, "pingpong", done)];
  if (!done.length) return blocks;
  const cbs = done.map(ppComeback).filter(Boolean);
  const cb = { m: cbs.filter((c) => c.winner === "m").length, k: cbs.filter((c) => c.winner === "k").length };
  const rev = cbs.filter((c) => c.reverseSweep);
  const fifth = done.filter((mt) => mt.sets.length === 5);
  const f5 = { m: fifth.filter((mt) => ppWinner(mt) === "m").length, k: fifth.filter((mt) => ppWinner(mt) === "k").length };
  const firstHolds = done.filter((mt) => (mt.sets[0][0] > mt.sets[0][1] ? "m" : "k") === ppWinner(mt)).length;
  const kinds = { "3:0": [0, 0], "3:1": [0, 0], "3:2": [0, 0] };
  for (const mt of done) { const [a, b] = ppWins(mt); kinds[`3:${Math.min(a, b)}`][ppWinner(mt) === "m" ? 0 : 1]++; }
  const sets = matches.flatMap((mt) => mt.sets);
  const deuce = sets.filter(([m, k]) => Math.max(m, k) > 11);
  const dm = deuce.filter(([m, k]) => m > k).length;
  const blow = sets.reduce((best, s) => Math.abs(s[0] - s[1]) > Math.abs(best[0] - best[1]) ? s : best, [0, 0]);
  const longest = sets.reduce((best, s) => s[0] + s[1] > best[0] + best[1] ? s : best, [0, 0]);
  // Lost set 1, still won the match.
  const lostFirst = done.filter((mt) => (mt.sets[0][0] > mt.sets[0][1] ? "m" : "k") !== ppWinner(mt));
  const lf = { m: lostFirst.filter((mt) => ppWinner(mt) === "m").length, k: lostFirst.filter((mt) => ppWinner(mt) === "k").length };
  const ahead = (a, b) => a === b ? "All square." : `${a > b ? NAME.m : NAME.k} leads.`;
  const edge = (a, b) => a === b ? "" : a > b ? "edge-m" : "edge-k";
  const clutch = [
    tile("Deciding 5th set", `${f5.m} : ${f5.k}`, fifth.length ? `${fifth.length} five-setter${fifth.length === 1 ? "" : "s"}. ${ahead(f5.m, f5.k)}` : "No five-setters yet.", edge(f5.m, f5.k)),
    tile("Deuce sets won", `${dm} : ${deuce.length - dm}`, deuce.length ? `Sets that went past 11 (12:10 and up). ${ahead(dm, deuce.length - dm)}` : "No set has gone past 11 yet.", edge(dm, deuce.length - dm)),
    tile("Comebacks", `${cb.m} : ${cb.k}`, rev.length ? `Won after trailing in sets; ${rev.length} from 0:2 down.` : "Matches won after trailing in sets.", (cbs.length ? "hot " : "") + edge(cb.m, cb.k)),
    tile("Lost set 1, won anyway", `${lf.m} : ${lf.k}`, `Set 1 winners took the match ${Math.round(firstHolds / done.length * 100)}% of the time.`, edge(lf.m, lf.k)),
  ];
  const records = [
    tile("Longest set", longest[0] + longest[1] ? `${Math.max(...longest)}:${Math.min(...longest)}` : "–", longest[0] === longest[1] ? "" : `${longest[0] > longest[1] ? NAME.m : NAME.k} won the marathon.`),
    tile("Biggest set win", `${Math.max(...blow)}:${Math.min(...blow)}`, blow[0] === blow[1] ? "" : `${blow[0] > blow[1] ? NAME.m : NAME.k} ran away with it.`),
  ];
  const kt = el("table"); head(kt);
  const ktb = el("tbody");
  for (const [k, [a, b]] of Object.entries(kinds)) ktb.append(row(`Won ${k}`, String(a), String(b), a === b ? null : a > b ? "a" : "b"));
  kt.append(ktb);
  const kw = el("div", "sheet"); kw.append(kt);
  const recTiles = el("div", "tiles"); recTiles.append(...records);
  const drama = insightsBlock("Clutch", clutch, [subhead("Records"), recTiles, subhead("How the matches were won"), kw], "drama");
  drama.prepend(storyBlock(ppStories(matches), "drama"));
  blocks.push(drama);
  blocks.push(insightsBlock("By month", [], [monthTable(done, ppWinner)], "stats"));
  return blocks;
}

// NHL
const pct1 = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
function nhlBadges(g) {
  const out = [], d = Math.abs(g.michal.goals - g.marek.goals);
  if (d >= 3) out.push("Blowout");
  if (Math.min(g.michal.goals, g.marek.goals) === 0) out.push("Shutout");
  const w = nhlWon(g) ? "michal" : "marek", l = w === "michal" ? "marek" : "michal";
  if (g[w].shots < g[l].shots) out.push("Outshot but won");
  if (g[w].shots && g[w].goals / g[w].shots >= 0.3) out.push("Sniper");
  return out;
}
function nhlInsights(games) {
  const results = games.map((g) => nhlWon(g) ? "m" : "k");
  const blocks = [(() => { const st = nhlStories(games); return storyBlock(st.slice(0, 3), "overview", { key: "nhl", sec: "stats", total: st.length }); })(), formBlock(results, "nhl", games)];
  if (games.length) blocks.push(ratingsBlock(games));
  if (!games.length) return blocks;
  // Do the stats predict the winner?
  const checks = [["shots", "More shots"], ["toa", "More time on attack"], ["passing", "Better passing"], ["hits", "More hits"], ["faceoffs", "More faceoffs won"]];
  const st = el("table");
  const htr = el("tr"); htr.append(el("th", "l", "Who had…"), el("th", "r", "…won the game"));
  const th = el("thead"); th.append(htr); st.append(th);
  const stb = el("tbody");
  let paradox = null;
  for (const [k, label] of checks) {
    let n = 0, won = 0;
    for (const g of games) {
      const lead = leader(k === "toa" ? "time" : "int", g.michal[k], g.marek[k]);
      if (!lead) continue;
      n++; if ((lead === "a") === nhlWon(g)) won++;
    }
    const p = n ? Math.round(won / n * 100) : null;
    const tr = el("tr");
    tr.append(el("td", "l", label), el("td", "r", n ? `${p}% (${won} of ${n})` : "–"));
    stb.append(tr);
    if (n >= 3 && (paradox === null || p < paradox.p)) paradox = { label, p };
  }
  st.append(stb);
  const sw = el("div", "sheet"); sw.append(st);
  const outshot = games.filter((g) => nhlBadges(g).includes("Outshot but won"));
  const om = outshot.filter(nhlWon).length;
  const tiles = [
    tile("Won while outshot", `${om} : ${outshot.length - om}`, outshot.length ? "Fewer shots, still won. Mišo : Marek" : "Every winner also had more shots."),
    tile("Biggest win", (() => { const g = games.reduce((b, x) => Math.abs(x.michal.goals - x.marek.goals) > Math.abs(b.michal.goals - b.marek.goals) ? x : b); return `${Math.max(g.michal.goals, g.marek.goals)}:${Math.min(g.michal.goals, g.marek.goals)}`; })(), "Largest goal difference in one game."),
  ];
  const rec = (gs) => { const m = gs.filter(nhlWon).length; return [m, gs.length - m]; };
  const [c1, c2] = rec(games.filter((g) => Math.abs(g.michal.goals - g.marek.goals) === 1));
  const [o1, o2] = rec(games.filter((g) => g.end_type !== "regulation"));
  const [s1, s2] = rec(games.filter((g) => Math.min(g.michal.goals, g.marek.goals) === 0));
  const side = (a, b) => a === b ? "" : a > b ? "edge-m" : "edge-k";
  tiles.push(
    tile("One-goal games", `${c1} : ${c2}`, c1 + c2 ? "Won by a single goal. Mišo : Marek" : "None yet.", side(c1, c2)),
    tile("Overtime & shootouts", `${o1} : ${o2}`, o1 + o2 ? "Games past 60 minutes. Mišo : Marek" : "Every game ended in regulation.", side(o1, o2)),
    tile("Shutouts", `${s1} : ${s2}`, s1 + s2 ? "Won without conceding. Mišo : Marek" : "Nobody has kept a clean sheet yet.", side(s1, s2)),
  );
  if (paradox && paradox.p < 50) tiles.push(tile("Paradox", `${paradox.p}%`, `${paradox.label} wins only ${paradox.p}% of the time. Quality over quantity.`, "hot"));
  const explain = el("p", "tile-sub", "Does having more of something actually win you the game? Each row counts the games where one of you had more of that stat, and shows how often that player also won. 50% means it doesn't matter at all, 100% means it always decides the game.");
  blocks.push(storyBlock(nhlStories(games), "stats"));
  blocks.push(insightsBlock("What wins games", tiles, [explain, sw], "stats"));
  blocks.push(nhlTeams(games));
  blocks.push(insightsBlock("By month", [], [monthTable(games, (g) => nhlWon(g) ? "m" : "k")], "stats"));
  return blocks;
}
function teamStats(games, w) {
  const other = w === "michal" ? "marek" : "michal";
  const teams = new Map();
  for (const g of games) {
    const t = g[w].team;
    if (!teams.has(t)) teams.set(t, { team: t, gp: 0, w: 0, gf: 0, ga: 0 });
    const r = teams.get(t); r.gp++; r.gf += g[w].goals; r.ga += g[other].goals;
    if ((w === "michal") === nhlWon(g)) r.w++;
  }
  return [...teams.values()].sort((a, b) => b.w / b.gp - a.w / a.gp || b.gp - a.gp || (b.gf - b.ga) - (a.gf - a.ga));
}
const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n);
function jersey(team, side) { return el("span", "jersey " + side, team); }
const openTeams = new Set();
function teamPanel(games, w, side) {
  const list = teamStats(games, w);
  const byUse = [...list].sort((a, b) => b.gp - a.gp || b.w / b.gp - a.w / a.gp);
  const panel = el("div", "team-panel");
  const h = el("div", "team-panel-head");
  h.append(el("span", "who " + side, NAME[side]), el("span", "muted", `${list.length} team${list.length === 1 ? "" : "s"} used`));
  panel.append(h);
  const hl = el("div", "team-highlights");
  const card = (label, r) => {
    const c = el("div", "team-hl");
    c.append(el("div", "tile-label", label), jersey(r.team, side), el("div", "tile-sub", `${r.gp} GP · ${r.w}–${r.gp - r.w} · ${Math.round(r.w / r.gp * 100)}%`));
    return c;
  };
  hl.append(card("Favourite", byUse[0]));
  if (list.length > 1) hl.append(card("Best", list[0]), card("Nightmare", list[list.length - 1]));
  panel.append(hl);
  const head = el("div", "team-bar team-bar-head");
  head.append(el("span", "", "Team"), el("span", "", "Win %"), el("span", "num", "W–L"), el("span", "num", "%"), el("span", "num", "GD"));
  const bars = el("div", "team-bars");
  bars.append(head);
  for (const r of byUse) {
    const p = Math.round(r.w / r.gp * 100);
    const key = `${w}:${r.team}`;
    const btn = el("button", "team-bar"); btn.type = "button";
    btn.setAttribute("aria-expanded", String(openTeams.has(key)));
    const track = el("div", "track");
    const fill = el("span", "fill " + side); fill.style.width = p + "%";
    track.append(fill);
    btn.append(el("span", "abbr", r.team), track, el("span", "num", `${r.w}–${r.gp - r.w}`), el("span", "num strong", `${p}%`), el("span", "num muted", signed(r.gf - r.ga)));
    const detail = teamDetail(games, w, r, side);
    detail.hidden = !openTeams.has(key);
    btn.addEventListener("click", () => {
      const open = detail.hidden;
      detail.hidden = !open; btn.setAttribute("aria-expanded", String(open));
      if (open) openTeams.add(key); else openTeams.delete(key);
    });
    bars.append(btn, detail);
  }
  panel.append(bars);
  panel.append(el("p", "tile-sub", "Sorted by games played. Tap a team for details."));
  return panel;
}
function teamDetail(games, w, r, side) {
  const o = w === "michal" ? "marek" : "michal";
  const gs = games.filter((g) => g[w].team === r.team);
  const avg = (f) => (gs.reduce((s, g) => s + f(g), 0) / gs.length).toFixed(1);
  const extra = gs.filter((g) => g.end_type !== "regulation").length;
  const box = el("div", "team-detail");
  const facts = el("div", "facts");
  const fact = (label, value) => { const f = el("div"); f.append(el("div", "tile-label", label), el("div", "fact-val", value)); return f; };
  facts.append(
    fact("Games", String(r.gp)),
    fact("Record", `${r.w}–${r.gp - r.w}`),
    fact("Goals per game", `${avg((g) => g[w].goals)} : ${avg((g) => g[o].goals)}`),
    fact("Shots per game", `${avg((g) => g[w].shots)} : ${avg((g) => g[o].shots)}`),
    fact("OT / SO games", String(extra)),
  );
  const opp = new Map();
  for (const g of gs) opp.set(g[o].team, (opp.get(g[o].team) || 0) + 1);
  const results = gs.slice(-10).map((g) => nhlWon(g) ? "m" : "k");
  box.append(facts, el("div", "tile-label", `Last ${results.length} with ${r.team}, newest first`), formDots(results, gs.slice(-10), "nhl"),
    el("div", "tile-sub", `Opponents: ${[...opp.entries()].map(([t, c]) => `${t} ×${c}`).join(", ")}`));
  return box;
}
function matchupGrid(games) {
  const rows = [...new Set(games.map((g) => g.michal.team))].sort();
  const cols = [...new Set(games.map((g) => g.marek.team))].sort();
  const t = el("table", "matrix");
  const axis = el("tr");
  const marekAxis = el("th", "axis k", "Marek's team →"); marekAxis.colSpan = cols.length;
  axis.append(el("th", ""), marekAxis);
  const htr = el("tr");
  htr.append(el("th", "axis m", "Mišo's team ↓"), ...cols.map((c) => el("th", "team", c)));
  const th = el("thead"); th.append(axis, htr); t.append(th);
  const tb = el("tbody");
  for (const r of rows) {
    const tr = el("tr");
    tr.append(el("th", "", r));
    for (const c of cols) {
      const gs = games.filter((g) => g.michal.team === r && g.marek.team === c);
      const td = el("td");
      if (gs.length) {
        const mw = gs.filter(nhlWon).length, kw = gs.length - mw;
        td.textContent = `${mw}–${kw}`;
        td.className = mw > kw ? "lead-m" : kw > mw ? "lead-k" : "even";
        td.title = `Mišo as ${r} vs Marek as ${c}: Mišo ${mw}, Marek ${kw}`;
      } else td.className = "none";
      tr.append(td);
    }
    tb.append(tr);
  }
  t.append(tb);
  const wrap = el("div", "sheet matrix-wrap");
  const sc = el("div"); sc.style.overflowX = "auto"; sc.append(t);
  wrap.append(sc);
  return wrap;
}
function nhlTeams(games) {
  const sec = el("section"); sec.dataset.sec = "teams";
  sec.append(el("h2", "sr-only", "Teams"));
  const panels = el("div", "team-cols");
  panels.append(teamPanel(games, "michal", "m"), teamPanel(games, "marek", "k"));
  sec.append(panels);
  const pairs = new Map();
  for (const g of games) { const key = `${g.michal.team} vs ${g.marek.team}`; pairs.set(key, (pairs.get(key) || 0) + 1); }
  const top = [...pairs.entries()].sort((a, b) => b[1] - a[1])[0];
  sec.append(subhead("Matchups"));
  sec.append(el("p", "tile-sub", `Wins in each team pairing, Mišo–Marek.${top && top[1] > 1 ? ` Most played: ${top[0]} (${top[1]}×).` : ""}`));
  sec.append(matchupGrid(games));
  return sec;
}
// ---------- charts ----------
const SVGNS = "http://www.w3.org/2000/svg";
function s(tag, attrs, text) { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; }
function bar(x, yTop, w, yBase, fill) {
  const h = yBase - yTop; if (h <= 0) return null;
  const r = Math.min(4, w / 2, h);
  return s("path", { d: `M${x},${yBase}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${yBase}Z`, fill, "pointer-events": "none" });
}
function attachTip(fig, svg, hits, items, W, label) {
  let tip = fig.querySelector(".tip");
  if (!tip) { tip = el("div", "tip"); tip.hidden = true; fig.append(tip); }
  const show = (i) => {
    hits.forEach((h, j) => h.classList.toggle("on", j === i));
    tip.innerHTML = label(items[i]);
    const box = svg.getBoundingClientRect(), fbox = fig.getBoundingClientRect();
    const hx = Number(hits[i].getAttribute("x")) + Number(hits[i].getAttribute("width")) / 2;
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = Math.max(half + 4, Math.min(fig.clientWidth - half - 4, box.left - fbox.left + hx * box.width / W)) + "px";
    tip.style.top = (box.top - fbox.top + 4) + "px";
  };
  const hide = () => { tip.hidden = true; hits.forEach((h) => h.classList.remove("on")); };
  hits.forEach((h, i) => {
    h.setAttribute("tabindex", "0");
    h.addEventListener("pointerenter", () => show(i));
    h.addEventListener("pointerdown", () => show(i));
    h.addEventListener("focus", () => show(i));
    h.addEventListener("blur", hide);
  });
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
}
function xLabels(svg, items, band, x0, y, text) {
  const step = Math.ceil(items.length / 12);
  items.forEach((it, i) => { if (i % step === 0 || i === items.length - 1) svg.append(s("text", { x: x0 + band * (i + .5), y, "text-anchor": "middle" }, text(it))); });
}
const W = 360, H = 190, L = 28, T = 26, B = 22;
function pairChart(figId, items, values, label, xText, aria) {
  const fig = $(figId), plot = fig.querySelector(".plot"), R = 6;
  const vals = items.map(values);
  const rawMax = Math.max(4, ...vals.flat());
  const tickStep = rawMax <= 6 ? 1 : rawMax <= 12 ? 2 : rawMax <= 30 ? 5 : 10;
  const max = Math.ceil(rawMax / tickStep) * tickStep;
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": aria });
  for (let v = 0; v <= max; v += tickStep) {
    svg.append(s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? "axis0" : "grid" }));
    svg.append(s("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, v));
  }
  const band = (W - L - R) / items.length, bw = Math.min(22, (band - 8) / 2);
  const hits = items.map((_, i) => {
    const cx = L + band * (i + .5);
    const hit = s("rect", { x: L + band * i, y: T - 20, width: band, height: H - T - B + 20, class: "hit" });
    svg.append(hit);
    const a = bar(cx - bw - 1, y(vals[i][0]), bw, y(0), "var(--michal)"), b = bar(cx + 1, y(vals[i][1]), bw, y(0), "var(--marek)");
    if (a) svg.append(a); if (b) svg.append(b);
    return hit;
  });
  xLabels(svg, items, band, L, H - 6, xText);
  plot.replaceChildren(svg);
  attachTip(fig, svg, hits, items, W, label);
}
function leadChart(figId, items, won, label, start = 0) {
  const fig = $(figId), plot = fig.querySelector(".plot"), R = 10;
  let d = start; const diffs = items.map((g) => (d += won(g) ? 1 : -1));
  const span = Math.max(2, ...diffs.map(Math.abs));
  const y = (v) => T + (H - T - B) * (span - v) / (2 * span);
  const band = (W - L - R) / items.length, xc = (i) => L + band * (i + .5);
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Series lead after each game" });
  const tickStep = span <= 4 ? 1 : Math.ceil(span / 4);
  for (let v = -span; v <= span; v += tickStep) {
    svg.append(s("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? "axis0" : "grid" }));
    svg.append(s("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, v > 0 ? `+${v}` : v));
  }
  const hits = items.map((_, i) => { const r = s("rect", { x: L + band * i, y: T - 20, width: band, height: H - T - B + 20, class: "hit" }); svg.append(r); return r; });
  let path = `M${L},${y(0)}`;
  diffs.forEach((v, i) => { path += `H${xc(i)}V${y(v)}`; });
  svg.append(s("path", { d: path + `H${W - R}`, fill: "none", stroke: "var(--fg)", "stroke-width": 2, "stroke-linejoin": "round", "pointer-events": "none" }));
  diffs.forEach((v, i) => svg.append(s("circle", { cx: xc(i), cy: y(v), r: 4.5, fill: won(items[i]) ? "var(--michal)" : "var(--marek)", stroke: "var(--surface)", "stroke-width": 2, "pointer-events": "none" })));
  const last = diffs[diffs.length - 1];
  svg.append(s("text", { x: W - R, y: 12, "text-anchor": "end", style: "fill: var(--fg); font-weight: 600" }, last === 0 ? "Level" : `${last > 0 ? NAME.m : NAME.k} +${Math.abs(last)}`));
  xLabels(svg, items, band, L, H - 6, (it) => `#${it.n}`);
  plot.replaceChildren(svg);
  attachTip(fig, svg, hits, items, W, label);
}

function ppPointsOf(mt) { return [mt.sets.reduce((a, x) => a + x[0], 0), mt.sets.reduce((a, x) => a + x[1], 0)]; }
function ppPointsLabel(mt) { const [a, b] = ppPointsOf(mt), [sa, sb] = ppWins(mt); return `<b>Match #${mt.n}</b> · points ${a}:${b} · sets ${sa}:${sb}`; }
function rangeNote(p, shown, total, noun) {
  $(p + "-range-note").textContent = shown < total ? `Showing the last ${shown} of ${total} ${noun}.` : `All ${total} ${noun}.`;
}
// Compact one-line rows for the overview; the full cards live on the Games tab.
function recentBlock(key) {
  const v = VIEWS[key];
  const sec = el("section"); sec.dataset.sec = "overview";
  const hd = el("div", "sec-head");
  const all = el("button", "btn small", `All ${v.nouns} →`); all.type = "button";
  all.addEventListener("click", () => setSection(key, "games"));
  hd.append(el("h2", "", key === "nhl" ? "Recent games" : "Recent matches"), all);
  const list = el("div", "recent");
  for (const it of [...v.items].reverse().slice(0, 5)) {
    const b = el("button", "recent-row"); b.type = "button";
    let score, detail, w;
    if (key === "nhl") {
      w = nhlWon(it) ? "m" : "k";
      score = `${it.michal.team} ${it.michal.goals} : ${it.marek.goals} ${it.marek.team}`;
      detail = it.end_type === "regulation" ? "" : it.end_type === "overtime" ? "OT" : "SO";
    } else {
      w = ppWinner(it);
      const [a, c] = ppWins(it);
      score = `${a} : ${c}`;
      detail = it.sets.map(([m, k]) => `${m}:${k}`).join("  ");
    }
    const date = new Date(it.played_on + "T12:00").toLocaleDateString("en", { day: "numeric", month: "short" });
    const chip = w ? el("span", "chip " + w, NAME[w]) : el("span", "muted", "in progress");
    const badges = el("span", "recent-badges");
    for (const t of (key === "nhl" ? nhlBadges(it) : ppBadges(it)).slice(0, 2)) badges.append(el("span", "badge", t));
    b.append(el("span", "muted", `#${it.n}`), el("span", "muted", date), el("span", "recent-score", score), el("span", "muted recent-detail", detail), badges, chip);
    b.addEventListener("click", () => {
      openMatch(key, it); // details in a pop-up; the page stays where it was
    });
    list.append(b);
  }
  sec.append(hd, list);
  return sec;
}
// ---------- section menu ----------
const SECTIONS = {
  nhl: [["overview", "Overview"], ["ratings", "Ratings"], ["teams", "Teams"], ["stats", "Stats"], ["games", "Games"]],
  pingpong: [["overview", "Overview"], ["table", "Table"], ["drama", "Drama"], ["stats", "Stats"], ["games", "Matches"]],
};
const section = { nhl: "overview", pingpong: "overview" };
try { Object.assign(section, JSON.parse(localStorage.getItem("sections") || "{}")); } catch { /* storage off */ }
function renderSubnav() {
  const nav = $("subnav");
  nav.replaceChildren(...SECTIONS[active].map(([id, label]) => {
    const b = el("button", "subtab", label); b.type = "button";
    b.setAttribute("aria-pressed", String(section[active] === id));
    b.addEventListener("click", () => setSection(active, id));
    return b;
  }));
  $("view-" + active).dataset.sec = section[active];
}
function setSection(key, id) {
  section[key] = id;
  try { localStorage.setItem("sections", JSON.stringify(section)); } catch { /* storage off */ }
  VIEWS[key].expanded = id === "games";
  renderSubnav();
  renderView(key);
  window.scrollTo({ top: 0 });
}
// ---------- views ----------
const SHOW = 5;
const VIEWS = {
  nhl: {
    prefix: "nhl", noun: "game", nouns: "games", boardLabel: "wins", add: "Add NHL game",
    board: nhlBoard, totals: nhlTotals, card: nhlCard, insights: nhlInsights,
    charts(items, range) {
      const shown = range === "all" ? items : items.slice(-range);
      rangeNote("nhl", shown.length, items.length, "games");
      pairChart("nhl-goals-chart", shown, (g) => [g.michal.goals, g.marek.goals], nhlLabel, (g) => `#${g.n}`, "Goals per game for Mišo and Marek");
      const before = items.slice(0, items.length - shown.length);
      leadChart("nhl-lead-chart", shown, nhlWon, nhlLabel, before.filter(nhlWon).length * 2 - before.length);
    },
    empty: "No games yet. Tap “Add NHL game” and take a photo of the end-of-game stats screen.",
    footer: "EA NHL versus · read from the end-of-game stats screen",
    items: [], expanded: false, loaded: false, range: 10,
  },
  pingpong: {
    prefix: "pp", noun: "match", nouns: "matches", boardLabel: "match wins", add: "Add ping-pong match",
    board: ppBoard, totals: ppTotals, card: ppCard,
    insights: (items) => [...ppInsights(items), ppTable(VIEWS.pingpong.all)],
    charts(items, range) {
      const shown = range === "all" ? items : items.slice(-range);
      rangeNote("pp", shown.length, items.length, "matches");
      pairChart("pp-points-chart", shown, ppPointsOf, ppPointsLabel, (mt) => `#${mt.n}`, `Points per match for ${NAME.m} and ${NAME.k}`);
      const done = shown.filter(ppWinner), fig = $("pp-lead-chart");
      const before = items.slice(0, items.length - shown.length).filter(ppWinner);
      fig.hidden = !done.length;
      if (done.length) leadChart("pp-lead-chart", done, (mt) => ppWinner(mt) === "m", matchLabel, before.filter((mt) => ppWinner(mt) === "m").length * 2 - before.length);
    },
    empty: () => VIEWS.pingpong.all.length
      ? `No matches between ${NAME.m} and ${NAME.k} yet. Tap a name on the scoreboard to pick another pair, or check the Table.`
      : "No matches yet. Tap “Add ping-pong match” and take a photo of the score sheet.",
    footer: "Ping-pong · sets to 11, first to 3 sets wins the match",
    // all: every saved match; items: only the chosen pair, turned so the red player is on the left.
    all: [], items: [], expanded: false, loaded: false, range: 10,
  },
};
let active = location.hash === "#pingpong" ? "pingpong" : "nhl";

function renderBoard() {
  const v = VIEWS[active];
  setNames(active);
  const b = v.board(v.items), tot = b.a + b.b;
  $("board-label-m").textContent = $("board-label-k").textContent = v.boardLabel;
  $("series").textContent = v.loaded ? `${b.a} : ${b.b}` : "– : –";
  const pct = (x) => `${Math.round(x / tot * 1000) / 10}%`;
  $("pct-m").textContent = v.loaded && tot ? pct(b.a) : "–";
  $("pct-k").textContent = v.loaded && tot ? pct(b.b) : "–";
  $("series-sub").textContent = v.loaded && v.items.length ? `(${b.sub})` : "";
  $("series-sub").hidden = !$("series-sub").textContent;
  $("split-m").style.flexGrow = v.loaded && tot ? b.a : 1;
  $("split-k").style.flexGrow = v.loaded && tot ? b.b : 1;
  $("split-m").hidden = v.loaded && tot && !b.a; $("split-k").hidden = v.loaded && tot && !b.b;
  $("footer").textContent = v.footer;
  $("add-lbl").textContent = v.add;
  $("add").setAttribute("aria-label", v.add);
}
function renderList(key) {
  const v = VIEWS[key];
  const sorted = [...v.items].reverse();
  $(v.prefix + "-list").replaceChildren(...(v.expanded ? sorted : sorted.slice(0, SHOW)).map(v.card));
  const older = sorted.length - SHOW, more = $(v.prefix + "-more");
  more.hidden = older <= 0;
  const word = (n) => n === 1 ? v.noun : v.nouns;
  more.textContent = v.expanded ? `Show only the last ${SHOW} ${v.nouns}` : `Show ${older} older ${word(older)}`;
}
function renderView(key) {
  drawView(key);
  // Buttons on the page (form range, chart tips) read NAME later; leave it on the view on screen.
  if (key !== active) setNames(active);
}
function drawView(key) {
  const v = VIEWS[key], p = v.prefix;
  setNames(key);
  if (key === active) renderBoard();
  const state = $(p + "-state");
  const has = v.items.length > 0;
  for (const id of ["-charts", "-insights"]) $(p + id).hidden = !has;
  $(p + "-totals-wrap").hidden = !has || key !== active;
  $("board-expand").hidden = key === active && !has;
  if (!has) {
    state.hidden = false;
    if (v.loaded) state.textContent = typeof v.empty === "function" ? v.empty() : v.empty;
    $(p + "-list").replaceChildren(); $(p + "-more").hidden = true;
    if (key === "pingpong" && v.all.length) {
      // This pair has not played yet, but others have: say so and keep the table.
      const note = el("section"); note.dataset.sec = "overview drama stats";
      note.append(el("div", "state", state.textContent));
      $(p + "-insights").replaceChildren(note, ppTable(v.all));
      $(p + "-insights").hidden = false;
    }
    return;
  }
  state.hidden = true;
  const blocks = v.insights(v.items);
  blocks.splice(2, 0, recentBlock(key)); // storylines, form, then the latest results
  $(p + "-insights").replaceChildren(...blocks);
  v.totals(v.items);
  if (key === active) v.charts(v.items, v.range);
  renderList(key);
}
function setActive(key) {
  active = key;
  for (const k of Object.keys(VIEWS)) $(VIEWS[k].prefix + "-totals-wrap").hidden = true;
  VIEWS[key].expanded = section[key] === "games";
  renderSubnav();
  // In ping-pong the names on the scoreboard pick the pair; NHL is always Mišo vs Marek.
  $("name-m").disabled = $("name-k").disabled = key !== "pingpong";
  for (const id of ["name-m", "name-k"]) {
    $(id).title = key === "pingpong" ? "Tap to pick another player" : "";
    $(id).closest(".side").classList.toggle("pickable", key === "pingpong");
  }
  for (const k of Object.keys(VIEWS)) {
    $("view-" + k).hidden = k !== key;
    $("tab-" + k).setAttribute("aria-selected", String(k === key));
  }
  renderView(key);
}
async function load(key) {
  const v = VIEWS[key];
  try {
    const items = await api("GET", `/api/${key}`);
    items.forEach((it, i) => { it.n = i + 1; });
    if (key === "pingpong") { v.all = items; v.items = ppPair(items); v.elo = ppElo(items); } else v.items = items;
    v.loaded = true;
  } catch (e) {
    $(v.prefix + "-state").textContent = `Could not load: ${e.message}`;
    return;
  }
  renderView(key);
  loadHistory();
}
async function loadHistory() {
  if (!canEdit) return;
  try {
    const rows = await api("GET", `${EDIT}/history?limit=20`);
    const words = { create: "added", update: "changed", delete: "deleted" };
    $("history-list").replaceChildren(...rows.map((r) => {
      const when = new Date(r.at).toLocaleString();
      return el("li", "", `${when} · ${shortUser(r.user)} ${words[r.action] || r.action} ${r.entity === "nhl" ? "NHL game" : "ping-pong match"} (id ${r.entity_id})`);
    }));
  } catch { /* history is optional */ }
}

document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
  if (location.hash !== "#" + t.dataset.view) location.hash = t.dataset.view; else setActive(t.dataset.view);
}));
$("board-expand").addEventListener("click", () => {
  const b = $("board-expand"), open = b.getAttribute("aria-expanded") !== "true";
  b.setAttribute("aria-expanded", String(open));
  b.firstChild.textContent = open ? "Hide season stats " : "Season stats ";
  $("board-more").hidden = !open;
});
document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-range]"); if (!b) return;
  const v = VIEWS[seg.dataset.view];
  v.range = b.dataset.range === "all" ? "all" : Number(b.dataset.range);
  seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  if (seg.dataset.view === active) { setNames(active); v.charts(v.items, v.range); }
}));

// ---------- ping-pong pair picker: tap a name on the scoreboard, pick a player card ----------
const picker = $("picker");
function setPair(a, b) {
  pair = [a, b];
  try { localStorage.setItem("pair", JSON.stringify(pair)); } catch { /* storage off */ }
  const v = VIEWS.pingpong;
  v.items = ppPair(v.all);
  renderView("pingpong");
}
function openPicker(side) {
  const other = pair[1 - side];
  $("picker-title").textContent = side ? "Right player" : "Left player";
  const vs = (id) => VIEWS.pingpong.all.filter((mt) => [mt.player_a, mt.player_b].includes(id) && [mt.player_a, mt.player_b].includes(other)).length;
  $("picker-grid").replaceChildren(...PLAYER_IDS.map((id) => {
    const b = el("button", "pick" + (id === pair[side] ? " on" : ""));
    b.type = "button"; b.style.setProperty("--c", `var(--p-${id})`);
    const n = vs(id);
    const sub = id === pair[side] ? "Picked" : id === other ? "Other side · swaps sides" : n ? `${n} ${n === 1 ? "match" : "matches"} vs ${PLAYERS[other]}` : `No matches vs ${PLAYERS[other]} yet`;
    // A face from static/players/<id>.jpg when there is one, otherwise the first letter.
    const av = el("span", "avatar", PLAYERS[id][0]);
    const img = el("img"); img.alt = ""; img.src = `/static/players/${id}.jpg`;
    img.addEventListener("error", () => img.remove());
    av.append(img);
    b.append(av, el("span", "pick-name", PLAYERS[id]), el("span", "pick-sub", sub));
    b.addEventListener("click", () => {
      picker.close();
      if (id === pair[side]) return;
      const next = [...pair]; next[side] = id;
      if (id === other) next[1 - side] = pair[side]; // picking the other side's player swaps the two
      setPair(...next);
    });
    return b;
  }));
  picker.showModal();
}
// In ping-pong the whole side of the scoreboard (photo, name, numbers) opens the player picker.
// The name stays a button so the keyboard can reach it; its click bubbles up to the side.
[["name-m", 0], ["name-k", 1]].forEach(([id, i]) => $(id).closest(".side").addEventListener("click", () => { if (active === "pingpong") openPicker(i); }));
$("picker-close").addEventListener("click", () => picker.close());
picker.addEventListener("click", (e) => { if (e.target === picker) picker.close(); }); // tap outside closes
window.addEventListener("hashchange", () => setActive(location.hash === "#pingpong" ? "pingpong" : "nhl"));
// The section menu sticks to the top while scrolling; give it a hairline once it is stuck.
window.addEventListener("scroll", () => { const n = $("subnav"); n.classList.toggle("stuck", n.getBoundingClientRect().top <= 0.5); }, { passive: true });
for (const key of Object.keys(VIEWS)) $(VIEWS[key].prefix + "-more").addEventListener("click", () => { VIEWS[key].expanded = !VIEWS[key].expanded; renderList(key); });

// ---------- match details: a pop-up with the full card of one game or match ----------
const matchDlg = $("match");
function openMatch(sport, item) {
  let view = item, ids;
  if (sport === "pingpong") {
    // From the pair on screen the match is already turned to that pair; from the table, show it as it was saved.
    if (!item.raw) view = { ...item, raw: item, n: VIEWS.pingpong.all.indexOf(item) + 1, a: item.player_a, b: item.player_b };
    ids = [view.a, view.b];
  } else ids = ["michal", "marek"];
  const keep = { ...NAME }, keepIds = { ...SIDE_ID };
  [NAME.m, NAME.k] = ids.map((id) => PLAYERS[id]);
  [SIDE_ID.m, SIDE_ID.k] = ids;
  let card;
  try { card = sport === "nhl" ? nhlCard(view) : ppCard(view); } finally { Object.assign(NAME, keep); Object.assign(SIDE_ID, keepIds); }
  card.removeAttribute("id");
  // Edit opens the editor over this pop-up; delete stays on the full list, where the result is visible.
  card.querySelectorAll(".sheet-foot button").forEach((b) => {
    if (b.textContent === "Delete") b.remove();
    else b.addEventListener("click", () => matchDlg.close());
  });
  matchDlg.style.setProperty("--michal", `var(--p-${ids[0]})`);
  matchDlg.style.setProperty("--marek", `var(--p-${ids[1]})`);
  const vs = el("div", "match-vs");
  ids.forEach((id, i) => {
    const p = el("div", "match-player " + (i ? "k" : "m"));
    const av = el("span", "avatar", PLAYERS[id][0]);
    const img = el("img"); img.alt = ""; img.src = `/static/players/${id}.jpg`; img.addEventListener("error", () => img.remove());
    av.append(img);
    p.append(av, el("span", "match-name", PLAYERS[id]));
    vs.append(p);
    if (!i) vs.append(el("span", "match-v", "vs"));
  });
  const date = new Date(view.played_on + "T12:00").toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  $("match-title").textContent = sport === "nhl" ? `Game #${view.n}` : `Match #${view.n}`;
  $("match-body").replaceChildren(vs, el("p", "match-date muted", date), card);
  matchDlg.showModal();
}
$("match-close").addEventListener("click", () => matchDlg.close());
matchDlg.addEventListener("click", (e) => { if (e.target === matchDlg) matchDlg.close(); }); // tap outside closes

// ---------- choices: every drop-down in the editor opens a pop-up with big buttons instead ----------
// The <select> stays in the form (hidden) and keeps the value, so reading the form doesn't change.
const choiceDlg = $("choice");
const playerByName = (text) => PLAYER_IDS.find((p) => PLAYERS[p] === text);
function choiceFace(text) {
  const id = playerByName(text);
  if (!id) return null;
  const av = el("span", "choice-face", PLAYERS[id][0]); av.style.setProperty("--c", `var(--p-${id})`);
  const img = el("img"); img.alt = ""; img.src = `/static/players/${id}.jpg`; img.addEventListener("error", () => img.remove());
  av.append(img);
  return av;
}
function enhanceSelect(sel) {
  if (sel.dataset.pop) return;
  sel.dataset.pop = "1"; sel.hidden = true;
  const label = (sel.closest(".field") && sel.closest(".field").querySelector("span").textContent) || "Choose";
  const btn = el("button", "choice-btn"); btn.type = "button";
  btn.setAttribute("aria-haspopup", "dialog");
  const render = () => {
    const o = sel.selectedOptions[0], text = o ? o.textContent : "–";
    btn.replaceChildren(...[choiceFace(text), el("span", "choice-label", text), el("span", "choice-caret", "▾")].filter(Boolean));
    btn.setAttribute("aria-label", `${label}: ${text}`);
  };
  render();
  sel.addEventListener("change", render);
  btn.addEventListener("click", (e) => { e.preventDefault(); openChoice(label, sel); });
  sel.after(btn);
}
function openChoice(title, sel) {
  $("choice-title").textContent = title;
  $("choice-list").replaceChildren(...[...sel.options].map((o) => {
    const b = el("button", "choice" + (o.value === sel.value ? " on" : "")); b.type = "button";
    const face = choiceFace(o.textContent);
    b.append(...[face, el("span", "choice-label", o.textContent), o.value === sel.value ? el("span", "choice-check", "✓") : null].filter(Boolean));
    b.addEventListener("click", () => {
      choiceDlg.close();
      if (sel.value === o.value) return;
      sel.value = o.value;
      sel.dispatchEvent(new Event("change"));
    });
    return b;
  }));
  choiceDlg.showModal();
}
$("choice-close").addEventListener("click", () => choiceDlg.close());
choiceDlg.addEventListener("click", (e) => { if (e.target === choiceDlg) choiceDlg.close(); });
new MutationObserver(() => $("fields").querySelectorAll("select:not([data-pop])").forEach(enhanceSelect))
  .observe($("fields"), { childList: true, subtree: true });

// ---------- editor ----------
const dlg = $("editor"), fields = $("fields");
let editing = null; // {sport, id, photo}

function input(id, value, attrs = {}) {
  const i = el("input"); i.id = id; i.name = id;
  i.value = value == null ? "" : String(value);
  for (const k in attrs) i.setAttribute(k, attrs[k]);
  return i;
}
function field(label, control) { const f = el("label", "field"); f.append(el("span", "", label), control); return f; }
function markEmpty(root) { root.querySelectorAll("input").forEach((i) => i.classList.toggle("check", i.value.trim() === "")); }

function nhlFields(g) {
  fields.replaceChildren();
  const top = el("div", "frow");
  const end = el("select"); end.id = "end_type";
  for (const [v, t] of [["regulation", "Regulation"], ["overtime", "Overtime"], ["shootout", "Shootout"]]) { const o = el("option", "", t); o.value = v; end.append(o); }
  end.value = g.end_type || "regulation";
  top.append(field("Date", input("played_on", g.played_on || today(), { type: "date" })), field("Ended in", end));
  fields.append(top);
  const swapRow = el("div", "photo-row");
  const swap = el("button", "btn small", "Swap Mišo ↔ Marek"); swap.type = "button";
  swap.addEventListener("click", () => {
    for (const k of ["team", "goals", ...STATS.map((x) => x[0])]) {
      const a = $("michal_" + k), b = $("marek_" + k); [a.value, b.value] = [b.value, a.value];
    }
    markEmpty(fields);
  });
  swapRow.append(el("span", "muted", "Check every number against the photo."), swap);
  fields.append(swapRow);
  const grid = el("div", "stat-grid");
  grid.append(el("span", ""), el("span", "h m", "Mišo"), el("span", "h k", "Marek"));
  const rows = [["team", "Team", "text"], ["goals", "Goals", "int"], ...STATS];
  for (const [k, label, kind] of rows) {
    grid.append(el("span", "", label));
    for (const who of ["michal", "marek"]) {
      const attrs = kind === "int" ? { inputmode: "numeric", "aria-label": `${who} ${label}` } : kind === "pct" ? { inputmode: "decimal", "aria-label": `${who} ${label}` } : { "aria-label": `${who} ${label}`, placeholder: kind.startsWith("time") ? "00:00" : kind === "pp" ? "0/0" : "" };
      grid.append(input(`${who}_${k}`, g[who] ? g[who][k] : "", attrs));
    }
  }
  fields.append(grid);
  markEmpty(fields);
}
function nhlFromReading(r) {
  // Ask which side Mišo played; default the left team.
  const pick = el("div", "frow");
  const sel = el("select"); sel.id = "michal_side";
  const lo = el("option", "", `${r.left.team || "Left team"} (left)`); lo.value = "left";
  const ro = el("option", "", `${r.right.team || "Right team"} (right)`); ro.value = "right";
  sel.append(lo, ro);
  const apply = () => {
    const m = sel.value === "left" ? r.left : r.right, k = sel.value === "left" ? r.right : r.left;
    const keep = { played_on: $("played_on").value };
    nhlFields({ played_on: keep.played_on, end_type: r.end_type === "unknown" ? "regulation" : r.end_type, michal: m, marek: k });
    fields.prepend(pick);
  };
  sel.addEventListener("change", apply);
  pick.append(field("Mišo played as", sel));
  apply();
  if (r.end_type === "unknown") showReadError("The photo doesn't say whether it ended in regulation, overtime or a shootout. Check “Ended in”.");
}
function nhlCollect() {
  const num = (v) => v.trim() === "" ? null : Number(v.trim().replace(",", "."));
  const side = (who) => {
    const o = { team: $(`${who}_team`).value.trim().toUpperCase(), goals: num($(`${who}_goals`).value) };
    for (const [k, , kind] of STATS) { const v = $(`${who}_${k}`).value.trim(); o[k] = kind === "int" || kind === "pct" ? num(v) : v; }
    return o;
  };
  return { played_on: $("played_on").value, end_type: $("end_type").value, michal: side("michal"), marek: side("marek") };
}

// The ping-pong form follows the whiteboard: a left column (player_a) and a right column (player_b).
// While the form is open, who served first is kept as a column ("a" / "b") so it stays put when names change.
function setRow(i, m, k, names) {
  const r = el("div", "set-row data");
  r.append(el("span", "muted", `Set ${i + 1}`),
    input(`set_m_${i}`, m, { inputmode: "numeric", "aria-label": `Set ${i + 1} ${names[0]}` }),
    input(`set_k_${i}`, k, { inputmode: "numeric", "aria-label": `Set ${i + 1} ${names[1]}` }));
  const rm = el("button", "icon-btn", "×"); rm.type = "button"; rm.setAttribute("aria-label", `Remove set ${i + 1}`);
  rm.addEventListener("click", () => { const sets = ppSetsRaw(); sets.splice(i, 1); ppFields({ ...ppCollectBase(), sets }); });
  r.append(rm);
  return r;
}
function ppSetsRaw() { return [...fields.querySelectorAll(".set-row.data")].map((_, i) => [$(`set_m_${i}`).value, $(`set_k_${i}`).value]); }
function ppCollectBase() { return { played_on: $("played_on").value, player_a: $("player_a").value, player_b: $("player_b").value, serve: $("first_serve").value }; }
function playerSelect(id, value) {
  const s = el("select"); s.id = id;
  for (const p of PLAYER_IDS) { const o = el("option", "", PLAYERS[p]); o.value = p; s.append(o); }
  s.value = value; s.dataset.prev = value;
  return s;
}
function ppFields(mt, note) {
  // Players missing from the match (a new one, or names the photo reader didn't know) come from the pair on screen.
  let a = mt.player_a || null, b = mt.player_b || null;
  if (!a) a = [pair[0], pair[1], ...PLAYER_IDS].find((x) => x !== b);
  if (!b || b === a) b = [pair[1], pair[0], ...PLAYER_IDS].find((x) => x !== a);
  let serve = mt.serve;
  if (serve === undefined) serve = mt.first_serve === a ? "a" : mt.first_serve === b ? "b" : mt.star === "left" ? "a" : mt.star === "right" ? "b" : "";
  fields.replaceChildren();
  const who = el("div", "frow");
  const pa = playerSelect("player_a", a), pb = playerSelect("player_b", b);
  for (const [s, other] of [[pa, pb], [pb, pa]]) s.addEventListener("change", () => {
    if (s.value === other.value) other.value = s.dataset.prev; // same person twice: swap them
    ppFields({ ...ppCollectBase(), sets: ppSetsRaw() }, note);
  });
  who.append(field("Left column", pa), field("Right column", pb));
  fields.append(who);
  const top = el("div", "frow");
  const fs = el("select"); fs.id = "first_serve";
  for (const [v, t] of [["", "Not known"], ["a", PLAYERS[a]], ["b", PLAYERS[b]]]) { const o = el("option", "", t); o.value = v; fs.append(o); }
  fs.value = serve;
  top.append(field("Date", input("played_on", mt.played_on || today(), { type: "date" })), field("Served first (set 1)", fs));
  fields.append(top);
  if (note) fields.append(note);
  const names = [PLAYERS[a], PLAYERS[b]];
  const hdr = el("div", "set-row");
  // Each column header in the colour of the player picked for it, not the scoreboard's left / right colour.
  const ha = el("span", "h", names[0]), hb = el("span", "h", names[1]);
  ha.style.color = `var(--p-${a})`; hb.style.color = `var(--p-${b})`;
  hdr.append(el("span", ""), ha, hb, el("span", ""));
  fields.append(hdr);
  const sets = mt.sets && mt.sets.length ? mt.sets : [["", ""]];
  sets.forEach(([m, k], i) => fields.append(setRow(i, m, k, names)));
  // No swap button: the Left / Right column pickers above already swap the names.
  const tools = el("div", "photo-row center");
  const add = el("button", "btn small", "+ Add set"); add.type = "button";
  add.addEventListener("click", () => { const s = ppSetsRaw(); s.push(["", ""]); ppFields({ ...ppCollectBase(), sets: s }, note); });
  tools.append(add);
  fields.append(tools);
  markEmpty(fields);
}
function ppCollect() {
  const n = (v) => v.trim() === "" ? null : Number(v.trim());
  const { serve, ...base } = ppCollectBase();
  return {
    ...base,
    first_serve: serve === "a" ? base.player_a : serve === "b" ? base.player_b : null,
    sets: ppSetsRaw().filter(([m, k]) => m.trim() !== "" || k.trim() !== "").map(([m, k]) => [n(m), n(k)]),
  };
}

// `retry`, when given, adds a "Try again" button (Gemini is often busy for a few seconds only).
function showReadError(msg, retry) {
  const e = $("read-error"); e.textContent = msg; e.hidden = !msg;
  if (msg && retry) {
    const b = el("button", "btn retry", "Try again"); b.type = "button";
    b.addEventListener("click", retry);
    e.append(b);
  }
}
function showFormErrors(list) {
  const box = $("form-errors");
  if (!list || !list.length) { box.hidden = true; return; }
  const ul = el("ul"); list.forEach((t) => ul.append(el("li", "", t)));
  box.replaceChildren(el("strong", "", "Can't save yet:"), ul); box.hidden = false;
  box.scrollIntoView({ block: "nearest" });
}

function openEditor(sport, item) {
  editing = { sport, id: item ? item.id : null, photo: item ? item.photo : null };
  $("editor-title").textContent = `${item ? "Edit" : "Add"} ${sport === "nhl" ? "NHL game" : "ping-pong match"}`;
  $("photo-status").textContent = item && item.photo ? "Photo attached" : "";
  $("photo-input").value = ""; $("photo-camera").value = "";
  showReadError(""); showFormErrors(null);
  if (sport === "nhl") nhlFields(item || {}); else ppFields(item || {});
  dlg.showModal();
}
// Logged out the + is grey; tapping it asks for the login first.
$("add").addEventListener("click", () => { if (canEdit) openEditor(active, null); else location.href = `/edit/login?to=${active}`; });
// Logged out: the person icon logs in. Logged in: it logs out of Cloudflare Access.
$("account").addEventListener("click", () => {
  if (!canEdit) location.href = `/edit/login?to=${active}`;
  else openLogout();
});
// Log out asks first, in the same kind of window as the rest of the app.
const logoutDlg = $("logout");
function openLogout() {
  const who = shortUser(editorUser);
  $("logout-user").textContent = who;
  // The server knows which player the login email belongs to (PLAYER_EMAILS); show their photo.
  const id = editorPlayer;
  const face = $("logout-face");
  if (id) { showFace(face, id); face.style.borderColor = `var(--p-${id})`; } else face.hidden = true;
  logoutDlg.showModal();
}
$("logout-close").addEventListener("click", () => logoutDlg.close());
$("logout-cancel").addEventListener("click", () => logoutDlg.close());
// Log out in the background and stay in the app: Cloudflare's logout address clears the login cookie
// for this site. Only if the login is somehow still there do we open Cloudflare's own logout page.
$("logout-go").addEventListener("click", async () => {
  const go = $("logout-go"); go.disabled = true;
  try { await fetch("/cdn-cgi/access/logout", { redirect: "manual", credentials: "same-origin", cache: "no-store" }); } catch { /* checked below */ }
  let still = false;
  try { await api("GET", `${EDIT}/me`); still = true; } catch { /* logged out */ }
  if (still) { location.href = "/cdn-cgi/access/logout"; return; }
  go.disabled = false;
  logoutDlg.close();
  editorUser = ""; editorPlayer = null; canEdit = false;
  applyLogin();
  toast("Logged out");
});
logoutDlg.addEventListener("click", (e) => { if (e.target === logoutDlg) logoutDlg.close(); }); // tap outside closes
$("editor-close").addEventListener("click", () => dlg.close());
$("editor-cancel").addEventListener("click", () => dlg.close());
fields.addEventListener("input", (e) => { if (e.target.tagName === "INPUT") e.target.classList.toggle("check", e.target.value.trim() === ""); });

// "Take photo" opens the camera on phones, "Choose photo" the gallery; both read the photo the same way.
function readPhoto(e) {
  const file = e.target.files[0];
  if (!file) return;
  const upload = () => { const fd = new FormData(); fd.append("photo", file); return api("POST", `${EDIT}/${editing.sport}/read`, fd); };
  runReading(upload);
}

// Sends the photo for reading and fills the form. When Gemini fails but the photo was saved,
// "Try again" reads the saved photo; when the upload itself failed, it sends the photo again.
async function runReading(send) {
  const status = $("photo-status");
  const sport = editing.sport;
  status.textContent = "Reading the photo…";
  showReadError("");
  // The server waits and asks Gemini again when it is busy; say so if it takes a while.
  const slow = setTimeout(() => { status.textContent = "Still reading. Gemini is busy, trying again…"; }, 8000);
  try {
    const res = await send();
    if (editing.sport !== sport) return; // the editor was closed and opened for the other sport
    editing.photo = res.photo;
    if (res.error) {
      status.textContent = "Photo attached";
      const name = res.photo;
      showReadError(res.error, () => runReading(() => api("POST", `${EDIT}/${sport}/read/${name}`)));
      return;
    }
    status.textContent = "Photo read. Check the numbers.";
    if (editing.sport === "nhl") nhlFromReading(res.reading);
    else {
      const r = res.reading;
      const note = r.names_matched ? null : el("div", "alert", `Couldn't tell who played from the names on the board (${(r.names || []).filter(Boolean).join(", ") || "none"}). Pick the player for each column.`);
      ppFields({ played_on: $("played_on").value, player_a: r.player_a, player_b: r.player_b, first_serve: r.first_serve, star: r.star_side,
        sets: r.sets.map(([m, k]) => [m ?? "", k ?? ""]) }, note);
    }
  } catch (err) {
    status.textContent = "";
    showReadError(err.message, () => runReading(send));
  } finally {
    clearTimeout(slow);
  }
}
$("photo-input").addEventListener("change", readPhoto);
$("photo-camera").addEventListener("change", readPhoto);

$("editor-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = editing.sport === "nhl" ? nhlCollect() : ppCollect();
  data.photo = editing.photo;
  const save = $("editor-save"); save.disabled = true;
  try {
    if (editing.id) await api("PUT", `${EDIT}/${editing.sport}/${editing.id}`, data);
    else await api("POST", `${EDIT}/${editing.sport}`, data);
    dlg.close();
    toast(editing.id ? "Saved" : "Added");
    await load(editing.sport);
  } catch (err) {
    showFormErrors(err.errors || [err.message]);
  } finally { save.disabled = false; }
});

// Shows or hides everything that needs a login: the add button text, Edit/Delete and the change history.
function applyLogin() {
  $("history").hidden = !canEdit;
  $("add").classList.toggle("off", !canEdit);
  $("add").title = canEdit ? "" : "Log in to add";
  const acc = $("account");
  acc.classList.toggle("on", canEdit);
  acc.setAttribute("aria-label", canEdit ? `Logged in as ${shortUser(editorUser)}. Log out` : "Log in");
  acc.title = acc.getAttribute("aria-label");
  for (const key of Object.keys(VIEWS)) if (VIEWS[key].loaded) renderView(key);
  if (!VIEWS[active].loaded) renderBoard();
}
async function checkLogin() {
  try { const me = await api("GET", `${EDIT}/me`); editorUser = me.user; editorPlayer = me.player; canEdit = true; } catch { canEdit = false; }
  applyLogin();
  if (canEdit) loadHistory();
}

setActive(active);
applyLogin();
load("nhl"); load("pingpong");
checkLogin();
