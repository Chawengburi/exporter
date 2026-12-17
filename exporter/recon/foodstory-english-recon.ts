// recon: FoodStory ภาษาอังกฤษ — login 2captcha ครั้งเดียว แล้วอ่านอย่างเดียว (GET) ดู UI text ของ /en/ เทียบ /th/
//   node recon/foodstory-english-recon.ts <out-prefix>
import { writeFileSync } from 'node:fs';
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const OUT = process.argv[2]!;
const cfg = loadConfig();
assertLoginAllowed();
const s = await openSession(cfg);
const result: Record<string, unknown> = {};
try {
  await login(s, cfg, loadCredentials());
  result.afterLoginUrl = s.page.url();
  for (const lang of ['th', 'en']) {
    for (const p of ['summary', 'salebysumdate', 'salebychannel', 'reservation-report']) {
      const url = `${cfg.baseUrl}/${lang}/${p}`;
      try {
        await s.page.goto(url, { waitUntil: 'domcontentloaded' });
        await s.page.waitForTimeout(4000);
        const info = await s.page.evaluate(() => ({
          url: location.href,
          title: document.title,
          buttons: [...document.querySelectorAll('button,a.btn,.btn')].map((b) => (b.textContent ?? '').trim()).filter(Boolean).slice(0, 40),
          placeholders: [...document.querySelectorAll('input')].map((i) => i.placeholder).filter(Boolean),
          h: [...document.querySelectorAll('h1,h2,h3,.page-title,.breadcrumb')].map((h) => (h.textContent ?? '').trim().replace(/\s+/g, ' ')).slice(0, 10),
          sidebar: [...document.querySelectorAll('.sidebar a, nav a, #sidebar a, .main-sidebar a')].map((a) => (a.textContent ?? '').trim().replace(/\s+/g, ' ')).filter(Boolean).slice(0, 80),
          langSwitch: [...document.querySelectorAll('[href*="/en"],[href*="/th"],[class*="lang"]')].map((e) => e.outerHTML.slice(0, 200)).slice(0, 8),
        }));
        result[`${lang}/${p}`] = info;
        await s.page.screenshot({ path: `${OUT}-${lang}-${p}.png` });
      } catch (e) {
        result[`${lang}/${p}`] = { error: String(e).slice(0, 300) };
      }
    }
  }
} finally {
  writeFileSync(`${OUT}.json`, JSON.stringify(result, null, 2));
  await s.close();
}
