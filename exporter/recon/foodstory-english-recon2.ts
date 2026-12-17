// recon รอบ 2: login ผ่านหน้า /en แล้ว (1) ดูว่า /th/ ยังเป็นไทยไหมหลังเคยเข้า /en/ (2) ปุ่มใน date-range picker ภาษาอังกฤษ
// (3) sidebar ลิงก์ "จองโต๊ะ" ภาษาอังกฤษ — อ่านอย่างเดียว ไม่กดอะไรที่เขียนข้อมูล
//   node recon/foodstory-english-recon2.ts <out.json>
import { writeFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const OUT = process.argv[2]!;
const cfg = loadConfig();
assertLoginAllowed();
const s = await openSession(cfg);
const r: Record<string, unknown> = {};

async function pickerInfo(page: Page) {
  const trigger = page.locator('input[name="daterange"]').first();
  await trigger.click();
  await page.waitForTimeout(1000);
  return page.evaluate(() => ({
    pickerButtons: [...document.querySelectorAll('.daterangepicker button, .daterangepicker .btn')].map((b) => ({
      text: (b.textContent ?? '').trim(),
      cls: b.className,
    })),
    pickerLabels: [...document.querySelectorAll('.daterangepicker .ranges li, .daterangepicker label')].map((e) => (e.textContent ?? '').trim()),
    applyC: [...document.querySelectorAll('button.apply-c')].map((b) => (b.textContent ?? '').trim()),
  }));
}

try {
  // login ผ่านหน้า /en
  await s.page.goto(`${cfg.baseUrl}/en`);
  r.loginPageButtonValue = await s.page.locator('#btn_submit').getAttribute('value');
  // ใช้ login() เดิมแต่มันเรียก goto(baseUrl) เอง → ให้มัน login ที่ root แล้วค่อยเทสต์ภาษาหลัง login
  await login(s, cfg, loadCredentials());
  r.afterLoginUrl = s.page.url();

  await s.page.goto(`${cfg.baseUrl}/en/salebysumdate`, { waitUntil: 'domcontentloaded' });
  await s.page.waitForTimeout(3000);
  r.enPicker = await pickerInfo(s.page);
  await s.page.keyboard.press('Escape');

  // หลังเคยเข้า /en/ แล้ว /th/ ยังเป็นไทยไหม
  await s.page.goto(`${cfg.baseUrl}/th/salebysumdate`, { waitUntil: 'domcontentloaded' });
  await s.page.waitForTimeout(3000);
  r.thAfterEn = { title: await s.page.title(), url: s.page.url(), excelBtn: await s.page.locator('button:has-text("Excel")').count() };
  r.thPicker = await pickerInfo(s.page);

  // กลับ root หลังเคยเข้า /en/ — ภาษาของ landing เป็นอะไร
  await s.page.goto(`${cfg.baseUrl}/`, { waitUntil: 'domcontentloaded' });
  await s.page.waitForTimeout(3000);
  r.rootAfterEn = { url: s.page.url(), title: await s.page.title() };

  // sidebar ภาษาอังกฤษ: ลิงก์ที่เกี่ยวกับ reservation
  await s.page.goto(`${cfg.baseUrl}/en/summary`, { waitUntil: 'domcontentloaded' });
  await s.page.waitForTimeout(3000);
  r.enReservationLinks = await s.page.evaluate(() =>
    [...document.querySelectorAll('a')]
      .filter((a) => /reserv|booking|table/i.test((a.textContent ?? '') + (a.getAttribute('href') ?? '')))
      .map((a) => ({ text: (a.textContent ?? '').trim().replace(/\s+/g, ' '), href: a.getAttribute('href') })),
  );
  await s.page.goto(`${cfg.baseUrl}/th/summary`, { waitUntil: 'domcontentloaded' });
  await s.page.waitForTimeout(3000);
  r.thReservationLinks = await s.page.evaluate(() =>
    [...document.querySelectorAll('a')]
      .filter((a) => /จองโต๊ะ|reserv/i.test((a.textContent ?? '') + (a.getAttribute('href') ?? '')))
      .map((a) => ({ text: (a.textContent ?? '').trim().replace(/\s+/g, ' '), href: a.getAttribute('href') })),
  );
} catch (e) {
  r.error = String(e).slice(0, 500);
} finally {
  writeFileSync(OUT, JSON.stringify(r, null, 2));
  await s.close();
}
