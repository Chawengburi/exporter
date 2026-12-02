// ดึงทุกรายงาน FoodStory ทั้ง /th/ และ /en/ ใน login ครั้งเดียว เก็บไฟล์ดิบ + ชื่อไฟล์ที่เว็บเสนอ (suggestedFilename) เพื่อเทียบสองภาษา
//   node recon/foodstory-all-reports-bilingual.ts <outDir>
// ผลลัพธ์: <outDir>/results.json + <outDir>/files/{th,en}/<id>.<ext> — สร้าง markdown ต่อด้วย recon/foodstory-bilingual-report.ts (ออฟไลน์)
// อ่านอย่างเดียวฝั่ง FoodStory ยกเว้นตั้งช่วงวันที่ของ session (เหมือนที่ exporter ทำทุกรอบ) · ไม่ผ่านด่านตรวจ expectedColumns (ไฟล์อังกฤษมี header ต่าง)
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { utcDate } from '../src/core/order.ts';
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import { resetSessionDateRange } from '../src/sites/foodstory/export.ts';
import {
  CONTROL_PERIOD_FILTER, dismissInterstitial, selectShowNRows, sessionDateRangeProblem, setPeriodFilter,
  triggerExportAndCaptureDownload, waitForReady,
} from '../src/sites/foodstory/interactions.ts';
import { REPORTS } from '../src/sites/foodstory/reports/index.ts';
import { FOODSTORY_ROW_CAP } from '../src/sites/foodstory/reports/salebybilldetail.ts';
import { PATH as CHANNEL_PATH, downloadSaleByChannel } from '../src/sites/foodstory/salebychannel.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const OUT = process.argv[2]!;
const cfg = { ...loadConfig(), downloadDir: path.join(OUT, '_dl') };
for (const l of ['th', 'en']) mkdirSync(path.join(OUT, 'files', l), { recursive: true });
mkdirSync(cfg.downloadDir, { recursive: true });

const RANGE = { from: utcDate(2026, 11, 1), to: utcDate(2026, 11, 24) };
type Row = {
  id: string; lang: string; status: 'ok' | 'empty' | 'over-cap' | 'failed';
  total?: number; suggested?: string; file?: string; ms: number; note?: string; rangeProblem?: string | null;
};
const results: Row[] = [];
const save = () => writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ range: '2026-11-01..2026-11-24', results }, null, 1));

assertLoginAllowed();
const s = await openSession(cfg);
const page = s.page;
let suggested: string | undefined;
page.on('download', (d) => { suggested = d.suggestedFilename(); });

async function one(id: string, lang: 'th' | 'en', fn: () => Promise<Partial<Row>>): Promise<void> {
  const t0 = Date.now();
  suggested = undefined;
  try {
    const r = await fn();
    results.push({ id, lang, status: 'ok', ms: Date.now() - t0, ...r, suggested: r.suggested ?? suggested });
  } catch (e) {
    results.push({ id, lang, status: 'failed', ms: Date.now() - t0, note: String(e instanceof Error ? e.message : e).split('\n')[0]!.slice(0, 240) });
  }
  save();
  const last = results[results.length - 1]!;
  console.log(`${id} ${lang} ${last.status} ${last.total ?? ''} ${last.suggested ?? ''} ${last.note ?? ''}`);
}

try {
  await login(s, cfg, loadCredentials());
  await resetSessionDateRange(page, cfg, RANGE);

  for (const report of REPORTS) {
    for (const lang of ['th', 'en'] as const) {
      await one(report.id, lang, async () => {
        await page.goto(`${cfg.baseUrl}${report.path.replace(/^\/th\//, `/${lang}/`)}`);
        await dismissInterstitial(page, report.allowedControls, report.id);
        if (report.allowedControls.includes(CONTROL_PERIOD_FILTER)) {
          await setPeriodFilter(page, report.allowedControls, report.id, { year: RANGE.from.getUTCFullYear() });
        }
        const showing = await waitForReady(page);
        const rangeProblem = report.allowedControls.includes(CONTROL_PERIOD_FILTER) ? null : await sessionDateRangeProblem(page, RANGE);
        if (showing.total === 0) return { status: 'empty', total: 0, rangeProblem };
        if (showing.total >= FOODSTORY_ROW_CAP) return { status: 'over-cap', total: showing.total, rangeProblem };
        await selectShowNRows(page, report.allowedControls, report.id);
        const shown = await waitForReady(page);
        const tmp = await triggerExportAndCaptureDownload(page, report.allowedControls, report.id, report.exportButtonText, cfg.downloadDir, `${report.id}__${lang}.xlsx`);
        const dest = path.join(OUT, 'files', lang, `${report.id}.xlsx`);
        copyFileSync(tmp, dest);
        return { total: shown.total, file: path.relative(OUT, dest), rangeProblem };
      });
    }
  }

  // salebychannel (ไอคอนดาวน์โหลด → csv)
  for (const lang of ['th', 'en'] as const) {
    await one('salebychannel', lang, async () => {
      await page.goto(`${cfg.baseUrl}${CHANNEL_PATH.replace(/^\/th\//, `/${lang}/`)}`);
      await waitForReady(page).catch(() => undefined);
      const rangeProblem = await sessionDateRangeProblem(page, RANGE);
      const tmp = await downloadSaleByChannel(page, cfg.downloadDir, `salebychannel__${lang}.csv`);
      const dest = path.join(OUT, 'files', lang, 'salebychannel.csv');
      copyFileSync(tmp, dest);
      return { file: path.relative(OUT, dest), rangeProblem };
    });
  }
} catch (e) {
  console.log('FATAL', String(e).slice(0, 300));
  results.push({ id: '_fatal', lang: '-', status: 'failed', ms: 0, note: String(e).slice(0, 300) });
} finally {
  save();
  await s.close();
}
