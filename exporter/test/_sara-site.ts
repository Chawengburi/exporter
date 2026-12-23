import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * เว็บ SARA จำลอง (exporter-sara ใบ 03) — เลียนแบบกับดักของเว็บจริงที่วัดไว้ใน recon ไม่ใช่หน้าตา:
 * ยอดเป็น 0 ก่อนข้อมูลมา · กรองในเบราว์เซอร์ · วันที่ที่ไม่รับถูกทิ้งเงียบ ๆ · ช่วงว่างกด export แล้วไม่มีไฟล์ · ชื่อไฟล์เหมือนเดิมทุกครั้ง ·
 * login แล้วพาไป Dashboard เอง · ส่งคำขอเขียนข้อมูลตอนอ่านปกติ — ชื่อคนทั้งหมดเป็นชื่อสมมติ
 */
export const SARA_HEADER = [
  'Request Family', 'Department', 'Created On', 'Location', 'Title', 'Description', 'Closed On', 'Resolution Time', 'Due Time',
  'Requestor', 'Owner Name', 'Status', 'Request ID', 'Closing/Onhold Comment',
];
export const FAKE_STAFF = 'Somchai Testname';

export type FakeRequest = { readonly id: number; /** เวลาไทย `YYYY-MM-DDTHH:MM` */ readonly created: string; readonly family?: string };
export type SaraSiteOptions = {
  readonly requests: readonly FakeRequest[];
  /** ปีเดียวที่ช่องวันที่รับ */
  readonly year?: number;
  readonly dataDelayMs?: number;
  readonly login?: { readonly status: number; readonly result_code: number };
  /** รับคำขอ login แล้วไม่ตอบเลย (เน็ตสะดุดกลางทาง) */
  readonly loginHangs?: boolean;
  /** แก้ไฟล์ที่ export ให้ผิด: ตัดแถวสุดท้ายทิ้ง */
  readonly dropLastRow?: boolean;
  /** การ์ดแสดงยอดเกินจริงไปเท่านี้ */
  readonly cardOffset?: number;
  /** หน้า Report ส่งต่อไป Dashboard จาก server */
  readonly reportRedirect?: string;
  readonly captcha?: boolean;
  /** คำตอบของรายการคำขอเป็นชุดว่าง แต่การ์ดยังแสดงยอด (`cardOffset`) */
  readonly emptyList?: boolean;
};

/** ทำงานในหน้าเว็บจำลอง — ส่งเป็นข้อความ จึงห้ามอ้างตัวแปรข้างนอก */
function reportPage(cfg: { year: number; dropLastRow: boolean; cardOffset: number; header: string[]; staff: string }): void {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  type Row = { a_id: string; a_date: string; af_name: string };
  const state = { rows: [] as Row[], from: `${cfg.year}-01-01`, to: '' };
  const p2 = (n: number) => String(n).padStart(2, '0');
  const local = (r: Row) => new Date(Number(r.a_date) * 1000); // เขตเวลาของเบราว์เซอร์ เหมือนเว็บจริง
  const iso = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const show = (s: string) => (s === '' ? '' : `${s.slice(8)}-${MONTHS[Number(s.slice(5, 7)) - 1]}-${s.slice(2, 4)}`);
  const picked = () => state.rows.filter((r) => iso(local(r)) >= state.from && (state.to === '' || iso(local(r)) <= state.to));
  const root = document.querySelector('#report') as HTMLElement;
  const render = () => {
    const rows = picked();
    const cards = ['Engineering', 'Housekeeping', 'IT'].map((f, i) => `<div><div>${(rows.filter((r) => r.af_name === f).length + (i === 0 ? cfg.cardOffset : 0)).toLocaleString('en-US')}</div><div>${f}</div><div>0%</div></div>`);
    (root.querySelector('#cards') as HTMLElement).innerHTML = cards.join('');
  };
  const exportCsv = () => {
    const rows = picked();
    if (rows.length === 0) return; // เว็บจริงแค่ขึ้นข้อความ ไม่มีไฟล์
    const kept = cfg.dropLastRow ? rows.slice(0, -1) : rows;
    const cell = (r: Row) => {
      const d = local(r);
      const created = `${show(iso(d))} ${p2(d.getHours() % 12 || 12)}:${p2(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
      return [r.af_name, 'Dept', created, 'Room 1', 'Title', '"line one\nline ""two"", three"', ' ', '5m', ' ', cfg.staff, cfg.staff, 'Closed', r.a_id, ' '].join(',');
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`\uFEFF${[cfg.header.join(','), ...kept.map(cell)].join('\n')}`], { type: 'text/csv' }));
    a.download = 'SARA_EXPORT_REPORT.csv';
    a.click();
  };
  const bind = (sel: string, key: 'from' | 'to') => {
    const el = root.querySelector(sel) as HTMLInputElement;
    el.value = show(state[key]);
    el.addEventListener('input', () => {
      const m = /^(\d{2})-([A-Z][a-z]{2})-(\d{2})$/.exec(el.value);
      const next = m === null ? '' : `20${m[3]}-${p2(MONTHS.indexOf(m[2]!) + 1)}-${m[1]}`;
      const ok = next.startsWith(String(cfg.year)) && (key === 'from' || next >= state.from);
      if (ok) { state[key] = next; render(); }
    });
    el.addEventListener('blur', () => { el.value = show(state[key]); }); // ค่าที่ไม่รับหายไปเงียบ ๆ
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape' || e.key === 'Tab') el.value = show(state[key]); });
  };
  const open = async () => {
    root.innerHTML = '<div id="cards"></div><input class="DateInput_dateInput__x"><input class="DateInput_dateInput__x"><div title="Export to Excel">top</div><button title="Export to Excel">x</button>';
    bind('input:nth-of-type(1)', 'from');
    bind('input:nth-of-type(2)', 'to');
    (root.querySelector('button') as HTMLElement).onclick = exportCsv;
    render(); // 0 ทุกการ์ดจนกว่าข้อมูลจะมา
    const res = await fetch('/index.php/api/v2/dashboard/reportrequests');
    state.rows = (await res.json()).data.requests;
    render();
  };
  root.innerHTML = '<div role="button">Management Report <p>Overview of requests: top locations</p></div>';
  (root.firstElementChild as HTMLElement).onclick = open;
  void fetch(`/index.php/logging?who=${encodeURIComponent(cfg.staff)}`, { method: 'POST', body: cfg.staff }).catch(() => undefined);
  void fetch('/index.php/api/v2/sections/12345678', { method: 'DELETE' }).catch(() => undefined);
  try { new WebSocket(`ws://${location.host}/socket`); } catch { /* บล็อกแล้ว */ }
}

/** สิ่งที่ `context.route` มองไม่เห็น: คำขอตอนหน้ากำลังปิด, GET ที่ถูกส่งต่อไป logout, Dashboard ใน iframe/fetch, WebSocket ใน worker */
const SNEAKY = `<script>
addEventListener('pagehide', () => {
  navigator.sendBeacon('/index.php/beacon', 'x');
  fetch('/index.php/keepalive', { method: 'POST', body: 'x', keepalive: true }).catch(() => {});
  fetch(new Request('/index.php/request-object', { method: 'PUT', body: 'x', keepalive: true })).catch(() => {});
  const x = new XMLHttpRequest(); x.open('POST', '/index.php/xhr'); x.send('x');
});
new Image().src = '/index.php/go-out';
new Image().src = '/index.php/go-elsewhere';
fetch('/app').catch(() => {});
document.addEventListener('DOMContentLoaded', () => { const f = document.createElement('iframe'); f.src = '/app'; f.style.display = 'none'; document.body.append(f); });
try { new Worker(URL.createObjectURL(new Blob(["new WebSocket('ws://" + location.host + "/worker-socket')"]))); } catch {}
</script>`;

export type SaraSite = { readonly url: string; readonly hits: string[]; close(): Promise<void> };

export async function startSaraSite(opts: SaraSiteOptions): Promise<SaraSite> {
  const hits: string[] = [];
  const cfg = { year: opts.year ?? 2026, dropLastRow: opts.dropLastRow === true, cardOffset: opts.cardOffset ?? 0, header: SARA_HEADER, staff: FAKE_STAFF };
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://x');
    hits.push(`${req.method} ${pathname}`);
    const loggedIn = /session=ok/.test(req.headers.cookie ?? '');
    const send = (status: number, type: string, body: string, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); };
    if (pathname === '/index.php/go-elsewhere') return send(302, 'text/plain', '', { location: `http://localhost:${req.socket.localPort}/other-origin` }); // origin อื่น เซิร์ฟเวอร์เดิม
    if (pathname === '/index.php/go-out') return send(302, 'text/plain', '', { location: '/index.php/admin/logout' });
    if (pathname === '/index.php/admin/login_new') {
      if (opts.loginHangs === true) return;
      const fail = opts.login;
      return fail !== undefined
        ? send(fail.status, 'application/json', JSON.stringify({ result_code: fail.result_code }))
        : send(200, 'application/json', '{"result_code":100,"role":2}', { 'set-cookie': 'session=ok; Path=/' });
    }
    if (pathname === '/index.php/api/v2/dashboard/reportrequests') {
      const requests = (opts.emptyList === true ? [] : opts.requests).map((r) => ({ a_id: String(r.id), a_date: String(Date.parse(`${r.created}:00+07:00`) / 1000), af_name: r.family ?? 'Engineering', u_name: FAKE_STAFF }));
      return void setTimeout(() => send(200, 'application/json', JSON.stringify({ success: true, data: { requests } })), opts.dataDelayMs ?? 400);
    }
    if (/^\/app\/login\/?$/.test(pathname)) {
      return send(200, 'text/html', `${SNEAKY}<form id="login-form"><input type="email"><input type="password"><button type="submit">LOGIN</button></form>${opts.captcha === true ? '<div class="g-recaptcha"></div>' : ''}
        <script>document.querySelector('form').onsubmit = async (e) => { e.preventDefault(); const r = await fetch('/index.php/admin/login_new', { method: 'POST', body: new FormData(e.target) }); const j = await r.json(); if (r.ok) location.href = '/app'; };</script>`);
    }
    if (/^\/app\/report\/?$/.test(pathname)) {
      if (opts.reportRedirect !== undefined) return send(307, 'text/plain', '', { location: opts.reportRedirect });
      if (!loggedIn) return send(307, 'text/plain', '', { location: '/app/login' });
      return send(200, 'text/html', `${SNEAKY}<div id="report"></div><script>(${reportPage.toString()})(${JSON.stringify(cfg)})</script>`);
    }
    return send(200, 'text/html', 'DASHBOARD');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
