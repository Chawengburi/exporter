import type { Download, Locator, Page, Response } from 'playwright';
import { formatISO, utcDate, type DateRange } from '../../core/order.ts';
import { thaiDateOf } from '../../core/thai-time.ts';
import type { Config } from './config.ts';
import { formatSaraDate, isoRange, parseSaraDate } from './dates.ts';
import { MANAGEMENT_REPORT } from './reports/management-report.ts';
import { SUMMARY_TABLES, type SummaryTable } from './reports/summary-tables.ts';
import { jsonOrNull } from './session.ts';

export class ReportPageError extends Error {
  override readonly name = 'ReportPageError';
}
export class SessionLostError extends Error {
  override readonly name = 'SessionLostError';
}

const REQUESTS_API = '/index.php/api/v2/dashboard/reportrequests';
const CHECKLISTS_API = '/index.php/api/v2/checklists';
const CHECKLIST_TASKS_API = '/index.php/checklist/tasks';
const DEFECTS_API = /^\/index\.php\/faultytasks\/\d+$/;
/** `a_status` ของใบที่ปิดแล้ว (จากโค้ดของหน้า Report) */
const CLOSED = 4;
/** แถวต่อหน้าของตารางใน SLA และ Checklist (ค่าเริ่มต้นของเว็บ) */
const PAGE_SIZE = 20;

/** ชื่อตัวเลือกที่ใช้หากล่องของตารางที่สลับสองใบ (หน้ามี select อื่นที่มีตัวเลือกคล้ายกัน) */
const SWITCHED_BOX_TITLE = SUMMARY_TABLES.find((t) => t.switched === true)!.title;
/** หัวของตารางสรุป: กล่องที่มีทั้งชื่อตารางนี้และปุ่ม export เป็นลูกตรง */
const summaryBox = (page: Page, title: string): Locator =>
  page.locator('div:has(> div[title="Export to Excel"])').filter({ has: page.locator('div, option').filter({ hasText: new RegExp(`^\\s*${title}\\s*$`) }) });

/** ทุก control ที่แตะได้ในหน้า Report (allowlist) — โมดูลนี้หา element เพื่อกดหรือพิมพ์จากที่นี่ที่เดียว */
const CONTROLS = {
  managementReport: (page: Page) => page.getByRole('button').filter({ hasText: 'Overview of requests' }),
  checklistReport: (page: Page) => page.getByRole('button').filter({ hasText: 'Results of checklist inspections' }),
  slaReport: (page: Page) => page.getByRole('button').filter({ hasText: 'Service level performance' }),
  from: (page: Page) => page.locator('input[class*=DateInput]').nth(0),
  to: (page: Page) => page.locator('input[class*=DateInput]').nth(1),
  // ปุ่มของตารางรายการ (ทั้งสามรายงาน) เป็น <button> ส่วนของตารางสรุปเป็น <div> — ต้องมีตัวเดียว (locator แบบ strict ล้มเองถ้าเจอมากกว่า)
  exportList: (page: Page) => page.locator('button[title="Export to Excel"]'),
  tableSwitch: (page: Page) => summaryBox(page, SWITCHED_BOX_TITLE).locator('select'),
  exportSummary: (page: Page, table: SummaryTable) => summaryBox(page, table.switched === true ? SWITCHED_BOX_TITLE : table.title).locator('> div[title="Export to Excel"]'),
} as const satisfies Record<string, (page: Page, table: SummaryTable) => Locator>;

/** คำขอที่หน้าโหลดมา เหลือแค่สิ่งที่ใช้ตรวจยอด — ไม่เก็บชื่อคนหรือเนื้อหาใบงาน */
export type LoadedRequest = { readonly createdOn: string; readonly family: string; readonly closed: boolean; readonly withWorkFamily: boolean; /** อยู่ในรายงาน SLA · null = เว็บไม่ส่งช่องที่ใช้ตัดสินแล้ว */ readonly inSla: boolean | null };

/** ต้นปีที่รายการว่างทั้งชุดยังเป็นไปได้จริง (เว็บอาจให้เฉพาะงานของปีนี้) — วันที่ 1 ถึงวันนี้ของ ม.ค. */
const NEW_YEAR_QUIET_DAYS = 3;

/** เปิดหน้า Report ใหม่ (เริ่มที่หน้าเลือกรายงานเสมอ) */
async function openReportPage(page: Page, cfg: Config): Promise<void> {
  await page.goto(`${cfg.baseUrl}${MANAGEMENT_REPORT.path}`, { waitUntil: 'load' });
  const onLoginPage = page.waitForURL(/\/app\/login\/?$/, { waitUntil: 'commit' }).then(() => true, () => false);
  if (await Promise.race([onLoginPage, CONTROLS.managementReport(page).waitFor().then(() => false)])) throw new SessionLostError('SARA sent the Report page back to the login page');
}

const nextResponse = (page: Page, matches: (pathname: string) => boolean): Promise<Response> => page.waitForResponse((r) => matches(new URL(r.url()).pathname));

/** ข้อมูลใน response ที่หน้าใช้ — หน้าเว็บกลืน error แล้วแสดงว่าว่าง จึงต้องตรวจเอง */
async function listFrom(res: Response, what: string, cfg: Config, pick: (data: unknown) => unknown): Promise<readonly Record<string, unknown>[]> {
  if (res.status() === 401) throw new SessionLostError('SARA says the session is no longer logged in');
  const body = (await jsonOrNull(res, cfg.timeoutMs)) as { success?: unknown; data?: unknown } | null;
  const list = pick(body?.data);
  if (!res.ok() || body?.success === false || !Array.isArray(list)) throw new ReportPageError(`the ${what} did not load (HTTP ${res.status()})`);
  return list as Record<string, unknown>[];
}

/** วันที่ (เวลาไทย) ของเวลาแบบวินาที Unix · อ่านไม่ได้ = null */
function thaiDayOf(value: unknown): string | null {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? thaiDateOf(new Date(seconds * 1000).toISOString()) : null;
}

/** เงื่อนไขเดียวกับโค้ดของหน้า SLA (2026-12-23): ปิดแล้ว มีเวลา SLA และมาจากหัวข้อที่ตั้งไว้ */
function isInSla(r: Record<string, unknown>): boolean | null {
  if (['a_status', 'sla', 'af_type', 'pr_id'].some((k) => !(k in r))) return null;
  return Number(r.a_status) === CLOSED && (r.sla === null || Number(r.sla) !== 0) && r.af_type === 'Request' && r.pr_id !== null;
}

/** เปิดหน้า Report ใหม่และเลือกรายงานที่มาจากรายการคำขอ · คืนคำขอทั้งหมดที่หน้าโหลดมา (หน้ากรองวันที่จากชุดนี้ในเบราว์เซอร์) */
export async function openRequestReport(page: Page, cfg: Config, today: Date, report: 'managementReport' | 'slaReport'): Promise<readonly LoadedRequest[]> {
  await openReportPage(page, cfg);
  const [res] = await Promise.all([nextResponse(page, (p) => p === REQUESTS_API), CONTROLS[report](page).click()]);
  const list = await listFrom(res, 'request list', cfg, (data) => (data as { requests?: unknown } | undefined)?.requests);
  // รายการนี้คือทั้งปี ไม่ใช่เฉพาะช่วงที่เลือก — ว่างทั้งชุดแยกไม่ออกจากเว็บตอบผิด จึงล้ม ไม่บันทึกว่า "ช่วงว่าง" ยกเว้นวันแรก ๆ ของปี
  const quietNewYear = today.getUTCMonth() === 0 && today.getUTCDate() <= NEW_YEAR_QUIET_DAYS;
  if (list.length === 0 && !quietNewYear) throw noRequestsAtAll();
  return list.map((r) => {
    const createdOn = thaiDayOf(r.a_date);
    if (createdOn === null || typeof r.af_name !== 'string') throw new ReportPageError('the request list has an entry without a creation time or a request family — the site may have changed');
    // ถ้าช่องหายไป จะแยก "ไม่มีงานแบบนั้น" ออกจาก "เว็บเปลี่ยน" ไม่ได้ (เว็บจริงส่งมาทุกใบ: ไม่มี = null)
    if (typeof r.a_closed !== 'string' || (r.wf_name !== null && typeof r.wf_name !== 'string')) throw new ReportPageError('the request list no longer says which requests are closed or have a work family — the site may have changed');
    return { createdOn, family: r.af_name, closed: r.a_closed !== 'active', withWorkFamily: (r.wf_name ?? '') !== '', inSla: isInSla(r) };
  });
}

/**
 * เปิดหน้า Report ใหม่และเลือก Checklist/Inspection Report · คืนวันที่ปิดของทุกข้อที่ตรวจไม่ผ่าน (หน้ากรองวันที่จากชุดนี้)
 * ที่พักยังไม่ตั้ง checklist = หน้าไม่ขอรายการต่อ จึงว่างแน่นอน
 */
export async function openChecklistReport(page: Page, cfg: Config): Promise<readonly string[]> {
  await openReportPage(page, cfg);
  const defects = nextResponse(page, (p) => DEFECTS_API.test(p));
  defects.catch(() => undefined); // ไม่ถูกขอเมื่อไม่มี checklist
  const [checklists, tasks] = await Promise.all([
    nextResponse(page, (p) => p === CHECKLISTS_API),
    nextResponse(page, (p) => p === CHECKLIST_TASKS_API),
    CONTROLS.checklistReport(page).click(),
  ]);
  const defined = await listFrom(checklists, 'list of checklists', cfg, (data) => data);
  const allTasks = await listFrom(tasks, 'list of checklist tasks', cfg, (data) => data);
  // หน้าไม่ขอรายการข้อที่ไม่ผ่านถ้าไม่มี task — มี checklist แต่ไม่มี task จึงดูว่างทั้งที่อาจมีข้อมูล
  if (defined.length > 0 && allTasks.length === 0) throw new ReportPageError(`the site has ${defined.length} checklists but gave no tasks for them — cannot tell this from a fault`);
  const checked = allTasks.filter((t) => t.task_type !== 'section');
  if (checked.length === 0) return [];
  return (await listFrom(await defects, 'list of checklist defects', cfg, (data) => data)).flatMap((d) => {
    if (!('a_status' in d)) throw new ReportPageError('the list of checklist defects no longer says which ones are closed — the site may have changed');
    if (Number(d.a_status) !== CLOSED) return [];
    const day = thaiDayOf(d.a_closed);
    if (day === null) throw new ReportPageError('the list of checklist defects has an entry without a closing time — the site may have changed');
    return [day];
  });
}

/** พิมพ์วันที่แล้วคืนค่าที่ช่องแสดงหลังออกจากช่อง — เว็บทิ้งวันที่ที่ไม่รับโดยไม่บอก */
async function enterDate(page: Page, name: 'from' | 'to', value: string): Promise<string> {
  const field = CONTROLS[name](page);
  await field.fill(value);
  await field.press('Escape'); // ปิดปฏิทินที่เด้งขึ้นมาบังปุ่ม
  // ปฏิทินดึงโฟกัสกลับช่องนี้ด้วย setTimeout หลัง Escape — ไปช่องถัดไปก่อนนั้น ข้อความจะลงผิดช่อง (เจอบนเว็บจริง 2026-12-23 ตอนเครื่องงานหนัก)
  // รอด้วย timer ของหน้าเอง ซึ่งครบกำหนดหลัง timer ของปฏิทินเสมอแม้หน้าช้า
  await field.evaluate(() => new Promise((done) => setTimeout(done, 50)));
  await field.blur();
  return field.inputValue();
}

const noRequestsAtAll = () => new ReportPageError('the site returned no requests at all (not only for this range) — cannot tell this from a fault');

/**
 * วันเริ่มที่เว็บให้ได้จริง (ใบ 09) — ต่างจากที่ขอเฉพาะเมื่อ from อยู่ในปีก่อน และเว็บไม่รับ หรือรับแต่รายการไม่มีงานของปีก่อนเลย
 * `firstDate` = วันแรกที่ช่องวันที่รับ · `loaded` null = ไม่มีรายการที่บอกได้ว่าเว็บให้ปีเก่าไหม (เชื่อช่องวันที่)
 */
function obtainableFrom(range: DateRange, accepted: boolean, firstDate: Date | null, loaded: readonly LoadedRequest[] | null, newYear: Date): Date {
  if (range.from >= newYear) return range.from;
  const lowest = accepted ? range.from : firstDate;
  if (lowest === null || lowest < range.from || lowest > newYear) return range.from; // ไม่ใช่กรณีข้ามปี — การอ่านกลับจะล้มเอง
  const from = loaded === null || loaded.some((r) => r.createdOn < formatISO(newYear)) ? lowest : newYear;
  if (from > range.to) throw new ReportPageError(`the site only gives requests from ${formatISO(from)}, nothing in ${isoRange(range).from} to ${isoRange(range).to}`);
  return from;
}

/** ตั้ง from ก่อน to (to ที่อยู่ก่อน from ถูกเว็บทิ้ง) แล้วอ่านกลับทั้งสองช่อง ไม่ตรง = ล้ม · คืนช่วงที่ตั้งได้จริง */
export async function setDateRange(page: Page, range: DateRange, loaded: readonly LoadedRequest[] | null, today: Date): Promise<DateRange> {
  const newYear = utcDate(today.getUTCFullYear(), 1, 1);
  const firstDate = parseSaraDate(await CONTROLS.from(page).inputValue()); // หน้าที่เพิ่งโหลดเริ่มที่วันแรกที่เว็บรับ
  // เว็บที่ให้ปีเก่าได้ต้องมีงานของปีเก่าในรายการ — ว่างทั้งชุดจึงยังแยกไม่ออกจากเว็บตอบผิด
  if (loaded?.length === 0 && (firstDate === null || firstDate < newYear)) throw noRequestsAtAll();
  const accepted = (await enterDate(page, 'from', formatSaraDate(range.from))) === formatSaraDate(range.from);
  const from = obtainableFrom(range, accepted, firstDate, loaded, newYear);
  if (from !== range.from) await enterDate(page, 'from', formatSaraDate(from));
  const to = formatSaraDate(range.to);
  await enterDate(page, 'to', to);
  for (const [name, value] of [['from', formatSaraDate(from)], ['to', to]] as const) {
    const shown = await CONTROLS[name](page).inputValue();
    if (shown !== value) throw new ReportPageError(`the "${name}" date was not accepted: asked for ${value}, the page shows ${shown === '' ? 'nothing' : shown}`);
  }
  return { from, to: range.to };
}

/** ยอดรวมของการ์ดกลุ่มงาน (Engineering, IT, …) — ในข้อความของหน้า การ์ดคือสามบรรทัดติดกัน: ยอด, ชื่อกลุ่ม, เปอร์เซ็นต์ · หาไม่ครบ = null · ไม่มีชื่อกลุ่มเลย (รายการว่าง) = รวมทุกการ์ดที่เห็น */
async function cardsTotal(page: Page, families: readonly string[]): Promise<number | null> {
  const lines = (await page.locator('body').innerText()).split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const cards = lines.flatMap((name, k) => (/^[\d,]+$/.test(lines[k - 1] ?? '') && /^[\d.]+%$/.test(lines[k + 1] ?? '') ? [{ name, count: Number(lines[k - 1]!.replaceAll(',', '')) }] : []));
  const picked = families.length === 0 ? cards : families.map((f) => cards.find((c) => c.name === f));
  if (picked.length === 0) return null; // หน้าจริงแสดงการ์ดยอด 0 แม้รายการว่าง (วัด 2026-12-23)
  return picked.reduce<number | null>((sum, c) => (sum === null || c === undefined ? null : sum + c.count), 0);
}

/** คำขอในช่วงที่เลือก นับจากข้อมูลที่หน้าโหลดมา (หน้ากรองจากชุดเดียวกัน) */
export function requestsInRange(loaded: readonly LoadedRequest[], range: DateRange): readonly LoadedRequest[] {
  const { from, to } = isoRange(range);
  return loaded.filter((r) => r.createdOn >= from && r.createdOn <= to);
}

/**
 * ยอดบนหน้าของช่วงที่เลือก — รอจนยอดการ์ดเท่ากับจำนวนที่นับจากข้อมูลที่หน้าโหลดมา จึงไม่อ่าน 0 ก่อนโหลดเสร็จหรือยอดของช่วงก่อนหน้า
 * และตัดสิน "ว่าง" ได้โดยไม่ต้องรอดาวน์โหลด (วัดกับเว็บจริง 2026-12-23 ห้าช่วง ตรงทุกช่วงรวมช่วงว่าง) · ไม่เท่ากันจนหมดเวลา = ล้ม
 */
export async function readPageTotal(page: Page, loaded: readonly LoadedRequest[], range: DateRange, timeoutMs: number): Promise<number> {
  const expected = requestsInRange(loaded, range).length;
  const families = [...new Set(loaded.map((r) => r.family))];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const total = await cardsTotal(page, families);
    if (total === expected) return total;
    if (Date.now() >= deadline) {
      throw new ReportPageError(total === null
        ? 'the total cards of the Report page were not found — the page may have changed'
        : `the page shows ${total} requests, the data it loaded has ${expected} for this range`);
    }
    await page.waitForTimeout(200);
  }
}

/** จำนวนหน้าของตาราง (`Page … of N`) · ไม่พบ = null */
async function tablePages(page: Page): Promise<number | null> {
  const text = await page.locator('body').innerText();
  const m = /(?:^|\n)\s*Page\s+of\s+(\d+)\s*(?:\n|$)/.exec(text);
  return m === null ? null : Number(m[1]);
}

/** รอจนตารางของหน้า SLA/Checklist มีจำนวนหน้าตรงกับแถวที่นับจากข้อมูลที่หน้าโหลดมา — จึงแยก "ว่างจริง" จาก "ยังโหลดหรือกรองไม่เสร็จ" ได้ */
export async function waitForTableRows(page: Page, expected: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await page.waitForTimeout(300); // หน้ากรองใหม่หลังเปลี่ยนวันที่ราว 100 ms
  for (;;) {
    const pages = await tablePages(page);
    if (pages === Math.ceil(expected / PAGE_SIZE)) return;
    if (Date.now() >= deadline) {
      throw new ReportPageError(pages === null
        ? 'the table of the report was not found — the page may have changed'
        : `the table has ${pages} pages, the data the page loaded has ${expected} rows for this range`);
    }
    await page.waitForTimeout(200);
  }
}

export async function exportList(page: Page): Promise<Download> {
  const [download] = await Promise.all([page.waitForEvent('download'), CONTROLS.exportList(page).click()]);
  return download;
}

/** สลับไปตารางที่ขอ (ถ้าใช้ตารางร่วมกัน) แล้วกดปุ่ม export ของตารางนั้น · ผู้เรียกตรวจจากไฟล์ว่าได้ใบที่ขอ */
export async function exportSummaryTable(page: Page, table: SummaryTable): Promise<Download> {
  if (table.switched === true) await CONTROLS.tableSwitch(page).selectOption({ label: table.title });
  const [download] = await Promise.all([page.waitForEvent('download'), CONTROLS.exportSummary(page, table).click()]);
  return download;
}
