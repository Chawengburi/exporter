import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { readNotifyLog, writeNotifyLog } from '../src/core/discord.ts';
import type { RawManifest } from '../src/core/raw-manifest.ts';
import type { RunRecord } from '../src/core/run-record.ts';
import { notifySara } from '../src/notify.ts';
import { runSaraExport, type SaraExportOptions, type SaraNotices } from '../src/sites/sara/export.ts';
import { REPORTS } from '../src/sites/sara/fetch-report.ts';
import { countUnconfirmedRows } from '../src/sites/sara/verify.ts';
import { FAKE_STAFF, startSaraSite, type FakeRequest, type SaraSiteOptions } from './_sara-site.ts';

/** exporter-sara ใบ 08: Checklist และ SLA — วันนี้ว่างทั้งคู่ วันที่เริ่มมีข้อมูลต้องไม่เสียไฟล์และมีคนรู้ */

const NOON = '2026-12-23T12:00:05+07:00'; // รอบ 12: 16 ถึง 23 ธ.ค.
const PLAIN: readonly FakeRequest[] = [{ id: 1, created: '2026-12-20T10:00' }];
const WITH_SLA: readonly FakeRequest[] = [
  ...PLAIN,
  { id: 2, created: '2026-12-15T23:59', sla: true }, // ก่อนช่วง
  { id: 3, created: '2026-12-16T00:00', sla: true },
  { id: 4, created: '2026-12-23T08:00', sla: true },
  { id: 5, created: '2026-12-22T08:00', sla: true, open: true }, // ยังไม่ปิด = ไม่อยู่ในรายงาน
];
const DEFECTS = [{ closed: '2026-12-15T23:59' }, { closed: '2026-12-16T00:00' }, { closed: '2026-12-22T09:00' }, {}];

async function run(t: TestContext, site: Partial<SaraSiteOptions>, opts: Partial<SaraExportOptions> = { round: '12' }, at = NOON) {
  const server = await startSaraSite({ requests: PLAIN, dataDelayMs: 300, ...site });
  const dataDir = await mkdtemp(path.join(tmpdir(), 'sara-checklist-sla-'));
  const lines: string[] = [];
  const spies = (['log', 'error'] as const).map((k) => t.mock.method(console, k, (...a: unknown[]) => { lines.push(a.join(' ')); }));
  const notices: SaraNotices[] = [];
  let code: number;
  try {
    code = await runSaraExport(
      { reportId: 'all', headful: false, json: false, onNotices: (n) => { notices.push(n); }, ...opts },
      { now: () => new Date(at), baseUrl: server.url, dataDir, credentials: { username: 'robot@example.com', password: 'secret-pass-123' }, timeoutMs: 3_000, reports: REPORTS.filter((r) => r.id === 'checklist' || r.id === 'sla') },
    );
  } finally {
    for (const s of spies) s.mock.restore();
    await server.close();
  }
  const root = path.join(dataDir, 'sara', opts.round === undefined ? 'backfill' : path.join('daily', at.slice(0, 7)));
  const folder = path.join(root, (await readdir(root))[0]!);
  const record = JSON.parse(await readFile(path.join(folder, '_run.json'), 'utf8')) as RunRecord;
  const manifest = await readFile(path.join(folder, '_manifest.json'), 'utf8').then((s) => (JSON.parse(s) as RawManifest).files, () => []);
  const outcome = (id: string) => record.reports[opts.round === undefined ? id : `${id}@round-${opts.round}`]!;
  const error = (id: string) => { const o = outcome(id); return o.status === 'failed' ? o.error : ''; };
  return { code, out: lines.join('\n'), outcome, error, manifest, folder, warnings: record.runs[0]!.warnings ?? [], notices };
}

test('ทั้งสองใบอยู่ในทุกรอบ ช่วงเดียวกับ List of Requests', () => {
  for (const id of ['checklist', 'sla']) {
    const r = REPORTS.find((x) => x.id === id)!;
    assert.deepEqual([r.rounds, r.rangeRule], [undefined, undefined], id);
  }
});

test('ไม่มีข้อมูล: บันทึกว่าว่าง ไม่ล้ม ไม่มีไฟล์ ไม่แจ้ง', { timeout: 60_000 }, async (t) => {
  for (const site of [{}, { defects: [] }, { defects: [{ closed: '2026-12-15T23:59' }, {}], requests: [WITH_SLA[1]!, WITH_SLA[4]!] }]) {
    const r = await run(t, site);
    assert.equal(r.code, 0, r.out);
    for (const id of ['checklist', 'sla']) {
      const o = r.outcome(id);
      assert.deepEqual(o.status === 'ok' ? [o.rows, o.files, o.range] : o, [0, [], { from: '2026-12-16', to: '2026-12-23' }], id);
    }
    assert.deepEqual([r.manifest, r.notices.flatMap((n) => n.unconfirmedHeaders), r.warnings.filter((w) => /columns/.test(w))], [[], [], []]);
  }
});

test('เริ่มมีข้อมูล: เก็บไฟล์ตามเดิมพร้อมธง เตือน และบอกให้แจ้ง · ไม่มีชื่อพนักงานในข้อความ', { timeout: 60_000 }, async (t) => {
  const r = await run(t, { requests: WITH_SLA, defects: DEFECTS });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.manifest.map((f) => [f.report, f.rows, f.headerUnconfirmed, f.neverUpload, f.sourceName]), [
    ['checklist', 2, true, true, 'SARA_LIST_OF_DEFECTS.csv'], ['sla', 2, true, true, 'SARA_EXPORT_REPORT.csv'],
  ]);
  assert.match(r.manifest[0]!.filterNote, /closed/);
  assert.match(await readFile(path.join(r.folder, r.manifest[1]!.file), 'utf8'), /^\uFEFFOwner Name,Request Family/);
  assert.deepEqual(r.notices.map((n) => n.unconfirmedHeaders), [['checklist', 'sla']]);
  assert.equal(r.warnings.filter((w) => /columns of this file have never been checked/.test(w)).length, 2);
  assert.ok(!r.out.includes(FAKE_STAFF));
});

test('แยก "ว่าง" จาก "เว็บผิดปกติ": API ล้ม ช่องหาย มี checklist แต่ไม่มี task หรือหน้าไม่แสดงแถว = ล้ม', { timeout: 90_000 }, async (t) => {
  assert.match((await run(t, { defects: DEFECTS, checklistFails: 'tasks' })).error('checklist'), /list of checklist tasks did not load/);
  assert.match((await run(t, { defects: DEFECTS, checklistFails: 'defects' })).error('checklist'), /list of checklist defects did not load/);
  assert.match((await run(t, { defects: DEFECTS, noChecklistTasks: true })).error('checklist'), /1 checklists but gave no tasks/);
  assert.match((await run(t, { noSlaField: true })).error('sla'), /no longer says which requests have an SLA/);
  const hidden = await run(t, { requests: WITH_SLA, defects: DEFECTS, neverShowsRows: true });
  for (const id of ['checklist', 'sla']) assert.match(hidden.error(id), /the table has 0 pages, the data the page loaded has 2 rows/);
});

test('ไฟล์แรกไม่หายแม้จำนวนแถวไม่ตรงหรืออ่านเป็นตารางไม่ได้: เก็บไว้ เตือน และยังแจ้ง', { timeout: 60_000 }, async (t) => {
  const short = await run(t, { requests: WITH_SLA, defects: DEFECTS, dropLastRow: true });
  assert.equal(short.code, 0, short.out);
  assert.deepEqual(short.manifest.map((f) => [f.report, f.rows, f.headerUnconfirmed]), [['checklist', 1, true], ['sla', 1, true]]);
  assert.equal(short.warnings.filter((w) => /the file has 1 rows, the page has 2/.test(w)).length, 2);
  assert.deepEqual(short.notices.map((n) => n.unconfirmedHeaders), [['checklist', 'sla']]);
  const broken = countUnconfirmedRows('a,b\n"never closed,x', 3);
  assert.equal(broken.rows, 3);
  assert.match(broken.warning!, /cannot be read as a table/);
});

test('ต้นปี: checklist ที่ว่างไม่ทำให้ช่วงดูสั้นลง ถ้าช่องวันที่รับปีเก่า · ไม่รับ = สั้นลงเหมือนใบอื่น', { timeout: 60_000 }, async (t) => {
  const at = '2027-01-05T08:00:05+07:00';
  const requests = [{ id: 1, created: '2026-12-30T10:00' }, { id: 2, created: '2027-01-02T10:00' }];
  const full = (await run(t, { requests, year: 2027, firstDate: '2026-01-01' }, { round: '08' }, at)).outcome('checklist');
  assert.deepEqual(full.status === 'ok' ? [full.range.from, full.requestedRange] : full, ['2026-12-29', undefined]);
  const cut = (await run(t, { requests: requests.slice(1), year: 2027 }, { round: '08' }, at)).outcome('checklist');
  assert.deepEqual(cut.status === 'ok' ? [cut.range.from, cut.requestedRange?.from] : cut, ['2027-01-01', '2026-12-29']);
});

test('Discord: ครั้งเดียวต่อรายงานตลอดไป แม้บันทึกการส่งถูกตัดของเก่า', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'sara-checklist-sla-'));
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: { body: string }) => { sent.push(init.body); return new Response(null, { status: 204 }); });
  const envFile = path.join(dataDir, 'on.env');
  await writeFile(envFile, 'DISCORD_WEBHOOK_URL_EXPORT=https://discord.com/api/webhooks/1/abc\n');
  const send = (at: string, unconfirmedHeaders: string[]) => notifySara({ round: undefined, blockedRequests: [], unconfirmedHeaders, startedAt: new Date(at), dataDir, envFile });
  await send('2027-02-01T08:00:00+07:00', ['sla']);
  await send('2027-02-01T12:00:00+07:00', ['sla']);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /SARA: first data in sla/);
  await writeNotifyLog(dataDir, await readNotifyLog(dataDir), new Date('2029-02-01T00:00:00Z'));
  await send('2029-02-01T12:00:00+07:00', ['checklist', 'sla']);
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /first data in checklist/);
});
