// รอบเสริมของ foodstory-all-reports-bilingual.ts: รายงานที่ว่างทั้งสองภาษาในช่วงแรก → ขยายช่วงวันที่หาข้อมูล + อ่านหัวตารางจาก DOM (th/en)
//   node recon/foodstory-empty-reports-bilingual.ts <allDir>   (แก้ <allDir>/results.json ในที่เดิม: แทนที่แถวของรายงานเหล่านี้)
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { utcDate } from '../src/core/order.ts';
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import { resetSessionDateRange } from '../src/sites/foodstory/export.ts';
import {
  CONTROL_PERIOD_FILTER, dismissInterstitial, selectShowNRows, setPeriodFilter, triggerExportAndCaptureDownload, waitForReady,
} from '../src/sites/foodstory/interactions.ts';
import { REPORTS } from '../src/sites/foodstory/reports/index.ts';
import { FOODSTORY_ROW_CAP } from '../src/sites/foodstory/reports/salebybilldetail.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const DIR = process.argv[2]!;
type Row = { id: string; lang: string; status: string; total?: number; suggested?: string; file?: string; ms: number; note?: string; domHeader?: string[] };
const data = JSON.parse(readFileSync(path.join(DIR, 'results.json'), 'utf8')) as { range: string; results: Row[] };
const emptyIds = [...new Set(data.results.filter((r) => r.status === 'empty').map((r) => r.id))]
  .filter((id) => data.results.filter((r) => r.id === id).every((r) => r.status === 'empty'));
console.log('ids', emptyIds.length);
// FoodStory ตัดช่วงวันที่ไว้ราว 3 เดือน (ตั้ง 01/01/2025–24/11/2026 แล้วได้ 01/01/2025–03/04/2025) → ใช้ ~85 วัน
const RANGE = { from: utcDate(2026, 9, 1), to: utcDate(2026, 11, 24) };
const cfg = { ...loadConfig(), downloadDir: path.join(DIR, '_dl') };

assertLoginAllowed();
const s = await openSession(cfg);
const page = s.page;
let suggested: string | undefined;
page.on('download', (d) => { suggested = d.suggestedFilename(); });
const fresh: Row[] = [];
try {
  await login(s, cfg, loadCredentials());
  await resetSessionDateRange(page, cfg, RANGE);
  for (const id of emptyIds) {
    const report = REPORTS.find((r) => r.id === id)!;
    for (const lang of ['th', 'en'] as const) {
      const t0 = Date.now();
      suggested = undefined;
      const row: Row = { id, lang, status: 'failed', ms: 0 };
      try {
        await page.goto(`${cfg.baseUrl}${report.path.replace(/^\/th\//, `/${lang}/`)}`);
        await dismissInterstitial(page, report.allowedControls, report.id);
        if (report.allowedControls.includes(CONTROL_PERIOD_FILTER)) await setPeriodFilter(page, report.allowedControls, report.id, { year: 2026 });
        const showing = await waitForReady(page);
        row.domHeader = await page.evaluate(() => {
          const tables = [...document.querySelectorAll('table')].filter((t) => t.querySelector('thead th') && (t as HTMLElement).offsetParent !== null);
          const t = tables[0];
          return t ? [...t.querySelectorAll('thead tr:last-child th')].map((th) => (th.textContent ?? '').trim().replace(/\s+/g, ' ')) : [];
        });
        row.total = showing.total;
        if (showing.total === 0) row.status = 'empty';
        else if (showing.total >= FOODSTORY_ROW_CAP) row.status = 'over-cap';
        else {
          await selectShowNRows(page, report.allowedControls, report.id);
          await waitForReady(page);
          const tmp = await triggerExportAndCaptureDownload(page, report.allowedControls, report.id, report.exportButtonText, cfg.downloadDir, `${id}__${lang}.xlsx`);
          const dest = path.join(DIR, 'files', lang, `${id}.xlsx`);
          copyFileSync(tmp, dest);
          row.status = 'ok'; row.file = path.relative(DIR, dest); row.suggested = suggested;
        }
      } catch (e) { row.note = String(e instanceof Error ? e.message : e).split('\n')[0]!.slice(0, 240); }
      row.ms = Date.now() - t0;
      fresh.push(row);
      console.log(id, lang, row.status, row.total ?? '', row.domHeader?.length ?? '', row.note ?? '');
    }
  }
} finally {
  // แทนที่เฉพาะรายงานที่มีผลรอบใหม่ — ล้มกลางทางห้ามทำให้ผลรอบแรกหาย
  const redone = new Set(fresh.map((r) => r.id));
  const keep = data.results.filter((r) => !redone.has(r.id));
  if (fresh.length > 0) writeFileSync(path.join(DIR, 'results.json'), JSON.stringify({ range: `${data.range} (รายงานที่ว่างรอบแรก: ${RANGE.from.toISOString().slice(0, 10)}..${RANGE.to.toISOString().slice(0, 10)})`, results: [...keep, ...fresh] }, null, 1));
  await s.close();
}
