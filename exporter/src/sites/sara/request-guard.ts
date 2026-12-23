import type { BrowserContext, Route } from 'playwright';

/**
 * ตัวบล็อกคำขอของ SARA — ไม่มีทางแก้ข้อมูลในเว็บแม้หน้าเว็บจะพยายามเอง · กติกามาจาก recon ใบ 01 (`.scratch/exporter-sara/recon-2026-12-22.md`)
 *
 * - ไม่ใช่ GET/HEAD = บล็อก ยกเว้น POST login **หนึ่งครั้ง**ต่อ context
 * - GET ที่ยังบล็อก: logout, Firebase (long-polling เขียนข้อมูลด้วย GET ได้), หน้าหลักที่ไม่ใช่ login/report (เช่น Dashboard ที่มีปุ่ม New Request)
 * - WebSocket ทั้งหมดไม่ถูกเชื่อมต่อ (`route` มองไม่เห็น ต้องใช้ `routeWebSocket`)
 * - Playwright เรียก `route` เฉพาะ URL แรกของสาย redirect — หน้าหลักและ login จึงขอเองแบบไม่ตาม redirect แล้วตรวจปลายทางก่อนไปต่อ
 */
export const LOGIN_API = '/index.php/admin/login_new';

const FIREBASE_DB = /(^|\.)(firebaseio\.com|firebasedatabase\.app)$/;
const MAIN_PAGES = /^\/app\/(login|report)\/?$/;

export type RequestGuard = {
  /** คำขอที่ถูกบล็อก**และไม่อยู่ในรายการที่เกิดทุกรอบ** — `METHOD path` เท่านั้น ไม่มี query/body และส่วนที่เป็นรหัสถูกแทนแล้ว */
  readonly unexpected: () => readonly string[];
};

/** path ที่บันทึกได้: host (ถ้าเป็นเว็บอื่น) + path โดยแทนเลข อีเมล และรหัสยาว ๆ */
function maskedPath(url: URL, baseUrl: string): string {
  const masked = url.pathname
    .split('/')
    .map((s) => (/^\d+$/.test(s) ? ':n' : /@|%40/i.test(s) ? ':email' : s.length > 24 && !s.startsWith('accounts:') ? ':id' : s))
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
  const isMainPage = (url: URL) => url.origin === baseUrl && MAIN_PAGES.test(url.pathname);
  const allowed = (method: string, url: URL, mainDocument: boolean): boolean => {
    if (isLogin(method, url)) return !loginSent;
    if (method !== 'GET' && method !== 'HEAD') return false;
    if (/logout/i.test(url.pathname) || FIREBASE_DB.test(url.hostname)) return false;
    return !mainDocument || isMainPage(url);
  };

  /** ขอโดยไม่ตาม redirect · login ห้าม redirect เลย ส่วนหน้าหลักตามได้เฉพาะไปหน้าที่อนุญาต */
  const fetchChecked = async (route: Route, url: URL, login: boolean): Promise<void> => {
    let at = url;
    let res = await route.fetch({ maxRedirects: 0 });
    for (let hops = 0; res.status() >= 300 && res.status() < 400; hops++) {
      const next = new URL(res.headers()['location'] ?? '', at);
      if (login || hops >= 5 || !isMainPage(next)) {
        block('GET', next);
        return route.abort('blockedbyclient');
      }
      at = next;
      res = await route.fetch({ url: at.toString(), maxRedirects: 0 });
    }
    // ถูกพาไปอีกหน้า (report → login เมื่อไม่มี session): ให้ Chromium เปลี่ยน URL เอง ผู้เรียกจึงเห็นจาก page.url() ว่าอยู่หน้าไหน
    const same = at.pathname.replace(/\/$/, '') === url.pathname.replace(/\/$/, '');
    return same
      ? route.fulfill({ response: res })
      : route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(at.pathname)})</script>` });
  };

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const mainDocument = req.isNavigationRequest() && req.frame().parentFrame() === null;
    const login = isLogin(req.method(), url);
    if (!allowed(req.method(), url, mainDocument)) {
      block(req.method(), url);
      return route.abort('blockedbyclient').catch(() => undefined);
    }
    if (login) loginSent = true;
    if (!login && !mainDocument) return route.continue().catch(() => undefined);
    // เน็ตล้มระหว่างขอเอง → รายงานเป็นความล้มเหลวของเครือข่าย (net::ERR_FAILED) ให้ failure-kind จัดเป็น network
    return fetchChecked(route, url, login).catch(() => route.abort('failed').catch(() => undefined));
  });
  await context.routeWebSocket(/.*/, (ws) => block('WS', new URL(ws.url()))); // ไม่เรียก connectToServer = ไม่มีการเชื่อมต่อจริง
  return { unexpected: () => [...unexpected].sort() };
}
