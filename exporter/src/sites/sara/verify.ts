import { parseCsv } from '../../core/csv.ts';
import { formatISO, parseISODate, type DateRange } from '../../core/order.ts';

/** ไฟล์ที่ไม่ผ่านการตรวจ — ข้อความบอกตำแหน่ง วันที่ และ Request ID เท่านั้น ไม่มีค่าช่องอื่น (มีชื่อพนักงาน) */
export class SaraFileError extends Error {
  override readonly name = 'SaraFileError';
}

/** หัวตารางของ List of Requests (recon 2026-12-22) — ทั้งชื่อและลำดับ */
const LIST_OF_REQUESTS_HEADER = [
  'Request Family', 'Department', 'Created On', 'Location', 'Title', 'Description', 'Closed On', 'Resolution Time', 'Due Time',
  'Requestor', 'Owner Name', 'Status', 'Request ID', 'Closing/Onhold Comment',
] as const;
export const FILTER_COLUMN = 'Created On';
const CREATED_ON = LIST_OF_REQUESTS_HEADER.indexOf(FILTER_COLUMN);
const REQUEST_ID = LIST_OF_REQUESTS_HEADER.indexOf('Request ID');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `13-Dec-26 12:25 AM` → `2026-12-13` · อ่านไม่ได้หรือไม่มีวันนั้นจริง = null */
function createdDay(text: string): string | null {
  const m = /^(\d{2})-([A-Z][a-z]{2})-(\d{2}) \d{2}:\d{2} [AP]M$/.exec(text.trim());
  if (m === null) return null;
  const day = parseISODate(`20${m[3]}-${String(MONTHS.indexOf(m[2]!) + 1).padStart(2, '0')}-${m[1]}`);
  return day === null ? null : formatISO(day);
}

export type VerifiedFile = { readonly rows: number; readonly actualRange: { readonly from: string; readonly to: string } | null };

export function verifyListOfRequests(text: string, expected: { readonly range: DateRange; readonly pageTotal: number }): VerifiedFile {
  const [header = [], ...rows] = parseCsv(text);
  if (header.length !== LIST_OF_REQUESTS_HEADER.length) {
    throw new SaraFileError(`the header has ${header.length} columns, expected ${LIST_OF_REQUESTS_HEADER.length} — the site may have changed`);
  }
  LIST_OF_REQUESTS_HEADER.forEach((name, i) => {
    if (header[i] !== name) throw new SaraFileError(`column ${i + 1} is ${JSON.stringify(header[i])}, expected ${JSON.stringify(name)} — the site may have changed`);
  });

  const [from, to] = [formatISO(expected.range.from), formatISO(expected.range.to)];
  const ids = new Set<string>();
  const days: string[] = [];
  rows.forEach((row, i) => {
    const line = `line ${i + 1}`; // นับแถวข้อมูล ไม่รวมหัวตาราง
    if (row.length !== header.length) throw new SaraFileError(`${line} has ${row.length} columns, expected ${header.length}`);
    const id = row[REQUEST_ID]!;
    if (!/^\d+$/.test(id)) throw new SaraFileError(`${line}: "Request ID" is not a number`);
    if (ids.has(id)) throw new SaraFileError(`Request ID ${id} appears more than once`);
    ids.add(id);
    const day = createdDay(row[CREATED_ON]!);
    if (day === null) throw new SaraFileError(`${line}: "${FILTER_COLUMN}" cannot be read as a date`);
    if (day < from || day > to) throw new SaraFileError(`Request ID ${id} was created on ${day}, outside ${from} to ${to}`);
    days.push(day);
  });
  if (rows.length !== expected.pageTotal) throw new SaraFileError(`the file has ${rows.length} rows, the page shows ${expected.pageTotal}`);
  days.sort();
  return { rows: rows.length, actualRange: days.length === 0 ? null : { from: days[0]!, to: days.at(-1)! } };
}
