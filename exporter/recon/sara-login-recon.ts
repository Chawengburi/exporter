/**
 * Recon ใบ 01 ของ `.scratch/exporter-sara/` — login SARA ด้วยสคริปต์และเก็บรายการคำขอตอนอ่านปกติ · อ่านอย่างเดียว
 *
 * โหมด (argv[2]):
 *   login   login **หนึ่งครั้ง** → หน้า Report → Management Report → เปิด context ใหม่ด้วย session เดิม (ไม่ login) → เก็บ session ลง .auth/
 *   reuse   ไม่ login · เปิดหน้า Report ด้วย session ที่เก็บไว้ (รันซ้ำภายหลังเพื่อวัดอายุ session)
 *
 * ความปลอดภัย:
 * - บล็อกทุกคำขอที่ไม่ใช่การอ่าน ยกเว้น POST login ตอน login · บล็อก logout, WebSocket และ Firebase (long-polling เขียนข้อมูลด้วย GET ได้)
 * - หน้าหลักเปิดได้เฉพาะ /app/login กับ /app/report — หลัง login เว็บพาไป Dashboard เอง จึงตัดทิ้งก่อนถึง server
 * - พบ captcha / login ไม่ผ่าน = หยุด ไม่ลองซ้ำ
 * - redirect จาก server ถูกตรวจปลายทางก่อนตาม (Playwright เรียก route เฉพาะ URL แรกของสาย redirect)
 * 🔴 พิมพ์เฉพาะ method, host, path (เลข/รหัสใน path ถูกแทน), status, จำนวน, วันที่ในช่องกรอง, report_start_date, result_code/role — ไม่พิมพ์ query, body, token, cookie, ชื่อคน หรือข้อความในหน้า
 *
 * ใช้: node recon/sara-login-recon.ts login · SARA_BASE_URL เปลี่ยนปลายทางได้ (ใช้ทดสอบกับเว็บจำลอง)
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { chromium, type Browser, type BrowserContext, type Page, type Response } from 'playwright';
import { browserEnv } from '../src/core/browser-env.ts';
import { createRedactor, redactError } from '../src/core/redact.ts';
import { assertLoginAllowed } from './_login-guard.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotenv({ path: path.join(ROOT, '.env'), quiet: true });

const BASE = new URL(process.env.SARA_BASE_URL?.trim() || 'https://hotelservices.online').origin;
const USERNAME = process.env.SARA_USERNAME?.trim() ?? '';
const PASSWORD = process.env.SARA_PASSWORD ?? '';
const redact = createRedactor([USERNAME, PASSWORD]);

const LOGIN_API = '/index.php/admin/login_new';
const REQUESTS_API = '/index.php/api/v2/dashboard/reportrequests';
const PROPERTY_API = '/index.php/api/v2/property';
// session และ stamp แยกตาม host เพื่อไม่ให้การทดสอบกับเว็บจำลองทับของจริง
const HOST_TAG = new URL(BASE).host.replace(/[^a-z0-9.]/gi, '-');
const STATE = path.join(ROOT, '.auth', `sara-recon-${HOST_TAG}.json`);
const GUARD_SITE = `sara-${HOST_TAG}`;
const STAMP = path.join(ROOT, '.auth', `${GUARD_SITE}-last-recon-login.txt`); // เขียนโดย assertLoginAllowed
const TIMEOUT_MS = 45_000;

type Phase = 'login' | 'read' | 'read-reused-session';
type Seen = { phase: Phase; method: string; target: string; action: 'allowed' | 'blocked'; statuses: Set<string>; count: number };

let phase: Phase = 'login';
let loginSent = false; // login POST ผ่านได้ครั้งเดียวต่อการรัน
const seen = new Map<string, Seen>();
const isStaticAsset = (r: Seen) => /\/_next\/static\/|\.(js|css|woff2?|svg|png|jpe?g|gif|ico|mp3)$/i.test(r.target);
const log = (o: Record<string, unknown>) => console.log(redact(JSON.stringify(o)));

/** host + path โดยแทนส่วนที่อาจเป็นรหัสของข้อมูลหรือ token */
function target(url: URL): string {
  const p = url.pathname
    .split('/')
    .map((s) => (/^\d+$/.test(s) ? ':n' : /@|%40/.test(s) ? ':email' : s.length > 24 && !s.startsWith('accounts:') && !/\.(js|css|woff2?|svg|png|jpg|mp3)$/i.test(s) ? ':id' : s))
    .join('/');
  return `${url.origin === BASE ? '' : url.host}${p}`;
}

function record(method: string, url: URL, action: Seen['action']): Seen {
  const t = target(url);
  const key = `${phase} ${method} ${t} ${action}`;
  let row = seen.get(key);
  if (row === undefined) seen.set(key, (row = { phase, method, target: t, action, statuses: new Set(), count: 0 }));
  row.count += 1;
  return row;
}

function isAllowed(method: string, url: URL, mainDocument: boolean): boolean {
  const own = url.origin === BASE;
  if (own && method === 'POST' && url.pathname === LOGIN_API) return phase === 'login' && !loginSent;
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (/logout/i.test(url.pathname)) return false;
  if (/(^|\.)(firebaseio\.com|firebasedatabase\.app)$/.test(url.hostname)) return false;
  if (mainDocument) return own && /^\/app\/(login|report)\/?$/.test(url.pathname);
  return true;
}

async function newGuardedPage(browser: Browser, storageState?: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    timezoneId: 'Asia/Bangkok',
    serviceWorkers: 'block', // คำขอจาก service worker ไม่ผ่าน route
    ...(storageState !== undefined ? { storageState } : {}),
  });
  context.setDefaultTimeout(TIMEOUT_MS);
  const rows = new WeakMap<object, Seen>();
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const mainDocument = req.isNavigationRequest() && req.frame().parentFrame() === null;
    const isLogin = req.method() === 'POST' && url.pathname === LOGIN_API;
    const ok = isAllowed(req.method(), url, mainDocument);
    const row = record(req.method(), url, ok ? 'allowed' : 'blocked');
    if (!ok) return void (await route.abort('blockedbyclient').catch(() => undefined));
    if (isLogin) loginSent = true;
    if (!mainDocument && !isLogin) {
      rows.set(req, row);
      return void (await route.continue().catch(() => undefined));
    }
    // หน้าหลักและ login: ขอเองโดยไม่ตาม redirect แล้วตรวจทุกปลายทางก่อนไปต่อ
    try {
      let at = url;
      let res = await route.fetch({ maxRedirects: 0 });
      row.statuses.add(String(res.status()));
      while (res.status() >= 300 && res.status() < 400) {
        const next = new URL(res.headers()['location'] ?? '', at);
        const follow = !isLogin && isAllowed('GET', next, true);
        const nextRow = record('GET', next, follow ? 'allowed' : 'blocked');
        if (!follow) return void (await route.abort('blockedbyclient'));
        at = next;
        res = await route.fetch({ url: at.toString(), maxRedirects: 0 });
        nextRow.statuses.add(String(res.status()));
      }
      // ถูกพาไปหน้าอื่น (เช่น report → login): บอก Chromium ให้ไป URL นั้นเอง เพื่อให้ page.url() ตรงความจริง
      if (at.pathname.replace(/\/$/, '') !== url.pathname.replace(/\/$/, ''))
        return void (await route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(at.pathname)})</script>` }));
      await route.fulfill({ response: res });
    } catch {
      await route.abort('failed').catch(() => undefined);
    }
  });
  await context.routeWebSocket(/.*/, (ws) => {
    record('WS', new URL(ws.url()), 'blocked'); // ไม่เรียก connectToServer = ไม่มีการเชื่อมต่อจริง
  });
  context.on('response', (res) => rows.get(res.request())?.statuses.add(String(res.status())));
  const page = await context.newPage();
  // เว็บใช้ alert() ตอน session หมดอายุ — บันทึกแค่ว่าเข้าข่ายไหน ไม่พิมพ์ข้อความ
  page.on('dialog', (d) => {
    log({ dialog: d.type(), notLoggedIn: /not logged in/i.test(d.message()) });
    void d.dismiss().catch(() => undefined);
  });
  return { context, page };
}

/** อ่าน JSON โดยไม่ค้าง: Playwright รอ body ไม่จบถ้าหน้าเปลี่ยนไปก่อนอ่าน (เจอจริงกับเว็บจำลอง) */
const jsonOrNull = (res: Response | null): Promise<unknown> =>
  Promise.race([res?.json().catch(() => null) ?? null, new Promise((r) => setTimeout(() => r(null), 15_000).unref())]);

const hasCaptcha = (page: Page) =>
  page.locator('iframe[src*="captcha" i], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile, input[autocomplete="one-time-code"]').count().then((n) => n > 0);

async function loginOnce(page: Page): Promise<void> {
  const t0 = Date.now();
  await page.goto(`${BASE}/app/login`, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle').catch(() => undefined); // รอ hydrate — กดก่อนนั้นฟอร์มจะ submit แบบ HTML ธรรมดา
  if (await hasCaptcha(page)) throw new Error('พบ captcha/OTP ที่หน้า login — หยุด');
  const form = page.locator('#login-form');
  await form.locator('input[type="email"]').fill(USERNAME);
  await form.locator('input[type="password"]').fill(PASSWORD);
  assertLoginAllowed(GUARD_SITE); // กัน login ถี่: ห่างกัน 15 นาที (ข้ามด้วย FORCE_LOGIN=1)
  const [res] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === LOGIN_API && r.request().method() === 'POST'),
    form.locator('button[type="submit"]').click(),
  ]);
  // อ่าน body เฉพาะตอนไม่ผ่าน — ตอนผ่านหน้าเปลี่ยนทันทีและ body มักอ่านไม่ได้ · status ตัดสินผลได้อยู่แล้ว
  const body = ((res.ok() ? null : await jsonOrNull(res)) ?? {}) as { result_code?: unknown; role?: unknown };
  const num = (v: unknown) => (/^-?\d{1,4}$/.test(String(v)) ? Number(v) : null);
  log({ step: 'login', status: res.status(), ok: res.ok(), resultCode: num(body.result_code), role: num(body.role), ms: Date.now() - t0 });
  if (!res.ok()) throw new Error(`login ไม่ผ่าน (HTTP ${res.status()}, result_code ${num(body.result_code)}) — หยุด ไม่ลองซ้ำ`);
  await page.waitForTimeout(3_000); // ให้หน้าเว็บพยายามไป Dashboard เอง (ถูกบล็อก) ก่อนเปลี่ยนหน้า
}

/** เปิดหน้า Report → เลือก Management Report → รอข้อมูล · คืน false เมื่อถูกพากลับหน้า login */
async function openReport(page: Page): Promise<boolean> {
  const t0 = Date.now();
  const settings = page.waitForResponse((r) => new URL(r.url()).pathname === PROPERTY_API, { timeout: 15_000 }).then(jsonOrNull, () => null);
  const requests = page.waitForResponse((r) => new URL(r.url()).pathname === REQUESTS_API).catch(() => null);
  await page.goto(`${BASE}/app/report/`, { waitUntil: 'load' });
  await page.waitForTimeout(1_500); // เผื่อถูกพาไปหน้า login
  if (/\/login\/?$/.test(new URL(page.url()).pathname)) {
    log({ step: phase, sessionAlive: false, landedOn: new URL(page.url()).pathname });
    return false;
  }
  // การ์ด "Management Report" ของหน้าเลือกรายงาน (อ่านจากโค้ดหน้าเว็บ) — ไม่มีก็แปลว่าเปิดรายงานนี้อยู่แล้ว
  const card = page.getByRole('button').filter({ hasText: 'Overview of requests' });
  const chooser = await card.first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  if (chooser) await card.first().click();
  const res = await requests;
  const list = ((await jsonOrNull(res)) as { data?: { requests?: unknown[] } } | null)?.data?.requests;
  const total = Array.isArray(list) ? list.length : null;
  const inputs = page.locator('input[class*=DateInput]');
  await inputs.first().waitFor().catch(() => undefined);
  await page.waitForTimeout(8_000); // รอการ์ดนิ่งและคำขอเบื้องหลังที่มาช้า
  const text = await page.locator('body').innerText();
  // ยอดบนการ์ดแผนก (ชื่อแผนก ไม่ใช่ชื่อคน) — เก็บเฉพาะตัวเลข
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const cards = ['Engineering', 'Front Office', 'Housekeeping', 'IT'].map((name) => {
    const i = lines.findIndex((l, k) => l === name && /^[\d,]+$/.test(lines[k - 1] ?? '')); // การ์ด: ยอดอยู่บรรทัดก่อนชื่อแผนก
    return i < 0 ? null : Number(lines[i - 1]?.replaceAll(',', ''));
  });
  const cardsTotal = cards.reduce<number>((n, c) => n + (c ?? 0), 0);
  const start = JSON.stringify(await settings).match(/"report_start_date":("[^"]{0,25}"|null)/)?.[1] ?? '(ไม่มีฟิลด์)';
  log({
    step: phase,
    sessionAlive: res?.status() === 200,
    chooserShown: chooser,
    reportrequests: res?.status() ?? null,
    rowsInResponse: total,
    cards,
    cardsMatchResponse: total !== null && total === cardsTotal,
    dateInputs: await inputs.count(),
    from: (await inputs.count()) > 0 ? await inputs.first().inputValue() : null,
    exportButtons: await page.locator('[title="Export to Excel"]').count(),
    reportStartDate: start,
    captcha: await hasCaptcha(page),
    ms: Date.now() - t0,
  });
  return res?.status() === 200;
}

const mode = process.argv[2];
if (mode !== 'login' && mode !== 'reuse') throw new Error('โหมดไม่ถูกต้อง: login | reuse');
if (mode === 'login' && (USERNAME === '' || PASSWORD === '')) throw new Error('ไม่มี SARA_USERNAME / SARA_PASSWORD ใน .env');
if (mode === 'reuse' && !existsSync(STATE)) throw new Error('ยังไม่มี session ที่เก็บไว้ — รันโหมด login ก่อน');

// กันค้าง: เกินเวลานี้ให้จบเอง ไม่ต้องมีคนมาฆ่า process
setTimeout(() => {
  log({ result: 'FAILED', error: 'เกิน 4 นาที — หยุดเอง' });
  process.exit(3);
}, 240_000).unref();

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ env: browserEnv(), headless: process.env.SARA_HEADLESS !== 'false' });
  if (mode === 'login') {
    const { context, page } = await newGuardedPage(browser);
    await loginOnce(page);
    phase = 'read';
    const alive = await openReport(page);
    // เก็บเฉพาะ cookie — localStorage ของเว็บมี supporting_data (รายชื่อพนักงาน)
    const { cookies } = await context.storageState();
    writeFileSync(STATE, JSON.stringify({ cookies, origins: [] }), { mode: 0o600 });
    chmodSync(STATE, 0o600);
    const lives = (await context.cookies(BASE)).map((c) => (c.expires < 0 ? 'session' : `${((c.expires - Date.now() / 1000) / 3600).toFixed(1)}h`));
    log({ step: 'cookies', lifetimes: lives }); // อายุเท่านั้น ไม่มีชื่อหรือค่า
    await context.close();
    if (!alive) process.exitCode = 1;
  } else {
    log({ step: 'reuse', minutesSinceLogin: Math.round((Date.now() - Number(readFileSync(STAMP, 'utf8'))) / 60_000) });
  }
  if (process.exitCode === undefined) {
    phase = 'read-reused-session';
    const { context, page } = await newGuardedPage(browser, STATE);
    if (!(await openReport(page))) process.exitCode = 1;
    await context.close();
  }
} catch (err) {
  log({ result: 'FAILED', error: redactError(err, redact).split('\n')[0] });
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const r of [...seen.values()].filter((r) => !isStaticAsset(r)))
    log({ ...r, statuses: [...r.statuses].join(',') });
  log({ staticAssets: [...seen.values()].filter((r) => isStaticAsset(r)).length });
}
