/** Zona waktu madrasah. Semua tanggal & jam layanan PTSP dihitung dalam WITA. */
export const SCHOOL_TIMEZONE = 'Asia/Makassar';
export const SCHOOL_TZ_OFFSET = '+08:00';

/** Tanggal hari ini (YYYY-MM-DD) menurut WITA, apa pun zona waktu perangkat pemohon. */
export function todayWita(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: SCHOOL_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
}

/** Gabungkan tanggal & jam menjadi timestamp ISO dengan offset WITA eksplisit. */
export function toWitaDateTime(date: string, time: string): string {
  if (!date || !time) return '';
  const hhmm = time.length >= 5 ? time.slice(0, 5) : time;
  return `${date}T${hhmm}:00${SCHOOL_TZ_OFFSET}`;
}

/** Geser tanggal 'YYYY-MM-DD' sejumlah tahun (dipakai untuk posisi awal kalender tanggal lahir). */
export function shiftYears(date: string, years: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const target = new Date(y + years, m - 1, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
}
