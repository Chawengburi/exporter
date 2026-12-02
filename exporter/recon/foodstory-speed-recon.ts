// recon: ตรวจ daterangepicker / Show N rows / Excel ละเอียด + จับเวลา + ลองทางลัด — login ครั้งเดียว (FoodStory จำกัดอัตรา login: 429 หลังลองถี่)
//   node recon/foodstory-speed-recon.ts <out.json> [lang=th|en]
// อ่านอย่างเดียวฝั่ง FoodStory ยกเว้นตั้งช่วงวันที่ของ session (เหมือนที่ exporter ทำทุกรอบ) · ไม่พิมพ์ cookie/token
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { utcDate } from '../src/core/order.ts';
import { readWorkbook } from '../src/core/xlsx.ts';
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import {
  CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS,
  dismissInterstitial, selectShowNRows, setDateRangeByTyping, triggerExportAndCaptureDownload, waitForReady,
} from '../src/sites/foodstory/interactions.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const OUT = process.argv[2]!;
const L = process.argv[3] === 'en' ? 'en' : 'th';
const SCRATCH = path.dirname(OUT);
const cfg = { ...loadConfig(), downloadDir: path.join(SCRATCH, 'dl-speed') };
mkdirSync(cfg.downloadDir, { recursive: true });
const allowed = [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON];
const R: Record<string, unknown> = {};
const t = () => Date.now();

async function attempt(name: string, fn: () => Promise<unknown>): Promise<void> {
  const t0 = t();
  try {
    R[name] = { ok: true, ms: 0, detail: await fn() };
  } catch (e) {
    R[name] = { ok: false, ms: 0, error: String(e instanceof Error ? e.message : e).slice(0, 500) };
  }
  (R[name] as { ms: number }).ms = t() - t0;
}

assertLoginAllowed();
const s = await openSession(cfg);
const page = s.page;
const apiCalls: { method: string; path: string; keys: string[]; headerNames: string[]; status?: number; ms?: number }[] = [];
const started = new Map<string, number>();
page.on('request', (rq) => {
  const u = new URL(rq.url());
  if (rq.method() === 'POST' && u.host === new URL(cfg.baseUrl).host) {
    started.set(rq.url() + rq.postData(), t());
    let keys: string[] = [];
    try { keys = [...new URLSearchParams(rq.postData() ?? '').keys()]; } catch { /* ไม่ใช่ form */ }
    apiCalls.push({ method: rq.method(), path: u.pathname, keys, headerNames: Object.keys(rq.headers()).filter((h) => !/cookie/i.test(h)) });
  }
});
page.on('response', (rs) => {
  const c = apiCalls.find((x) => rs.url().endsWith(x.path) && x.status === undefined);
  if (c) c.status = rs.status();
});

try {
  await login(s, cfg, loadCredentials(), L === 'en' ? { solver: (await import('../src/sites/foodstory/two-captcha.ts')).captchaSolverFromConfig(cfg), loginUrl: `${cfg.baseUrl}/en` } : undefined);

  // 1. DOM ของ daterangepicker + DataTables API
  await page.goto(`${cfg.baseUrl}/${L}/salebybill`);
  await dismissInterstitial(page, allowed, 'x');
  await waitForReady(page);
  R.dom = await page.evaluate(() => {
    const w = window as unknown as { jQuery?: any; $?: any };
    const $ = w.jQuery ?? w.$;
    const out: Record<string, unknown> = { hasJQuery: !!$ };
    out.pickers = [...document.querySelectorAll('.daterangepicker')].map((p) => ({
      display: getComputedStyle(p).display, inputs: [...p.querySelectorAll('input')].map((i) => ({ cls: i.className, name: i.name })),
      buttons: [...p.querySelectorAll('button')].map((b) => ({ cls: b.className, text: (b.textContent ?? '').trim() })),
    }));
    out.rangeInputs = [...document.querySelectorAll('input[name="daterange"]')].map((i) => ({ id: i.id, cls: i.className, value: (i as HTMLInputElement).value }));
    out.applyC = [...document.querySelectorAll('.apply-c')].map((b) => ({ tag: b.tagName, text: (b.textContent ?? '').trim(), visible: (b as HTMLElement).offsetParent !== null }));
    if ($ && $.fn?.dataTable) {
      const tables = $.fn.dataTable.tables();
      out.tables = tables.map((tb: HTMLElement) => {
        const dt = $(tb).DataTable();
        const st = dt.settings()[0];
        return {
          id: tb.id, serverSide: !!st.oFeatures.bServerSide, pageLen: dt.page.len(), lengthMenu: st.aLengthMenu,
          ajax: typeof st.ajax === 'string' ? st.ajax : st.ajax?.url ?? null, rows: dt.rows().count(),
          buttons: [...document.querySelectorAll('.dt-buttons button')].map((b) => ({ text: (b.textContent ?? '').trim(), cls: b.className, aria: b.getAttribute('aria-controls') })),
        };
      });
    }
    return out;
  });

  // 2. จับ POST ตอนตั้งช่วงวันที่ด้วย picker (ทางเดิม) + จับเวลา
  const range = { from: utcDate(2026, 11, 1), to: utcDate(2026, 11, 24) };
  apiCalls.length = 0;
  await attempt('picker setDate (UI)', async () => {
    await setDateRangeByTyping(page, range);
    return { calls: apiCalls.filter((c) => /setDate/i.test(c.path)) };
  });

  // 3. จับเวลา Show N rows + Excel แบบ UI (ทางเดิม)
  let uiRows = 0;
  await attempt('UI show-N + excel', async () => {
    const showing = await waitForReady(page);
    const t1 = t();
    await selectShowNRows(page, allowed, 'x');
    const shown = await waitForReady(page);
    const tShow = t() - t1;
    const t2 = t();
    const file = await triggerExportAndCaptureDownload(page, allowed, 'x', 'Excel', cfg.downloadDir, `ui-${L}.xlsx`);
    uiRows = readWorkbook(file)[0]!.rows.length;
    return { total: showing.total, shownTo: shown.to, showNMs: tShow, excelMs: t() - t2, xlsxRows: uiRows };
  });

  // 4. ทางลัด: ตั้ง page length ผ่าน DataTables API แล้วกด Excel ด้วย API (ไม่ผ่านเมนู)
  await attempt('JS page.len + excel', async () => {
    await page.goto(`${cfg.baseUrl}/${L}/salebybill`);
    await dismissInterstitial(page, allowed, 'x');
    const showing = await waitForReady(page);
    const t1 = t();
    await page.evaluate(() => {
      const $ = (window as any).jQuery;
      const tb = $.fn.dataTable.tables()[0];
      $(tb).DataTable().page.len(5000).draw();
    });
    const shown = await waitForReady(page);
    const tLen = t() - t1;
    const t2 = t();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(() => { (window as any).jQuery('button.buttons-excel:visible').first().trigger('click'); }),
    ]);
    const file = path.join(cfg.downloadDir, `js-${L}.xlsx`);
    await dl.saveAs(file);
    return { total: showing.total, shownTo: shown.to, lenMs: tLen, excelMs: t() - t2, xlsxRows: readWorkbook(file)[0]!.rows.length, sameAsUi: readWorkbook(file)[0]!.rows.length === uiRows };
  });

  // 5. ทางลัด: ตั้งช่วงวันที่ตรง ๆ ด้วย POST /api/setDate (ใช้ payload ที่จับได้ข้อ 2) — ลองเฉพาะเมื่อรู้ payload
  const setDateCall = (R['picker setDate (UI)'] as { detail?: { calls?: { keys: string[] }[] } })?.detail?.calls?.[0];
  R.setDateKeys = setDateCall?.keys ?? null;
} catch (e) {
  R.fatal = String(e).slice(0, 500);
} finally {
  R.postCallsSeen = apiCalls.slice(0, 30);
  writeFileSync(OUT, JSON.stringify(R, null, 2));
  await s.close();
}
