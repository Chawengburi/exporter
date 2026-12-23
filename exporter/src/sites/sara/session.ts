import { chromium, type Page, type Response } from 'playwright';
import { browserEnv } from '../../core/browser-env.ts';
import type { Config, Credentials } from './config.ts';
import { installRequestGuard, LOGIN_API, type RequestGuard } from './request-guard.ts';

export class LoginError extends Error {
  override readonly name = 'LoginError';
}

export type Session = { readonly page: Page; readonly guard: RequestGuard; close(): Promise<void> };

/** ความหมายของ `result_code` จากโค้ดหน้า login (recon ใบ 01) */
const LOGIN_REFUSED: Readonly<Record<string, string>> = {
  101: 'the account has no access to the web dashboard',
  102: 'wrong email or password',
  103: 'this property is disabled',
  104: 'the account is archived',
  105: 'the account has no access to the web pages',
};
/** control ที่แตะได้ในหน้า login (allowlist) — ของหน้า Report อยู่ใน report-page.ts */
const CONTROLS = {
  email: (page: Page) => page.locator('#login-form input[type="email"]'),
  password: (page: Page) => page.locator('#login-form input[type="password"]'),
  submit: (page: Page) => page.locator('#login-form button[type="submit"]'),
} as const;
const CAPTCHA = 'iframe[src*="captcha" i], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile, input[autocomplete="one-time-code"]';

export async function openSession(cfg: Config, opts: { readonly headful: boolean; readonly slowMoMs?: number }): Promise<Session> {
  const browser = await chromium.launch({
    env: browserEnv(),
    headless: cfg.headless && !opts.headful,
    ...(opts.slowMoMs !== undefined ? { slowMo: opts.slowMoMs } : {}),
  });
  try {
    // เว็บกรองวันที่ในเบราว์เซอร์ เขตเวลาจึงต้องเป็นเวลาไทยเสมอ · คำขอจาก service worker ไม่ผ่านตัวบล็อก จึงปิด
    const context = await browser.newContext({ acceptDownloads: true, timezoneId: 'Asia/Bangkok', serviceWorkers: 'block' });
    context.setDefaultTimeout(cfg.timeoutMs);
    const guard = await installRequestGuard(context, cfg.baseUrl);
    const page = await context.newPage();
    page.on('dialog', (d) => void d.dismiss().catch(() => undefined)); // เว็บใช้ alert() ตอน session หมดอายุ
    return { page, guard, close: () => browser.close() };
  } catch (err) {
    await browser.close();
    throw err;
  }
}

/** อ่าน JSON ของคำตอบโดยไม่ค้าง — Playwright รอ body ไม่จบถ้าหน้าเปลี่ยนไปก่อนอ่าน · อ่านไม่ได้ = null */
export async function jsonOrNull(res: Response, timeoutMs: number): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((r) => { timer = setTimeout(() => r(null), timeoutMs); });
  try {
    return await Promise.race([res.json().catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** login ครั้งเดียว — ถูกปฏิเสธหรือพบ captcha/OTP = {@link LoginError} ผู้เรียกต้องไม่ลองซ้ำในรอบ (ลองผิดบ่อยบัญชีถูกพัก) · error อื่น (หมดเวลา, เว็บล่ม) ลองใหม่ได้ */
export async function login(session: Session, cfg: Config, creds: Credentials): Promise<void> {
  const { page } = session;
  await page.goto(`${cfg.baseUrl}/app/login`, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle'); // ก่อน hydrate เสร็จ ปุ่มจะ submit ฟอร์มแบบ HTML ธรรมดา
  if ((await page.locator(CAPTCHA).count()) > 0) throw new LoginError('SARA asks for a captcha or a one-time code — stopped without logging in');
  await CONTROLS.email(page).fill(creds.username);
  await CONTROLS.password(page).fill(creds.password);
  // login ผ่านแล้วเว็บพาไป Dashboard เอง (ถูกบล็อก) — รอจนหน้า error ของการนำทางนั้นขึ้นแล้ว ไม่งั้นมันมาขัดการเปิดหน้า Report
  const leaving = page.waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame(), timeout: 5_000 }).catch(() => undefined);
  const [res] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === LOGIN_API),
    CONTROLS.submit(page).click(),
  ]);
  if (res.status() >= 500) throw new Error(`the SARA login service answered HTTP ${res.status()}`); // เว็บล่ม ไม่ใช่รหัสผิด
  if (!res.ok()) {
    const code = String(((await jsonOrNull(res, 5_000)) as { result_code?: unknown } | null)?.result_code ?? '');
    const reason = res.status() === 429 ? 'too many failed logins, the site asks to try again later' : (LOGIN_REFUSED[code] ?? 'unknown reason');
    throw new LoginError(`SARA refused the login (HTTP ${res.status()}): ${reason} — not tried again`);
  }
  await leaving;
}
