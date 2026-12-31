// Logika murni (tanpa DOM / database) sehingga bisa diuji terpisah.
import { addDays, weekday, isDateKey } from './date.js';

export const ACHIEVEMENTS = [7, 14, 30];
export const DEFAULT_SETTINGS = { restSeconds: 90, sound: true, vibrate: true, autoRest: true, keepAwake: true, lastBackup: null };

export const emptyDay = () => ({ type: 'none', name: '', muscles: [], exercises: [] });
export const emptySchedule = () => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(d => [d, emptyDay()]));

/** Salinan template untuk satu tanggal. Riwayat tidak pernah merujuk ke template. */
export function snapshot(schedule, date) {
  const t = schedule[weekday(date)] || emptyDay();
  let type = t.type;
  if (type === 'workout' && t.exercises.length === 0) type = 'none';
  return {
    date,
    type,
    name: type === 'workout' ? (t.name.trim() || 'Workout') : type === 'rest' ? 'Rest Day' : '',
    muscles: type === 'workout' ? [...t.muscles] : [],
    exercises: type === 'workout' ? t.exercises.map(e => ({ id: e.id, name: e.name, sets: e.sets, reps: e.reps, doneSets: 0 })) : [],
    startedAt: null,
    finishedAt: null,
  };
}

export const isDone = e => e.doneSets >= e.sets;
export const isComplete = r => !!r && r.type === 'workout' && r.exercises.length > 0 && r.exercises.every(isDone);
export const hasActivity = r => !!r && (!!r.startedAt || r.exercises.some(e => e.doneSets > 0));

export function progress(r) {
  const total = r ? r.exercises.length : 0;
  const done = r ? r.exercises.filter(isDone).length : 0;
  return { done, total, pct: total ? Math.floor((done / total) * 100) : 0 };
}

/** done | missed | pending | rest | none */
export function statusOf(r, today) {
  if (!r || r.type === 'none') return 'none';
  if (r.type === 'rest') return 'rest';
  if (isComplete(r)) return 'done';
  return r.date < today ? 'missed' : 'pending';
}

/** Terapkan perubahan jadwal ke catatan HARI INI tanpa menghilangkan yang sudah dikerjakan. */
export function mergeToday(old, fresh) {
  if (!old) return fresh;
  if (isComplete(old)) return old; // hari yang sudah selesai dikunci
  if (fresh.type !== 'workout') return hasActivity(old) ? old : fresh;
  const before = new Map(old.exercises.map(e => [e.id, e]));
  const exercises = fresh.exercises.map(e => {
    const prev = before.get(e.id);
    if (!prev) return e;
    if (isDone(prev)) return prev;
    return { ...e, doneSets: Math.min(prev.doneSets, e.sets) };
  });
  const ids = new Set(fresh.exercises.map(e => e.id));
  for (const e of old.exercises) if (!ids.has(e.id) && e.doneSets > 0) exercises.push(e);
  return { ...fresh, exercises, startedAt: old.startedAt, finishedAt: old.finishedAt };
}

/**
 * Buat catatan untuk setiap tanggal sejak terakhir dibuka sampai hari ini.
 * Harus dijalankan SEBELUM jadwal diubah, supaya hari yang terlewat memakai jadwal lama.
 */
export function sync(days, schedule, lastSync, today) {
  const put = [], remove = [];
  // Jam perangkat sempat maju lalu dikoreksi: buang catatan masa depan yang kosong.
  for (const [key, r] of days) if (key > today && !hasActivity(r)) { days.delete(key); remove.push(key); }

  if (lastSync && lastSync < today) {
    for (let d = addDays(lastSync, 1); d < today; d = addDays(d, 1)) {
      if (!days.has(d)) { const r = snapshot(schedule, d); days.set(d, r); put.push(r); }
    }
  }
  const old = days.get(today);
  const next = mergeToday(old, snapshot(schedule, today));
  if (!old || JSON.stringify(old) !== JSON.stringify(next)) { days.set(today, next); put.push(next); }
  return { put, remove, lastSync: today };
}

/** Rest day & hari tanpa jadwal dilewati; workout terlewat memutus streak. */
export function streaks(days, today) {
  let current = 0, longest = 0;
  for (const key of [...days.keys()].sort()) {
    if (key > today) break;
    const s = statusOf(days.get(key), today);
    if (s === 'done') longest = Math.max(longest, ++current);
    else if (s === 'missed') current = 0;
  }
  return { current, longest };
}

// ---------- Backup ----------
const str = (v, max = 80) => String(v ?? '').slice(0, max);
const int = (v, min, max, dflt) => Number.isFinite(+v) ? Math.min(max, Math.max(min, Math.round(+v))) : dflt;
const stamp = v => Number.isFinite(v) && v > 0 ? v : null;

const cleanExercise = (e, withDone) => {
  const sets = int(e?.sets, 1, 20, 3);
  const out = { id: str(e?.id, 60) || Math.random().toString(36).slice(2), name: str(e?.name) || 'Gerakan', sets, reps: str(e?.reps, 20) };
  if (withDone) out.doneSets = int(e?.doneSets, 0, sets, 0);
  return out;
};
const cleanDay = (d, withDone) => ({
  type: ['workout', 'rest', 'none'].includes(d?.type) ? d.type : 'none',
  name: str(d?.name, 60),
  muscles: Array.isArray(d?.muscles) ? d.muscles.slice(0, 20).map(m => str(m, 30)).filter(Boolean) : [],
  exercises: Array.isArray(d?.exercises) ? d.exercises.slice(0, 60).map(e => cleanExercise(e, withDone)) : [],
});

export function cleanSettings(s) {
  return {
    restSeconds: int(s?.restSeconds, 5, 3600, 90),
    sound: s?.sound !== false,
    vibrate: s?.vibrate !== false,
    autoRest: s?.autoRest !== false,
    keepAwake: s?.keepAwake !== false,
    lastBackup: isDateKey(s?.lastBackup) ? s.lastBackup : null,
  };
}

/** Validasi file backup. Melempar Error berbahasa Indonesia bila tidak valid. */
export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('File bukan JSON yang valid.'); }
  if (data?.app !== 'my-workout-tracker' || !Array.isArray(data.days) || !data.schedule) throw new Error('Ini bukan file backup MY WORKOUT TRACKER.');
  if (data.version !== 1) throw new Error('Versi backup tidak didukung.');
  const schedule = emptySchedule();
  for (const n of [1, 2, 3, 4, 5, 6, 7]) schedule[n] = cleanDay(data.schedule[n], false);
  const days = data.days.filter(d => isDateKey(d?.date)).map(d => ({ date: d.date, ...cleanDay(d, true), startedAt: stamp(d.startedAt), finishedAt: stamp(d.finishedAt) }));
  return { schedule, days, settings: cleanSettings(data.settings), lastSync: isDateKey(data.lastSync) ? data.lastSync : null };
}
