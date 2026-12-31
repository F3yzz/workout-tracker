// Rest timer berbasis timestamp: sisa waktu = endAt - Date.now(), jadi tetap akurat
// walau aplikasi di background atau halaman dimuat ulang.
const KEY = 'mwt-timer';
let state = { status: 'idle', duration: 90, endAt: 0, remaining: 90 };
let audio = null, scheduled = null, listener = () => {}, getSettings = () => ({});

const native = window.AndroidApp; // tersedia di dalam APK
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* abaikan */ } };
export const get = () => state;
export const remaining = () => state.status === 'running' ? Math.max(0, (state.endAt - Date.now()) / 1000) : state.remaining;

export function init(settingsGetter, onChange) {
  getSettings = settingsGetter;
  listener = onChange;
  const d = getSettings().restSeconds;
  state = { status: 'idle', duration: d, endAt: 0, remaining: d };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && Number.isFinite(saved.duration)) state = saved;
  } catch { /* abaikan */ }
  // Sudah lama sekali lewat: reset tanpa bunyi.
  if (state.status === 'running' && Date.now() - state.endAt > 3600e3) reset();
  setInterval(tick, 250);
  document.addEventListener('visibilitychange', () => {
    // Hindari bunyi ganda dengan notifikasi Android.
    if (native) { if (document.hidden) cancelSound(); else if (state.status === 'running' && remaining() > 0) scheduleSound(); }
    tick();
  });
}

// AudioContext hanya boleh dibuat setelah sentuhan pengguna.
export function unlockAudio() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { audio = null; }
}

function beep(at) {
  return [0, 0.35, 0.7].map((offset, i) => {
    const osc = audio.createOscillator(), gain = audio.createGain(), t = at + offset;
    osc.frequency.value = i === 2 ? 1320 : 880;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.6, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.connect(gain).connect(audio.destination);
    osc.start(t); osc.stop(t + 0.3);
    return osc;
  });
}

function scheduleNative() {
  if (!native) return;
  if (state.status === 'running') native.scheduleAlarm(state.endAt, getSettings().sound, getSettings().vibrate);
  else native.cancelAlarm();
}

function cancelSound() {
  scheduled?.nodes.forEach(n => { try { n.disconnect(); n.stop(); } catch { /* sudah selesai */ } });
  scheduled = null;
}

// Bunyi dijadwalkan sejak awal agar tetap berbunyi meski timer JavaScript diperlambat.
function scheduleSound() {
  cancelSound();
  scheduleNative();
  if (!audio || !getSettings().sound || state.status !== 'running') return;
  const at = audio.currentTime + remaining();
  scheduled = { at, nodes: beep(at) };
}

export function start(seconds = state.duration) {
  unlockAudio();
  state = { status: 'running', duration: seconds, remaining: seconds, endAt: Date.now() + seconds * 1000 };
  persist(); scheduleSound(); listener();
}
export function pause() {
  if (state.status !== 'running') return;
  state = { ...state, status: 'paused', remaining: remaining() };
  cancelSound(); persist(); scheduleNative(); listener();
}
export function resume() {
  if (state.status !== 'paused') return;
  unlockAudio();
  state = { ...state, status: 'running', endAt: Date.now() + state.remaining * 1000 };
  persist(); scheduleSound(); listener();
}
export function reset(seconds = state.duration) {
  cancelSound();
  state = { status: 'idle', duration: seconds, remaining: seconds, endAt: 0 };
  persist(); scheduleNative(); listener();
}

function tick() {
  if (state.status !== 'running') return;
  if (remaining() > 0) { listener(); return; }
  state = { ...state, status: 'finished', remaining: 0 };
  persist();
  alarm();
  listener();
}

function alarm() {
  const s = getSettings();
  // Di APK, saat layar mati atau aplikasi di belakang, notifikasi Android yang berbunyi.
  if (native && document.hidden) return cancelSound();
  if (s.sound && audio) {
    const alreadyPlayed = scheduled && audio.state === 'running' && scheduled.at <= audio.currentTime + 0.5;
    if (!alreadyPlayed) {
      cancelSound();
      audio.resume().then(() => beep(audio.currentTime + 0.05)).catch(() => {});
    }
    scheduled = null;
  }
  if (s.vibrate) navigator.vibrate?.([300, 120, 300, 120, 500]);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    navigator.serviceWorker?.ready.then(reg => reg.showNotification('Istirahat selesai 💪', {
      body: 'Lanjut set berikutnya.', tag: 'rest-timer', renotify: true,
      icon: 'icons/icon-192.png', vibrate: s.vibrate ? [300, 120, 300] : [],
    })).catch(() => {});
  }
}
