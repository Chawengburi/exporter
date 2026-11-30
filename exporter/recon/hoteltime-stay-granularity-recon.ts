/**
 * recon อ่านอย่างเดียว — Stay date range ของ ResDeleteList.aspx คืนการยกเลิกครบไหมเมื่อซอยช่วงสั้นลง (ช่วงปี 2027)
 * ใช้: node recon/hoteltime-stay-granularity-recon.ts <out.json> <from:to>,<from:to>,...   (DD/MM/YYYY)
 * ค้นด้วย Stay range ที่ระบุ (ล้าง Cancelled) ต่อช่วง เก็บเลขจองที่ปรากฏ + จำนวนแถว + ร่องรอยการแบ่งหน้า · ไม่เก็บชื่อแขก · แตะได้แค่ drStay/drDeleted + btnFind
 */
import { writeFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { createRedactor, redactError } from '../src/core/redact.ts';
import { loadConfig, loadCredentials } from '../src/sites/hoteltime/config.ts';
import { login, openSession } from '../src/sites/hoteltime/session.ts';

const [OUT, RANGES] = [process.argv[2], process.argv[3]];
if (!OUT || !RANGES) throw new Error('ใช้: <out.json> <from:to,...>');
async function setVal(page: Page, name: string, v: string) {
  const el = page.locator(`input[name="${name}"]`);
  if ((await el.count()) !== 1) throw new Error(`ไม่พบช่อง ${name}`);
  await el.fill(v); await el.dispatchEvent('change');
}
const cfg = loadConfig(); const creds = loadCredentials();
const redact = createRedactor([creds.username, creds.password]);
const session = await openSession(cfg);
const result: Record<string, unknown> = { ranAt: new Date().toISOString(), tries: [] };
try {
  await login(session, cfg, creds, redact);
  const { page } = session;
  for (const pair of RANGES.split(',')) {
    const [a, b] = pair.split(':');
    await page.goto(new URL('ResDeleteList.aspx', `${cfg.baseUrl}/pms/`).toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await setVal(page, 'ctl00$pc$drDeleted$calFrom', ''); await setVal(page, 'ctl00$pc$drDeleted$calTo', '');
    await setVal(page, 'ctl00$pc$drStay$calFrom', a!); await setVal(page, 'ctl00$pc$drStay$calTo', b!);
    await page.locator('[name="ctl00$pc$btnFind"]').first().click();
    await page.waitForLoadState('networkidle');
    const body = await page.locator('body').innerText();
    const grid = await page.evaluate(() => {
      const t = document.querySelector<HTMLTableElement>('table[id*="dtgItems"]');
      return t === null ? null : [...t.rows].map((r) => [...r.cells].map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim()));
    });
    const header = grid?.[0] ?? []; const ri = header.indexOf('Reservation number'), ai = header.indexOf('Arrival'), di = header.indexOf('Departure');
    const rows = (grid ?? []).slice(1);
    (result.tries as unknown[]).push({
      stay: pair, rows: rows.length, invalidDate: /invalid date/i.test(body),
      pager: /page \d+ (of|\/) \d+|next page|›|»/i.test(body),
      items: rows.map((r) => `${r[ri]}|${r[ai]}|${r[di]}`),
    });
  }
} catch (err) { result.error = redactError(err, redact); }
finally { await session.close(); await writeFile(OUT, JSON.stringify(result)); console.log('done', (result.tries as unknown[]).length, 'ranges', result.error ?? ''); }
