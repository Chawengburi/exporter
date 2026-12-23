import { parseCsv } from '../../core/csv.ts';
import type { DateRange } from '../../core/order.ts';
import { dayOfSaraTimestamp, isoRange, type IsoRange } from './dates.ts';
import { LIST_OF_REQUESTS } from './reports/list-of-requests.ts';

/** ไฟล์ที่ไม่ผ่านการตรวจ — ข้อความบอกตำแหน่ง วันที่ และ Request ID เท่านั้น ไม่มีค่าช่องอื่น (มีชื่อพนักงาน) */
export class SaraFileError extends Error {
  override readonly name = 'SaraFileError';
}

const HEADER: readonly string[] = LIST_OF_REQUESTS.header;
const CREATED_ON = HEADER.indexOf(LIST_OF_REQUESTS.filterColumn);
const REQUEST_ID = HEADER.indexOf(LIST_OF_REQUESTS.idColumn);

export type VerifiedFile = { readonly rows: number; readonly actualRange: IsoRange | null };

export function verifyListOfRequests(text: string, expected: { readonly range: DateRange; readonly pageTotal: number }): VerifiedFile {
  const [header = [], ...rows] = parseCsv(text);
  if (header.length !== HEADER.length) {
    throw new SaraFileError(`the header has ${header.length} columns, expected ${HEADER.length} — the site may have changed`);
  }
  HEADER.forEach((name, i) => {
    if (header[i] !== name) throw new SaraFileError(`column ${i + 1} is ${JSON.stringify(header[i])}, expected ${JSON.stringify(name)} — the site may have changed`);
  });

  const { from, to } = isoRange(expected.range);
  const ids = new Set<string>();
  const days: string[] = [];
  rows.forEach((row, i) => {
    const line = `line ${i + 1}`; // นับแถวข้อมูล ไม่รวมหัวตาราง
    if (row.length !== header.length) throw new SaraFileError(`${line} has ${row.length} columns, expected ${header.length}`);
    const id = row[REQUEST_ID]!;
    if (!/^\d+$/.test(id)) throw new SaraFileError(`${line}: "Request ID" is not a number`);
    if (ids.has(id)) throw new SaraFileError(`Request ID ${id} appears more than once`);
    ids.add(id);
    const day = dayOfSaraTimestamp(row[CREATED_ON]!);
    if (day === null) throw new SaraFileError(`${line}: "${LIST_OF_REQUESTS.filterColumn}" cannot be read as a date`);
    if (day < from || day > to) throw new SaraFileError(`Request ID ${id} was created on ${day}, outside ${from} to ${to}`);
    days.push(day);
  });
  if (rows.length !== expected.pageTotal) throw new SaraFileError(`the file has ${rows.length} rows, the page shows ${expected.pageTotal}`);
  days.sort();
  return { rows: rows.length, actualRange: days.length === 0 ? null : { from: days[0]!, to: days.at(-1)! } };
}
