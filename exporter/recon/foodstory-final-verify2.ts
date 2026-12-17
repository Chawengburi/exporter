// ทดสอบโค้ดผลิตภัณฑ์หลังเพิ่ม setDateRangeViaApi — login ครั้งเดียว
//  1) resetSessionDateRange (ทางหลัก API) × 4 ช่วงต่างกัน วัดเวลา + ตรวจช่วงที่หน้าแสดง
//  2) exportOneReport บน /th/ (salebysumdate, salebybill, salebymonthsum) ต้อง ok + จำนวนแถวตรงหน้าเว็บ
//  3) ปุ่ม UI ภาษาอังกฤษ (picker แบบพิมพ์ + Show N + Excel) บน /en/ ยังใช้ได้ (ทางถอยของ API)
//   node recon/foodstory-final-verify2.ts <out.json>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { utcDate } from '../src/core/order.ts';
import { readWorkbook } from '../src/core/xlsx.ts';
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import { exportOneReport, resetSessionDateRange } from '../src/sites/foodstory/export.ts';
import {
  CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS, assertSessionDateRange,
  dismissInterstitial, selectShowNRows, setDateRangeByTyping, triggerExportAndCaptureDownload, waitForReady,
} from '../src/sites/foodstory/interactions.ts';
import { REPORTS } from '../src/sites/foodstory/reports/index.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const OUT = process.argv[2]!;
const SCRATCH = path.dirname(OUT);
const cfg = { ...loadConfig(), downloadDir: path.join(SCRATCH, 'dl-final2') };
mkdirSync(cfg.downloadDir, { recursive: true });
const R: Record<string, unknown> = { reset: [], products: [] };
assertLoginAllowed();
const s = await openSession(cfg);
const page = s.page;
try {
  await login(s, cfg, loadCredentials());
  for (let i = 0; i < 4; i++) {
    const range = { from: utcDate(2026, 11, 1 + i), to: utcDate(2026, 11, 8 + 4 * i) };
    const t0 = Date.now();
    const row: Record<string, unknown> = { i };
    try {
      await resetSessionDateRange(page, cfg, range);
      await assertSessionDateRange(page, range);
      row.ok = true;
    } catch (e) { row.ok = false; row.error = String(e).split('\n')[0]!.slice(0, 200); }
    row.ms = Date.now() - t0;
    (R.reset as unknown[]).push(row);
  }
  const range = { from: utcDate(2026, 11, 18), to: utcDate(2026, 11, 22) };
  for (const id of ['salebysumdate', 'salebybill', 'salebymonthsum']) {
    const t0 = Date.now();
    try {
      const staging = path.join(SCRATCH, 'staging2');
      mkdirSync(staging, { recursive: true });
      const res = await exportOneReport(page, cfg, REPORTS.find((r) => r.id === id)!, range, staging, 'final2');
      (R.products as unknown[]).push({ id, status: res.status, reported: res.rowCountReported, exported: res.rowsExported, ms: Date.now() - t0 });
    } catch (e) { (R.products as unknown[]).push({ id, error: String(e).split('\n')[0]!.slice(0, 200) }); }
  }
  try {
    const allowed = [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON];
    const r = { from: utcDate(2026, 11, 3), to: utcDate(2026, 11, 12) };
    await page.goto(`${cfg.baseUrl}/en/salebysumdate`);
    await dismissInterstitial(page, allowed, 'x');
    await setDateRangeByTyping(page, r);
    await assertSessionDateRange(page, r);
    const showing = await waitForReady(page);
    await selectShowNRows(page, allowed, 'x');
    const file = await triggerExportAndCaptureDownload(page, allowed, 'x', 'Excel', cfg.downloadDir, 'en.xlsx');
    R.enChrome = { ok: true, total: showing.total, xlsxRows: readWorkbook(file)[0]!.rows.length };
  } catch (e) { R.enChrome = { ok: false, error: String(e).split('\n')[0]!.slice(0, 200) }; }
} catch (e) { R.fatal = String(e).slice(0, 400); }
finally { writeFileSync(OUT, JSON.stringify(R, null, 2)); await s.close(); }
