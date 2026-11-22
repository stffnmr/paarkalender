'use strict';

// Paarkalender: Monat als Kalender oder Liste, links/rechts je Person, Gemeinsames über beide Spalten.
// Muster wie im Planer: ein Zustandsobjekt, HTML als Template-Strings, Klick-Delegation über data-act.

const S = {
  me: null, users: [], userById: {}, today: '', colors: [],
  view: pref('view', 'cal'),           // cal | list | src
  month: null,                         // Date (1. des Monats)
  events: [], evById: {},
  sources: [], adminUsers: [],
  form: null,                          // offener Dialog
};

// --- Hilfen -----------------------------------------------------------------------

function pref(key, fallback) {
  try { return localStorage.getItem('paar.' + key) || fallback; } catch (_) { return fallback; }
}
function setPref(key, val) {
  try { localStorage.setItem('paar.' + key, val); } catch (_) { /* privat, egal */ }
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function api(method, path, body) {
  const opt = { method, headers: { 'X-Paar': '1' }, credentials: 'same-origin' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(path, opt);
  if (r.status === 401) { location.href = '/login'; throw new Error('abgemeldet'); }
  let data = {};
  try { data = await r.json(); } catch (_) { /* kein JSON */ }
  if (!r.ok) throw new Error(data.error || `Fehler ${r.status}`);
  return data;
}

let toastTimer = 0;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

const pad = (n) => String(n).padStart(2, '0');
const isoD = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseD = (s) => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), 12);
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12);
const wdIdx = (d) => (d.getDay() + 6) % 7;
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const WD_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 864e5 + 1) / 7);
}
function longDate(s) {
  const d = parseD(s);
  return `${WD_LONG[wdIdx(d)]}, ${d.getDate()}. ${MON[d.getMonth()]} ${d.getFullYear()}`;
}
function shortDate(s) {
  const d = parseD(s);
  return `${WD[wdIdx(d)]} ${d.getDate()}.${d.getMonth() + 1}.`;
}
function relTime(iso) {
  if (!iso) return '';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Min.`;
  if (min < 24 * 60) return `vor ${Math.round(min / 60)} Std.`;
  return shortDate(iso.slice(0, 10));
}

const ICON = {
  prev: '<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3 5 8l5 5"/></svg>',
  next: '<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 3 5 5-5 5"/></svg>',
  plus: '<svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 1.5v9M1.5 6h9"/></svg>',
  close: '<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
  up: '<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 10 4-4 4 4"/></svg>',
  down: '<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>',
  cal: '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="14" height="12.5" rx="2"/><path d="M3 8.5h14M7 2.5v4M13 2.5v4"/></svg>',
  user: '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="10" cy="7" r="3.2"/><path d="M3.5 17c.8-3.3 3.4-5 6.5-5s5.7 1.7 6.5 5"/></svg>',
  muell: '<svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h8M4.5 3V2h3v1M3 3l.6 7.5h4.8L9 3"/></svg>',
  geb: '<svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 10.5h8V6.5H2zM2 8.3c1.3.8 2.7.8 4 0s2.7-.8 4 0M6 6.5V4.5M6 3.2c-.6-.6-.4-1.4 0-2 .4.6.6 1.4 0 2z"/></svg>',
  tag: '<svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="m6 1.3 1.4 2.9 3.1.4-2.3 2.2.6 3.1L6 8.4 3.2 9.9l.6-3.1-2.3-2.2 3.1-.4z"/></svg>',
  ferien: '<svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="6" cy="6" r="2.2"/><path d="M6 1v1.2M6 9.8V11M1 6h1.2M9.8 6H11M2.5 2.5l.8.8M8.7 8.7l.8.8M2.5 9.5l.8-.8M8.7 3.3l.8-.8"/></svg>',
  allg: '<svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="6" cy="6" r="3"/></svg>',
};
const SYMBOLS = [['', 'ohne'], ['muell', 'Abfall (farbige Punkte)'], ['geb', 'Geburtstag'], ['tag', 'Feiertag & Anlass'], ['ferien', 'Ferien (Zeitraum)']];
const EVERY = [[15, 'alle 15 Minuten'], [30, 'alle 30 Minuten'], [60, 'stündlich'], [180, 'alle 3 Stunden'], [1440, 'täglich']];
const ACTIONS = [['show', 'mit Titel'], ['busy', 'nur belegt'], ['hide', 'ausblenden']];
const symIcon = (sym) => ICON[sym] || ICON.allg;

// Abfall: Quellen mit Symbol „muell“ erscheinen als farbiger Punkt je Tonne neben dem Datum (Titel → Tonne);
// mehrfache Einträge derselben Tonne am selben Tag ergeben einen Punkt, Unbekanntes (z. B. Sperrmüll) bleibt Text.
const BINS = [['schwarz', 'Hausmüll', /schwarz|haus|rest/i], ['blau', 'Altpapier', /blau|papier|pappe|karton/i],
  ['gelb', 'Wertstoff', /gelb|wertstoff|verpack/i], ['braun', 'Biomüll', /braun|bio/i]];
const binOf = (ev) => (ev.symbol === 'muell' ? BINS.find((b) => b[2].test(ev.title)) || null : null);
const binDot = (b) => `<span class="bin bin-${b[0]}"></span>`;

function splitBins(gens) {
  const found = new Set(gens.map((g) => binOf(g.ev)).filter(Boolean));
  return { bins: BINS.filter((b) => found.has(b)), rest: gens.filter((g) => !binOf(g.ev)) };
}

function binsHtml(bins) {
  return bins.length ? `<span class="bins" role="img" aria-label="Abfuhr: ${bins.map((b) => b[1]).join(', ')}">${bins.map(binDot).join('')}</span>` : '';
}

// --- Termine aufbereiten -------------------------------------------------------------

function sideOf(ev) {
  if (ev.who === 'j') return 'j';
  if (ev.who === 'a') return 'a';
  const u = S.userById[ev.who];
  return u ? String(u.side) : 'a';
}

function whoName(ev) {
  if (ev.who === 'j') return 'Gemeinsam';
  if (ev.who === 'a') return 'Allgemein';
  return S.userById[ev.who]?.name || '?';
}

// erster und letzter Kalendertag eines Termins (ISO)
function eventDays(ev) {
  const s = ev.start.slice(0, 10);
  let e;
  if (ev.allday) e = isoD(addDays(parseD(ev.end.slice(0, 10)), -1));
  else {
    e = ev.end.slice(0, 10);
    if (e > s && ev.end.slice(11) === '00:00') e = isoD(addDays(parseD(e), -1));
  }
  return [s, e < s ? s : e];
}

function timeLabel(ev, day, short) {
  if (ev.allday) return 'ganztägig';
  const [d1, d2] = eventDays(ev);
  const st = ev.start.slice(11), et = ev.end.slice(11);
  if (d1 !== d2) {
    if (day === d1) return `ab ${st}`;
    if (day === d2) return `bis ${et}`;
    return 'ganztägig';
  }
  if (short && !ev.busy) return st;
  return st === et ? st : `${st}–${et}`;
}

function sortKey(ev, day) {
  if (ev.allday) return '0';
  return ev.start.slice(0, 10) === day ? '1' + ev.start.slice(11) : '0';
}

// Tag → Termine; dazu Zeitraum der Ansicht
function indexByDay(from, to) {
  const map = {};
  for (const ev of S.events) {
    const [d1, d2] = eventDays(ev);
    let d = parseD(d1 < from ? from : d1);
    const last = d2 > to ? to : d2;
    while (isoD(d) <= last) {
      (map[isoD(d)] ||= []).push(ev);
      d = addDays(d, 1);
    }
  }
  for (const [day, list] of Object.entries(map)) list.sort((a, b) => sortKey(a, day).localeCompare(sortKey(b, day)) || a.title.localeCompare(b.title));
  return map;
}

function monthRange() {
  const first = S.month;
  const start = addDays(first, -wdIdx(first));
  const lastOfMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12);
  const end = addDays(lastOfMonth, 6 - wdIdx(lastOfMonth));
  return [start, end];
}

async function loadEvents() {
  const [start, end] = monthRange();
  const data = await api('GET', `/api/events?from=${isoD(start)}&to=${isoD(addDays(end, 1))}`);
  S.events = data.events;
  S.evById = Object.fromEntries(S.events.map((e) => [e.id, e]));
}

// Allgemeine Termine eines Tages; Zeiträume (Ferien) nur am ersten sichtbaren Tag und montags beschriften
function generalOf(list, day, viewStart, forList) {
  const out = [];
  for (const ev of list) {
    if (sideOf(ev) !== 'a' || (forList && !ev.in_list)) continue;
    const [d1, d2] = eventDays(ev);
    const ranged = d1 !== d2;
    const label = !ranged || day === d1 || day === viewStart || wdIdx(parseD(day)) === 0;
    out.push({ ev, ranged, label, holiday: ev.symbol === 'ferien' });
  }
  return out;
}

// --- Monat: Kalender ------------------------------------------------------------------

function chipHtml(ev, day, side) {
  return `<button type="button" class="chip side-${side}${ev.busy ? ' busy' : ''}${side === 'j' ? ' span2' : ''}" data-act="ev" data-id="${ev.id}">`
    + `<span class="ct">${esc(ev.title)}</span><span class="ci">${esc(timeLabel(ev, day, true))}</span></button>`;
}

// Zeilen: Gemeinsames über beide Spalten, sonst links/rechts nebeneinander
function calRows(list, day) {
  const rows = [];
  let open = null;
  for (const ev of list) {
    const side = sideOf(ev);
    if (side === 'a') continue;
    if (side === 'j') { rows.push([chipHtml(ev, day, 'j')]); open = null; continue; }
    const k = +side;
    if (!open || open[k]) { open = [null, null]; rows.push(open); }
    open[k] = chipHtml(ev, day, side);
  }
  return rows.map((r) => `<div class="lrow">${r.length === 1 ? r[0] : r.map((x) => x || '<span class="gap"></span>').join('')}</div>`).join('');
}

function renderCal() {
  const [start, end] = monthRange();
  const from = isoD(start), to = isoD(end);
  const byDay = indexByDay(from, to);
  const cells = [];
  for (let d = start; isoD(d) <= to; d = addDays(d, 1)) {
    const day = isoD(d);
    const list = byDay[day] || [];
    const { bins, rest: gens } = splitBins(generalOf(list, day, from, false));
    const cls = ['cell'];
    if (d.getMonth() !== S.month.getMonth()) cls.push('off');
    if (wdIdx(d) >= 5) cls.push('weekend');
    if (day === S.today) cls.push('today');
    if (gens.some((g) => g.holiday)) cls.push('holiday');
    if (gens.some((g) => g.label)) cls.push('has-gen');
    const genHtml = gens.filter((g) => g.label).map((g) => `<span class="gen">${symIcon(g.ev.symbol)}${esc(g.ev.title)}</span>`).join('');
    cells.push(`<div class="${cls.join(' ')}">
      <button type="button" class="cell-hit" data-act="day" data-day="${day}" aria-label="${esc(longDate(day))}"></button>
      <div class="chead"><span class="num">${d.getDate()}</span>${binsHtml(bins)}<span class="gens">${genHtml}</span></div>
      <div class="lanes">${calRows(list, day)}</div>
    </div>`);
  }
  return `<div class="weekdays">${WD.map((w) => `<span>${w}</span>`).join('')}</div><div class="month">${cells.join('')}</div>`;
}

// --- Monat: Liste -----------------------------------------------------------------------

function entHtml(ev, day) {
  const side = sideOf(ev);
  const sub = [ev.location, ev.note].filter(Boolean).join(' · ');
  return `<button type="button" class="ent side-${side}${ev.busy ? ' busy' : ''}" data-act="ev" data-id="${ev.id}">
    <span class="eti"><span class="dot${ev.busy ? ' busy' : ''}"></span><span class="etl">${esc(ev.title)}</span><span class="etm">${esc(timeLabel(ev, day, false))}</span></span>
    ${sub ? `<span class="es">${esc(sub)}</span>` : ''}
  </button>`;
}

// Abschnitte in zeitlicher Folge: Gemeinsames über beide Spalten, dazwischen je Person eine Spalte
function listBlocks(list, day) {
  const blocks = [];
  let cur = null;
  for (const ev of list) {
    const side = sideOf(ev);
    if (side === 'a') continue;
    const joint = side === 'j';
    if (!cur || cur.joint !== joint) {
      cur = { joint, cols: joint ? [[]] : [[], []] };
      blocks.push(cur);
    }
    cur.cols[joint ? 0 : +side].push(entHtml(ev, day));
  }
  return blocks.map((b) => `<div class="lrow">${b.joint
    ? `<div class="lcol span2">${b.cols[0].join('')}</div>`
    : b.cols.map((c) => `<div class="lcol">${c.join('')}</div>`).join('')}</div>`).join('');
}

function colHead() {
  const left = S.users.find((u) => u.side === 0), right = S.users.find((u) => u.side === 1);
  const name = (u, side) => `<span class="colname side-${side}"><span class="dot"></span>${esc(u ? u.name : '—')}</span>`;
  return `<div class="colhead"><span class="spacer"></span><div class="lrow">${name(left, 0)}${name(right, 1)}</div></div>`;
}

function renderList() {
  const first = S.month;
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12);
  const from = isoD(first), to = isoD(last);
  const byDay = indexByDay(from, to);
  const out = [colHead()];
  let kw = null, any = false;
  for (let d = first; isoD(d) <= to; d = addDays(d, 1)) {
    const day = isoD(d);
    const list = byDay[day] || [];
    const { bins, rest: gens } = splitBins(generalOf(list, day, from, true).filter((g) => g.label));
    const own = list.filter((ev) => sideOf(ev) !== 'a');
    if (!own.length && !gens.length && !bins.length) continue;
    any = true;
    const w = isoWeek(d);
    if (w !== kw) {
      kw = w;
      const mon = addDays(d, -wdIdx(d)), sun = addDays(mon, 6);
      const span = mon.getMonth() === sun.getMonth()
        ? `${mon.getDate()}.–${sun.getDate()}. ${MON[sun.getMonth()]}`
        : `${mon.getDate()}. ${MON[mon.getMonth()].slice(0, 3)}. – ${sun.getDate()}. ${MON[sun.getMonth()].slice(0, 3)}.`;
      out.push(`<div class="kw">KW ${w} · ${span}</div>`);
    }
    const cls = ['lday'];
    if (wdIdx(d) >= 5) cls.push('weekend');
    if (day < S.today) cls.push('past');
    if (day === S.today) cls.push('today');
    const genHtml = gens.length ? `<div class="lgens">${gens.map((g) => `<span class="gen">${symIcon(g.ev.symbol)}${esc(g.ev.title)}</span>`).join('')}</div>` : '';
    out.push(`<div class="${cls.join(' ')}" id="d-${day}">
      <div class="ldate"><span class="lwd">${WD[wdIdx(d)]}</span><span class="lnum">${d.getDate()}</span>${binsHtml(bins)}</div>
      <div class="lrows">${genHtml}${listBlocks(list, day)}</div>
    </div>`);
  }
  if (!any) out.push('<p class="empty">In diesem Monat steht nichts an.</p>');
  return out.join('');
}

// --- Kalender-Seite ----------------------------------------------------------------------

function legendHtml() {
  const left = S.users.find((u) => u.side === 0), right = S.users.find((u) => u.side === 1);
  const lg = (u, side, hint) => (u ? `<span class="lg side-${side}"><span class="dot"></span>${esc(u.name)} <span class="lg-hint">${hint}</span></span>` : '');
  return `<div class="legend">
    ${lg(left, 0, 'links')}${lg(right, 1, 'rechts')}
    <span class="lg side-j"><span class="dot"></span>Gemeinsam <span class="lg-hint">über beide</span></span>
    <span class="lg side-a"><span class="dot busy"></span>nur belegt</span>
    ${BINS.filter((b) => S.events.some((ev) => binOf(ev) === b)).map((b) => `<span class="lg">${binDot(b)}${b[1]}</span>`).join('')}
  </div>`;
}

function renderCalendarPage() {
  const label = `${MON[S.month.getMonth()]} ${S.month.getFullYear()}`;
  const body = S.view === 'list' ? renderList() : renderCal();
  return `<div class="main"><section class="pane">
    <div class="pane-head">
      <div class="head-left">
        <div class="month-nav">
          <button type="button" class="icon-btn" data-act="month" data-step="-1" aria-label="Vorheriger Monat">${ICON.prev}</button>
          <span class="month-label">${label}</span>
          <button type="button" class="icon-btn" data-act="month" data-step="1" aria-label="Nächster Monat">${ICON.next}</button>
        </div>
        <button type="button" class="btn btn-ghost" data-act="month" data-step="0">Heute</button>
      </div>
      <div class="seg" role="group" aria-label="Ansicht">
        <button type="button" data-act="view" data-view="cal" aria-pressed="${S.view === 'cal'}">Kalender</button>
        <button type="button" data-act="view" data-view="list" aria-pressed="${S.view === 'list'}">Liste</button>
      </div>
      <div class="head-tools">
        <button type="button" class="btn btn-tint" data-act="joint-new">${ICON.plus}Termin</button>
      </div>
    </div>
    ${S.view === 'cal' ? legendHtml() : ''}
    ${body}
  </section></div>`;
}

// --- Quellen-Seite ------------------------------------------------------------------------

function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return ''; }
}
function everyLabel(n) { return (EVERY.find((e) => e[0] === n) || [0, `alle ${n} Min.`])[1]; }

function condText(c) {
  const parts = [];
  if (c.category) parts.push(c.category);
  if (c.title) parts.push(`„${c.title}“`);
  if (c.end_before) parts.push(`bis ${c.end_before} Uhr`);
  if (c.start_from) parts.push(`ab ${c.start_from} Uhr`);
  if (c.allday === true) parts.push('ganztägig');
  if (c.allday === false) parts.push('mit Uhrzeit');
  return parts.join(' ') || 'Alle';
}
function actionText(a, label) {
  if (a === 'busy') return `belegt als „${label || 'Belegt'}“`;
  return a === 'hide' ? 'aus' : 'mit Titel';
}
function rulesTags(rules) {
  if (!rules) return '';
  const tags = (rules.rules || []).map((r) => `${condText(r.if)}: ${actionText(r.then, r.label || rules.label)}`);
  tags.push(`${tags.length ? 'Sonst' : 'Alles'}: ${actionText(rules.default || 'show', rules.label)}`);
  return `<span class="tags">${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span>`;
}

function stateHtml(s) {
  if (s.error) return `<span class="src-state err" title="${esc(s.error)}"><span class="st-dot"></span><span class="txt">${esc(s.error)}</span></span>`;
  if (s.ok_at) return `<span class="src-state"><span class="st-dot"></span><span class="txt">${esc(relTime(s.ok_at))}</span></span>`;
  return '<span class="src-state"><span class="st-dot wait"></span><span class="txt">noch nicht abgerufen</span></span>';
}

function srcRow(s) {
  const side = s.owner_id == null ? 'a' : String(S.userById[s.owner_id]?.side ?? 'a');
  const editable = 'url' in s;
  const icon = s.owner_id == null ? symIcon(s.symbol) : ICON.cal;
  const meta = [editable ? hostOf(s.url) : '', everyLabel(s.every_min), s.n_kept != null ? `${s.n_kept} Termine` : ''].filter(Boolean).join(' · ');
  const inner = `<span class="src-ico">${icon}</span>
    <span class="src-text"><span class="src-name">${esc(s.name)}</span><span class="src-meta">${esc(meta)}</span>${editable ? rulesTags(s.rules) : ''}</span>
    ${stateHtml(s)}`;
  return editable
    ? `<button type="button" class="src side-${side}" data-act="src-edit" data-id="${s.id}">${inner}</button>`
    : `<div class="src side-${side}">${inner}</div>`;
}

function renderSourcesPage() {
  const me = S.me;
  const mine = S.sources.filter((s) => s.owner_id === me.id);
  const general = S.sources.filter((s) => s.owner_id == null);
  const others = S.users.filter((u) => u.id !== me.id);
  const sec = (side, title, sub, rows, add) => `<div class="sec side-${side}">
    <h3 class="sec-head">${esc(title)} <span class="sec-sub">${esc(sub)}</span></h3>
    ${rows.length ? rows.map(srcRow).join('') : '<p class="empty">Noch keine Quelle.</p>'}
    ${add ? `<div class="add-row"><button type="button" class="add-link" data-act="${add.act}">${ICON.plus}${esc(add.label)}</button></div>` : ''}
  </div>`;
  const parts = [
    sec(me.side, 'Meine Quellen', 'nur du kannst sie ändern – Regeln entscheiden, was die anderen sehen', mine, { act: 'src-new', label: 'Quelle' }),
    ...others.map((u) => sec(u.side, `Quellen von ${u.name}`, `verwaltet ${u.name} selbst`, S.sources.filter((s) => s.owner_id === u.id), null)),
    sec('a', 'Allgemeine Quellen', 'Müll, Ferien, Geburtstage … – für alle sichtbar, alle können sie ändern', general, { act: 'src-new-general', label: 'Allgemeine Quelle' }),
  ];
  const usersHtml = me.is_admin ? `<div class="sec">
      <h3 class="sec-head">Nutzer <span class="sec-sub">nur für Admins</span></h3>
      ${S.adminUsers.map((u) => `<button type="button" class="src side-${u.side}" data-act="user-edit" data-id="${u.id}">
        <span class="src-ico">${ICON.user}</span>
        <span class="src-text"><span class="src-name">${esc(u.name)}</span><span class="src-meta">${esc(u.username)} · ${u.side ? 'rechte' : 'linke'} Spalte</span></span>
        <span class="role${u.is_admin ? '' : ' plain'}">${u.is_admin ? 'Admin' : 'Mitglied'}</span>
      </button>`).join('')}
      <div class="add-row"><button type="button" class="add-link" data-act="user-new">${ICON.plus}Nutzer anlegen</button></div>
    </div>` : '';
  return `<div class="main">
    <section class="pane pane-list">
      <div class="pane-head">
        <div class="head-left">
          <button type="button" class="icon-btn" data-act="view" data-view="${pref('calview', 'cal')}" aria-label="Zurück zum Kalender">${ICON.prev}</button>
          <div class="head-title"><h2>Quellen</h2><span class="hint">Woher der Paarkalender seine Termine holt</span></div>
        </div>
      </div>
      ${parts.join('')}
    </section>
    <section class="pane pane-side">
      <div class="pane-head"><div class="head-title"><h2>Mein Konto</h2><span class="hint">angemeldet als ${esc(me.username)}</span></div></div>
      <div class="side-body">
        <div class="group"><label class="group-label" for="acc-name">Anzeigename</label><input id="acc-name" class="field" value="${esc(me.name)}" maxlength="40"></div>
        <div class="group"><span class="group-label">Farbe</span><div class="swatches">${S.colors.map((c) => `<button type="button" class="swatch" data-act="acc-color" data-color="${c}" aria-pressed="${c === me.color}" aria-label="Farbe ${c}"></button>`).join('')}</div></div>
        <div class="group"><label class="group-label" for="acc-old">Passwort ändern</label>
          <input id="acc-old" class="field" type="password" placeholder="bisheriges Passwort" autocomplete="current-password">
          <input id="acc-new" class="field" type="password" placeholder="neues Passwort (mind. 12 Zeichen)" autocomplete="new-password">
          <span class="hint">Andere Geräte werden dabei abgemeldet, dieses bleibt angemeldet.</span>
        </div>
        <div><button type="button" class="btn btn-primary" data-act="acc-save">Speichern</button></div>
      </div>
      ${usersHtml}
    </section>
  </div>`;
}

// --- Seite zeichnen ---------------------------------------------------------------------

function applyColors() {
  const root = document.documentElement.style;
  for (const u of S.users) root.setProperty(u.side ? '--right' : '--left', u.color);
  document.querySelectorAll('.swatch[data-color]').forEach((el) => el.style.setProperty('--c', el.dataset.color));
}

function render() {
  const app = document.getElementById('app');
  app.innerHTML = S.view === 'src' ? renderSourcesPage() : renderCalendarPage();
  applyColors();
}

async function refreshCalendar(scrollToday) {
  await loadEvents();
  render();
  if (scrollToday && S.view === 'list') {
    const el = document.getElementById('d-' + S.today) || [...document.querySelectorAll('.lday')].find((x) => x.id.slice(2) >= S.today);
    if (el) el.scrollIntoView({ block: 'start' });
  }
}

async function showSources() {
  const [src, users] = await Promise.all([
    api('GET', '/api/sources'),
    S.me.is_admin ? api('GET', '/api/users') : Promise.resolve({ users: [] }),
  ]);
  S.sources = src.sources;
  S.adminUsers = users.users;
  S.view = 'src';
  render();
  window.scrollTo(0, 0);
}

// --- Dialoge ----------------------------------------------------------------------------

function openSheet(html) {
  closeSheet();
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.id = 'scrim';
  scrim.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) closeSheet(); });
  document.body.appendChild(scrim);
  scrim.querySelectorAll('.swatch[data-color]').forEach((el) => el.style.setProperty('--c', el.dataset.color));
  const first = scrim.querySelector('[autofocus]');
  if (first) first.focus();
}
function closeSheet() {
  document.getElementById('scrim')?.remove();
}
function sheetHead(title) {
  return `<div class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-act="close" aria-label="Schließen">${ICON.close}</button></div>`;
}
function formError(msg) {
  const el = document.querySelector('#scrim .form-error');
  if (el) { el.textContent = msg; el.hidden = false; }
}
const val = (id) => document.getElementById(id)?.value ?? '';
const checked = (id) => !!document.getElementById(id)?.checked;

// Termin ansehen
function showEvent(ev) {
  const side = sideOf(ev);
  const [d1, d2] = eventDays(ev);
  let when = d1 === d2 ? longDate(d1) : `${shortDate(d1)} – ${shortDate(d2)}`;
  if (!ev.allday) when += d1 === d2 ? `, ${timeLabel(ev, d1, false)} Uhr` : ` (${ev.start.slice(11)} – ${ev.end.slice(11)} Uhr)`;
  openSheet(`${sheetHead('Termin')}
    <div class="detail-kind side-${side}"><span class="dot${ev.busy ? ' busy' : ''}"></span>${esc(whoName(ev))}${side !== 'j' ? ` · ${esc(ev.source)}` : ''}</div>
    <p class="detail-title">${esc(ev.title)}</p>
    <p>${esc(when)}</p>
    ${ev.location ? `<p class="muted">${esc(ev.location)}</p>` : ''}
    ${ev.note ? `<p class="muted">${esc(ev.note)}</p>` : ''}
    ${ev.busy ? '<p class="muted">Nur der Zeitraum wird geteilt.</p>' : ''}
    <div class="sheet-foot"><span class="spacer-flex"></span>
      ${ev.editable ? `<button type="button" class="btn btn-ghost" data-act="joint-edit" data-id="${ev.id}">Bearbeiten</button>` : ''}
      <button type="button" class="btn btn-primary" data-act="close">Schließen</button>
    </div>`);
}

// Tag ansehen (Handy: Kalenderzellen sind zum Tippen zu klein)
function showDay(day) {
  const list = indexByDay(day, day)[day] || [];
  const { bins, rest: gens } = splitBins(generalOf(list, day, day, false));
  const genItems = [...bins.map((b) => `<span class="gen">${binDot(b)}${b[1]}</span>`),
    ...gens.map((g) => `<span class="gen">${symIcon(g.ev.symbol)}${esc(g.ev.title)}</span>`)];
  openSheet(`${sheetHead(longDate(day))}
    ${genItems.length ? `<div class="lgens">${genItems.join('')}</div>` : ''}
    ${list.some((ev) => sideOf(ev) !== 'a') ? `${colHead()}<div class="lrows">${listBlocks(list, day)}</div>` : '<p class="muted">Keine Termine.</p>'}
    <div class="sheet-foot"><span class="spacer-flex"></span>
      <button type="button" class="btn btn-tint" data-act="joint-new" data-day="${day}">${ICON.plus}Gemeinsamer Termin</button>
    </div>`);
}

// Gemeinsamer Termin anlegen/bearbeiten
function jointForm(ev, day) {
  const d1 = ev ? ev.start.slice(0, 10) : (day || S.today);
  const d2 = ev ? eventDays(ev)[1] : d1;
  const allday = ev ? ev.allday : false;
  S.form = { kind: 'joint', id: ev ? ev.id : null };
  openSheet(`${sheetHead(ev ? 'Gemeinsamen Termin bearbeiten' : 'Gemeinsamer Termin')}
    <p class="form-error" hidden></p>
    <input id="j-title" class="field field-title" placeholder="Titel" value="${esc(ev ? ev.title : '')}" maxlength="200" autofocus>
    <div class="form-row">
      <div class="group"><label class="group-label" for="j-date">Datum</label><input id="j-date" class="field" type="date" value="${d1}"></div>
      <div class="group"><label class="group-label" for="j-date2">bis</label><input id="j-date2" class="field" type="date" value="${d2}"></div>
    </div>
    <label class="check-row"><input id="j-allday" type="checkbox"${allday ? ' checked' : ''} data-act="j-allday"> ganztägig</label>
    <div class="form-row" id="j-times"${allday ? ' hidden' : ''}>
      <div class="group"><label class="group-label" for="j-from">von</label><input id="j-from" class="field" type="time" value="${ev && !ev.allday ? ev.start.slice(11) : '18:00'}"></div>
      <div class="group"><label class="group-label" for="j-to">bis</label><input id="j-to" class="field" type="time" value="${ev && !ev.allday ? ev.end.slice(11) : '19:00'}"></div>
    </div>
    <div class="group"><label class="group-label" for="j-loc">Ort</label><input id="j-loc" class="field" value="${esc(ev ? ev.location : '')}" maxlength="200"></div>
    <div class="group"><label class="group-label" for="j-note">Notiz</label><textarea id="j-note" class="field" rows="2" maxlength="2000">${esc(ev ? ev.note : '')}</textarea></div>
    <div class="sheet-foot">
      ${ev ? '<button type="button" class="btn btn-danger" data-act="joint-delete">Löschen</button>' : ''}
      <span class="spacer-flex"></span>
      <button type="button" class="btn btn-ghost" data-act="close">Abbrechen</button>
      <button type="button" class="btn btn-primary" data-act="joint-save">Speichern</button>
    </div>`);
}

async function saveJoint() {
  const body = {
    title: val('j-title'), date: val('j-date'), date_end: val('j-date2') || val('j-date'),
    allday: checked('j-allday'), from: val('j-from'), to: val('j-to'), location: val('j-loc'), note: val('j-note'),
  };
  if (!body.title.trim()) return formError('Bitte einen Titel eingeben.');
  try {
    if (S.form.id) await api('PUT', `/api/joint/${S.form.id}`, body);
    else await api('POST', '/api/joint', body);
  } catch (e) { return formError(e.message); }
  closeSheet();
  toast('Gespeichert');
  await refreshCalendar(false);
}

// Quelle anlegen/bearbeiten, mit Regeln
const SCHULPLANER_RULES = {
  rules: [
    { if: { category: 'Privat' }, then: 'show' },
    { if: { category: 'Dienstlich', end_before: '14:00' }, then: 'hide' },
    { if: { category: 'Dienstlich' }, then: 'busy', label: 'Schule' },
  ],
  default: 'busy', label: 'Belegt',
};

function sourceForm(src, general) {
  S.form = {
    kind: 'source', id: src ? src.id : null, general: src ? src.owner_id == null : general,
    rules: JSON.parse(JSON.stringify(src ? src.rules : { rules: [], default: 'show' })),
    preview: null,
  };
  drawSourceForm(src);
}

function ruleHtml(r, i, n) {
  const c = r.if || {};
  return `<div class="rule">
    <div class="rule-top"><span class="rule-n">${i + 1}</span><span class="w">Wenn alle ausgefüllten Felder passen</span><span class="spacer-flex"></span>
      <button type="button" class="icon-btn" data-act="rule-move" data-i="${i}" data-step="-1" aria-label="Regel nach oben"${i === 0 ? ' disabled' : ''}>${ICON.up}</button>
      <button type="button" class="icon-btn" data-act="rule-move" data-i="${i}" data-step="1" aria-label="Regel nach unten"${i === n - 1 ? ' disabled' : ''}>${ICON.down}</button>
      <button type="button" class="icon-btn" data-act="rule-del" data-i="${i}" aria-label="Regel löschen">${ICON.close}</button>
    </div>
    <div class="rule-conds">
      <div class="group"><label class="group-label" for="r${i}-cat">Kategorie ist</label><input id="r${i}-cat" class="field" data-rule="${i}" data-key="category" value="${esc(c.category || '')}" placeholder="z. B. Privat"></div>
      <div class="group"><label class="group-label" for="r${i}-title">Titel enthält</label><input id="r${i}-title" class="field" data-rule="${i}" data-key="title" value="${esc(c.title || '')}"></div>
      <div class="group"><label class="group-label" for="r${i}-end">endet bis (am selben Tag)</label><input id="r${i}-end" class="field" type="time" data-rule="${i}" data-key="end_before" value="${esc(c.end_before || '')}"></div>
      <div class="group"><label class="group-label" for="r${i}-start">beginnt ab</label><input id="r${i}-start" class="field" type="time" data-rule="${i}" data-key="start_from" value="${esc(c.start_from || '')}"></div>
    </div>
    <div class="rule-then"><span class="w">dann</span>
      <div class="seg" role="group" aria-label="Darstellung">${ACTIONS.map(([a, l]) => `<button type="button" data-act="rule-then" data-i="${i}" data-then="${a}" aria-pressed="${r.then === a}">${l}</button>`).join('')}</div>
      ${r.then === 'busy' ? `<input class="field" data-rule="${i}" data-key="label" value="${esc(r.label || '')}" placeholder="angezeigt als …" aria-label="Angezeigter Titel">` : ''}
    </div>
  </div>`;
}

function previewHtml(items) {
  if (!items) return '';
  if (!items.length) return '<p class="muted">In den nächsten 14 Tagen keine Termine im Kalender.</p>';
  const side = S.form.general ? 'a' : String(S.me.side);
  return `<div class="pv side-${side}">${items.map((it) => `<div class="pv-row${it.action === 'hide' ? ' hide' : ''}">
    <span class="pv-d">${esc(shortDate(it.start.slice(0, 10)))}${it.allday ? '' : ' ' + esc(it.start.slice(11))}</span>
    <span class="pv-t">${it.action === 'hide' ? '' : `<span class="dot${it.action === 'busy' ? ' busy' : ''}"></span>`}<span>${esc(it.title)}</span>
    ${it.action !== 'show' ? `<span class="pv-o">${it.action === 'hide' ? 'ausgeblendet' : `statt „${esc(it.original)}“`}</span>` : ''}
    ${it.categories.length ? `<span class="pv-o">[${esc(it.categories.join(', '))}]</span>` : ''}</span>
  </div>`).join('')}</div>`;
}

function drawSourceForm(src) {
  const f = S.form;
  const keep = document.getElementById('s-name') ? {
    name: val('s-name'), url: val('s-url'), every: +val('s-every'), symbol: val('s-symbol'), in_list: checked('s-inlist'),
  } : null;
  const name = keep ? keep.name : (src ? src.name : '');
  const url = keep ? keep.url : (src ? src.url : '');
  const every = keep ? keep.every : (src ? src.every_min : 30);
  const symbol = keep ? keep.symbol : (src ? src.symbol : '');
  const inList = keep ? keep.in_list : (src ? src.in_list : false);
  const rules = f.rules.rules || [];
  openSheet(`${sheetHead(f.id ? 'Quelle bearbeiten' : (f.general ? 'Allgemeine Quelle' : 'Neue Quelle'))}
    <p class="form-error" hidden></p>
    <div class="group"><label class="group-label" for="s-name">Name</label><input id="s-name" class="field field-title" value="${esc(name)}" maxlength="120" placeholder="z. B. Schulplaner"${f.id ? '' : ' autofocus'}></div>
    <div class="group"><label class="group-label" for="s-url">Kalender-Link (ICS oder webcal)</label><input id="s-url" class="field mono" value="${esc(url)}" placeholder="https://…" autocomplete="off" spellcheck="false">
      <span class="hint">Google: Einstellungen → Kalender → „Geheime Adresse im iCal-Format“. iCloud: Kalender teilen → „Öffentlicher Kalender“.</span></div>
    ${src ? `<span class="hint">${src.error ? `Letzter Abruf fehlgeschlagen: ${esc(src.error)}` : src.ok_at ? `Zuletzt abgerufen ${esc(relTime(src.ok_at))} · ${src.n_read} gelesen, ${src.n_kept} übernommen` : 'Noch nicht abgerufen'}</span>` : ''}
    <div class="form-row">
      <div class="group"><label class="group-label" for="s-every">Abruf</label><select id="s-every" class="field">${EVERY.map(([n, l]) => `<option value="${n}"${n === every ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      ${f.general ? `<div class="group"><label class="group-label" for="s-symbol">Symbol</label><select id="s-symbol" class="field">${SYMBOLS.map(([k, l]) => `<option value="${k}"${k === symbol ? ' selected' : ''}>${l}</option>`).join('')}</select></div>` : ''}
    </div>
    ${f.general ? `<label class="check-row"><input id="s-inlist" type="checkbox"${inList ? ' checked' : ''}> auch in der Liste zeigen (sonst nur im Kalender)</label>` : ''}
    <div class="group">
      <div class="group-head"><span class="group-label">Regeln – von oben nach unten, die erste passende gilt</span>
        ${f.general ? '' : '<button type="button" class="add-link" data-act="rules-preset">Vorlage Schulplaner</button>'}</div>
      <div class="rules">${rules.map((r, i) => ruleHtml(r, i, rules.length)).join('')}</div>
      <div><button type="button" class="add-link" data-act="rule-add">${ICON.plus}Regel</button></div>
      <div class="rule-then"><span class="w">${rules.length ? 'Alle übrigen Termine' : 'Alle Termine'}</span>
        <div class="seg" role="group" aria-label="Darstellung">${ACTIONS.map(([a, l]) => `<button type="button" data-act="rule-default" data-then="${a}" aria-pressed="${(f.rules.default || 'show') === a}">${l}</button>`).join('')}</div>
        ${(f.rules.default === 'busy' || rules.some((r) => r.then === 'busy' && !r.label)) ? `<input class="field" data-rule="default" data-key="label" value="${esc(f.rules.label || '')}" placeholder="Belegt" aria-label="Ersatztitel für belegt">` : ''}
      </div>
    </div>
    <div class="group">
      <div class="group-head"><span class="group-label">Vorschau – nächste 14 Tage, so erscheint es im Paarkalender</span>
        <button type="button" class="add-link" data-act="src-preview">Vorschau laden</button></div>
      <div id="s-preview">${previewHtml(f.preview)}</div>
    </div>
    <div class="sheet-foot">
      ${f.id ? '<button type="button" class="btn btn-danger" data-act="src-delete">Entfernen</button><button type="button" class="btn btn-ghost" data-act="src-refresh">Jetzt abrufen</button>' : ''}
      <span class="spacer-flex"></span>
      <button type="button" class="btn btn-ghost" data-act="close">Abbrechen</button>
      <button type="button" class="btn btn-primary" data-act="src-save">Speichern</button>
    </div>`);
  S.form.src = src;
}

function cleanRulesForSend() {
  const r = S.form.rules;
  return {
    rules: (r.rules || []).map((x) => {
      const c = {};
      for (const k of ['category', 'title', 'end_before', 'start_from']) if (x.if && x.if[k]) c[k] = x.if[k];
      return { if: c, then: x.then, ...(x.then === 'busy' && x.label ? { label: x.label } : {}) };
    }),
    default: r.default || 'show',
    ...(r.label ? { label: r.label } : {}),
  };
}

function sourceBody() {
  return {
    name: val('s-name'), url: val('s-url'), every_min: +val('s-every'), general: S.form.general,
    symbol: val('s-symbol'), in_list: checked('s-inlist'), rules: cleanRulesForSend(),
  };
}

async function saveSource() {
  const body = sourceBody();
  if (!body.name.trim() || !body.url.trim()) return formError('Bitte Name und Link angeben.');
  const btn = document.querySelector('[data-act="src-save"]');
  btn.disabled = true;
  btn.textContent = 'Wird abgerufen …';
  try {
    const res = S.form.id ? await api('PUT', `/api/sources/${S.form.id}`, body) : await api('POST', '/api/sources', body);
    closeSheet();
    toast(res.source.error ? `Gespeichert, aber: ${res.source.error}` : `Gespeichert – ${res.source.n_kept} Termine übernommen`);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Speichern';
    return formError(e.message);
  }
  await showSources();
}

async function loadPreview() {
  const body = sourceBody();
  if (!body.url.trim()) return formError('Bitte zuerst den Link eintragen.');
  const box = document.getElementById('s-preview');
  box.innerHTML = '<p class="muted">Wird abgerufen …</p>';
  try {
    const res = await api('POST', '/api/sources/preview', { url: body.url, rules: body.rules });
    S.form.preview = res.items;
    box.innerHTML = previewHtml(res.items);
  } catch (e) {
    box.innerHTML = '';
    formError(e.message);
  }
}

// Nutzer anlegen/bearbeiten (Admin)
function userForm(u) {
  S.form = { kind: 'user', id: u ? u.id : null, color: u ? u.color : S.colors[0], side: u ? u.side : 0 };
  openSheet(`${sheetHead(u ? `${u.name} bearbeiten` : 'Nutzer anlegen')}
    <p class="form-error" hidden></p>
    ${u ? '' : '<div class="group"><label class="group-label" for="u-username">Benutzername</label><input id="u-username" class="field" autocapitalize="none" spellcheck="false" maxlength="40" autofocus></div>'}
    <div class="group"><label class="group-label" for="u-name">Anzeigename</label><input id="u-name" class="field" value="${esc(u ? u.name : '')}" maxlength="40"></div>
    <div class="group"><span class="group-label">Spalte</span><div class="seg" role="group" aria-label="Spalte">
      <button type="button" data-act="u-side" data-side="0" aria-pressed="${S.form.side === 0}">links</button>
      <button type="button" data-act="u-side" data-side="1" aria-pressed="${S.form.side === 1}">rechts</button></div></div>
    <div class="group"><span class="group-label">Farbe</span><div class="swatches">${S.colors.map((c) => `<button type="button" class="swatch" data-act="u-color" data-color="${c}" aria-pressed="${c === S.form.color}" aria-label="Farbe ${c}"></button>`).join('')}</div></div>
    ${u && u.id === S.me.id ? '' : `<label class="check-row"><input id="u-admin" type="checkbox"${u && u.is_admin ? ' checked' : ''}> Admin (darf Nutzer verwalten)</label>`}
    <div class="group"><label class="group-label" for="u-pw">${u ? 'Neues Passwort (leer lassen = unverändert)' : 'Passwort (mind. 12 Zeichen)'}</label><input id="u-pw" class="field" type="password" autocomplete="new-password"></div>
    <div class="sheet-foot">
      ${u && u.id !== S.me.id ? '<button type="button" class="btn btn-danger" data-act="user-delete">Entfernen</button>' : ''}
      <span class="spacer-flex"></span>
      <button type="button" class="btn btn-ghost" data-act="close">Abbrechen</button>
      <button type="button" class="btn btn-primary" data-act="user-save">Speichern</button>
    </div>`);
}

async function saveUser() {
  const f = S.form;
  const body = { name: val('u-name'), side: f.side, color: f.color };
  if (document.getElementById('u-admin')) body.is_admin = checked('u-admin');
  if (val('u-pw')) body.password = val('u-pw');
  try {
    if (f.id) await api('PUT', `/api/users/${f.id}`, body);
    else await api('POST', '/api/users', { ...body, username: val('u-username') });
  } catch (e) { return formError(e.message); }
  closeSheet();
  toast('Gespeichert');
  await reloadMe();
  await showSources();
}

async function saveAccount() {
  const body = { name: val('acc-name'), color: S.form && S.form.kind === 'acc' ? S.form.color : S.me.color };
  if (val('acc-new')) { body.password = val('acc-new'); body.current_password = val('acc-old'); }
  try {
    await api('PUT', `/api/users/${S.me.id}`, body);
  } catch (e) { return toast(e.message); }
  toast(body.password ? 'Gespeichert – andere Geräte sind abgemeldet' : 'Gespeichert');
  await reloadMe();
  await showSources();
}

// --- Klicks -------------------------------------------------------------------------------

const ACT = {
  async month(el) {
    const step = +el.dataset.step;
    const now = parseD(S.today);
    S.month = step === 0 ? new Date(now.getFullYear(), now.getMonth(), 1, 12) : new Date(S.month.getFullYear(), S.month.getMonth() + step, 1, 12);
    await refreshCalendar(step === 0);
  },
  async view(el) {
    S.view = el.dataset.view;
    setPref('view', S.view);
    setPref('calview', S.view);
    await refreshCalendar(true);
  },
  'show-sources': () => showSources(),
  ev(el) { const ev = S.evById[el.dataset.id]; if (ev) showEvent(ev); },
  day(el) { showDay(el.dataset.day); },
  close: () => closeSheet(),
  'joint-new': (el) => jointForm(null, el.dataset.day),
  'joint-edit': (el) => jointForm(S.evById[el.dataset.id]),
  'joint-save': () => saveJoint(),
  async 'joint-delete'() {
    if (!confirm('Diesen gemeinsamen Termin löschen?')) return;
    try { await api('DELETE', `/api/joint/${S.form.id}`); } catch (e) { return formError(e.message); }
    closeSheet();
    toast('Gelöscht');
    await refreshCalendar(false);
  },
  'j-allday': () => { document.getElementById('j-times').hidden = checked('j-allday'); },
  'src-new': () => sourceForm(null, false),
  'src-new-general': () => sourceForm(null, true),
  'src-edit': (el) => sourceForm(S.sources.find((s) => s.id === +el.dataset.id), false),
  'src-save': () => saveSource(),
  'src-preview': () => loadPreview(),
  async 'src-refresh'() {
    try {
      const res = await api('POST', `/api/sources/${S.form.id}/refresh`);
      toast(res.source.error ? `Fehler: ${res.source.error}` : `Abgerufen – ${res.source.n_kept} Termine übernommen`);
      const i = S.sources.findIndex((s) => s.id === res.source.id);
      if (i >= 0) S.sources[i] = res.source;
      closeSheet();
      render();
    } catch (e) { formError(e.message); }
  },
  async 'src-delete'() {
    if (!confirm('Quelle entfernen? Ihre Termine verschwinden aus dem Paarkalender.')) return;
    try { await api('DELETE', `/api/sources/${S.form.id}`); } catch (e) { return formError(e.message); }
    closeSheet();
    await showSources();
  },
  'rule-add': () => { S.form.rules.rules = [...(S.form.rules.rules || []), { if: {}, then: 'busy' }]; drawSourceForm(S.form.src); },
  'rule-del': (el) => { S.form.rules.rules.splice(+el.dataset.i, 1); drawSourceForm(S.form.src); },
  'rule-move': (el) => {
    const i = +el.dataset.i, j = i + +el.dataset.step, r = S.form.rules.rules;
    if (j < 0 || j >= r.length) return;
    [r[i], r[j]] = [r[j], r[i]];
    drawSourceForm(S.form.src);
  },
  'rule-then': (el) => { S.form.rules.rules[+el.dataset.i].then = el.dataset.then; drawSourceForm(S.form.src); },
  'rule-default': (el) => { S.form.rules.default = el.dataset.then; drawSourceForm(S.form.src); },
  'rules-preset': () => { S.form.rules = JSON.parse(JSON.stringify(SCHULPLANER_RULES)); drawSourceForm(S.form.src); },
  'user-new': () => userForm(null),
  'user-edit': (el) => userForm(S.adminUsers.find((u) => u.id === +el.dataset.id)),
  'user-save': () => saveUser(),
  async 'user-delete'() {
    if (!confirm('Nutzer entfernen? Seine Quellen und Termine werden mit gelöscht.')) return;
    try { await api('DELETE', `/api/users/${S.form.id}`); } catch (e) { return formError(e.message); }
    closeSheet();
    await reloadMe();
    await showSources();
  },
  'u-side': (el) => { S.form.side = +el.dataset.side; el.parentNode.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === el))); },
  'u-color': (el) => { S.form.color = el.dataset.color; el.parentNode.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === el))); },
  'acc-color': (el) => {
    S.form = { kind: 'acc', color: el.dataset.color };
    el.parentNode.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
  },
  'acc-save': () => saveAccount(),
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = ACT[el.dataset.act];
  if (!fn) return;
  if (el.tagName !== 'INPUT') e.preventDefault();
  Promise.resolve(fn(el)).catch((err) => toast(err.message));
});

// Regel-Felder: Eingaben direkt in den Zustand, ohne neu zu zeichnen (Fokus bleibt)
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.dataset || el.dataset.rule === undefined || !S.form || S.form.kind !== 'source') return;
  const key = el.dataset.key;
  if (el.dataset.rule === 'default') { S.form.rules.label = el.value; return; }
  const r = S.form.rules.rules[+el.dataset.rule];
  if (key === 'label') r.label = el.value;
  else r.if = { ...(r.if || {}), [key]: el.value };
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.getElementById('scrim')) closeSheet();
});

// Als Web-App: beim Zurückholen in den Vordergrund neu laden
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.me && S.view !== 'src' && !document.getElementById('scrim')) {
    refreshCalendar(false).catch(() => {});
  }
});

// --- Start --------------------------------------------------------------------------------

async function reloadMe() {
  const data = await api('GET', '/api/me');
  S.me = data.me;
  S.users = data.users;
  S.userById = Object.fromEntries(data.users.map((u) => [u.id, u]));
  S.today = data.today;
  S.colors = data.colors;
}

async function start() {
  await reloadMe();
  document.getElementById('today-label').textContent = longDate(S.today);
  const t = parseD(S.today);
  S.month = new Date(t.getFullYear(), t.getMonth(), 1, 12);
  if (S.view === 'src') S.view = pref('calview', 'cal');
  await refreshCalendar(true);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

start().catch((e) => {
  document.getElementById('app').innerHTML = `<p class="loading">Fehler beim Laden: ${esc(e.message)}</p>`;
});
