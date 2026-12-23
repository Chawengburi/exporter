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
import { startSaraSite, type FakeRequest, type SaraSiteOptions } from './_sara-site.ts';

/** exporter-sara ใบ 09: ช่วงวันที่ที่เริ่มในปีก่อน — เว็บรับหรือไม่รับยังไม่รู้จนถึง 1 ม.ค. 2027 จึงต้องรอดทั้งสองแบบ */

const OLD: readonly FakeRequest[] = [{ id: 1, created: '2026-11-20T10:00' }, { id: 2, created: '2026-12-30T10:00' }];
const NEW: readonly FakeRequest[] = [{ id: 3, created: '2027-01-01T09:00' }, { id: 4, created: '2027-01-05T07:00' }];
const LIST = 'list-of-requests';

async function run(t: TestContext, at: string, site: SaraSiteOptions, opts: Partial<SaraExportOptions>) {
  const server = await startSaraSite({ dataDelayMs: 50, ...site });
  const dataDir = await mkdtemp(path.join(tmpdir(), 'sara-new-year-'));
  const lines: string[] = [];
  const spies = (['log', 'error'] as const).map((k) => t.mock.method(console, k, (...a: unknown[]) => { lines.push(a.join(' ')); }));
  const notices: SaraNotices[] = [];
  let code: number;
  try {
    code = await runSaraExport(
      { reportId: 'all', headful: false, json: false, onNotices: (n) => { notices.push(n); }, ...opts },
      { now: () => new Date(at), baseUrl: server.url, dataDir, credentials: { username: 'robot@example.com', password: 'secret-pass-123' }, timeoutMs: 3_000, reports: REPORTS.slice(0, 1) },
    );
  } finally {
    for (const s of spies) s.mock.restore();
    await server.close();
  }
  const root = path.join(dataDir, 'sara', opts.round === undefined ? 'backfill' : path.join('daily', '2027-01'));
  const folder = path.join(root, (await readdir(root))[0]!);
  const record = JSON.parse(await readFile(path.join(folder, '_run.json'), 'utf8')) as RunRecord;
  const manifest = await readFile(path.join(folder, '_manifest.json'), 'utf8').then((s) => (JSON.parse(s) as RawManifest).files, () => []);
  const o = Object.values(record.reports)[0]!;
  return { code, out: lines.join('\n'), o, error: o.status === 'failed' ? o.error : '', file: manifest[0], warnings: record.runs[0]!.warnings ?? [], shortened: notices[0]?.shortened ?? null };
}
const FIFTH = '2027-01-05T08:00:05+07:00'; // รอบ 08: 29 ธ.ค. ถึง 5 ม.ค.

test('เว็บรับวันที่ของปีเก่า: ช่วงเต็ม ไม่มีคำเตือน', { timeout: 60_000 }, async (t) => {
  const r = await run(t, FIFTH, { requests: [...OLD, ...NEW], year: 2027, firstDate: '2026-01-01' }, { round: '08' });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([r.file!.range, r.file!.requestedRange, r.file!.rows], [{ from: '2026-12-29', to: '2027-01-05' }, undefined, 3]);
  assert.deepEqual([r.warnings.filter((w) => /asked/.test(w)), r.shortened], [[], null]);
});

test('เว็บไม่รับ: เริ่มวันแรกที่เว็บรับ สำเร็จพร้อมคำเตือน · manifest มีทั้งช่วงที่ขอและช่วงที่ได้', { timeout: 60_000 }, async (t) => {
  for (const [round, at, from] of [['08', FIFTH, '2026-12-29'], ['23', '2027-01-05T23:00:05+07:00', '2026-11-06']] as const) {
    const r = await run(t, at, { requests: NEW, year: 2027 }, { round });
    assert.equal(r.code, 0, r.out);
    const got = { from: '2027-01-01', to: '2027-01-05' };
    assert.deepEqual([r.file!.range, r.file!.requestedRange, r.file!.rows], [got, { from, to: '2027-01-05' }, 2]);
    assert.deepEqual(r.o.status === 'ok' ? [r.o.range, r.o.requestedRange] : r.o, [got, { from, to: '2027-01-05' }]);
    assert.match(r.warnings.join(), new RegExp(`asked for requests from ${from}, the site only gives them from 2027-01-01`));
    assert.deepEqual(r.shortened, { askedFrom: from, from: '2027-01-01' });
  }
});

test('ช่องวันที่รับปีเก่าแต่รายการมีแค่ปีนี้: นับว่าช่วงสั้นลงเหมือนกัน ไม่อ้างว่าได้ช่วงเต็ม', { timeout: 60_000 }, async (t) => {
  const r = await run(t, FIFTH, { requests: NEW, year: 2027, firstDate: '2026-01-01' }, { round: '08' });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.file!.range.from, '2027-01-01');
  assert.deepEqual(r.shortened, { askedFrom: '2026-12-29', from: '2027-01-01' });
});

test('รายการว่างทั้งชุด: 1–3 ม.ค. = ว่าง · หลังจากนั้น หรือการ์ดยังมียอด = ล้ม', { timeout: 60_000 }, async (t) => {
  const site = { requests: [], year: 2027 };
  const first = await run(t, '2027-01-01T08:00:05+07:00', site, { round: '08' });
  assert.deepEqual([first.code, first.o.status === 'ok' ? [first.o.rows, first.o.range.from] : first.o], [0, [0, '2027-01-01']], first.out);
  // ช่องวันที่ยังรับปีเก่า = รายการต้องมีงานปีเก่า ว่างทั้งชุดจึงผิดปกติ
  assert.match((await run(t, '2027-01-01T08:00:05+07:00', { ...site, firstDate: '2026-01-01' }, { round: '08' })).error, /no requests at all/);
  assert.match((await run(t, '2027-01-01T08:00:05+07:00', { ...site, noCards: true }, { round: '08' })).error, /total cards of the Report page were not found/);
  assert.match((await run(t, '2027-01-04T08:00:05+07:00', site, { round: '08' })).error, /no requests at all/);
  assert.match((await run(t, '2027-01-01T08:00:05+07:00', { ...site, cardOffset: 7 }, { round: '08' })).error, /the page shows 7 requests/);
});

test('วันที่ไม่ตรงแบบอื่นยังล้ม: ทั้งช่วงอยู่ในปีที่เว็บไม่รับ · from ของปีนี้ถูกทิ้ง', { timeout: 60_000 }, async (t) => {
  const lastYear = await run(t, FIFTH, { requests: NEW, year: 2027 }, { from: '01/01/2026', to: '31/12/2026' });
  assert.equal(lastYear.code, 1);
  assert.match(lastYear.error, /only gives requests from 2027-01-01, nothing in 2026-01-01 to 2026-12-31/);
  const thisYear = await run(t, FIFTH, { requests: NEW, year: 2027, firstDate: '2027-01-03' }, { from: '02/01/2027', to: '05/01/2027' });
  assert.match(thisYear.error, /the "from" date was not accepted/);
  const lateStart = await run(t, FIFTH, { requests: NEW, year: 2027, firstDate: '2027-01-03' }, { round: '08' }); // เริ่มหลัง 1 ม.ค. = ไม่ใช่กรณีข้ามปี
  assert.match(lateStart.error, /the "from" date was not accepted/);
});

test('ขอย้อนไกลกว่าวันแรกของเว็บ: ได้ปีก่อนเท่าที่มี หรือเริ่ม 1 ม.ค. ถ้ารายการไม่มีงานปีก่อน', { timeout: 60_000 }, async (t) => {
  const opts = { from: '01/12/2025', to: '05/01/2027' };
  const some = await run(t, FIFTH, { requests: [...OLD, ...NEW], year: 2027, firstDate: '2026-01-01' }, opts);
  assert.deepEqual([some.file!.range.from, some.file!.rows], ['2026-01-01', 4], some.out);
  const none = await run(t, FIFTH, { requests: NEW, year: 2027, firstDate: '2026-01-01' }, opts);
  assert.deepEqual([none.file!.range.from, none.file!.requestedRange!.from], ['2027-01-01', '2025-12-01'], none.out);
});

test('Discord: แจ้งช่วงที่สั้นลงครั้งเดียวต่อปี แม้บันทึกการส่งถูกตัดของเก่า', async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'sara-new-year-'));
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: { body: string }) => { sent.push(init.body); return new Response(null, { status: 204 }); });
  const envFile = path.join(dataDir, 'on.env');
  await writeFile(envFile, 'DISCORD_WEBHOOK_URL_EXPORT=https://discord.com/api/webhooks/1/abc\n');
  const send = (at: string) => notifySara({ round: undefined, blockedRequests: [], shortened: { askedFrom: '2026-12-27', from: `${at.slice(0, 4)}-01-01` }, startedAt: new Date(at), dataDir, envFile });
  // สั่งเองย้อนไกลกว่าที่เว็บมี แต่ยังได้งานปีก่อน: ไม่แจ้ง และไม่กินโควตาของปี
  await notifySara({ round: undefined, blockedRequests: [], shortened: { askedFrom: '2025-12-01', from: '2026-01-01' }, startedAt: new Date('2027-01-01T07:00:00+07:00'), dataDir, envFile });
  assert.equal(sent.length, 0);
  await send('2027-01-01T08:00:00+07:00');
  await send('2027-01-01T12:00:00+07:00');
  await writeNotifyLog(dataDir, { sent: { other: '2027-06-01T00:00:00Z' } }, new Date('2027-06-01T00:00:00Z'));
  assert.equal(Object.keys((await readNotifyLog(dataDir)).sent).length, 2);
  await send('2027-06-02T12:00:00+07:00');
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /SARA/);
  assert.match(sent[0]!, /2026-12-27.*2027-01-01/);
  await send('2028-01-01T08:00:00+07:00');
  assert.equal(sent.length, 2);
});
