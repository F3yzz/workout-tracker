// Lapisan IndexedDB. Dua store: "kv" (jadwal, pengaturan, meta) dan "days" (riwayat per tanggal).
const NAME = 'my-workout-tracker';
let db;

export function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('kv');
      req.result.createObjectStore('days', { keyPath: 'date' });
    };
    req.onsuccess = () => {
      db = req.result;
      db.onversionchange = () => db.close();
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

function tx(mode, work) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(['kv', 'days'], mode);
    const result = work(t.objectStore('kv'), t.objectStore('days'));
    t.oncomplete = () => resolve(result);
    t.onerror = t.onabort = () => reject(t.error);
  });
}

export async function loadAll() {
  const reqs = await tx('readonly', (kv, days) => ({
    schedule: kv.get('schedule'), settings: kv.get('settings'), lastSync: kv.get('lastSync'), days: days.getAll(),
  }));
  return Object.fromEntries(Object.entries(reqs).map(([k, r]) => [k, r.result]));
}

/** Satu transaksi atomik untuk beberapa perubahan sekaligus. */
export function save({ kv = {}, put = [], remove = [] }) {
  return tx('readwrite', (k, d) => {
    for (const [key, value] of Object.entries(kv)) k.put(value, key);
    for (const rec of put) d.put(rec);
    for (const key of remove) d.delete(key);
  });
}

export function replaceAll({ schedule, settings, lastSync, days }) {
  return tx('readwrite', (k, d) => {
    k.clear(); d.clear();
    if (schedule) k.put(schedule, 'schedule');
    if (settings) k.put(settings, 'settings');
    if (lastSync) k.put(lastSync, 'lastSync');
    for (const rec of days || []) d.put(rec);
  });
}
