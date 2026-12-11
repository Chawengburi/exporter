import { ROW_CAP, formatDMY, splitRange, type DateRange } from '../../core/order.ts';
import { VerifyError, type ChunkVerdict } from '../../core/verify.ts';
import { parseCellDate, readSheets, requireColumn, type Sheet } from '../../core/xlsx.ts';
import type { Report } from './reports/_types.ts';

/**
 * ตรวจไฟล์ที่ export มาจาก HotelTime หนึ่งก้อน เทียบกับนิยามรายงาน (`Report`) ของ HotelTime
 * โดยเฉพาะ — ย้ายมาจาก `core/verify.ts` เดิม (ADR-0004): ใช้ `report.hasRowCap`/`dateColumn`/
 * `boundaryToleranceDays`/`skipDateCoverageCheck`/`expectedColumns` ซึ่งเป็น field เฉพาะของ
 * `Report` แบบ HotelTime ไม่มีความหมายกับ site อื่น — `VerifyError`/`ChunkVerdict` ที่ใช้ร่วมกัน
 * ข้าม site ได้จริงยังอยู่ที่ `core/verify.ts` เหมือนเดิม
 *
 * ลำดับการตรวจเรียงจาก "พังชัด" ไป "พังเงียบ" เพื่อให้ข้อความ error ชี้ต้นเหตุที่แท้จริง
 */

/**
 * ชนเพดาน 2000 ของ HotelTime — แยกชนิดไว้เพราะผู้เรียก "แก้ได้" ด้วยการผ่าครึ่งช่วง
 * ต่างจาก VerifyError อื่นที่ต้องเรียกคน
 */
export class RowCapError extends VerifyError {
  override readonly name = 'RowCapError';
}

/**
 * ก้อนที่ชนเพดานจะผ่าครึ่งอย่างไร — รายงานที่ต้องได้ไฟล์เดียวต่อรอบ (`rowCapFatal`) ล้มดัง ๆ แทน · ช่วงวันเดียวผ่าไม่ได้ก็ล้ม
 */
export function rowCapHalves(report: Report, range: DateRange): [DateRange, DateRange] {
  const label = `${formatDMY(range.from)}–${formatDMY(range.to)}`;
  if (report.rowCapFatal === true) {
    throw new RowCapError(
      `report "${report.id}" range ${label} hit the ${ROW_CAP}-row cap — the data was cut; it is not split in half because this report must give one file per round\n` +
        `  lower the look-ahead days (HOTELTIME_LOOKAHEAD_DAYS) or ask a person to decide`,
    );
  }
  const halves = splitRange(range);
  if (halves === null) {
    throw new RowCapError(
      `range ${label} is down to one day and still hits the ${ROW_CAP}-row cap\n` +
        `  this tool cannot take the complete data of that day; a person has to decide`,
    );
  }
  return halves;
}

/** แถวที่ช่องใดช่องหนึ่งของคอลัมน์ที่ระบุว่าง (หลัง trim) — นับแถวละครั้ง · คอลัมน์ที่ไม่มีในไฟล์ = ล้ม (หัวตารางผ่านด่านแล้วจึงไม่ควรเกิด) */
function countBlankRows(sheet: Sheet, columns: readonly string[]): number {
  const idx = columns.map((c) => requireColumn(sheet, c));
  return sheet.rows.filter((r) => idx.some((i) => (r[i] ?? '').trim() === '')).length;
}

/**
 * The downloaded file has no data row at all (a sheet with no rows, or a header only). A VerifyError like before, but its own type so a report that opts in
 * (`Report.blankFileIsEmptyEarlyInMonth`) can record the day as empty instead of failed — see {@link blankFileAccepted}.
 */
export class BlankFileError extends VerifyError {
  override readonly name = 'BlankFileError';
}

/**
 * Is a blank export of this report for this range an empty day (not a failure)? Only for reports that opt in (`Report.blankFileIsEmptyEarlyInMonth`) and only on day 1
 * or day 2 of the month. Recon 2026-12-01 / 2026-12-08..09: the Trial balance window is half-open [from, to) and the site caps `to` at yesterday, so on day 1 the
 * window is [1,1) and on day 2 it is [1,1) again — zero-length, blank every time (a single-day window is blank on every day of the month). From day 3 the window
 * holds at least day 1, so a blank file means days that should be posted are not, or the site broke — that stays a failure.
 */
export function blankFileAccepted(report: Report, range: DateRange): boolean {
  return report.blankFileIsEmptyEarlyInMonth === true && range.to.getUTCDate() <= 2;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * หัวตารางตรงกับนิยามไหม — รายงานที่คอลัมน์ท้ายเปลี่ยนตามข้อมูล (`trailingColumns`) ตรวจคอลัมน์นำ และต้องมีคอลัมน์ท้ายอย่างน้อยหนึ่งคอลัมน์
 * (ตารางที่มีแค่คอลัมน์นำไม่ใช่รายงานที่ตั้งใจ — กันหน้าอื่นที่บังเอิญขึ้นต้นเหมือนกันผ่านด่าน)
 */
function headerMatches(header: readonly string[], report: Report): boolean {
  const n = report.expectedColumns.length;
  return report.trailingColumns === 'data-driven'
    ? header.length > n && sameList(header.slice(0, n), report.expectedColumns)
    : sameList(header, report.expectedColumns);
}

export function verifyChunk(
  report: Report,
  range: DateRange,
  filePath: string,
  reportedRowCount: number | null,
): ChunkVerdict {
  // ทุกชีต ไม่ใช่แค่ชีตแรก (ticket 01 ของ exporter-daily-per-day-raw) — บางรายงานแตกหนึ่งชีตต่อกลุ่ม เช่น
  // occupancy-by-nationality-stay-reason · ชีตที่ไม่มีแถวเลยไม่ต้องมีหัวตาราง แต่ทั้งไฟล์ต้องมีอย่างน้อยหนึ่งชีตที่มีแถว
  const sheets = readSheets(filePath); // โยน XlsxError เองพร้อมข้อความที่ใช้ได้
  const sheetsWithRows = sheets.filter((s) => s.header.length > 0);
  if (sheetsWithRows.length === 0) throw new BlankFileError(`no row at all in the sheet: ${filePath}`);

  // 1) หัวตารางต้องตรงเป๊ะทุกชีต — ต่างเมื่อไหร่แปลว่ารายงานเปลี่ยน ต้องสำรวจใหม่ก่อนเชื่อข้อมูล
  for (const s of sheetsWithRows) {
    if (!headerMatches(s.header, report)) {
      throw new VerifyError(
        `the table header does not match what is recorded for report "${report.id}"` +
          (sheets.length > 1 ? ` (sheet "${s.name}")` : '') +
          `\n  expected (${report.expectedColumns.length}): ${report.expectedColumns.join(' | ')}\n` +
          `  got      (${s.header.length}): ${s.header.join(' | ')}\n` +
          `  the report was probably changed on the HotelTime side — survey it again and update expectedColumns before using this data`,
      );
    }
  }

  // หัวตารางเท่ากันทุกชีตแล้ว ตำแหน่งคอลัมน์จึงใช้ร่วมกันได้ — ด่านที่เหลือตรวจแถวของทุกชีตรวมกัน
  const sheet: Sheet = { header: sheetsWithRows[0]!.header, rows: sheetsWithRows.flatMap((s) => s.rows) };
  const rowCount = sheet.rows.length;
  // คำเตือนแถวที่คอลัมน์สำคัญว่าง (ADR-0015) — นับอย่างเดียว ไม่ล้ม ไม่เก็บค่าเซลล์ · ใส่ในทุกทางคืนของ verdict ด้านล่าง
  const blank = report.warnIfBlank === undefined ? {} : { blankRows: countBlankRows(sheet, report.warnIfBlank) };

  // 2) รายงานว่างคือความล้มเหลว ไม่ใช่ผลลัพธ์
  //    (runner ควรกรองก้อนว่างออกด้วย hasResults ตั้งแต่ก่อน export แล้ว มาถึงนี่แปลว่าผิดปกติ)
  if (rowCount === 0) {
    throw new BlankFileError(
      `the file of range ${formatDMY(range.from)}–${formatDMY(range.to)} has no data row at all\n` +
        `  if this range really should have no data, the runner must skip it before the export, not discover it here`,
    );
  }

  // 3) 🔴 ชนเพดาน — ต้องตรวจ "ก่อน" เทียบกับตัวเลขบนหน้าเว็บ เพราะตัวเลขนั้นถูกคำนวณ
  //    หลังโดนตัดแล้ว มันจึงตรงกับไฟล์เสมอและกลบปัญหานี้ทั้งหมด
  if (report.hasRowCap && rowCount === ROW_CAP) {
    throw new RowCapError(
      `exactly ${ROW_CAP} rows for range ${formatDMY(range.from)}–${formatDMY(range.to)} — counted as hitting HotelTime's cap\n` +
        `  the data is cut silently with no error · split the range in half and fetch again`,
    );
  }

  // 4) เทียบกับจำนวนที่หน้าเว็บบอก (เฉพาะใบที่ตัวเลขเชื่อถือได้)
  if (reportedRowCount !== null && reportedRowCount !== rowCount) {
    throw new VerifyError(
      `the row count does not match what the page shows — the page says ${reportedRowCount} but the file has ${rowCount} rows\n` +
        `  range ${formatDMY(range.from)}–${formatDMY(range.to)} · it may be paginated, or the file may belong to an old result`,
    );
  }

  // report.skipDateCoverageCheck (ADR-0003 §3, ticket 03) ข้ามด่านที่ 5 ทั้งหมดตั้งแต่การอ่าน
  // คอลัมน์วันที่เลย — บางรายงาน (เช่น Housekeeping) ไม่มีคอลัมน์วันที่ที่มีค่าครบทุกแถวด้วยซ้ำ
  // (ห้องว่างไม่มีแขก ช่อง Arrival/Departure จึงว่าง) ไม่ใช่แค่ "ไม่ตรงช่วง" — actualSpan ใช้
  // ช่วงที่สั่งตรง ๆ แทน (ซื่อสัตย์กว่าเดาว่า "ตรวจแล้ว")
  if (report.skipDateCoverageCheck) {
    return { range, filePath, rowCount, sheets, actualSpan: { from: range.from, to: range.to }, ...blank };
  }

  // 5ข) รายงานแบบช่วงพักที่คร่อมช่วงที่ขอ — แต่ละแถวต้องแตะช่วงที่สั่ง (ไม่ใช่อยู่ในช่วงพอดี)
  if (report.overlapColumns !== undefined) {
    const fromIdx = requireColumn(sheet, report.overlapColumns.from);
    const toIdx = requireColumn(sheet, report.overlapColumns.to);
    const pairs = sheet.rows.map((r) => [r[fromIdx] ?? '', r[toIdx] ?? ''] as const);
    return { range, filePath, rowCount, sheets, actualSpan: checkOverlapCoverage(pairs, range, report.overlapColumns), ...blank };
  }

  // 5) ช่วงวันที่ในไฟล์ต้องอยู่ในก้อนที่สั่ง — ด่านนี้คือตัวที่จับเพดาน 2000 ได้ตอนแรก
  //    และเป็นด่านเดียวที่จับ "filter ไม่ทำงาน" ได้จริง
  const dateCol = requireColumn(sheet, report.dateColumn);
  const dates: Date[] = [];
  let blanks = 0;
  for (const row of sheet.rows) {
    const d = parseCellDate(row[dateCol] ?? '');
    if (d === null) blanks += 1;
    else dates.push(d);
  }

  if (blanks > 0) {
    throw new VerifyError(
      `column "${report.dateColumn}" is blank in ${blanks} of ${rowCount} rows\n` +
        `  the date range cannot be checked without knowing which range those rows fall in`,
    );
  }

  // reduce แทน Math.min(...) — หนึ่งค่าต่อแถว ช่วงยาว ๆ จะเกินจำนวน argument ที่ stack รับได้ (ดู core/xlsx.ts)
  const times = dates.map((d) => d.getTime());
  const from = new Date(times.reduce((a, b) => (b < a ? b : a)));
  const to = new Date(times.reduce((a, b) => (b > a ? b : a)));

  const slackMs = report.boundaryToleranceDays * 86_400_000;
  if (from.getTime() < range.from.getTime() - slackMs || to.getTime() > range.to.getTime() + slackMs) {
    throw new VerifyError(
      `the date range in the file falls outside what was ordered — the filter did not work as thought\n` +
        `  ordered: ${formatDMY(range.from)} → ${formatDMY(range.to)}` +
        (report.boundaryToleranceDays > 0 ? ` (edge tolerance ±${report.boundaryToleranceDays} days)` : '') +
        `\n  actual:  ${formatDMY(from)} → ${formatDMY(to)}  (column "${report.dateColumn}")`,
    );
  }

  return { range, filePath, rowCount, sheets, actualSpan: { from, to }, ...blank };
}

/**
 * ด่านที่ 5 สำหรับรายงานแบบ "ช่วงพักที่คร่อมช่วงที่ขอ" (City tax, Profiles — แถวคือการเข้าพักที่ทับช่วงที่เลือก ไม่ใช่รายการที่เกิดใน
 * ช่วงนั้น): ทุกแถวต้องมีวันเริ่ม ≤ ปลายช่วง และวันจบ ≥ ต้นช่วง · ยังจับ "filter ไม่ทำงาน" ได้ (แถวนอกช่วงทั้งก้อน) โดยไม่ล้มกับแขก
 * ที่เข้าพักก่อนช่วง · คืนช่วงจริง = วันเริ่มต่ำสุด–วันจบสูงสุด
 */
export function checkOverlapCoverage(
  rows: readonly (readonly [string, string])[],
  range: DateRange,
  columns: { readonly from: string; readonly to: string },
): { from: Date; to: Date } {
  let blanks = 0;
  let outside = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const [a, b] of rows) {
    const from = parseCellDate(a);
    const to = parseCellDate(b);
    if (from === null || to === null) {
      blanks += 1;
      continue;
    }
    if (from.getTime() > range.to.getTime() || to.getTime() < range.from.getTime()) outside += 1;
    min = Math.min(min, from.getTime());
    max = Math.max(max, to.getTime());
  }
  if (blanks > 0) {
    throw new VerifyError(
      `columns "${columns.from}"/"${columns.to}" are blank in ${blanks} of ${rows.length} rows — cannot tell which range those rows span`,
    );
  }
  if (outside > 0) {
    throw new VerifyError(
      `${outside} rows do not span the ordered range ${formatDMY(range.from)} → ${formatDMY(range.to)} — the filter did not work as thought\n` +
        `  (columns "${columns.from}" → "${columns.to}")`,
    );
  }
  return { from: new Date(min), to: new Date(max) };
}
