// ทดสอบรอบสุดท้าย — login ครั้งเดียว (th) แล้ววนซ้ำหลายรอบในเซสชันเดียวกัน:
//   A. setDateRangeByTyping บน /th/ และ /en/ (ภาษาตามพาธ ไม่ต้อง login ใหม่) × N รอบ ต่างช่วงวันที่ → วัดความเสถียร + เวลา
//   B. ทางลัด: POST /api/setDate ตรง ๆ (payload เดียวกับที่ UI ยิง) → โหลดหน้าแล้วเทียบช่วง/จำนวนแถวกับทาง UI
//   node recon/foodstory-final-verify.ts <out.json> [rounds=3]
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { formatDMY, utcDate } from '../src/core/order.ts';
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import {
  CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS,
  assertSessionDateRange, dismissInterstitial, setDateRangeByTyping, waitForReady,
} from '../src/sites/foodstory/interactions.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const OUT = process.argv[2]!;
const ROUNDS = Number(process.argv[3] ?? 3);
const cfg = { ...loadConfig(), downloadDir: path.join(path.dirname(OUT), 'dl-final') };
mkdirSync(cfg.downloadDir, { recursive: true });
const allowed = [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON];
const R: Record<string, unknown> = { A: [] as unknown[] };

assertLoginAllowed();
const s = await openSession(cfg);
const page = s.page;
let lastSetDatePost: string | null = null;
page.on('request', (rq) => { if (rq.url().endsWith('/api/setDate')) lastSetDatePost = rq.postData(); });

const ranges = (i: number) => ({ from: utcDate(2026, 11, 1 + i), to: utcDate(2026, 11, 10 + 3 * i) });
try {
  await login(s, cfg, loadCredentials());

  for (let i = 0; i < ROUNDS; i++) {
    for (const lang of ['th', 'en']) {
      const range = ranges(i);
      const t0 = Date.now();
      const row: Record<string, unknown> = { round: i, lang, range: `${formatDMY(range.from)}-${formatDMY(range.to)}` };
      try {
        await page.goto(`${cfg.baseUrl}/${lang}/salebysumdate`);
        await dismissInterstitial(page, allowed, 'x');
        await setDateRangeByTyping(page, range);
        await assertSessionDateRange(page, range);
        row.total = (await waitForReady(page)).total;
        row.ok = true;
      } catch (e) {
        row.ok = false;
        row.error = String(e instanceof Error ? e.message : e).split('\n')[0]!.slice(0, 200);
      }
      row.ms = Date.now() - t0;
      (R.A as unknown[]).push(row);
    }
  }
  R.setDatePostSample = lastSetDatePost; // ค่าวันที่ล้วน ๆ ไม่มี token

  // B. ตั้งวันที่ตรง ๆ ผ่าน API แล้วเทียบกับทาง UI (ช่วงเดียวกัน)
  const target = { from: utcDate(2026, 11, 5), to: utcDate(2026, 11, 20) };
  await page.goto(`${cfg.baseUrl}/th/salebysumdate`);
  await dismissInterstitial(page, allowed, 'x');
  await setDateRangeByTyping(page, target);
  const uiTotal = (await waitForReady(page)).total;
  const sampleParams = new URLSearchParams(lastSetDatePost ?? '');
  const fmt = (d: Date) => formatDMY(d);
  await page.goto(`${cfg.baseUrl}/th/salebysumdate`); // ล้างช่วง? ไม่ — ช่วงเป็น server state; ตั้งช่วงอื่นก่อนเพื่อให้การทดสอบมีความหมาย
  await setDateRangeByTyping(page, { from: utcDate(2026, 11, 1), to: utcDate(2026, 11, 2) });
  await page.goto(`${cfg.baseUrl}/th/salebysumdate`);
  await dismissInterstitial(page, allowed, 'x');
  const t1 = Date.now();
  const post = await page.evaluate(async ({ start, end }) => {
    const token = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
    const res = await fetch('/api/setDate', {
      method: 'POST',
      headers: { 'X-CSRF-TOKEN': token, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Accept: 'application/json' },
      body: new URLSearchParams({ start_date: start, end_date: end }).toString(),
    });
    return { status: res.status, body: (await res.text()).slice(0, 200) };
  }, { start: sampleParams.get('start_date') ? fmtLike(sampleParams.get('start_date')!, target.from) : fmt(target.from), end: sampleParams.get('end_date') ? fmtLike(sampleParams.get('end_date')!, target.to) : fmt(target.to) });
  const postMs = Date.now() - t1;
  await page.goto(`${cfg.baseUrl}/th/salebysumdate`);
  await dismissInterstitial(page, allowed, 'x');
  const apiTotal = (await waitForReady(page)).total;
  let apiRangeOk = true;
  try { await assertSessionDateRange(page, target); } catch { apiRangeOk = false; }
  R.B = { post, postMs, uiTotal, apiTotal, sameTotal: uiTotal === apiTotal, apiRangeOk, sampleFormat: lastSetDatePost };
} catch (e) {
  R.fatal = String(e).slice(0, 500);
} finally {
  writeFileSync(OUT, JSON.stringify(R, null, 2));
  await s.close();
}

/** ใช้รูปแบบเดียวกับตัวอย่างที่ UI ส่ง (เช่น dd/mm/yyyy หรือ yyyy-mm-dd) */
function fmtLike(sample: string, d: Date): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(sample)) return d.toISOString().slice(0, 10);
  return formatDMY(d);
}
