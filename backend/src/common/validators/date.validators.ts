import { registerDecorator, ValidationOptions } from 'class-validator';

/** Zona waktu madrasah (WITA). Dipakai bila input jam tidak menyertakan offset. */
export const SCHOOL_TZ_OFFSET = '+08:00';

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/;

function isRealDate(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** true bila string berformat 'YYYY-MM-DD' dan tanggalnya benar-benar ada. */
export function isValidDateOnly(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const m = DATE_ONLY_RE.exec(value);
  return !!m && isRealDate(+m[1], +m[2], +m[3]);
}

/** true bila string berformat 'YYYY-MM-DDTHH:mm[:ss][offset]' dan valid. */
export function isValidDateTime(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const m = DATE_TIME_RE.exec(value);
  if (!m) return false;
  const [hh, mm, ss] = [+m[4], +m[5], m[6] ? +m[6] : 0];
  return isRealDate(+m[1], +m[2], +m[3]) && hh < 24 && mm < 60 && ss < 60;
}

/**
 * Menambahkan offset WITA bila input jam tidak memiliki offset,
 * sehingga PostgreSQL (timestamptz) menyimpan jam yang dimaksud pemohon,
 * apa pun zona waktu server/container backend.
 */
export function withSchoolOffset(value: string): string {
  const m = DATE_TIME_RE.exec(value);
  if (!m) return value;
  return m[7] ? value : `${value}${SCHOOL_TZ_OFFSET}`;
}

/** Tanggal hari ini (YYYY-MM-DD) menurut WITA. */
export function todaySchoolDate(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function IsDateOnly(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isDateOnly',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: { validate: (value: unknown) => isValidDateOnly(value) },
    });
  };
}

export function IsDateTimeValue(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isDateTimeValue',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: { validate: (value: unknown) => isValidDateTime(value) },
    });
  };
}

/** Nomor WA Indonesia: boleh 08.., 8.., 62.., +62.. dengan spasi/strip; 10–15 digit setelah normalisasi. */
export function isValidWaNumber(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (!/^[0-9+\s\-().]+$/.test(value.trim())) return false;
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  else if (digits.startsWith('8')) digits = `62${digits}`;
  return /^62\d{8,13}$/.test(digits);
}

/** Validasi nomor WA. `optional: true` → string kosong / tidak diisi dianggap valid. */
export function IsWaNumber(opts: { optional?: boolean } = {}, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isWaNumber',
      target: object.constructor,
      propertyName,
      options: { message: 'Nomor WhatsApp tidak valid (contoh: 081234567890)', ...validationOptions },
      validator: {
        validate: (value: unknown) =>
          (opts.optional && (value === undefined || value === null || value === '')) || isValidWaNumber(value),
      },
    });
  };
}
