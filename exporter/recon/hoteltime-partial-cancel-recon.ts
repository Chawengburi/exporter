/**
 * recon แบบอ่านอย่างเดียว — การจองที่ถูกยกเลิก "บางห้อง" หรือไม่ (handoff reservations-cancelled 2026-11-27, ข้อ 6.1)
 * ค้นเลขจองที่ระบุในหน้า Search by (ReservationListMaster) และ Cancelled (ResDeleteList) แล้วพิมพ์เฉพาะ ห้อง/สถานะ/วันที่ — ไม่พิมพ์ชื่อแขก
 * 🔴 แตะได้เฉพาะช่อง Reservation number + ช่องวันที่ที่ต้องล้าง + ปุ่ม Search (`btnFind`) · ห้ามแตะปุ่มในตาราง (มี `Reinstate room`)
 * ใช้: node recon/hoteltime-partial-cancel-recon.ts <out.json> <เลขจอง,เลขจอง,...>
 */
import { writeFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { createRedactor, redactError } from '../src/core/redact.ts';
import { loadConfig, loadCredentials } from '../src/sites/hoteltime/config.ts';
import { login, openSession } from '../src/sites/hoteltime/session.ts';

const OUT = process.argv[2];
const NUMBERS = (process.argv[3] ?? '').split(',').filter(Boolean);
if (!OUT || NUMBERS.length === 0) throw new Error('ใช้: <out.json> <เลขจอง,...>');

const PAGES = [
  { name: 'search', path: 'ReservationListMaster.aspx', clear: ['ctl00$pc$calArrival', 'ctl00$pc$calDeparture', 'ctl00$pc$calStayDate', 'ctl00$pc$calIssued'], grid: 'table[id*="dtg"]', keep: ['Reservation number', 'Room', 'Type', 'Status', 'Arrival', 'Departure', 'Nights', 'Reserved:'] },
  { name: 'cancelled', path: 'ResDeleteList.aspx', clear: ['ctl00$pc$drStay', 'ctl00$pc$drDeleted'], grid: 'table[id*="dtgItems"]', keep: ['Reservation number', 'Room', 'Type', 'Arrival', 'Departure', 'Nights', 'Cancelled'] },
] as const;

async function setVal(page: Page, name: string, v: string) {
  const el = page.locator(`input[name="${name}"]`);
  if ((await el.count()) !== 1) throw new Error(`ไม่พบช่อง ${name}`);
  await el.fill(v);
  await el.dispatchEvent('change');
}

const cfg = loadConfig();
const creds = loadCredentials();
const redact = createRedactor([creds.username, creds.password]);
const session = await openSession(cfg);
const result: Record<string, unknown> = { ranAt: new Date().toISOString(), numbers: NUMBERS, pages: {} };
try {
  await login(session, cfg, creds, redact);
  const { page } = session;
  for (const p of PAGES) {
    const perNumber: Record<string, unknown> = {};
    for (const num of NUMBERS) {
      await page.goto(new URL(p.path, `${cfg.baseUrl}/pms/`).toString(), { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      for (const g of p.clear) { await setVal(page, `${g}$calFrom`, ''); await setVal(page, `${g}$calTo`, ''); }
      // ช่อง Reservation number = input ของแถวที่ label ตรงกัน
      const name = await page.evaluate(() => {
        const row = [...document.querySelectorAll('tr')].find((r) => (r.cells[0]?.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Reservation number:');
        return row?.querySelector('input[type="text"]')?.getAttribute('name') ?? null;
      });
      if (name === null) { perNumber[num] = { error: 'ไม่พบช่อง Reservation number' }; continue; }
      await setVal(page, name, num);
      await page.locator('[name="ctl00$pc$btnFind"]').first().click(); // ปุ่ม Search เท่านั้น
      await page.waitForLoadState('networkidle');
      const body = await page.locator('body').innerText();
      const grid = await page.evaluate((sel) => {
        const t = document.querySelector<HTMLTableElement>(sel);
        return t === null ? null : [...t.rows].map((r) => [...r.cells].map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim()));
      }, p.grid);
      const header = grid?.[0] ?? [];
      const idx = p.keep.map((k) => header.indexOf(k));
      const rows = (grid ?? []).slice(1).filter((r) => r[header.indexOf('Reservation number')] === num)
        .map((r) => Object.fromEntries(p.keep.map((k, i) => [k, idx[i]! >= 0 ? r[idx[i]!] : null])));
      perNumber[num] = { rows: rows.length, invalidDate: /invalid date/i.test(body), mandatory: /mandatory item/i.test(body), detail: rows };
    }
    (result.pages as Record<string, unknown>)[p.name] = perNumber;
  }
} catch (err) {
  result.error = redactError(err, redact);
} finally {
  await session.close();
  await writeFile(OUT, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
