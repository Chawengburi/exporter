import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { formatISO } from '../src/core/order.ts';
import type { RawManifest } from '../src/core/raw-manifest.ts';
import type { RunRecord } from '../src/core/run-record.ts';
import type { RoundHour } from '../src/core/run-planner.ts';
import { thaiToday } from '../src/core/thai-time.ts';
import type { SaraRoundDone } from '../src/notify.ts';
import { REPORTS, runSaraExport, type SaraExportDeps, type SaraExportOptions, type SaraReport } from '../src/sites/sara/export.ts';
import { rangeForRound } from '../src/sites/sara/round-range.ts';
import { startSaraSite, type FakeRequest, type SaraSiteOptions } from './_sara-site.ts';

/** exporter-sara ใบ 05: `export --site sara --report all --round HH` */

test('ช่วงวันที่ของรอบ: กลางวัน = วันนี้ − 7 · รอบ 23 = วันที่เก่ากว่าระหว่าง 1 ม.ค. กับวันนี้ − 60 · ใช้วันตามเวลาไทย', () => {
  const at = (iso: string, round: RoundHour) => {
    const r = rangeForRound(thaiToday(new Date(iso)), round);
    return [formatISO(r.from), formatISO(r.to)];
  };
  for (const round of ['04', '08', '12', '16', '20'] as const) assert.deepEqual(at('2026-12-23T12:00:00+07:00', round), ['2026-12-16', '2026-12-23']);
  assert.deepEqual(at('2026-12-23T23:00:00+07:00', '23'), ['2026-01-01', '2026-12-23']);
  assert.deepEqual(at('2027-01-01T08:00:00+07:00', '08'), ['2026-12-25', '2027-01-01']);
  assert.deepEqual(at('2027-01-01T23:00:00+07:00', '23'), ['2026-11-02', '2027-01-01']);
  assert.deepEqual(at('2027-01-05T08:00:00+07:00', '08'), ['2026-12-29', '2027-01-05']);
  assert.deepEqual(at('2027-01-05T23:00:00+07:00', '23'), ['2026-11-06', '2027-01-05']);
  assert.deepEqual(at('2027-03-01T23:00:00+07:00', '23'), ['2026-12-31', '2027-03-01']); // วันนี้ − 60 ยังเก่ากว่า 1 ม.ค.
  assert.deepEqual(at('2027-03-02T23:00:00+07:00', '23'), ['2027-01-01', '2027-03-02']); // เท่ากันพอดี
  assert.deepEqual(at('2027-03-03T23:00:00+07:00', '23'), ['2027-01-01', '2027-03-03']);
  assert.deepEqual(at('2028-03-01T23:00:00+07:00', '23'), ['2028-01-01', '2028-03-01']); // ปีอธิกสุรทิน
  assert.deepEqual(at('2026-12-31T23:59:59+07:00', '23'), ['2026-01-01', '2026-12-31']); // ยังเป็น 31 ธ.ค. ตามเวลาไทย
  assert.deepEqual(at('2026-12-31T17:00:00Z', '04'), ['2026-12-25', '2027-01-01']); // เที่ยงคืนไทย ขณะที่ UTC ยัง 31 ธ.ค.
});

const REQUESTS: readonly FakeRequest[] = [
  { id: 10000001, created: '2026-02-01T10:00' },
  { id: 10000002, created: '2026-12-15T23:59' }, // วันที่ 8 ก่อนหน้า — นอกช่วงรอบกลางวัน
  { id: 10000003, created: '2026-12-16T00:00' },
  { id: 10000004, created: '2026-12-23T09:00', family: 'IT' },
];
const LOGIN = 'POST /index.php/admin/login_new';
const newStore = () => mkdtemp(path.join(tmpdir(), 'sara-round-'));

type Ran = { code: number; out: string; hits: string[]; folder: string; run: RunRecord | null; manifest: RawManifest | null; csv: string[] };
async function round(
  t: TestContext, dataDir: string, hour: string, at: string, site: Partial<SaraSiteOptions> = {},
  extra: { readonly opts?: Partial<SaraExportOptions>; readonly deps?: SaraExportDeps } = {},
): Promise<Ran> {
  const server = await startSaraSite({ requests: REQUESTS, ...site });
  const lines: string[] = [];
  const spies = (['log', 'error'] as const).map((k) => t.mock.method(console, k, (...a: unknown[]) => { lines.push(a.join(' ')); }));
  let code: number;
  try {
    code = await runSaraExport(
      { reportId: 'all', round: hour, headful: false, json: false, ...extra.opts },
      { now: () => new Date(at), baseUrl: server.url, dataDir, credentials: { username: 'robot@example.com', password: 'secret-pass-123' }, timeoutMs: 6_000, ...extra.deps },
    );
  } finally {
    for (const s of spies) s.mock.restore();
    await server.close();
  }
  const folder = path.join(dataDir, 'sara', 'daily', '2026-12', '2026-12-23');
  const json = <T>(file: string): Promise<T | null> => readFile(path.join(folder, file), 'utf8').then((s) => JSON.parse(s) as T).catch(() => null);
  const csv = (await readdir(folder).catch(() => [])).filter((f) => f.endsWith('.csv')).sort();
  return { code, out: lines.join('\n'), hits: server.hits, folder, run: await json('_run.json'), manifest: await json('_manifest.json'), csv };
}

test('รอบ 12 แล้วรอบ 23: ช่วงตามแผน ได้ฉบับใหม่ทุกรอบ ฉบับเก่ายังอยู่ · รันรอบเดิมซ้ำไม่แตะเว็บ', { timeout: 60_000 }, async (t) => {
  const store = await newStore();
  const noon = await round(t, store, '12', '2026-12-23T12:00:05+07:00');
  assert.equal(noon.code, 0, noon.out);
  assert.equal(noon.hits.filter((h) => h === LOGIN).length, 1);
  const o = noon.run!.reports['list-of-requests@round-12']!;
  assert.deepEqual(o.status === 'ok' ? [o.rows, o.range] : o, [2, { from: '2026-12-16', to: '2026-12-23' }]);
  assert.deepEqual([noon.run!.kind, noon.run!.dataThrough], ['daily', '2026-12-23']);
  const entry = noon.manifest!.files[0]!;
  assert.deepEqual([entry.report, entry.runKind, entry.neverUpload, entry.upload, entry.takenAt], ['list-of-requests', 'daily', true, 'skip', '2026-12-23T12:00:05+07:00']);

  const again = await round(t, store, '12', '2026-12-23T12:30:00+07:00');
  assert.equal(again.code, 0);
  assert.match(again.out, /nothing left to take/);
  assert.deepEqual(again.hits, []);

  const night = await round(t, store, '23', '2026-12-23T23:00:05+07:00');
  assert.equal(night.code, 0, night.out);
  const n = night.run!.reports['list-of-requests@round-23']!;
  assert.deepEqual(n.status === 'ok' ? [n.rows, n.range] : n, [4, { from: '2026-01-01', to: '2026-12-23' }]);
  assert.equal(night.run!.reports['list-of-requests@round-12']!.status, 'ok');
  assert.deepEqual(night.csv, ['sara__20261223T120005+0700__list-of-requests.csv', 'sara__20261223T230005+0700__list-of-requests.csv']);
  assert.equal(night.manifest!.files.length, 2);
  assert.ok((await readdir(path.join(store, 'sara', 'daily'))).includes('latest'));
});

test('เข้าเว็บไม่ได้: บันทึกชนิด network แล้วรันซ้ำที่ :30 สำเร็จ', { timeout: 60_000 }, async (t) => {
  const store = await newStore();
  const down = await round(t, store, '12', '2026-12-23T12:00:00+07:00', {}, { deps: { baseUrl: 'http://127.0.0.1:1' } });
  assert.equal(down.code, 1);
  assert.equal(down.run!.runs[0]!.failure?.kind, 'network');
  const o = down.run!.reports['list-of-requests@round-12']!;
  assert.match(o.status === 'failed' ? o.error : '', /SARA is unreachable/);

  const retry = await round(t, store, '12', '2026-12-23T12:30:00+07:00');
  assert.equal(retry.code, 0, retry.out);
  assert.equal(retry.run!.reports['list-of-requests@round-12']!.status, 'ok');
});

test('login ไม่ผ่าน: รันซ้ำในรอบเดียวกันไม่ login อีก · รอบถัดไปลองใหม่', { timeout: 60_000 }, async (t) => {
  const store = await newStore();
  const wrong = await round(t, store, '12', '2026-12-23T12:00:00+07:00', { login: { status: 401, result_code: 102 } });
  assert.equal(wrong.code, 1);
  assert.equal(wrong.run!.runs[0]!.failure?.kind, 'login');

  const retry = await round(t, store, '12', '2026-12-23T12:30:00+07:00');
  assert.match(retry.out, /login already failed in this round/);
  assert.deepEqual(retry.hits, []);
  assert.equal(retry.run!.reports['list-of-requests@round-12']!.status, 'failed');

  const next = await round(t, store, '16', '2026-12-23T16:00:00+07:00');
  assert.equal(next.code, 0, next.out);
});

test('login ไม่สำเร็จเพราะเน็ตหรือเว็บล่ม (ไม่ใช่ถูกปฏิเสธ): รันซ้ำที่ :30 ลองใหม่ได้', { timeout: 60_000 }, async (t) => {
  for (const site of [{ loginHangs: true }, { login: { status: 503, result_code: 0 } }]) {
    const store = await newStore();
    const first = await round(t, store, '12', '2026-12-23T12:00:00+07:00', site, { deps: { timeoutMs: 2_000 } });
    assert.equal(first.code, 1, first.out);
    assert.notEqual(first.run!.runs[0]!.failure?.kind, 'login', first.out);
    const retry = await round(t, store, '12', '2026-12-23T12:30:00+07:00');
    assert.equal(retry.code, 0, retry.out);
    assert.equal(retry.run!.reports['list-of-requests@round-12']!.status, 'ok', retry.out);
  }
});

test('ใบหนึ่งล้มไม่หยุดใบอื่น (exit 2) ใน login เดียว · รันซ้ำทำเฉพาะใบที่ล้ม', { timeout: 60_000 }, async (t) => {
  const store = await newStore();
  let calls = 0;
  const broken = { id: 'broken', fetch: async () => { calls++; throw new Error('this report is broken'); } };
  const first = await round(t, store, '12', '2026-12-23T12:00:00+07:00', {}, { deps: { reports: [broken, ...REPORTS] } });
  assert.equal(first.code, 2, first.out);
  assert.equal(first.hits.filter((h) => h === LOGIN).length, 1);
  assert.deepEqual(Object.entries(first.run!.reports).map(([id, o]) => [id, o.status]), [['broken@round-12', 'failed'], ['list-of-requests@round-12', 'ok']]);

  const retry = await round(t, store, '12', '2026-12-23T12:30:00+07:00', {}, { deps: { reports: [broken, ...REPORTS] } });
  assert.equal(retry.code, 1); // ทุกใบที่รันในครั้งนี้ล้ม
  assert.equal(calls, 2);
  assert.equal(retry.csv.length, 1);
});

test('รอบที่รันไม่ได้: ไม่แตะเว็บ', async (t) => {
  for (const [hour, at, opts, code, message] of [
    ['12', '2026-12-23T14:00:00+07:00', {}, 0, /round 12 only runs between 12:00 and 14:00/],
    ['05', '2026-12-23T05:00:00+07:00', {}, 1, /--round must be one of 04, 08/],
    ['12', '2026-12-23T12:00:00+07:00', { reportId: 'list-of-requests' }, 1, /--round takes --report all/],
    ['12', '2026-12-23T12:00:00+07:00', { from: '01/12/2026', to: '02/12/2026' }, 1, /--round cannot be combined with --from.*--to/],
    ['12', '2026-12-23T12:00:00+07:00', { daily: true }, 1, /--daily cannot be used with --site sara/],
  ] as const) {
    const r = await round(t, await newStore(), hour, at, {}, { opts });
    assert.equal(r.code, code, r.out);
    assert.match(r.out, message);
    assert.deepEqual(r.hits, []);
    assert.equal(r.run, null);
  }
});

test('_run.json ของวันนี้เสีย: หยุดก่อน login ไม่เขียนทับ', async (t) => {
  const store = await newStore();
  await round(t, store, '12', '2026-12-23T12:00:00+07:00', {}, { deps: { baseUrl: 'http://127.0.0.1:1' } });
  const file = path.join(store, 'sara', 'daily', '2026-12', '2026-12-23', '_run.json');
  await writeFile(file, '{broken');
  const r = await round(t, store, '12', '2026-12-23T12:30:00+07:00');
  assert.equal(r.code, 1);
  assert.match(r.out, /could not read .*_run\.json/);
  assert.deepEqual(r.hits, []);
  assert.equal(await readFile(file, 'utf8'), '{broken');
});

test('ผลที่ส่งต่อให้ Discord: ครั้งแรก/รันซ้ำ จำนวนใบ และคำขอที่ถูกบล็อก · ไม่มีงานเหลือ = ไม่เรียก', { timeout: 60_000 }, async (t) => {
  const store = await newStore();
  const calls: SaraRoundDone[] = [];
  let broken = true;
  const second: SaraReport = { id: 'second', fetch: async () => { if (broken) throw new Error('page changed'); return null; } };
  const extra = { opts: { onRoundDone: (r: SaraRoundDone) => { calls.push(r); } }, deps: { reports: [...REPORTS, second] } };
  await round(t, store, '12', '2026-12-23T12:00:05+07:00', {}, extra);
  broken = false;
  await round(t, store, '12', '2026-12-23T12:30:05+07:00', {}, extra);
  await round(t, store, '12', '2026-12-23T12:40:05+07:00', {}, extra);
  assert.deepEqual(calls.map(({ firstRun, total, failed }) => ({ firstRun, total, failed })), [{ firstRun: true, total: 2, failed: 1 }, { firstRun: false, total: 1, failed: 0 }]);
  assert.ok(calls[0]!.blockedRequests.includes('POST /index.php/logging')); // หน้าจำลองส่งเองตอนเปิดหน้ารายงาน · เป็น path ล้วน ไม่มีคำนำหน้าของคำเตือน
});
