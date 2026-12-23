import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { RawManifest } from '../src/core/raw-manifest.ts';
import type { RunRecord } from '../src/core/run-record.ts';
import { runSaraExport, type SaraExportOptions } from '../src/sites/sara/export.ts';
import { FAKE_STAFF, startSaraSite, type FakeRequest, type SaraSiteOptions } from './_sara-site.ts';

/** exporter-sara ใบ 03: `export --site sara --report list-of-requests --from --to` ทั้งเส้นทาง กับเว็บจำลองและ Chromium จริง */

const PASSWORD = 'secret-pass-123';
const USERNAME = 'robot@example.com';
const NOW = new Date('2026-12-23T12:00:00+07:00');
const REQUESTS: readonly FakeRequest[] = [
  { id: 10000001, created: '2026-12-12T23:59' },
  { id: 10000002, created: '2026-12-13T00:25' }, // ต้องนับเป็นวันที่ 13 ตามเวลาไทย (12 ธ.ค. ใน UTC)
  { id: 10000003, created: '2026-12-13T12:00', family: 'IT' },
  { id: 10000004, created: '2026-12-15T23:30', family: 'Housekeeping' },
  { id: 10000005, created: '2026-12-16T00:00' },
];

type Ran = { code: number; out: string; hits: string[]; root: string; folder: string | null; run: RunRecord | null; manifest: RawManifest | null };

async function run(t: TestContext, site: Partial<SaraSiteOptions>, opts: Partial<SaraExportOptions> = {}): Promise<Ran> {
  const server = await startSaraSite({ requests: REQUESTS, ...site });
  const dataDir = await mkdtemp(path.join(tmpdir(), 'sara-export-'));
  const lines: string[] = [];
  const spies = (['log', 'error'] as const).map((k) => t.mock.method(console, k, (...a: unknown[]) => { lines.push(a.join(' ')); }));
  let code: number;
  try {
    code = await runSaraExport(
      { reportId: 'list-of-requests', from: '13/12/2026', to: '15/12/2026', headful: false, json: false, ...opts },
      { now: () => NOW, baseUrl: server.url, dataDir, credentials: { username: USERNAME, password: PASSWORD }, timeoutMs: 6_000 },
    );
  } finally {
    for (const s of spies) s.mock.restore();
    await server.close();
  }
  const root = path.join(dataDir, 'sara', 'backfill');
  const [name] = await readdir(root).catch(() => []);
  const folder = name === undefined ? null : path.join(root, name);
  const json = async <T>(file: string): Promise<T | null> => (folder === null ? null : readFile(path.join(folder, file), 'utf8').then((s) => JSON.parse(s) as T, () => null));
  return { code, out: lines.join('\n'), hits: server.hits, root: dataDir, folder, run: await json('_run.json'), manifest: await json('_manifest.json') };
}
const errorOf = (r: Ran): string => {
  const o = r.run?.reports['list-of-requests'];
  return o?.status === 'failed' ? o.error : `not failed: ${JSON.stringify(o)}`;
};
const csvFiles = async (r: Ran) => (r.folder === null ? [] : (await readdir(r.folder)).filter((f) => f.endsWith('.csv')));

test('ดึงช่วงที่ระบุ: ไฟล์ดิบลงคลังพร้อม manifest และบันทึกผล · login ครั้งเดียว · คำขอเขียนไม่ถึง server', { timeout: 60_000 }, async (t) => {
  const r = await run(t, {});
  assert.equal(r.code, 0, r.out);
  const [entry] = r.manifest!.files;
  assert.deepEqual(await csvFiles(r), ['sara__20261223T120000+0700__list-of-requests.csv']);
  const bytes = await readFile(path.join(r.folder!, entry!.file));
  assert.equal(entry!.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf'); // ไบต์เดิมจากเว็บ ไม่ถูกแปลง
  assert.match(bytes.toString('utf8'), /line one\nline ""two"", three/);
  assert.deepEqual(
    { site: entry!.site, report: entry!.report, family: entry!.family, runKind: entry!.runKind, range: entry!.range, actualRange: entry!.actualRange, rows: entry!.rows, takenAt: entry!.takenAt, filterColumn: entry!.filterColumn, neverUpload: entry!.neverUpload, sourceName: entry!.sourceName },
    {
      site: 'sara', report: 'list-of-requests', family: 'picture', runKind: 'manual', range: { from: '2026-12-13', to: '2026-12-15' }, actualRange: { from: '2026-12-13', to: '2026-12-15' },
      rows: 3, takenAt: '2026-12-23T12:00:00+07:00', filterColumn: 'Created On', neverUpload: true, sourceName: 'SARA_EXPORT_REPORT.csv',
    },
  );
  const outcome = r.run!.reports['list-of-requests']!;
  assert.equal(outcome.status === 'ok' ? outcome.rows : -1, 3);

  assert.equal(r.hits.filter((h) => h === 'POST /index.php/admin/login_new').length, 1);
  assert.deepEqual(r.hits.filter((h) => !h.startsWith('GET ') && !h.endsWith('/login_new')), []);
  for (const never of ['GET /app', 'GET /index.php/admin/logout', 'GET /socket', 'GET /worker-socket', 'GET /other-origin']) assert.ok(!r.hits.includes(never), never);
  const warnings = r.run!.runs[0]!.warnings ?? [];
  assert.ok(warnings.some((w) => w.includes('POST /index.php/logging')), warnings.join('\n'));
  assert.ok(warnings.some((w) => w.includes('DELETE /index.php/api/v2/sections/:n')), warnings.join('\n'));
  for (const p of ['POST /index.php/beacon', 'POST /index.php/keepalive', 'PUT /index.php/request-object', 'POST /index.php/xhr', 'GET /index.php/admin/logout']) {
    assert.ok(warnings.some((w) => w.includes(p)), `${p} not in:\n${warnings.join('\n')}`);
  }
  assert.ok(!warnings.some((w) => w.includes('/app')), 'the Dashboard redirect happens every run and is not a warning');

  const everything = `${r.out}${JSON.stringify(r.run)}${JSON.stringify(r.manifest)}`;
  for (const secret of [PASSWORD, USERNAME, FAKE_STAFF, encodeURIComponent(FAKE_STAFF)]) assert.ok(!everything.includes(secret), secret);
  assert.deepEqual(await readdir(path.join(r.root, 'sara')), ['backfill']); // ไม่ทิ้งไฟล์พัก
});

test('ช่วงที่ไม่มีงาน: บันทึกว่าว่างโดยไม่รอดาวน์โหลด · ยอด 0 ก่อนข้อมูลมาไม่ถูกอ่านว่าว่าง', { timeout: 60_000 }, async (t) => {
  const empty = await run(t, {}, { from: '30/06/2026', to: '30/06/2026' });
  assert.equal(empty.code, 0, empty.out);
  const o = empty.run!.reports['list-of-requests']!;
  assert.deepEqual(o.status === 'ok' ? [o.rows, o.files, o.actualRange] : o, [0, [], null]);
  assert.match(empty.out, /empty/);
  assert.equal(empty.manifest, null);

  const slow = await run(t, { dataDelayMs: 2_500 });
  assert.equal(slow.manifest?.files[0]?.rows, 3, slow.out);
});

test('วันที่ที่เว็บทิ้งเงียบ ๆ (ปีที่ไม่รับ) = ล้ม ไม่ export', { timeout: 60_000 }, async (t) => {
  const r = await run(t, { year: 2027 });
  assert.equal(r.code, 1);
  assert.match(errorOf(r), /asked for 13-Dec-26, the page shows 01-Jan-27/);
  assert.deepEqual(await csvFiles(r), []);
});

test('ไฟล์แถวไม่ครบ หรือยอดบนหน้าไม่ตรงกับข้อมูล = ล้ม ไฟล์ไม่เข้าคลัง', { timeout: 60_000 }, async (t) => {
  const short = await run(t, { dropLastRow: true });
  assert.equal(short.code, 1);
  assert.match(errorOf(short), /2 rows, the page shows 3/);
  assert.deepEqual(await csvFiles(short), []);

  const cards = await run(t, { cardOffset: 1 });
  assert.equal(cards.code, 1);
  assert.match(errorOf(cards), /the page shows 4 requests, the data it loaded has 3/);
  assert.deepEqual(await csvFiles(cards), []);
});

test('รายการคำขอว่างทั้งชุดขณะที่การ์ดมียอด = ล้ม ไม่ใช่ "ช่วงว่าง"', { timeout: 60_000 }, async (t) => {
  const r = await run(t, { emptyList: true, cardOffset: 5 });
  assert.equal(r.code, 1, r.out);
  assert.match(errorOf(r), /the site returned no requests at all/);
});

test('login ไม่ผ่าน / พบ captcha: หยุด ไม่ลองซ้ำ บันทึกเป็นชนิด login', { timeout: 60_000 }, async (t) => {
  const wrong = await run(t, { login: { status: 401, result_code: 102 } });
  assert.equal(wrong.code, 1);
  assert.match(errorOf(wrong), /^login failed for the whole round: LoginError: .*wrong email or password/);
  assert.equal(wrong.run!.runs[0]!.failure?.kind, 'login');
  assert.equal(wrong.hits.filter((h) => h.endsWith('/login_new')).length, 1);

  const captcha = await run(t, { captcha: true });
  assert.match(errorOf(captcha), /LoginError: .*captcha/);
  assert.equal(captcha.hits.filter((h) => h.endsWith('/login_new')).length, 0);
});

test('server ส่งหน้า Report ต่อไป Dashboard: หยุดก่อนถึง Dashboard', { timeout: 60_000 }, async (t) => {
  const r = await run(t, { reportRedirect: '/app' });
  assert.equal(r.code, 1);
  assert.ok(!r.hits.includes('GET /app'));
});

test('คำสั่งที่ใช้กับ SARA ไม่ได้ถูกปฏิเสธก่อนแตะเว็บ พร้อมบอกคำสั่งที่ใช้แทน', async (t) => {
  for (const [opts, message] of [
    [{ daily: true }, /--daily .*--from .*--to/s],
    [{ baseline: true }, /--baseline /],
    [{ baselineIntervalDays: '30' }, /--baseline-interval-days /],
    [{ lastDays: '7' }, /--last-days /],
    [{ date: '2026-12-13' }, /--date /],
    [{ round: '12' }, /--round cannot be combined with --from/],
    [{ from: undefined }, /needs both --from and --to/],
    [{ from: '16/12/2026' }, /--from must not be after --to/],
    [{ to: '24/12/2026' }, /--to cannot be after today \(23\/12\/2026\)/],
    [{ from: '2026-12-13' }, /DD\/MM\/YYYY/],
    [{ reportId: 'arrivals' }, /unknown report "arrivals".*list-of-requests/s],
  ] as const) {
    const r = await run(t, {}, opts as Partial<SaraExportOptions>);
    assert.equal(r.code, 1, JSON.stringify(opts));
    assert.match(r.out, message);
    assert.deepEqual(r.hits, [], JSON.stringify(opts));
    assert.equal(r.folder, null);
  }
});

test('--json: ผลเป็น JSON ก้อนเดียว', { timeout: 60_000 }, async (t) => {
  const r = await run(t, {}, { json: true, reportId: 'all' });
  const payload = JSON.parse(r.out) as Record<string, unknown>;
  assert.deepEqual([payload.ok, payload.code, payload.totalRows, payload.outDir], [true, 'exported', 3, r.folder]);
});
