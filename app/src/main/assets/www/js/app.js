import { todayKey, addDays, weekday, mondayOf, formatDate, DAY_NAMES, MONTH_NAMES } from './date.js';
import * as L from './logic.js';
import * as DB from './db.js';
import * as Timer from './timer.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view'), sheetEl = $('#sheet'), overlayEl = $('#overlay');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clock = sec => { sec = Math.max(0, Math.ceil(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60; return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(s).padStart(2, '0'); };
const duration = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)} j ${m % 60} mnt` : `${m} mnt`; };

const MUSCLES = ['Dada', 'Punggung', 'Bahu', 'Biceps', 'Triceps', 'Kaki', 'Glutes', 'Core', 'Lengan bawah', 'Betis', 'Cardio'];
const SESSION_GRACE = 4 * 3600e3; // sesi yang melewati tengah malam masih bisa diselesaikan
const native = window.AndroidApp; // tersedia di dalam APK
const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

let state = { schedule: L.emptySchedule(), settings: { ...L.DEFAULT_SETTINGS }, days: new Map(), lastSync: null, today: todayKey() };
let route = 'home';
let editDay = weekday(state.today);
let calMonth = state.today.slice(0, 7);
let installPrompt = null, wakeLock = null;
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('mwt') : null;

// ---------- Data ----------
// Semua operasi tulis diantrekan agar tidak saling menimpa.
let queue = Promise.resolve();
const enqueue = job => (queue = queue.then(job).catch(err => { console.error(err); toast('Gagal menyimpan: ' + (err?.message || err)); }));

async function persist(changes) {
  await DB.save(changes);
  channel?.postMessage('changed');
}

async function load() {
  const data = await DB.loadAll();
  state.schedule = data.schedule || L.emptySchedule();
  state.settings = L.cleanSettings(data.settings);
  state.lastSync = data.lastSync || null;
  state.days = new Map(data.days.map(r => [r.date, r]));
}

/** Samakan catatan harian dengan tanggal WIB sekarang. */
async function syncDays() {
  state.today = todayKey();
  const res = L.sync(state.days, state.schedule, state.lastSync, state.today);
  const changed = res.put.length || res.remove.length || state.lastSync !== res.lastSync;
  state.lastSync = res.lastSync;
  if (changed) await persist({ put: res.put, remove: res.remove, kv: { lastSync: res.lastSync } });
}

const refresh = () => enqueue(async () => { await load(); await syncDays(); render(); });

function checkRollover() {
  if (todayKey() === state.today) return;
  enqueue(async () => {
    const previous = state.today;
    await syncDays();
    editDay = weekday(state.today);
    if (calMonth === previous.slice(0, 7)) calMonth = state.today.slice(0, 7);
    closeSheet();
    render();
    toast('Hari baru: ' + formatDate(state.today, { year: false }));
  });
}

/** Catatan yang tampil di Home: hari ini, atau sesi kemarin yang masih berjalan. */
function activeRecord() {
  const y = state.days.get(addDays(state.today, -1));
  if (y && y.type === 'workout' && y.startedAt && !y.finishedAt && !L.isComplete(y) && Date.now() - y.startedAt < SESSION_GRACE) return y;
  return state.days.get(state.today) || L.snapshot(state.schedule, state.today);
}
const editable = date => date === activeRecord().date;
// Selama sesi lewat tengah malam, hari kemarin belum dianggap terlewat.
const currentStreaks = () => L.streaks(state.days, activeRecord().date);

function updateRecord(date, mutate) {
  return enqueue(async () => {
    if (todayKey() !== state.today) await syncDays();
    if (!editable(date)) { render(); return toast('Tanggal itu sudah lewat dan terkunci.'); }
    const rec = structuredClone(state.days.get(date));
    const wasComplete = L.isComplete(rec);
    if (mutate(rec) === false) return;
    const complete = L.isComplete(rec);
    if (complete && !wasComplete && rec.startedAt) rec.finishedAt = Date.now();
    if (!complete && wasComplete) rec.finishedAt = null;
    state.days.set(date, rec);
    await persist({ put: [rec] });
    // Kunci hari selesai terbuka lagi: terapkan perubahan jadwal yang tertunda.
    if (wasComplete && !complete) await syncDays();
    render();
    if (complete && !wasComplete) celebrate(rec);
  });
}

/** Ubah jadwal mingguan. Sinkronisasi dulu agar hari lampau memakai jadwal lama. */
function updateSchedule(day, mutate, { rerender = true } = {}) {
  return enqueue(async () => {
    await syncDays();
    const schedule = structuredClone(state.schedule);
    mutate(schedule[day]);
    state.schedule = schedule;
    await persist({ kv: { schedule } });
    await syncDays();
    if (rerender) render();
  });
}

function updateSettings(patch) {
  return enqueue(async () => {
    state.settings = L.cleanSettings({ ...state.settings, ...patch });
    await persist({ kv: { settings: state.settings } });
    render();
  });
}

// ---------- Tampilan ----------
function render() {
  const scroll = window.scrollY, focused = document.activeElement?.id;
  view.innerHTML = VIEWS[route]();
  document.querySelectorAll('.nav a').forEach(a => a.classList.toggle('active', a.dataset.route === route));
  window.scrollTo(0, scroll);
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  paintTimer();
  tickElapsed();
  updateWakeLock();
}

const header = (title, sub) => `<header class="top"><p class="eyebrow">${esc(sub)}</p><h1>${esc(title)}</h1></header>`;
const bar = pct => `<div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>`;
const chips = list => list.length ? `<div class="chips">${list.map(m => `<span class="chip">${esc(m)}</span>`).join('')}</div>` : '';

function homeView() {
  const r = activeRecord(), p = L.progress(r), s = currentStreaks();
  const overnight = r.date !== state.today, complete = L.isComplete(r), running = r.startedAt && !r.finishedAt && !complete;
  let html = `<header class="top row">
    <div><p class="eyebrow">MY WORKOUT TRACKER</p><h1>${DAY_NAMES[weekday(state.today) - 1]}</h1><p class="muted">${esc(formatDate(state.today, { day: false }))} · WIB</p></div>
    <a class="streak-pill" href="#progress" aria-label="Streak saat ini ${s.current}">🔥 <b>${s.current}</b></a></header>`;

  if (overnight) html += `<div class="notice">Menyelesaikan sesi ${esc(formatDate(r.date, { year: false }))} yang melewati tengah malam.</div>`;

  if (r.type === 'rest') return html + `<section class="card center"><div class="big-emoji">😌</div><h2>Rest Day</h2><p class="muted">Pulihkan tenaga. Streak Anda tetap aman.</p></section>`;
  if (r.type === 'none') {
    const empty = Object.values(state.schedule).every(d => d.type === 'none');
    return html + `<section class="card center"><div class="big-emoji">🗓️</div><h2>${empty ? 'Buat jadwal pertamamu' : 'Belum ada jadwal hari ini'}</h2>
      <p class="muted">Tambahkan nama workout dan gerakan, atau tandai sebagai Rest Day.</p>
      <button class="btn primary" data-action="plan-today">Atur jadwal ${DAY_NAMES[weekday(state.today) - 1]}</button></section>`;
  }

  html += `<section class="card hero ${complete ? 'done' : ''}">
    <p class="eyebrow">${overnight ? 'Sesi berjalan' : 'Workout hari ini'}</p><h2>${esc(r.name)}</h2>${chips(r.muscles)}
    <div class="row prog-label"><span class="muted">${p.done}/${p.total} gerakan selesai</span><strong>${p.pct}%</strong></div>${bar(p.pct)}`;
  if (complete) html += `<p class="completed">${CHECK} Workout Completed${r.startedAt && r.finishedAt ? ' · ' + duration(r.finishedAt - r.startedAt) : ''}</p>`;
  else if (running) html += `<div class="row session"><div><p class="eyebrow">Durasi</p><b class="elapsed" data-start="${r.startedAt}">00:00</b></div><button class="btn" data-action="finish">Akhiri sesi</button></div>`;
  else if (r.startedAt) html += `<p class="muted">Sesi diakhiri (${duration(r.finishedAt - r.startedAt)}).</p><button class="btn primary" data-action="continue">Lanjutkan sesi</button>`;
  else html += `<button class="btn primary" data-action="start">▶ Start Workout</button>`;
  html += `</section><ul class="list">`;

  for (const e of r.exercises) {
    const done = L.isDone(e);
    html += `<li class="ex ${done ? 'done' : ''}">
      <label class="ex-main"><input type="checkbox" data-change="toggle" data-id="${esc(e.id)}" data-date="${r.date}" ${done ? 'checked' : ''}>
        <span class="box">${CHECK}</span>
        <span class="ex-text"><b>${esc(e.name)}</b><small>${e.sets} set × ${esc(e.reps || '-')} ${/^[\d\s\-–]+$/.test(e.reps) ? 'rep' : ''}</small></span></label>`;
    if (running) html += `<div class="sets">${Array.from({ length: e.sets }, (_, i) => `<button class="set ${i < e.doneSets ? 'on' : ''}" data-action="set" data-id="${esc(e.id)}" data-date="${r.date}" data-n="${i + 1}" aria-pressed="${i < e.doneSets}" aria-label="Set ${i + 1} ${esc(e.name)}">${i + 1}</button>`).join('')}</div>`;
    html += `</li>`;
  }
  return html + `</ul>${running ? '<p class="hint">Ketuk nomor set setelah selesai. Timer istirahat mulai otomatis bila diaktifkan.</p>' : ''}`;
}

function scheduleView() {
  const d = state.schedule[editDay], todayWd = weekday(state.today), rec = state.days.get(state.today);
  let html = header('Schedule', 'Jadwal mingguan berulang');
  html += `<div class="daytabs">${DAY_NAMES.map((n, i) => {
    const t = state.schedule[i + 1].type;
    return `<button class="daytab ${i + 1 === editDay ? 'active' : ''} ${i + 1 === todayWd ? 'today' : ''}" data-action="pick-day" data-day="${i + 1}">${n.slice(0, 3)}<i class="dot ${t}"></i></button>`;
  }).join('')}</div>`;
  html += `<div class="segment">${[['none', 'Kosong'], ['workout', 'Workout'], ['rest', 'Rest Day']].map(([v, t]) => `<button class="${d.type === v ? 'active' : ''}" data-action="day-type" data-type="${v}">${t}</button>`).join('')}</div>`;

  if (editDay === todayWd && L.isComplete(rec)) html += `<div class="notice">Workout hari ini sudah selesai dan dikunci. Perubahan berlaku mulai ${DAY_NAMES[editDay - 1]} depan.</div>`;

  if (d.type === 'workout') {
    const custom = d.muscles.filter(m => !MUSCLES.includes(m));
    html += `<section class="card">
      <label class="field"><span>Nama workout</span><input id="wname" data-input="wname" maxlength="60" placeholder="mis. Push Day" value="${esc(d.name)}" autocomplete="off"></label>
      <div class="field"><span>Kelompok otot</span><div class="chips">${[...MUSCLES, ...custom].map(m => `<button class="chip toggle ${d.muscles.includes(m) ? 'on' : ''}" data-action="muscle" data-muscle="${esc(m)}">${esc(m)}</button>`).join('')}<button class="chip toggle add" data-action="custom-muscle">+ Lainnya</button></div></div>
    </section>
    <div class="row section-title"><h3>Gerakan (${d.exercises.length})</h3></div>`;
    if (!d.exercises.length) html += `<p class="muted center pad">Belum ada gerakan. Hari ini baru dihitung sebagai workout setelah ada minimal satu gerakan.</p>`;
    html += `<ul class="list">${d.exercises.map((e, i) => `<li class="ex edit">
      <button class="ex-text grow" data-action="edit-ex" data-id="${esc(e.id)}"><b>${esc(e.name)}</b><small>${e.sets} set × ${esc(e.reps || '-')}</small></button>
      <button class="icon" data-action="move" data-id="${esc(e.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Naikkan">↑</button>
      <button class="icon" data-action="move" data-id="${esc(e.id)}" data-dir="1" ${i === d.exercises.length - 1 ? 'disabled' : ''} aria-label="Turunkan">↓</button>
      <button class="icon danger" data-action="del-ex" data-id="${esc(e.id)}" aria-label="Hapus ${esc(e.name)}">✕</button></li>`).join('')}</ul>
    <button class="btn primary" data-action="add-ex">+ Tambah gerakan</button>`;
  } else if (d.type === 'rest') {
    html += `<section class="card center"><div class="big-emoji">😌</div><p class="muted">${DAY_NAMES[editDay - 1]} adalah Rest Day. Streak tidak terputus.</p></section>`;
  } else {
    html += `<p class="muted center pad">Pilih <b>Workout</b> atau <b>Rest Day</b> untuk hari ${DAY_NAMES[editDay - 1]}.</p>`;
  }
  html += `<button class="btn ghost" data-action="copy-day">Salin jadwal dari hari lain</button>`;
  return html;
}

const STATUS_TEXT = { done: 'Selesai', missed: 'Terlewat', rest: 'Rest Day', pending: 'Belum selesai', none: 'Tidak ada jadwal' };

function calendarView() {
  const [y, m] = calMonth.split('-').map(Number);
  const first = `${calMonth}-01`, count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let cells = '<span></span>'.repeat(weekday(first) - 1), totals = { done: 0, missed: 0, rest: 0 };
  for (let i = 1; i <= count; i++) {
    const key = `${calMonth}-${String(i).padStart(2, '0')}`;
    const s = key <= state.today ? L.statusOf(state.days.get(key), state.today) : 'future';
    if (s in totals) totals[s]++;
    cells += `<button class="cell ${s} ${key === state.today ? 'today' : ''}" data-action="day-detail" data-date="${key}" aria-label="${esc(formatDate(key))}: ${STATUS_TEXT[s] || 'Akan datang'}">${i}</button>`;
  }
  return header('Calendar', 'Aktivitas bulanan') + `<section class="card">
    <div class="row month"><button class="icon" data-action="month" data-dir="-1" aria-label="Bulan sebelumnya">‹</button>
      <button class="month-name" data-action="month-today">${MONTH_NAMES[m - 1]} ${y}</button>
      <button class="icon" data-action="month" data-dir="1" aria-label="Bulan berikutnya">›</button></div>
    <div class="grid dow">${DAY_NAMES.map(n => `<span>${n.slice(0, 3)}</span>`).join('')}</div>
    <div class="grid">${cells}</div>
    <div class="legend"><span><i class="done"></i>Selesai</span><span><i class="missed"></i>Terlewat</span><span><i class="rest"></i>Rest day</span><span><i class="today"></i>Hari ini</span></div>
  </section>
  <div class="stats three"><div><b class="green">${totals.done}</b><small>Selesai</small></div><div><b class="red">${totals.missed}</b><small>Terlewat</small></div><div><b>${totals.rest}</b><small>Rest day</small></div></div>`;
}

function weekStats(monday) {
  const bars = [];
  let done = 0, planned = 0;
  for (let i = 0; i < 7; i++) {
    const key = addDays(monday, i), r = key <= state.today ? state.days.get(key) : null;
    const s = L.statusOf(r, state.today);
    // Hari mendatang tetap dihitung sebagai rencana berdasarkan jadwal saat ini.
    const type = key > state.today ? L.snapshot(state.schedule, key).type : r?.type;
    if (type === 'workout') planned++;
    if (s === 'done') done++;
    bars.push({ key, s, pct: L.progress(r).pct });
  }
  return { bars, done, planned };
}

function progressView() {
  const s = currentStreaks(), monday = mondayOf(state.today), week = weekStats(monday);
  const past = [...state.days.values()].filter(r => r.date <= state.today);
  const completed = past.filter(L.isComplete);
  const sets = past.reduce((n, r) => n + r.exercises.reduce((a, e) => a + e.doneSets, 0), 0);
  const time = past.reduce((n, r) => n + (r.startedAt && r.finishedAt ? Math.min(r.finishedAt - r.startedAt, SESSION_GRACE) : 0), 0);
  const history = past.filter(r => r.type === 'workout' && (r.date < state.today || L.hasActivity(r))).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);
  const weeks = Array.from({ length: 8 }, (_, i) => { const mon = addDays(monday, (i - 7) * 7); const w = weekStats(mon); return { mon, ...w, pct: w.planned ? Math.round(w.done / w.planned * 100) : 0 }; });

  return header('Progress', 'Konsistensi latihan') + `
  <div class="stats two"><div class="accent"><b>🔥 ${s.current}</b><small>Current streak</small></div><div><b>🏆 ${s.longest}</b><small>Longest streak</small></div></div>
  <section class="card"><h3>Achievement</h3>${L.ACHIEVEMENTS.map(n => {
    const got = s.longest >= n, val = got ? n : Math.min(s.current, n);
    return `<div class="ach ${got ? 'got' : ''}"><span class="medal">${got ? '🏅' : '🔒'}</span><div class="grow"><div class="row"><b>${n} hari konsisten</b><small>${val}/${n}</small></div>${bar(Math.round(val / n * 100))}</div></div>`;
  }).join('')}</section>
  <section class="card"><div class="row"><h3>Minggu ini</h3><strong>${week.done}/${week.planned} workout</strong></div>
    <div class="columns">${week.bars.map((b, i) => `<div><span class="col ${b.s}"><i style="height:${b.s === 'rest' ? 100 : b.pct}%"></i></span><small class="${b.key === state.today ? 'now' : ''}">${DAY_NAMES[i].slice(0, 3)}</small></div>`).join('')}</div></section>
  <section class="card"><h3>8 minggu terakhir</h3>
    <div class="columns">${weeks.map(w => `<div><span class="col"><i style="height:${w.pct}%"></i></span><small>${Number(w.mon.slice(8))}/${Number(w.mon.slice(5, 7))}</small></div>`).join('')}</div>
    <p class="hint">Persentase workout terjadwal yang selesai per minggu (label = hari Senin).</p></section>
  <div class="stats three"><div><b>${completed.length}</b><small>Workout</small></div><div><b>${sets}</b><small>Total set</small></div><div><b>${time ? duration(time) : '0 mnt'}</b><small>Durasi</small></div></div>
  <div class="row section-title"><h3>Riwayat</h3></div>
  ${history.length ? `<ul class="list">${history.map(r => { const st = L.statusOf(r, state.today), p = L.progress(r); return `<li class="ex edit"><button class="ex-text grow" data-action="day-detail" data-date="${r.date}"><b>${esc(r.name)}</b><small>${esc(formatDate(r.date))}</small></button><span class="badge ${st}">${p.pct}%</span></li>`; }).join('')}</ul>` : '<p class="muted center pad">Belum ada riwayat.</p>'}`;
}

function settingsView() {
  const s = state.settings;
  const perm = native ? native.notificationPermission() : 'Notification' in window ? Notification.permission : 'unsupported';
  const toggle = (key, title, desc) => `<label class="setting"><span><b>${title}</b><small>${desc}</small></span><input type="checkbox" class="switch" data-change="setting" data-key="${key}" ${s[key] ? 'checked' : ''}></label>`;
  const standalone = matchMedia('(display-mode: standalone)').matches;
  return header('Settings', 'Pengaturan & data') + `
  <section class="card"><h3>Rest timer</h3>
    <label class="field"><span>Durasi default (detik)</span><input id="rest" type="number" inputmode="numeric" min="5" max="3600" data-change="rest-default" value="${s.restSeconds}"></label>
    ${toggle('autoRest', 'Mulai otomatis', 'Saat satu set ditandai selesai')}
    ${toggle('sound', 'Suara', 'Bunyi ketika waktu habis')}
    ${toggle('vibrate', 'Getar', 'Jika didukung perangkat')}
    ${toggle('keepAwake', 'Layar tetap menyala', 'Selama sesi atau timer berjalan')}
    <div class="setting"><span><b>Notifikasi</b><small>${{ granted: 'Aktif', denied: native ? 'Mati — aktifkan di pengaturan Android' : 'Diblokir — ubah di pengaturan browser', default: 'Belum diizinkan', unsupported: 'Tidak didukung perangkat ini' }[perm]}</small></span>${perm === 'default' ? '<button class="btn small" data-action="notify">Izinkan</button>' : ''}</div>
  </section>
  <section class="card"><h3>Backup & restore</h3>
    <p class="muted">Data hanya tersimpan di perangkat ini. Menghapus data browser akan menghapusnya, jadi backup secara berkala.</p>
    <p class="muted">Backup terakhir: <b>${s.lastBackup ? esc(formatDate(s.lastBackup)) : 'belum pernah'}</b></p>
    <button class="btn primary" data-action="backup">⬇ Download backup</button>
    <label class="btn">⬆ Restore dari file<input type="file" accept=".json,application/json" data-change="restore" hidden></label>
  </section>
  <section class="card"><h3>Aplikasi</h3>
    ${native ? '<p class="muted">✓ Aplikasi Android.</p>' : standalone ? '<p class="muted">✓ Berjalan sebagai aplikasi terpasang.</p>' : installPrompt ? '<button class="btn primary" data-action="install">Install ke home screen</button>' : '<p class="muted">Untuk memasang: buka menu ⋮ di Chrome, lalu pilih “Install app” atau “Tambahkan ke layar utama”.</p>'}
    <button class="btn ghost danger" data-action="wipe">Hapus semua data</button>
  </section>
  <p class="hint center">MY WORKOUT TRACKER v1.0 · Zona waktu Asia/Jakarta</p>`;
}

const VIEWS = { home: homeView, schedule: scheduleView, calendar: calendarView, progress: progressView, settings: settingsView };

// ---------- Sheet, toast, perayaan ----------
let sheetCloser = null;
function openSheet(html, onClose = null) {
  sheetCloser = onClose;
  sheetEl.innerHTML = `<div class="backdrop" data-action="close"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  sheetEl.hidden = false;
}
function closeSheet() {
  if (sheetEl.hidden) return;
  sheetEl.hidden = true;
  sheetEl.innerHTML = '';
  const fn = sheetCloser; sheetCloser = null; fn?.();
}
function confirmSheet(title, message, label, onOk, danger = true) {
  openSheet(`<h2>${esc(title)}</h2><p class="muted">${esc(message)}</p><button class="btn ${danger ? 'danger solid' : 'primary'}" id="ok">${esc(label)}</button><button class="btn ghost" data-action="close">Batal</button>`);
  $('#ok', sheetEl).addEventListener('click', () => { closeSheet(); onOk(); }, { once: true });
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

function celebrate(rec) {
  Timer.reset();
  const { current } = L.streaks(state.days, state.today);
  const confetti = Array.from({ length: 36 }, (_, i) => `<i style="--x:${(i * 37) % 100}%;--d:${(i % 9) * 0.08}s;--h:${[145, 160, 90, 200][i % 4]}"></i>`).join('');
  overlayEl.innerHTML = `<div class="confetti">${confetti}</div><div class="win">
    <div class="ring">${CHECK}</div><h2>Workout Completed</h2><p>${esc(rec.name)} · streak ${current} 🔥</p>
    ${L.ACHIEVEMENTS.includes(current) ? `<p class="unlock">🏅 Achievement: ${current} hari konsisten!</p>` : ''}
    <button class="btn primary" data-action="dismiss">Selesai</button></div>`;
  overlayEl.hidden = false;
}

// ---------- Rest timer ----------
function timerSheet() {
  const presets = [30, 60, 90, 120];
  openSheet(`<h2>Rest Timer</h2>
    <div class="dial"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52"/><circle id="arc" cx="60" cy="60" r="52"/></svg><div><b id="count">00:00</b><small id="tstate"></small></div></div>
    <div class="presets">${presets.map(p => `<button data-action="preset" data-s="${p}">${p}s</button>`).join('')}</div>
    <div class="row custom"><label class="field grow"><span>Menit</span><input id="tmin" type="number" inputmode="numeric" min="0" max="60" placeholder="0"></label><label class="field grow"><span>Detik</span><input id="tsec" type="number" inputmode="numeric" min="0" max="59" placeholder="0"></label><button class="btn small" data-action="custom-time">Set</button></div>
    <div class="row controls"><button class="btn primary" id="tmain" data-action="timer-main">Start</button><button class="btn" data-action="timer-reset">Reset</button></div>`);
  paintTimer();
}

function paintTimer() {
  const t = Timer.get(), left = Timer.remaining();
  const fab = $('#fab');
  const active = t.status !== 'idle';
  fab.hidden = !(route === 'home' || active);
  fab.classList.toggle('active', active);
  fab.classList.toggle('finished', t.status === 'finished');
  $('#fab-label').textContent = t.status === 'finished' ? 'Habis!' : active ? clock(left) : 'Rest';
  const count = $('#count', sheetEl);
  if (!count) return;
  count.textContent = clock(left);
  $('#tstate', sheetEl).textContent = { idle: 'Siap', running: 'Istirahat', paused: 'Dijeda', finished: 'Waktu habis!' }[t.status];
  $('#arc', sheetEl).style.strokeDashoffset = String(326.73 * (1 - (t.duration ? left / t.duration : 0)));
  $('#tmain', sheetEl).textContent = { idle: 'Start', running: 'Pause', paused: 'Resume', finished: 'Start' }[t.status];
  sheetEl.querySelectorAll('[data-action="preset"]').forEach(b => b.classList.toggle('active', +b.dataset.s === t.duration));
}

async function updateWakeLock() {
  if (!native && !('wakeLock' in navigator)) return;
  const r = activeRecord();
  const want = state.settings.keepAwake && !document.hidden && (Timer.get().status === 'running' || (r.startedAt && !r.finishedAt && !L.isComplete(r)));
  if (native) return native.keepScreenOn(!!want);
  try {
    if (want && !wakeLock) {
      wakeLock = 'pending';
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!want && wakeLock && wakeLock !== 'pending') {
      await wakeLock.release(); wakeLock = null;
    }
  } catch { wakeLock = null; }
}

function tickElapsed() {
  const el = $('.elapsed');
  if (el) el.textContent = clock(Math.floor((Date.now() - +el.dataset.start) / 1000));
}

// ---------- Editor jadwal ----------
function exerciseSheet(id) {
  const day = editDay, ex = state.schedule[day].exercises.find(e => e.id === id);
  openSheet(`<h2>${ex ? 'Edit gerakan' : 'Tambah gerakan'}</h2>
    <form id="exform" autocomplete="off">
      <label class="field"><span>Nama gerakan</span><input name="name" maxlength="80" required placeholder="mis. Bench Press" value="${esc(ex?.name)}"></label>
      <div class="row"><label class="field grow"><span>Set</span><input name="sets" type="number" inputmode="numeric" min="1" max="20" required value="${ex?.sets ?? 3}"></label>
      <label class="field grow"><span>Repetisi</span><input name="reps" maxlength="20" required placeholder="10 / 8-12 / 45 dtk" value="${esc(ex?.reps ?? '10')}"></label></div>
      <button class="btn primary">Simpan</button>
      ${ex ? '' : '<button class="btn" name="again">Simpan & tambah lagi</button>'}
    </form>`);
  const form = $('#exform', sheetEl);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    if (!name) return toast('Nama gerakan wajib diisi.');
    const item = { id: ex?.id || uid(), name, sets: Math.min(20, Math.max(1, Math.round(+form.elements.sets.value) || 1)), reps: form.elements.reps.value.trim() };
    const again = event.submitter?.name === 'again';
    updateSchedule(day, d => {
      const i = d.exercises.findIndex(e => e.id === item.id);
      if (i >= 0) d.exercises[i] = item; else d.exercises.push(item);
    });
    if (again) { form.reset(); form.elements.name.focus(); toast(name + ' ditambahkan'); } else closeSheet();
  });
  if (!ex) form.elements.name.focus();
}

function dayDetail(date) {
  const future = date > state.today;
  const r = future ? L.snapshot(state.schedule, date) : state.days.get(date);
  let body;
  if (!r || r.type === 'none') body = `<p class="muted">${future ? 'Belum ada jadwal.' : 'Tidak ada data workout pada tanggal ini.'}</p>`;
  else if (r.type === 'rest') body = `<p><span class="badge rest">Rest Day</span></p>`;
  else {
    const st = L.statusOf(r, state.today), p = L.progress(r);
    body = `<p><span class="badge ${future ? 'rest' : st}">${future ? 'Rencana' : STATUS_TEXT[st]}</span></p><h3>${esc(r.name)}</h3>${chips(r.muscles)}
      ${future ? '' : `<div class="row prog-label"><span class="muted">${p.done}/${p.total} gerakan${r.startedAt && r.finishedAt ? ' · ' + duration(r.finishedAt - r.startedAt) : ''}</span><strong>${p.pct}%</strong></div>${bar(p.pct)}`}
      <ul class="detail">${r.exercises.map(e => `<li class="${L.isDone(e) ? 'done' : ''}"><span>${L.isDone(e) ? '✓' : '○'} ${esc(e.name)}</span><small>${future ? e.sets + ' × ' + esc(e.reps) : `${e.doneSets}/${e.sets} set × ${esc(e.reps)}`}</small></li>`).join('')}</ul>`;
  }
  openSheet(`<p class="eyebrow">${future ? 'Akan datang' : date === state.today ? 'Hari ini' : 'Riwayat'}</p><h2>${esc(formatDate(date))}</h2>${body}<button class="btn ghost" data-action="close">Tutup</button>`);
}

// ---------- Backup ----------
async function markBackup() {
  state.settings = { ...state.settings, lastBackup: state.today };
  await persist({ kv: { settings: state.settings } });
}
window.backupResult = ok => ok && enqueue(async () => { await markBackup(); render(); toast('Backup tersimpan'); });

function backup() {
  return enqueue(async () => {
    await syncDays();
    if (!native) await markBackup();
    const data = { app: 'my-workout-tracker', version: 1, exportedAt: new Date().toISOString(), lastSync: state.lastSync, schedule: state.schedule, settings: { ...state.settings, lastBackup: state.today }, days: [...state.days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
    if (native) return native.saveBackup(`workout-backup-${state.today}.json`, JSON.stringify(data, null, 1));
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `workout-backup-${state.today}.json` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    render();
    toast('Backup diunduh ke folder Download');
  });
}

async function restore(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  let data;
  try {
    if (file.size > 20e6) throw new Error('File terlalu besar.');
    data = L.parseBackup(await file.text());
  } catch (err) { return toast(err.message); }
  confirmSheet('Restore backup?', `${data.days.length} hari riwayat akan menggantikan SEMUA data di perangkat ini.`, 'Ganti data', () => enqueue(async () => {
    await DB.replaceAll(data);
    Timer.reset(data.settings.restSeconds);
    await load(); await syncDays();
    channel?.postMessage('changed');
    render();
    toast('Data berhasil dipulihkan');
  }));
}

// ---------- Aksi ----------
const ACTIONS = {
  close: closeSheet,
  dismiss: () => { overlayEl.hidden = true; overlayEl.innerHTML = ''; },
  'plan-today': () => { editDay = weekday(state.today); location.hash = 'schedule'; },
  start: () => { Timer.unlockAudio(); updateRecord(activeRecord().date, r => { r.startedAt = Date.now(); r.finishedAt = null; }); },
  continue: () => updateRecord(activeRecord().date, r => { r.finishedAt = null; }),
  finish: () => { const date = activeRecord().date; confirmSheet('Akhiri sesi?', 'Gerakan yang sudah dicentang tetap tersimpan.', 'Akhiri sesi', () => { Timer.reset(); updateRecord(date, r => { r.finishedAt = Date.now(); }); }, false); },
  set: el => {
    Timer.unlockAudio();
    updateRecord(el.dataset.date, r => {
      const e = r.exercises.find(x => x.id === el.dataset.id), n = +el.dataset.n;
      if (!e) return false;
      const adding = n > e.doneSets;
      e.doneSets = adding ? n : n - 1;
      const finishedAll = r.exercises.every(L.isDone);
      if (adding && state.settings.autoRest && !finishedAll) Timer.start(state.settings.restSeconds);
    });
  },
  'pick-day': el => { editDay = +el.dataset.day; render(); },
  'day-type': el => updateSchedule(editDay, d => { d.type = el.dataset.type; }),
  muscle: el => updateSchedule(editDay, d => { const m = el.dataset.muscle; d.muscles = d.muscles.includes(m) ? d.muscles.filter(x => x !== m) : [...d.muscles, m]; }),
  'custom-muscle': () => {
    const day = editDay;
    openSheet(`<h2>Kelompok otot lain</h2><form id="mform"><label class="field"><span>Nama</span><input name="m" maxlength="30" required></label><button class="btn primary">Tambah</button></form>`);
    const form = $('#mform', sheetEl);
    form.addEventListener('submit', ev => {
      ev.preventDefault();
      const m = form.elements.m.value.trim();
      if (m) updateSchedule(day, d => { if (!d.muscles.includes(m)) d.muscles.push(m); });
      closeSheet();
    });
    form.elements.m.focus();
  },
  'add-ex': () => exerciseSheet(null),
  'edit-ex': el => exerciseSheet(el.dataset.id),
  'del-ex': el => {
    const day = editDay, id = el.dataset.id, ex = state.schedule[day].exercises.find(e => e.id === id);
    confirmSheet('Hapus gerakan?', `${ex?.name} akan dihapus dari jadwal. Riwayat lama tidak berubah.`, 'Hapus', () => updateSchedule(day, d => { d.exercises = d.exercises.filter(e => e.id !== id); }));
  },
  move: el => updateSchedule(editDay, d => {
    const i = d.exercises.findIndex(e => e.id === el.dataset.id), j = i + +el.dataset.dir;
    if (i < 0 || j < 0 || j >= d.exercises.length) return;
    [d.exercises[i], d.exercises[j]] = [d.exercises[j], d.exercises[i]];
  }),
  'copy-day': () => {
    const day = editDay;
    const options = DAY_NAMES.map((n, i) => ({ n, i: i + 1, d: state.schedule[i + 1] })).filter(o => o.i !== day && o.d.type !== 'none');
    openSheet(`<h2>Salin ke ${DAY_NAMES[day - 1]}</h2>${options.length ? `<p class="muted">Jadwal ${DAY_NAMES[day - 1]} akan diganti.</p>${options.map(o => `<button class="btn" data-action="do-copy" data-from="${o.i}" data-to="${day}">${o.n} · ${esc(o.d.type === 'rest' ? 'Rest Day' : o.d.name || 'Workout')}</button>`).join('')}` : '<p class="muted">Belum ada hari lain yang punya jadwal.</p>'}<button class="btn ghost" data-action="close">Batal</button>`);
  },
  'do-copy': el => {
    const source = structuredClone(state.schedule[+el.dataset.from]);
    source.exercises.forEach(e => { e.id = uid(); });
    updateSchedule(+el.dataset.to, d => Object.assign(d, source));
    closeSheet();
  },
  month: el => { const [y, m] = calMonth.split('-').map(Number); calMonth = new Date(Date.UTC(y, m - 1 + +el.dataset.dir, 1)).toISOString().slice(0, 7); render(); },
  'month-today': () => { calMonth = state.today.slice(0, 7); render(); },
  'day-detail': el => dayDetail(el.dataset.date),
  timer: () => { Timer.unlockAudio(); timerSheet(); },
  preset: el => Timer.reset(+el.dataset.s),
  'custom-time': () => {
    const s = (+$('#tmin', sheetEl).value || 0) * 60 + (+$('#tsec', sheetEl).value || 0);
    if (s < 1 || s > 3600) return toast('Isi waktu antara 1 detik dan 60 menit.');
    Timer.reset(Math.round(s));
  },
  'timer-main': () => ({ idle: () => Timer.start(), running: Timer.pause, paused: Timer.resume, finished: () => Timer.start() })[Timer.get().status](),
  'timer-reset': () => Timer.reset(),
  notify: async () => { if (native) return native.requestNotifications(); await Notification.requestPermission(); render(); },
  backup,
  install: async () => { const p = installPrompt; installPrompt = null; await p?.prompt(); render(); },
  wipe: () => confirmSheet('Hapus semua data?', 'Jadwal, riwayat, streak, dan pengaturan akan hilang permanen. Download backup dulu jika ragu.', 'Hapus semuanya', () => enqueue(async () => {
    await DB.replaceAll({});
    Timer.reset(L.DEFAULT_SETTINGS.restSeconds);
    await load(); await syncDays();
    channel?.postMessage('changed');
    render(); toast('Semua data dihapus');
  })),
};

const CHANGES = {
  toggle: el => { const { id, date } = el.dataset, on = el.checked; updateRecord(date, r => { const e = r.exercises.find(x => x.id === id); if (!e) return false; e.doneSets = on ? e.sets : 0; }); },
  setting: el => updateSettings({ [el.dataset.key]: el.checked }),
  'rest-default': el => { updateSettings({ restSeconds: el.value }).then(() => Timer.get().status === 'idle' && Timer.reset(state.settings.restSeconds)); },
  restore,
};

document.addEventListener('click', event => {
  const el = event.target.closest('[data-action]');
  if (el && !el.disabled) ACTIONS[el.dataset.action]?.(el);
});
document.addEventListener('change', event => { const el = event.target.closest('[data-change]'); if (el) CHANGES[el.dataset.change](el); });
document.addEventListener('input', event => {
  // Simpan nama workout saat diketik, tanpa render ulang agar kursor tidak lompat.
  if (event.target.dataset.input === 'wname') { const name = event.target.value; updateSchedule(editDay, d => { d.name = name; }, { rerender: false }); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

// ---------- Tombol kembali Android ----------
window.permissionChanged = () => render();
window.appBack = () => {
  if (!overlayEl.hidden) { ACTIONS.dismiss(); return true; }
  if (!sheetEl.hidden) { closeSheet(); return true; }
  if (route !== 'home') { location.hash = 'home'; return true; }
  return false;
};

// ---------- Mulai ----------
function onRoute() {
  const next = location.hash.slice(1);
  route = VIEWS[next] ? next : 'home';
  closeSheet(); render(); window.scrollTo(0, 0);
}

async function boot() {
  try {
    await DB.open();
    await load();
    await syncDays();
  } catch (err) {
    view.innerHTML = `<div class="card center"><h2>Penyimpanan tidak tersedia</h2><p class="muted">Buka aplikasi di luar mode incognito/privat. (${esc(err?.message || err)})</p></div>`;
    return;
  }
  editDay = weekday(state.today);
  calMonth = state.today.slice(0, 7);
  Timer.init(() => state.settings, () => { paintTimer(); updateWakeLock(); });
  window.addEventListener('hashchange', onRoute);
  onRoute();

  setInterval(() => { checkRollover(); tickElapsed(); }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { checkRollover(); updateWakeLock(); } });
  window.addEventListener('pageshow', checkRollover);
  window.addEventListener('focus', checkRollover);
  if (channel) channel.onmessage = refresh;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; if (route === 'settings') render(); });
  window.addEventListener('appinstalled', () => { installPrompt = null; toast('Aplikasi terpasang'); });

  // Minta browser agar tidak menghapus data otomatis saat penyimpanan penuh.
  navigator.storage?.persist?.().catch(() => {});
  // Izin notifikasi diminta sekali, saat pertama kali aplikasi dibuka.
  if (native?.notificationPermission() === 'default') native.requestNotifications();

  if (!native && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW gagal', err));
}

boot();
