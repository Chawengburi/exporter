// ทดสอบจริง (live) ว่า FoodStory ภาษาอังกฤษ + ไทย ใช้งานได้ — login ด้วย 2captcha ครั้งเดียวผ่านหน้า /en
//   node recon/foodstory-bilingual-test.ts <out.json>
//
// A. ปุ่ม UI ภาษาอังกฤษ: บนหน้า /en/… ตั้งช่วงวันที่ → Show N rows → Excel (ไฟล์ header อังกฤษ — แค่เช็คว่าได้ไฟล์ + จำนวนแถวตรงหน้าเว็บ)
// B. ข้อมูลจริงผ่านโค้ดผลิตภัณฑ์: exportOneReport บน /th/… หลัง login ภาษาอังกฤษและเพิ่งเข้า /en/ — ต้อง status ok + หัวคอลัมน์ไทยครบตาม expectedColumns
// ไม่เขียนข้อมูลใด ๆ ที่ FoodStory · ไฟล์ลง downloadDir ของ scratch เท่านั้น
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { utcDate } from '../src/core/order.ts';
import { readWorkbook } from '../src/core/xlsx.ts';
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import { exportOneReport } from '../src/sites/foodstory/export.ts';
import {
  CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_PERIOD_FILTER, CONTROL_SHOW_N_ROWS,
  assertSessionDateRange, dismissInterstitial, selectShowNRows, setDateRangeByTyping, setPeriodFilter,
  triggerExportAndCaptureDownload, waitForReady,
} from '../src/sites/foodstory/interactions.ts';
import { REPORTS } from '../src/sites/foodstory/reports/index.ts';
import { captchaSolverFromConfig } from '../src/sites/foodstory/two-captcha.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const OUT = process.argv[2]!;
const L = process.argv[3] === 'th' ? 'th' : 'en'; // ภาษาของหน้า login + หน้า A (B ใช้ /th เสมอ)
const SCRATCH = path.dirname(OUT);
const cfg = { ...loadConfig(), downloadDir: path.join(SCRATCH, 'dl') };
mkdirSync(cfg.downloadDir, { recursive: true });
const range = L === 'en' ? { from: utcDate(2026, 11, 20), to: utcDate(2026, 11, 24) } : { from: utcDate(2026, 11, 18), to: utcDate(2026, 11, 22) };
const results: Record<string, unknown> = {};

async function attempt(name: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    results[name] = { ok: true, detail: await fn() };
  } catch (e) {
    results[name] = { ok: false, error: String(e instanceof Error ? e.message : e).slice(0, 600) };
  }
}

assertLoginAllowed();
const s = await openSession(cfg);
try {
  await login(s, cfg, loadCredentials(), { solver: captchaSolverFromConfig(cfg), loginUrl: L === 'en' ? `${cfg.baseUrl}/en` : undefined });
  results.afterLoginUrl = s.page.url();
  const page = s.page;

  // A1. /en/salebysumdate — date range + show N rows + Excel
  await attempt(`A1 ${L} salebysumdate chrome`, async () => {
    const allowed = [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON];
    await page.goto(`${cfg.baseUrl}/${L}/salebysumdate`);
    await dismissInterstitial(page, allowed, 'x');
    await setDateRangeByTyping(page, range);
    await assertSessionDateRange(page, range);
    const showing = await waitForReady(page);
    await selectShowNRows(page, allowed, 'x');
    const shown = await waitForReady(page);
    const file = await triggerExportAndCaptureDownload(page, allowed, 'x', 'Excel', cfg.downloadDir, `${L}-salebysumdate.xlsx`);
    const rows = readWorkbook(file)[0]!.rows;
    return { showingTotal: showing.total, shownTotal: shown.total, xlsxRows: rows.length, header: rows[1]?.slice(0, 3) };
  });

  // A2. /en/salebymonthsum — period filter (.apply-c) + Excel
  await attempt(`A2 ${L} salebymonthsum period filter`, async () => {
    const allowed = [CONTROL_DISMISS_INTERSTITIAL, CONTROL_PERIOD_FILTER, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON];
    await page.goto(`${cfg.baseUrl}/${L}/salebymonthsum`);
    await dismissInterstitial(page, allowed, 'x');
    await setPeriodFilter(page, allowed, 'x', { year: 2026 });
    const showing = await waitForReady(page);
    await selectShowNRows(page, allowed, 'x');
    const file = await triggerExportAndCaptureDownload(page, allowed, 'x', 'Excel', cfg.downloadDir, `${L}-salebymonthsum.xlsx`);
    return { showingTotal: showing.total, xlsxRows: readWorkbook(file)[0]!.rows.length };
  });

  // B. โค้ดผลิตภัณฑ์จริงบน /th/ หลัง login ภาษาอังกฤษ + เพิ่งเข้า /en/
  for (const id of ['salebysumdate', 'salebymonthsum', 'salebybill']) {
    await attempt(`B th product ${id}`, async () => {
      const report = REPORTS.find((r) => r.id === id)!;
      const staging = path.join(SCRATCH, 'staging');
      mkdirSync(staging, { recursive: true });
      const res = await exportOneReport(page, cfg, report, range, staging, 'bilingual-test');
      return { status: res.status, rowCountReported: res.rowCountReported, rowsExported: res.rowsExported, note: res.note };
    });
  }
} catch (e) {
  results.fatal = String(e).slice(0, 600);
} finally {
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  await s.close();
}
