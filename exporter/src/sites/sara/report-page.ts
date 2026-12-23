import type { Download, Locator, Page } from 'playwright';
import type { DateRange } from '../../core/order.ts';
import { thaiDateOf } from '../../core/thai-time.ts';
import type { Config } from './config.ts';
import { formatSaraDate, isoRange } from './dates.ts';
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

/** ชื่อตัวเลือกที่ใช้หากล่องของตารางที่สลับสองใบ (หน้ามี select อื่นที่มีตัวเลือกคล้ายกัน) */
const SWITCHED_BOX_TITLE = SUMMARY_TABLES.find((t) => t.switched === true)!.title;
/** หัวของตารางสรุป: กล่องที่มีทั้งชื่อตารางนี้และปุ่ม export เป็นลูกตรง */
const summaryBox = (page: Page, title: string): Locator =>
  page.locator('div:has(> div[title="Export to Excel"])').filter({ has: page.locator('div, option').filter({ hasText: new RegExp(`^\\s*${title}\\s*$`) }) });

/** ทุก control ที่แตะได้ในหน้า Report (allowlist) — โมดูลนี้หา element เพื่อกดหรือพิมพ์จากที่นี่ที่เดียว */
const CONTROLS = {
  managementReport: (page: Page) => page.getByRole('button').filter({ hasText: 'Overview of requests' }),
  from: (page: Page) => page.locator('input[class*=DateInput]').nth(0),
  to: (page: Page) => page.locator('input[class*=DateInput]').nth(1),
  // ปุ่มของ List of Requests เป็น <button> ส่วนของตารางสรุปเป็น <div> — ต้องมีตัวเดียว (locator แบบ strict ล้มเองถ้าเจอมากกว่า)
  exportListOfRequests: (page: Page) => page.locator('button[title="Export to Excel"]'),
  tableSwitch: (page: Page) => summaryBox(page, SWITCHED_BOX_TITLE).locator('select'),
  exportSummary: (page: Page, table: SummaryTable) => summaryBox(page, table.switched === true ? SWITCHED_BOX_TITLE : table.title).locator('> div[title="Export to Excel"]'),
} as const satisfies Record<string, (page: Page, table: SummaryTable) => Locator>;

/** คำขอที่หน้าโหลดมา เหลือแค่สิ่งที่ใช้ตรวจยอด — ไม่เก็บชื่อคนหรือเนื้อหาใบงาน */
export type LoadedRequest = { readonly createdOn: string; readonly family: string; readonly closed: boolean; readonly withWorkFamily: boolean };

/** เปิดหน้า Report ใหม่และเลือก Management Report · คืนคำขอทั้งหมดที่หน้าโหลดมา (หน้ากรองวันที่จากชุดนี้ในเบราว์เซอร์) */
export async function openManagementReport(page: Page, cfg: Config): Promise<readonly LoadedRequest[]> {
  await page.goto(`${cfg.baseUrl}${MANAGEMENT_REPORT.path}`, { waitUntil: 'load' });
  const card = CONTROLS.managementReport(page);
  const onLoginPage = page.waitForURL(/\/app\/login\/?$/, { waitUntil: 'commit' }).then(() => true, () => false);
  if (await Promise.race([onLoginPage, card.waitFor().then(() => false)])) throw new SessionLostError('SARA sent the Report page back to the login page');
  const [res] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === REQUESTS_API), card.click()]);
  if (res.status() === 401) throw new SessionLostError('SARA says the session is no longer logged in');
  const body = (await jsonOrNull(res, cfg.timeoutMs)) as { success?: unknown; data?: { requests?: unknown } } | null;
  const list = body?.data?.requests;
  if (!res.ok() || body?.success === false || !Array.isArray(list)) throw new ReportPageError(`the request list did not load (HTTP ${res.status()})`);
  // รายการนี้คือทั้งปี ไม่ใช่เฉพาะช่วงที่เลือก — ว่างทั้งชุดแยกไม่ออกจากเว็บตอบผิด จึงล้ม ไม่บันทึกว่า "ช่วงว่าง"
  if (list.length === 0) throw new ReportPageError('the site returned no requests at all (not only for this range) — cannot tell this from a fault');
  return list.map((r: { a_date?: unknown; af_name?: unknown; a_closed?: unknown; wf_name?: unknown }) => {
    const seconds = Number(r.a_date);
    const createdOn = Number.isFinite(seconds) && seconds > 0 ? thaiDateOf(new Date(seconds * 1000).toISOString()) : null;
    if (createdOn === null || typeof r.af_name !== 'string') throw new ReportPageError('the request list has an entry without a creation time or a request family — the site may have changed');
    // ถ้าช่องหายไป จะแยก "ไม่มีงานแบบนั้น" ออกจาก "เว็บเปลี่ยน" ไม่ได้ (เว็บจริงส่งมาทุกใบ: ไม่มี = null)
    if (typeof r.a_closed !== 'string' || (r.wf_name !== null && typeof r.wf_name !== 'string')) throw new ReportPageError('the request list no longer says which requests are closed or have a work family — the site may have changed');
    return { createdOn, family: r.af_name, closed: r.a_closed !== 'active', withWorkFamily: (r.wf_name ?? '') !== '' };
  });
}

/** ตั้ง from ก่อน to (to ที่อยู่ก่อน from ถูกเว็บทิ้ง) แล้วอ่านกลับทั้งสองช่อง — เว็บทิ้งวันที่ที่ไม่รับโดยไม่บอก จึงไม่ตรง = ล้ม */
export async function setDateRange(page: Page, range: DateRange): Promise<void> {
  const fields = [['from', formatSaraDate(range.from)], ['to', formatSaraDate(range.to)]] as const;
  for (const [name, value] of fields) {
    await CONTROLS[name](page).fill(value);
    await CONTROLS[name](page).press('Escape'); // ปิดปฏิทินที่เด้งขึ้นมาบังปุ่ม
  }
  for (const [name, value] of fields) {
    const shown = await CONTROLS[name](page).inputValue();
    if (shown !== value) throw new ReportPageError(`the "${name}" date was not accepted: asked for ${value}, the page shows ${shown === '' ? 'nothing' : shown}`);
  }
}

/** ยอดรวมของการ์ดกลุ่มงาน (Engineering, IT, …) — ในข้อความของหน้า การ์ดคือสามบรรทัดติดกัน: ยอด, ชื่อกลุ่ม, เปอร์เซ็นต์ · หาไม่ครบ = null */
async function cardsTotal(page: Page, families: readonly string[]): Promise<number | null> {
  const lines = (await page.locator('body').innerText()).split('\n').map((l) => l.trim()).filter((l) => l !== '');
  let total = 0;
  for (const family of families) {
    const i = lines.findIndex((l, k) => l === family && /^[\d,]+$/.test(lines[k - 1] ?? '') && /^[\d.]+%$/.test(lines[k + 1] ?? ''));
    if (i < 0) return null;
    total += Number(lines[i - 1]!.replaceAll(',', ''));
  }
  return total;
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

export async function exportListOfRequests(page: Page): Promise<Download> {
  const [download] = await Promise.all([page.waitForEvent('download'), CONTROLS.exportListOfRequests(page).click()]);
  return download;
}

/** สลับไปตารางที่ขอ (ถ้าใช้ตารางร่วมกัน) แล้วกดปุ่ม export ของตารางนั้น · ผู้เรียกตรวจจากไฟล์ว่าได้ใบที่ขอ */
export async function exportSummaryTable(page: Page, table: SummaryTable): Promise<Download> {
  if (table.switched === true) await CONTROLS.tableSwitch(page).selectOption({ label: table.title });
  const [download] = await Promise.all([page.waitForEvent('download'), CONTROLS.exportSummary(page, table).click()]);
  return download;
}
