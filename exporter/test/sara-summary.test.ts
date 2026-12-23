import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { formatISO } from '../src/core/order.ts';
import type { RawManifest } from '../src/core/raw-manifest.ts';
import type { RunRecord } from '../src/core/run-record.ts';
import { thaiToday } from '../src/core/thai-time.ts';
import { runSaraExport, type SaraExportOptions } from '../src/sites/sara/export.ts';
import { SUMMARY_TABLES } from '../src/sites/sara/reports/summary-tables.ts';
import { rangeForRound } from '../src/sites/sara/round-range.ts';
import { FAKE_STAFF, startSaraSite, type FakeRequest, type SaraSiteOptions } from './_sara-site.ts';

/** exporter-sara ใบ 07: ตารางสรุป 6 ใบ (รอบ 23 หรือสั่งทีละใบ) กับเว็บจำลองและ Chromium จริง */

const REQUESTS: readonly FakeRequest[] = [
  { id: 10000001, created: '2026-02-01T10:00', family: 'IT', workFamily: 'Network' },
  { id: 10000002, created: '2026-12-15T23:59' },
  { id: 10000003, created: '2026-12-23T09:00', open: true },
];
const SUMMARY_IDS = ['request-families', 'requestors', 'owners', 'locations', 'request-titles', 'work-families'];

async function run(t: TestContext, dataDir: string, at: string, opts: Partial<SaraExportOptions>, site: Partial<SaraSiteOptions> = {}) {
  const server = await startSaraSite({ requests: REQUESTS, dataDelayMs: 50, ...site });
  const lines: string[] = [];
  const spies = (['log', 'error'] as const).map((k) => t.mock.method(console, k, (...a: unknown[]) => { lines.push(a.join(' ')); }));
  let code: number;
  try {
    code = await runSaraExport(
      { reportId: 'all', headful: false, json: false, ...opts },
      { now: () => new Date(at), baseUrl: server.url, dataDir, credentials: { username: 'robot@example.com', password: 'secret-pass-123' }, timeoutMs: 6_000 },
    );
  } finally {
    for (const s of spies) s.mock.restore();
    await server.close();
  }
  const root = path.join(dataDir, 'sara', opts.round === undefined ? 'backfill' : path.join('daily', '2026-12'));
  const folder = path.join(root, (await readdir(root)).sort().at(-1)!);
  const json = async <T>(file: string): Promise<T> => JSON.parse(await readFile(path.join(folder, file), 'utf8')) as T;
  const reports = (await json<RunRecord>('_run.json')).reports;
  const files = await readdir(folder);
  return { code, out: lines.join('\n'), reports, files, manifest: files.includes('_manifest.json') ? (await json<RawManifest>('_manifest.json')).files : [] };
}
const newStore = () => mkdtemp(path.join(tmpdir(), 'sara-summary-'));
const one = async (t: TestContext, reportId: string, from: string, to: string, site: Partial<SaraSiteOptions> = {}) => {
  const r = await run(t, await newStore(), '2026-12-23T12:00:00+07:00', { reportId, from, to }, site);
  const o = r.reports[reportId]!;
  return { ...r, o, error: o.status === 'failed' ? o.error : '' };
};

test('ช่วงของตารางสรุป = 1 ม.ค. ถึงวันนี้เสมอ ไม่ย้อน 60 วัน', () => {
  const at = (iso: string) => { const r = rangeForRound(thaiToday(new Date(iso)), '23', 'this-year'); return [formatISO(r.from), formatISO(r.to)]; };
  assert.deepEqual(at('2026-12-23T23:00:00+07:00'), ['2026-01-01', '2026-12-23']);
  assert.deepEqual(at('2027-01-05T23:00:00+07:00'), ['2027-01-01', '2027-01-05']);
});

test('รอบ 23 ได้ตารางสรุปครบ 6 ใบ ไฟล์เข้าคลังพร้อม manifest · รอบ 20 ไม่มีตารางสรุป', { timeout: 90_000 }, async (t) => {
  assert.deepEqual(SUMMARY_TABLES.map((s) => s.id), SUMMARY_IDS);
  const store = await newStore();
  const evening = await run(t, store, '2026-12-23T20:00:05+07:00', { round: '20' });
  assert.deepEqual(Object.keys(evening.reports), ['list-of-requests@round-20', 'checklist@round-20', 'sla@round-20'], evening.out);

  const night = await run(t, store, '2026-12-23T23:00:05+07:00', { round: '23' });
  assert.equal(night.code, 0, night.out);
  const rows = Object.fromEntries(Object.entries(night.reports).filter(([id]) => id.endsWith('@round-23')).map(([id, o]) => [id.split('@')[0], o.status === 'ok' ? o.rows : o.error]));
  assert.deepEqual(rows, { 'list-of-requests': 3, checklist: 0, sla: 0, 'request-families': 2, requestors: 1, owners: 1, locations: 1, 'request-titles': 3, 'work-families': 1 });
  const entry = night.manifest.find((e) => e.report === 'owners')!;
  assert.deepEqual(
    [entry.file, entry.family, entry.neverUpload, entry.range, entry.actualRange, entry.sourceName, entry.rows],
    ['sara__20261223T230005+0700__owners.xlsx', 'picture', true, { from: '2026-01-01', to: '2026-12-23' }, null, 'Top_Owners.xlsx', 1],
  );
  assert.equal(night.files.filter((f) => f.endsWith('.xlsx')).length, 6);
  assert.doesNotMatch(night.out, new RegExp(FAKE_STAFF));
});

test('สั่งทีละใบแบบระบุช่วง: สลับตารางถูกใบ · ไม่มีแถว (ไม่มีงานปิด / ไม่มี Work Family / ช่วงว่าง) = ว่าง ไม่มีไฟล์', { timeout: 90_000 }, async (t) => {
  const work = await one(t, 'work-families', '01/01/2026', '23/12/2026');
  assert.equal(work.code, 0, work.out);
  assert.equal(work.manifest[0]!.sourceName, 'Top_Work_Families.xlsx');
  for (const [id, from, to] of [['owners', '23/12/2026', '23/12/2026'], ['work-families', '15/12/2026', '15/12/2026'], ['locations', '01/03/2026', '02/03/2026']] as const) {
    const r = await one(t, id, from, to);
    assert.deepEqual([r.code, r.o.status === 'ok' ? [r.o.rows, r.o.files] : r.o, r.manifest], [0, [0, []], []], id);
  }
});

test('ไฟล์ผิดไม่เข้าคลัง: ผลรวมไม่เท่า · หัวตารางเปลี่ยน · ตัวสลับไม่ทำงาน · ข้อความไม่มีชื่อคน', { timeout: 90_000 }, async (t) => {
  for (const [id, summaryFault, message] of [
    ['request-titles', 'missing-row', /adds up to 2, the page has 3/],
    ['requestors', 'other-header', /column 1 of the header is not "Requestor\\nName"/],
    ['work-families', 'switch-stuck', /Top_Request_Titles\.xlsx.*Top_Work_Families\.xlsx/],
  ] as const) {
    const r = await one(t, id, '01/01/2026', '23/12/2026', { summaryFault });
    assert.equal(r.code, 1, r.out);
    assert.match(r.error, message);
    assert.deepEqual(r.files.filter((f) => f.endsWith('.xlsx')), []);
    assert.doesNotMatch(r.out + r.error, new RegExp(FAKE_STAFF));
  }
});

test('รายการคำขอไม่มีช่อง Work Family แล้ว = ล้ม ไม่ใช่ "ว่าง"', { timeout: 60_000 }, async (t) => {
  const r = await one(t, 'work-families', '01/01/2026', '23/12/2026', { noWorkFamilyField: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.error, /no longer says which requests are closed or have a work family/);
});
