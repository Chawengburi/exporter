/**
 * ไฟล์ดิบแบบ scrape (ADR-0012) — ตารางข้อความจากหน้าเว็บที่ไม่มีปุ่ม export → CSV + สถิติ + ด่านความครบ · ฟังก์ชันล้วน ไม่แตะเบราว์เซอร์
 *
 * เซลล์ทุกช่องเป็นข้อความตามหน้าเว็บทุกตัวอักษร (ไม่แปลงวันที่ ไม่ตัด ไม่กรองแถว) · ข้อความ error บอกได้แค่จำนวน ชื่อคอลัมน์ และวัน —
 * **ห้ามมีเนื้อแถว** (ชื่อผู้ใช้ เลขจอง ห้อง) เพราะข้อความล้มไปอยู่ใน log / `_run.json` / Discord
 */

export class ScrapeError extends Error {
  override readonly name = 'ScrapeError';
}

export type ScrapeSpec = {
  /** หัวตารางที่คาด ต้องตรงเป๊ะ (รวมคอลัมน์ไอคอนที่ไม่มีชื่อ) */
  readonly expectedHeader: readonly string[];
  /** เพดานแถวของหน้า — ได้แถวเท่าเพดานขึ้นไป = ถือว่าถูกตัด · `Infinity` = ไม่ตรวจ (ตารางที่รวมจากหลายช่วง แต่ละช่วงผ่านด่านเพดานของตัวเองแล้ว) */
  readonly rowCap: number;
  /** คอลัมน์วันที่ ข้อความรูป `DD/MM/YYYY HH:MM:SS` */
  readonly dateColumn: string;
  /** วันของข้อมูล (ISO `YYYY-MM-DD`) — ทุกแถวต้องอยู่ในวันนี้ */
  readonly day: string;
};

export type ScrapedFile = {
  readonly csv: string;
  readonly rowCount: number;
  /** เวลาแรก/สุดท้ายตามเวลาจริง (ข้อความเดิมจากหน้า) ไม่ขึ้นกับลำดับแถว */
  readonly firstAt: string;
  readonly lastAt: string;
};

const DATE_TEXT = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/;

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

/** เวลาเป็นตัวเลขเทียบกันได้ (YYYYMMDDHHMMSS) · อ่านไม่ออก = null */
function sortKey(text: string): { key: number; isoDay: string } | null {
  const m = DATE_TEXT.exec(text);
  if (m === null) return null;
  return { key: Number(`${m[3]}${m[2]}${m[1]}${m[4]}${m[5]}${m[6]}`), isoDay: `${m[3]}-${m[2]}-${m[1]}` };
}

/** นาทีของวัน (0–1439) จากข้อความ `DD/MM/YYYY HH:MM:SS` · อ่านไม่ออก = null — ใช้ตรวจว่าแถวอยู่ในช่วงที่ขอ (ticket 04) */
export function scrapedMinuteOfDay(text: string): number | null {
  const m = DATE_TEXT.exec(text);
  return m === null ? null : Number(m[4]) * 60 + Number(m[5]);
}

/** ด่านหัวตาราง — ใช้ทั้งตอนอ่านก้อนเดียวและทุกช่วงของการแบ่ง (ข้อความ error ไม่มีเนื้อแถว) */
export function assertScrapedHeader(header: readonly string[] | undefined, expectedHeader: readonly string[]): asserts header is readonly string[] {
  if (header === undefined || header.length !== expectedHeader.length || header.some((h, i) => h !== expectedHeader[i])) {
    // แถวแรกที่ได้อาจเป็นแถวข้อมูล (ตารางไม่มีหัว) — แสดงเฉพาะเมื่อไม่ใช่ (ไม่มีเซลล์รูปวันที่เวลา) และตัดความยาว กันชื่อผู้ใช้/เลขจองรั่วลง log
    const got = header ?? [];
    const looksLikeData = got.some((c) => DATE_TEXT.test(c));
    const gotText = looksLikeData ? `${got.length} columns (the first row looks like a data row, not a header — content not shown)` : JSON.stringify(got.map((c) => c.slice(0, 40)));
    throw new ScrapeError(
      `the table header is not what was expected — the page structure probably changed, survey it again\n` +
        `  expected: ${JSON.stringify(expectedHeader)}\n  got:      ${gotText}`,
    );
  }
}

export function scrapedTableToRawFile(table: readonly (readonly string[])[], spec: ScrapeSpec): ScrapedFile {
  const [header, ...body] = table;
  assertScrapedHeader(header, spec.expectedHeader);
  if (body.length === 0) {
    throw new ScrapeError(
      '0 rows for the whole day — counted as a failure, not "empty" (a live system has events every day, so 0 rows means a misread or a filter that does not work) (ADR-0012)',
    );
  }
  if (body.length >= spec.rowCap) {
    throw new ScrapeError(`got ${body.length} rows, the cap of ${spec.rowCap} — the page drops the oldest rows; split the time range and fetch again`);
  }
  const iDate = spec.expectedHeader.indexOf(spec.dateColumn);
  let first: { key: number; text: string } | null = null;
  let last: { key: number; text: string } | null = null;
  let outside = 0;
  let unreadable = 0;
  for (const r of body) {
    const text = r[iDate] ?? '';
    const k = sortKey(text);
    if (k === null) {
      unreadable++;
      continue;
    }
    if (k.isoDay !== spec.day) outside++;
    if (first === null || k.key < first.key) first = { key: k.key, text };
    if (last === null || k.key > last.key) last = { key: k.key, text };
  }
  if (unreadable > 0) throw new ScrapeError(`the date in column ${spec.dateColumn} cannot be read in ${unreadable} rows (expected DD/MM/YYYY HH:MM:SS)`);
  if (outside > 0) throw new ScrapeError(`${outside} rows are outside the day ${spec.day} — the date filter of the page did not work as ordered`);

  const lines = [header, ...body].map((r) => r.map(csvCell).join(','));
  return { csv: `${lines.join('\n')}\n`, rowCount: body.length, firstAt: first!.text, lastAt: last!.text };
}
