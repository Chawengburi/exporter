// วินิจฉัย login ล้ม: แสดง response ของ /api/doLogin + ข้อความ error บนหน้า (ไม่พิมพ์ cookie/รหัสผ่าน)
import { loadConfig, loadCredentials } from '../src/sites/foodstory/config.ts';
import { login, openSession } from '../src/sites/foodstory/session.ts';
import { assertLoginAllowed } from './_login-guard.ts';
const cfg = loadConfig();
assertLoginAllowed();
const s = await openSession(cfg);
s.page.on('response', async (r) => {
  if (r.url().includes('doLogin')) console.log('doLogin', r.status(), (await r.text().catch(() => '')).slice(0, 300).replace(/\s+/g, ' '));
});
try { await login(s, cfg, loadCredentials()); console.log('LOGIN OK'); }
catch (e) {
  console.log('FAIL', String(e).slice(0, 150));
  console.log('alerts:', await s.page.evaluate(() => [...document.querySelectorAll('.alert,.error,.text-danger,.invalid-feedback,#loginError,.modal.in,.modal.show')].map((e) => (e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 200))));
}
await s.close();
