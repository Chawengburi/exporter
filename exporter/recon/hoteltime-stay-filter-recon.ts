/**
 * recon อ่านอย่างเดียว — ทำไม Stay date range ของ ResDeleteList.aspx ไม่คืนการยกเลิกบางใบที่เข้าพักปี 2027
 * ใช้: node recon/hoteltime-stay-filter-recon.ts <out.json> <เลขจอง> <stayFrom:stayTo>,<stayFrom:stayTo>,...
 * ค้นด้วย Stay range ที่ระบุ (ล้าง Cancelled, ไม่กรอกเลขจอง) แล้วดูว่าเลขจองนั้นอยู่ในผลไหม + จำนวนแถว · พิมพ์เฉพาะตัวเลข/เลขจอง · แตะได้แค่ drStay/drDeleted + btnFind
 */
import { writeFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { createRedactor, redactError } from '../src/core/redact.ts';
import { loadConfig, loadCredentials } from '../src/sites/hoteltime/config.ts';
import { login, openSession } from '../src/sites/hoteltime/session.ts';

const [OUT, NUM, RANGES] = [process.argv[2], process.argv[3], process.argv[4]];
if (!OUT || !NUM || !RANGES) throw new Error('ใช้: <out.json> <เลขจอง> <from:to,...>');
async function setVal(page: Page, name: string, v: string) {
  const el = page.locator(`input[name="${name}"]`);
  if ((await el.count()) !== 1) throw new Error(`ไม่พบช่อง ${name}`);
  await el.fill(v); await el.dispatchEvent('change');
}
const cfg = loadConfig(); const creds = loadCredentials();
const redact = createRedactor([creds.username, creds.password]);
const session = await openSession(cfg);
const result: Record<string, unknown> = { ranAt: new Date().toISOString(), number: NUM, tries: [] };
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
    const header = grid?.[0] ?? []; const ri = header.indexOf('Reservation number');
    const rows = (grid ?? []).slice(1);
    const hit = rows.filter((r) => r[ri] === NUM).length;
    (result.tries as unknown[]).push({ stay: pair, rows: rows.length, hasNumberRows: hit, invalidDate: /invalid date/i.test(body) });
  }
} catch (err) { result.error = redactError(err, redact); }
finally { await session.close(); await writeFile(OUT, JSON.stringify(result, null, 2)); console.log(JSON.stringify(result, null, 2)); }
