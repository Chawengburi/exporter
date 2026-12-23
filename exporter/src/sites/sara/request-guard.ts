import type { BrowserContext, Route } from 'playwright';

/**
 * ตัวบล็อกคำขอของ SARA — ไม่มีทางแก้ข้อมูลในเว็บแม้หน้าเว็บจะพยายามเอง · กติกามาจาก recon ใบ 01 (`.scratch/exporter-sara/recon-2026-12-22.md`)
 *
 * - ไม่ใช่ GET/HEAD = บล็อก ยกเว้น POST login **หนึ่งครั้ง**ต่อ context
 * - GET ที่ยังบล็อก: logout, Firebase (long-polling เขียนข้อมูลด้วย GET ได้), หน้าหลักที่ไม่ใช่ login/report (เช่น Dashboard ที่มีปุ่ม New Request)
 * - WebSocket ทั้งหมดไม่ถูกเชื่อมต่อ (`route` มองไม่เห็น ต้องใช้ `routeWebSocket`)
 * - Playwright เรียก `route` เฉพาะ URL แรกของสาย redirect — คำขอไปที่ SARA จึงขอเองแบบไม่ตาม redirect แล้วตรวจปลายทางก่อนไปต่อ
 * - `route` มองไม่เห็นคำขอที่ยิงตอนหน้ากำลังปิด (sendBeacon, fetch keepalive) — จึงกันในหน้าเว็บอีกชั้น ({@link blockWritesInPage}) ·
 *   และไม่เห็น WebSocket ใน worker — จึงห้ามสร้าง worker ด้วย CSP ของหน้าหลัก
 */
export const LOGIN_API = '/index.php/admin/login_new';

const FIREBASE_DB = /(^|\.)(firebaseio\.com|firebasedatabase\.app)$/;
const MAIN_PAGES = /^\/app\/(login|report)\/?$/;
const NO_WORKERS = "worker-src 'none'";
const REPORT_BLOCKED = '__saraGuardBlocked';

/** ทำงานในหน้าเว็บก่อนสคริปต์ของเว็บ (ทุก frame) — ส่งเป็นข้อความ จึงห้ามอ้างตัวแปรข้างนอก · login ยังผ่านไปให้ `route` นับครั้ง */
function blockWritesInPage(cfg: { readonly loginUrl: string; readonly report: string }): void {
  const w = window as unknown as Record<string, (method: string, url: string) => Promise<void>>;
  const report = (method: string, url: string) => void w[cfg.report]!(method, url).catch(() => undefined);
  // ข้อความจากหน้าที่กำลังปิดส่งไม่ถึงฝั่งเรา — ฝากไว้ใน sessionStorage ให้หน้าถัดไปส่งแทน (ส่งซ้ำไม่เป็นไร ผู้รับเก็บเป็น Set)
  const pending = (): [string, string][] => JSON.parse(sessionStorage.getItem(cfg.report) ?? '[]') as [string, string][];
  try {
    for (const [method, url] of pending()) report(method, url);
    sessionStorage.removeItem(cfg.report);
  } catch { /* frame ที่ไม่มี storage */ }
  const blocked = (method: string, url: string): boolean => {
    const m = method.toUpperCase();
    const at = new URL(url, location.href);
    if (m === 'GET' || m === 'HEAD' || (m === 'POST' && at.origin + at.pathname === cfg.loginUrl)) return false;
    report(m, at.href);
    try {
      sessionStorage.setItem(cfg.report, JSON.stringify([...pending(), [m, at.origin + at.pathname]]));
    } catch { /* frame ที่ไม่มี storage */ }
    return true;
  };
  navigator.sendBeacon = (url) => !blocked('POST', String(url));
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const req = input instanceof Request ? input : null;
    if (blocked(init?.method ?? req?.method ?? 'GET', req?.url ?? String(input))) throw new TypeError('Failed to fetch');
    return realFetch(input, init);
  };
  const refused = new WeakSet<XMLHttpRequest>();
  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    if (blocked(method, String(url))) refused.add(this);
    else refused.delete(this);
    return (open as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof open;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body) {
    if (!refused.has(this)) return send.call(this, body);
    setTimeout(() => { this.dispatchEvent(new ProgressEvent('error')); this.dispatchEvent(new ProgressEvent('loadend')); });
  };
}

export type RequestGuard = {
  /** คำขอที่ถูกบล็อก**และไม่อยู่ในรายการที่เกิดทุกรอบ** — `METHOD path` เท่านั้น ไม่มี query/body และส่วนที่เป็นรหัสถูกแทนแล้ว */
  readonly unexpected: () => readonly string[];
};

/** path ที่บันทึกได้: host (ถ้าเป็นเว็บอื่น) + path โดยแทนเลข อีเมล รหัสยาว ๆ และส่วนที่อาจเป็นชื่อคน (ขึ้นต้นตัวใหญ่ หรือมีอักขระที่ถูก encode) */
function maskedPath(url: URL, baseUrl: string): string {
  const masked = url.pathname
    .split('/')
    .map((s) => (/^\d+$/.test(s) ? ':n' : /@|%40/i.test(s) ? ':email' : s.length > 24 || /^[A-Z]|%/.test(s) ? ':id' : s))
    .join('/');
  return `${url.origin === baseUrl ? '' : url.host}${masked}`;
}

/** บล็อกแล้วเป็นปกติทุกรอบ (recon ใบ 01): หน้าเว็บพาไป Dashboard หลัง login · login และช่องข้อมูลสดของ Firebase */
function isExpectedBlock(method: string, url: URL, baseUrl: string): boolean {
  if (FIREBASE_DB.test(url.hostname)) return method === 'GET' || method === 'WS';
  if (url.hostname === 'identitytoolkit.googleapis.com') return url.pathname === '/v1/accounts:signInWithCustomToken';
  return url.origin === baseUrl && method === 'GET' && /^\/app\/?$/.test(url.pathname);
}

export async function installRequestGuard(context: BrowserContext, baseUrl: string): Promise<RequestGuard> {
  const unexpected = new Set<string>();
  let loginSent = false;
  const block = (method: string, url: URL): void => {
    if (!isExpectedBlock(method, url, baseUrl)) unexpected.add(`${method} ${maskedPath(url, baseUrl)}`);
  };
  const isLogin = (method: string, url: URL) => url.origin === baseUrl && method === 'POST' && url.pathname === LOGIN_API;
  const allowed = (method: string, url: URL, isDocument: boolean): boolean => {
    if (isLogin(method, url)) return !loginSent;
    if (method !== 'GET' && method !== 'HEAD') return false;
    if (/logout/i.test(url.pathname) || FIREBASE_DB.test(url.hostname)) return false;
    if (url.origin === baseUrl) return !(isDocument || /^\/app\/?$/.test(url.pathname)) || MAIN_PAGES.test(url.pathname);
    return !isDocument;
  };

  /** ขอโดยไม่ตาม redirect · login ห้าม redirect เลย คำขออื่นตามได้เฉพาะปลายทางที่อนุญาตใน SARA เอง (ไปเว็บอื่น = header ของ session ติดไปด้วย) */
  const fetchChecked = async (route: Route, url: URL, isDocument: boolean): Promise<void> => {
    const method = route.request().method();
    let at = url;
    let res = await route.fetch({ maxRedirects: 0 });
    for (let hops = 0; res.status() >= 300 && res.status() < 400 && res.status() !== 304; hops++) {
      const next = new URL(res.headers()['location'] ?? '', at);
      if (method === 'POST' || hops >= 5 || next.origin !== baseUrl || !allowed('GET', next, isDocument)) {
        block('GET', next);
        return route.abort('blockedbyclient');
      }
      at = next;
      res = await route.fetch({ url: at.toString(), maxRedirects: 0 });
    }
    if (!isDocument) return route.fulfill({ response: res });
    // ถูกพาไปอีกหน้า (report → login เมื่อไม่มี session): ให้ Chromium เปลี่ยน URL เอง ผู้เรียกจึงเห็นจาก page.url() ว่าอยู่หน้าไหน
    if (at.pathname.replace(/\/$/, '') !== url.pathname.replace(/\/$/, '')) {
      return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(at.pathname)})</script>` });
    }
    const headers = res.headers();
    const csp = headers['content-security-policy'];
    return route.fulfill({ response: res, headers: { ...headers, 'content-security-policy': csp === undefined ? NO_WORKERS : `${csp}, ${NO_WORKERS}` } });
  };

  await context.exposeBinding(REPORT_BLOCKED, (_source, method: string, url: string) => block(method, new URL(url)));
  await context.addInitScript(blockWritesInPage, { loginUrl: `${baseUrl}${LOGIN_API}`, report: REPORT_BLOCKED });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const isDocument = req.isNavigationRequest();
    if (!allowed(req.method(), url, isDocument)) {
      block(req.method(), url);
      return route.abort('blockedbyclient').catch(() => undefined);
    }
    if (isLogin(req.method(), url)) loginSent = true;
    if (url.origin !== baseUrl) return route.continue().catch(() => undefined);
    // เน็ตล้มระหว่างขอเอง → รายงานเป็นความล้มเหลวของเครือข่าย (net::ERR_FAILED) ให้ failure-kind จัดเป็น network
    return fetchChecked(route, url, isDocument).catch(() => route.abort('failed').catch(() => undefined));
  });
  await context.routeWebSocket(/.*/, (ws) => block('WS', new URL(ws.url()))); // ไม่เรียก connectToServer = ไม่มีการเชื่อมต่อจริง
  return { unexpected: () => [...unexpected].sort() };
}
