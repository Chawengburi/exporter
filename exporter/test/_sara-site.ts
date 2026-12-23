import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { makeXlsx, sheetXml } from './_xlsx-fixture.ts';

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

export type FakeRequest = { readonly id: number; /** เวลาไทย `YYYY-MM-DDTHH:MM` */ readonly created: string; readonly family?: string; readonly open?: true; readonly workFamily?: string; /** งานที่มีเวลา SLA */ readonly sla?: true };
/** ผลตรวจที่ไม่ผ่านของ checklist · `closed` = เวลาไทยที่ปิดใบ, ไม่ใส่ = ยังไม่ปิด (หน้าเว็บไม่แสดง) */
export type FakeDefect = { readonly closed?: string };
export type SaraSiteOptions = {
  readonly requests: readonly FakeRequest[];
  /** ปีเดียวที่ช่องวันที่รับ */
  readonly year?: number;
  /** วันแรกที่ช่องวันที่รับ (ค่าเริ่มต้นของช่อง from) — ไม่ใส่ = 1 ม.ค. ของ `year` */
  readonly firstDate?: string;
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
  /** ตารางสรุปที่ให้ไฟล์ผิด: แถวหาย, หัวตารางเปลี่ยน, หรือตัวสลับกดแล้วไม่เปลี่ยน */
  /** รายการคำขอไม่มีช่อง `wf_name` แล้ว */
  readonly noWorkFamilyField?: boolean;
  /** หน้าไม่มีการ์ดยอดรวมเลย */
  readonly noCards?: boolean;
  /** ไม่ใส่ = ที่พักยังไม่ตั้ง checklist เลย (เหมือนเว็บจริง 2026-12-23) */
  readonly defects?: readonly FakeDefect[];
  /** API ของ checklist ตอบว่าไม่สำเร็จ — หน้าเว็บจริงกลืน error แล้วแสดงว่าว่าง */
  readonly checklistFails?: 'tasks' | 'defects';
  /** มี checklist แต่รายการ task ตอบสำเร็จเป็นชุดว่าง */
  readonly noChecklistTasks?: boolean;
  /** รายการคำขอไม่มีช่อง `sla` แล้ว */
  readonly noSlaField?: boolean;
  /** หน้า SLA/Checklist แสดงว่าไม่มีแถวเสมอ */
  readonly neverShowsRows?: boolean;
  readonly summaryFault?: 'missing-row' | 'other-header' | 'switch-stuck';
};

/** ทำงานในหน้าเว็บจำลอง — ส่งเป็นข้อความ จึงห้ามอ้างตัวแปรข้างนอก */
function reportPage(cfg: { year: number; firstDate: string; dropLastRow: boolean; cardOffset: number; noCards: boolean; neverShowsRows: boolean; header: string[]; staff: string; summaryFault: string | null }): void {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  type Row = { a_id: string; a_date: string; af_name: string; a_closed: string; wf_name: string | null; sla?: string };
  const state = { rows: [] as Row[], from: cfg.firstDate, to: '' };
  const p2 = (n: number) => String(n).padStart(2, '0');
  const local = (r: Row) => new Date(Number(r.a_date) * 1000); // เขตเวลาของเบราว์เซอร์ เหมือนเว็บจริง
  const iso = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const show = (s: string) => (s === '' ? '' : `${s.slice(8)}-${MONTHS[Number(s.slice(5, 7)) - 1]}-${s.slice(2, 4)}`);
  const picked = () => state.rows.filter((r) => iso(local(r)) >= state.from && (state.to === '' || iso(local(r)) <= state.to));
  const root = document.querySelector('#report') as HTMLElement;
  const render = () => {
    const rows = picked();
    const cards = ['Engineering', 'Housekeeping', 'IT'].map((f, i) => `<div><div>${(rows.filter((r) => r.af_name === f).length + (i === 0 ? cfg.cardOffset : 0)).toLocaleString('en-US')}</div><div>${f}</div><div>0%</div></div>`);
    (root.querySelector('#cards') as HTMLElement).innerHTML = cfg.noCards ? '' : cards.join('');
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
  /** ตารางสรุป: แถว = [กลุ่ม, นับ…] · ไฟล์ของตารางว่างไม่มีแม้แต่หัวตาราง เหมือนเว็บจริง */
  const FULL = ['Total', 'Closed', 'Resolution\ntime', 'Resolution\nrate'];
  const TABLES: Record<string, { file: string; header: string[]; key: (r: Row) => string | null; closedOnly?: boolean }> = {
    'Request Families': { file: 'Request_Families', header: ['Request Family', ...FULL], key: (r) => r.af_name },
    'Top 10 Requestors': { file: 'Top_Requestors', header: ['Requestor\nName', 'Total'], key: () => cfg.staff },
    'Top 10 Owners': { file: 'Top_Owners', header: ['Owner\nName', 'Closed', 'Resolution\ntime'], key: () => cfg.staff, closedOnly: true },
    'Top 100 Locations': { file: 'Top_Locations', header: ['Request\nLocation', ...FULL], key: () => 'Room 1' },
    'Top 100 Requests': { file: 'Top_Request_Titles', header: ['Request\nTitles', ...FULL], key: (r) => `Title ${r.a_id}` },
    'Top 10 Work Families': { file: 'Top_Work_Families', header: ['Work\nFamily', ...FULL], key: (r) => r.wf_name },
  };
  const exportTable = async (name: string) => {
    const table = TABLES[name]!;
    const groups = new Map<string, Row[]>();
    for (const r of picked()) {
      const k = table.key(r);
      if (k !== null && !(table.closedOnly && r.a_closed === 'active')) groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    const value = (column: string, rows: Row[]) => (column === 'Total' ? rows.length : column === 'Closed' ? rows.filter((r) => r.a_closed !== 'active').length : '5m');
    let rows = [...groups].map(([k, rs]) => [k, ...table.header.slice(1).map((c) => String(value(c, rs)))]);
    if (cfg.summaryFault === 'missing-row') rows = rows.slice(1);
    const header = cfg.summaryFault === 'other-header' ? ['Name', ...table.header.slice(1)] : table.header;
    const res = await fetch(`/index.php/fake-xlsx?rows=${encodeURIComponent(JSON.stringify(rows.length === 0 ? [] : [header, ...rows]))}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = `${table.file}.xlsx`;
    a.click();
  };
  let renderList: (() => void) | null = null;
  let pendingFocus: HTMLInputElement | null = null;
  const summary = (heading: string) => `<div><div><div class="heading">${heading}</div></div><div class="table-export" title="Export to Excel">x</div></div>`;
  const bind = (sel: string, key: 'from' | 'to') => {
    const el = root.querySelector(sel) as HTMLInputElement;
    el.value = show(state[key]);
    el.addEventListener('input', () => {
      const m = /^(\d{2})-([A-Z][a-z]{2})-(\d{2})$/.exec(el.value);
      const next = m === null ? '' : `20${m[3]}-${p2(MONTHS.indexOf(m[2]!) + 1)}-${m[1]}`;
      const ok = next >= cfg.firstDate && next <= `${cfg.year}-12-31` && (key === 'from' || next >= state.from);
      if (ok) { state[key] = next; if (renderList === null) render(); else renderList(); }
    });
    el.addEventListener('blur', () => { el.value = show(state[key]); }); // ค่าที่ไม่รับหายไปเงียบ ๆ
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape' || e.key === 'Tab') el.value = show(state[key]); });
    // ปฏิทินของเว็บจริง: Escape แล้วดึงโฟกัสกลับช่องเดิมทีหลัง — ไปช่องอื่นก่อนถึงเวลานั้น = ข้อความที่พิมพ์ลงผิดช่อง
    const takeFocusBack = () => { if (pendingFocus === el) { pendingFocus = null; el.focus(); } };
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { pendingFocus = el; setTimeout(takeFocusBack, 30); } });
    el.addEventListener('focus', () => { const back = pendingFocus; if (back !== null && back !== el) queueMicrotask(() => { pendingFocus = null; back.focus(); }); });
  };
  /** หน้า SLA และ Checklist: ตารางเดียวแบ่งหน้าละ 20 แถว · ช่วงว่างกด export แล้วไม่มีไฟล์ */
  const openList = async (kind: 'sla' | 'checklist') => {
    root.innerHTML = '<input class="DateInput_dateInput__x"><input class="DateInput_dateInput__x"><button title="Export to Excel">x</button><div id="cards"></div><div>Page</div><div>of</div><div id="pages">0</div>';
    let rows: Row[] = [];
    const shown = () => (cfg.neverShowsRows ? [] : rows.filter((r) => iso(local(r)) >= state.from && (state.to === '' || iso(local(r)) <= state.to)));
    renderList = () => { (root.querySelector('#pages') as HTMLElement).textContent = String(Math.ceil(shown().length / 20)); };
    bind('input:nth-of-type(1)', 'from');
    bind('input:nth-of-type(2)', 'to');
    (root.querySelector('button') as HTMLElement).onclick = () => {
      const kept = cfg.dropLastRow ? shown().slice(0, -1) : shown();
      if (shown().length === 0) return;
      const header = kind === 'sla' ? 'Owner Name,Request Family,Location,Title,On Time,Overdue Time,Date,Closed On,Execution Time' : 'Location,Task,Result,Date,User,Comment,Pictures,Follow Up';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([`\uFEFF${[header, ...kept.map(() => `${cfg.staff},"two\nlines",x`)].join('\n')}`], { type: 'text/csv' }));
      a.download = kind === 'sla' ? 'SARA_EXPORT_REPORT.csv' : 'SARA_LIST_OF_DEFECTS.csv';
      a.click();
    };
    const get = async (url: string) => { const j = await (await fetch(url)).json(); return j.success ? j.data : []; };
    if (kind === 'sla') {
      rows = (await get('/index.php/api/v2/dashboard/reportrequests')).requests.filter((r: Row) => r.a_closed !== 'active' && r.sla === '30');
    } else {
      const [, tasks] = await Promise.all([get('/index.php/api/v2/checklists'), get('/index.php/checklist/tasks?bypass_af_check=1')]);
      if (tasks.length > 0) rows = (await get('/index.php/faultytasks/509')).filter((d: { a_status: string }) => d.a_status === '4').map((d: { a_closed: string }) => ({ a_date: d.a_closed }));
    }
    renderList();
  };
  const open = async () => {
    root.innerHTML = '<div id="cards"></div><input class="DateInput_dateInput__x"><input class="DateInput_dateInput__x"><button title="Export to Excel">x</button><select><option>All</option><option>Work Families</option></select>'
      + ['Request Families', 'Top 10 Requestors', 'Top 10 Owners', 'Top 100 Locations'].map(summary).join('')
      + summary('<select class="switch"><option>Top 100 Requests</option><option>Top 10 Work Families</option></select>');
    for (const el of root.querySelectorAll<HTMLElement>('.table-export')) {
      const pick = el.parentElement!.querySelector<HTMLSelectElement>('.switch');
      el.onclick = () => void exportTable(pick === null ? el.parentElement!.querySelector('.heading')!.textContent! : cfg.summaryFault === 'switch-stuck' ? 'Top 100 Requests' : pick.value);
    }
    bind('input:nth-of-type(1)', 'from');
    bind('input:nth-of-type(2)', 'to');
    (root.querySelector('button') as HTMLElement).onclick = exportCsv;
    render(); // 0 ทุกการ์ดจนกว่าข้อมูลจะมา
    const res = await fetch('/index.php/api/v2/dashboard/reportrequests');
    state.rows = (await res.json()).data.requests;
    render();
  };
  root.innerHTML = '<div role="button">Management Report <p>Overview of requests: top locations</p></div><div role="button">Checklist/Inspection Report <p>Results of checklist inspections</p></div><div role="button">SLA Report <p>Service level performance: on-time</p></div>';
  const [management, checklist, sla] = root.children as unknown as HTMLElement[];
  management!.onclick = open;
  checklist!.onclick = () => void openList('checklist');
  sla!.onclick = () => void openList('sla');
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
  let files = 0;
  const cfg = { year: opts.year ?? 2026, firstDate: opts.firstDate ?? `${opts.year ?? 2026}-01-01`, dropLastRow: opts.dropLastRow === true, cardOffset: opts.cardOffset ?? 0, noCards: opts.noCards === true, neverShowsRows: opts.neverShowsRows === true, header: SARA_HEADER, staff: FAKE_STAFF, summaryFault: opts.summaryFault ?? null };
  const server = http.createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://x');
    hits.push(`${req.method} ${pathname}`);
    const loggedIn = /session=ok/.test(req.headers.cookie ?? '');
    const send = (status: number, type: string, body: string, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); };
    if (pathname === '/index.php/go-elsewhere') return send(302, 'text/plain', '', { location: `http://localhost:${req.socket.localPort}/other-origin` }); // origin อื่น เซิร์ฟเวอร์เดิม
    if (pathname === '/index.php/fake-xlsx') {
      const file = makeXlsx(`fake-${++files}.xlsx`, sheetXml(JSON.parse(searchParams.get('rows')!) as string[][]));
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return void res.end(readFileSync(file));
    }
    if (pathname === '/index.php/go-out') return send(302, 'text/plain', '', { location: '/index.php/admin/logout' });
    if (pathname === '/index.php/admin/login_new') {
      if (opts.loginHangs === true) return;
      const fail = opts.login;
      return fail !== undefined
        ? send(fail.status, 'application/json', JSON.stringify({ result_code: fail.result_code }))
        : send(200, 'application/json', '{"result_code":100,"role":2}', { 'set-cookie': 'session=ok; Path=/' });
    }
    if (pathname === '/index.php/api/v2/dashboard/reportrequests') {
      const requests = (opts.emptyList === true ? [] : opts.requests).map((r) => ({ a_id: String(r.id), a_date: String(Date.parse(`${r.created}:00+07:00`) / 1000), af_name: r.family ?? 'Engineering', a_closed: r.open === true ? 'active' : '1', a_status: r.open === true ? '2' : '4', af_type: 'Request', pr_id: r.sla === true ? '7' : null, ...(opts.noSlaField === true ? {} : { sla: r.sla === true ? '30' : '0' }), ...(opts.noWorkFamilyField === true ? {} : { wf_name: r.workFamily ?? null }), u_name: FAKE_STAFF }));
      return void setTimeout(() => send(200, 'application/json', JSON.stringify({ success: true, data: { requests } })), opts.dataDelayMs ?? 400);
    }
    const list = (data: readonly unknown[], fails = false) => send(200, 'application/json', JSON.stringify(fails ? { success: false } : { success: true, data }));
    if (pathname === '/index.php/api/v2/checklists') return list(opts.defects === undefined ? [] : [{ cl_id: '5', cl_name: 'Room check' }]);
    if (pathname === '/index.php/checklist/tasks') return list(opts.defects === undefined || opts.noChecklistTasks === true ? [] : [{ task_id: '11', task_type: 'yes_no' }], opts.checklistFails === 'tasks');
    if (pathname === '/index.php/faultytasks/509') {
      return void setTimeout(() => list((opts.defects ?? []).map((d) => ({ task_id: '11', a_status: d.closed === undefined ? '2' : '4', a_closed: d.closed === undefined ? 'active' : String(Date.parse(`${d.closed}:00+07:00`) / 1000), u_name: FAKE_STAFF })), opts.checklistFails === 'defects'), opts.dataDelayMs ?? 400);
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
