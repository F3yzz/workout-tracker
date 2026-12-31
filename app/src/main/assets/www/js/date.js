// Semua tanggal aplikasi dihitung di zona Asia/Jakarta (WIB),
// terlepas dari zona waktu perangkat. Format kunci: YYYY-MM-DD.
export const TZ = 'Asia/Jakarta';
export const DAY_NAMES = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
export const MONTH_NAMES = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

const formatter = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export function todayKey(now = new Date()) {
  const p = Object.fromEntries(formatter.formatToParts(now).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

// Aritmetika tanggal murni memakai UTC agar tidak terpengaruh zona perangkat.
const toUTC = key => { const [y, m, d] = key.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fromUTC = ms => new Date(ms).toISOString().slice(0, 10);

export const addDays = (key, n) => fromUTC(toUTC(key) + n * 86400000);
export const isDateKey = key => typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key) && fromUTC(toUTC(key)) === key;
/** 1 = Senin ... 7 = Minggu */
export const weekday = key => ((new Date(toUTC(key)).getUTCDay() + 6) % 7) + 1;
export const mondayOf = key => addDays(key, 1 - weekday(key));

export function formatDate(key, { day = true, year = true } = {}) {
  const [y, m, d] = key.split('-').map(Number);
  return `${day ? DAY_NAMES[weekday(key) - 1] + ', ' : ''}${d} ${MONTH_NAMES[m - 1]}${year ? ' ' + y : ''}`;
}
