import { formatISO, parseISODate, type DateRange } from '../../core/order.ts';

/** วันที่แบบของเว็บ SARA (`13-Dec-26`) — ใช้ทั้งช่องวันที่ในหน้าและคอลัมน์ในไฟล์ */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const formatSaraDate = (d: Date): string => `${String(d.getUTCDate()).padStart(2, '0')}-${MONTHS[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)}`;

/** `13-Dec-26` → วันที่ · อ่านไม่ได้หรือไม่มีวันนั้นจริง = null */
export function parseSaraDate(text: string): Date | null {
  const m = /^(\d{2})-([A-Z][a-z]{2})-(\d{2})$/.exec(text.trim());
  return m === null ? null : parseISODate(`20${m[3]}-${String(MONTHS.indexOf(m[2]!) + 1).padStart(2, '0')}-${m[1]}`);
}

/** `13-Dec-26 12:25 AM` → `2026-12-13` · อ่านไม่ได้หรือไม่มีวันนั้นจริง = null */
export function dayOfSaraTimestamp(text: string): string | null {
  const m = /^(\S+) \d{2}:\d{2} [AP]M$/.exec(text.trim());
  const day = m === null ? null : parseSaraDate(m[1]!);
  return day === null ? null : formatISO(day);
}

export type IsoRange = { readonly from: string; readonly to: string };
export const isoRange = (range: DateRange): IsoRange => ({ from: formatISO(range.from), to: formatISO(range.to) });
