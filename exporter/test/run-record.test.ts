import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  currentBaselineFor,
  exitCodeFor,
  findOutcomeForFile,
  isLoginFailureReason,
  loginFailureReason,
  readRunRecord,
  recordRun,
  type ReportOutcome,
} from '../src/core/run-record.ts';
import { RAW_MANIFEST, publishRawFiles, recordPublished, recordUploaded, type RawFileEntry, type RawManifest } from '../src/core/raw-manifest.ts';

const ok = (report: string, rows = 3): ReportOutcome => ({
  report,
  status: 'ok',
  rows,
  range: { from: '2026-10-05', to: '2026-10-07' },
  actualRange: { from: '2026-10-05', to: '2026-10-07' },
  files: [{ file: `2026-10-05_2026-10-07__${report}.csv`, rows, sha256: 'ab'.repeat(32) }],
  attempts: 1,
});
const failed = (report: string, error = 'Timeout 60000ms exceeded'): ReportOutcome => ({
  report,
  status: 'failed',
  error,
  attempts: 1,
});

async function dayFolder(): Promise<{ kindDir: string; folder: string }> {
  const kindDir = path.join(await mkdtemp(path.join(tmpdir(), 'run-record-')), 'daily');
  return { kindDir, folder: path.join(kindDir, '2026-10', '2026-10-07') };
}

const BASE = {
  site: 'hoteltime' as const,
  kind: 'daily' as const,
  dataThrough: '2026-10-07',
  startedAt: new Date('2026-10-07T05:00:00Z'),
  finishedAt: new Date('2026-10-07T05:03:00Z'),
};

test('exit code: ผ่านหมด = 0, ผ่านบางใบ = 2, ไม่ได้อะไรเลย = 1', () => {
  assert.equal(exitCodeFor([ok('a'), ok('b')]), 0);
  assert.equal(exitCodeFor([ok('a'), failed('b')]), 2);
  assert.equal(exitCodeFor([failed('a'), failed('b')]), 1);
});

test('exit code: ไม่มีใบไหนต้องรันเลย (ข้ามหมด) = 0 — ไม่มีอะไรล้ม', () => {
  assert.equal(exitCodeFor([]), 0);
});

test('บันทึก _run.json และ _summary.txt ที่มีทุกรายงานของรอบ', async () => {
  const { kindDir, folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals', 2), failed('housekeeping')], latest: path.join(kindDir, 'latest') });

  const record = await readRunRecord(folder);
  assert.equal(record?.reports['arrivals']?.status, 'ok');
  assert.equal(record?.reports['housekeeping']?.status, 'failed');

  const summary = await readFile(path.join(folder, '_summary.txt'), 'utf8');
  assert.match(summary, /✔ arrivals/);
  assert.match(summary, /✘ housekeeping/);
  assert.match(summary, /Timeout 60000ms exceeded/);
  assert.match(summary, /passed 1\/2/);
});

test('รันซ้ำในโฟลเดอร์เดิมรวมผลกับรอบก่อน — ใบที่รันใหม่แทนผลเดิม ใบอื่นคงเดิม', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals'), failed('housekeeping')] });
  await recordRun(folder, {
    ...BASE,
    startedAt: new Date('2026-10-07T08:00:00Z'),
    finishedAt: new Date('2026-10-07T08:01:00Z'),
    outcomes: [ok('housekeeping', 40)],
  });

  const record = await readRunRecord(folder);
  assert.equal(record?.reports['arrivals']?.status, 'ok');
  assert.equal(record?.reports['housekeeping']?.status, 'ok');
  assert.equal(record?.runs.length, 2);
  assert.match(await readFile(path.join(folder, '_summary.txt'), 'utf8'), /passed 2\/2/);
});

test('latest ชี้โฟลเดอร์ของรอบที่ผ่านอย่างน้อยหนึ่งใบ (path แบบ relative)', async () => {
  const { kindDir, folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals'), failed('housekeeping')], latest: path.join(kindDir, 'latest') });
  assert.equal(await readlink(path.join(kindDir, 'latest')), path.join('2026-10', '2026-10-07'));
});

test('latest ไม่ถูกสร้างหรือเลื่อนไปที่รอบที่ไม่ได้อะไรเลย', async () => {
  const { kindDir, folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [failed('arrivals')], latest: path.join(kindDir, 'latest') });
  assert.equal(existsSync(path.join(kindDir, 'latest')), false);

  const earlier = path.join(kindDir, '2026-10', '2026-10-06');
  await recordRun(earlier, { ...BASE, dataThrough: '2026-10-06', outcomes: [ok('arrivals')], latest: path.join(kindDir, 'latest') });
  await recordRun(folder, { ...BASE, outcomes: [failed('arrivals')], latest: path.join(kindDir, 'latest') });
  assert.equal(await readlink(path.join(kindDir, 'latest')), path.join('2026-10', '2026-10-06'));
});

test('ยังไม่มีบันทึกในโฟลเดอร์ → อ่านได้ null', async () => {
  const { folder } = await dayFolder();
  assert.equal(await readRunRecord(folder), null);
});

test('รันรายงานใบเดียวซ้ำไม่ล้างรายการที่ข้ามไว้ของรอบก่อน', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals')], skipped: [{ report: 'housekeeping', reason: 'ทดสอบ' }] });
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals')], skipped: [] });
  assert.deepEqual((await readRunRecord(folder))?.skipped, [{ report: 'housekeeping', reason: 'ทดสอบ' }]);
});

test('ใบที่เคยข้ามแล้วรอบนี้รันจริง ไม่ค้างอยู่ในรายการที่ข้าม', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals')], skipped: [{ report: 'housekeeping', reason: 'ทดสอบ' }] });
  await recordRun(folder, { ...BASE, outcomes: [ok('housekeeping')] });
  assert.deepEqual((await readRunRecord(folder))?.skipped, []);
});

test('🔴 login ล้มทั้งรอบ (scheduled-daily ใบ 02): บันทึกผลล้มลงวันเดิมแบบ merge — รายงานอื่นที่ ok ยังเป็น ok · ถ้าใบที่เคย ok ถูกบันทึกล้ม ไฟล์ที่ผ่านยังนับ (previousOk)', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('salebybill', 7)] });
  const reason = loginFailureReason('แก้ reCAPTCHA อัตโนมัติไม่สำเร็จ: ERROR_ZERO_BALANCE');
  // ตัวที่กันไม่ให้ทับ ok จริง ๆ คือแผนรายวัน (มีเฉพาะที่ยังไม่สำเร็จ — salebybill ไม่อยู่ในแผน มีแต่ pay) · recordRun เองเป็นแค่ merge
  await recordRun(folder, { ...BASE, outcomes: [failed('pay', reason)] });
  const record = await readRunRecord(folder);
  assert.equal(record?.reports['salebybill']?.status, 'ok');
  const pay = record?.reports['pay'];
  assert.ok(pay?.status === 'failed' && isLoginFailureReason(pay.error));
  // แม้มีใบที่เคย ok ถูกบันทึกล้มซ้ำ ไฟล์ที่ผ่านของรอบก่อนยังนับ (previousOk)
  await recordRun(folder, { ...BASE, outcomes: [failed('salebybill', reason)] });
  const again = (await readRunRecord(folder))?.reports['salebybill'];
  assert.equal(again?.status === 'failed' ? again.previousOk?.rows : undefined, 7);
});

test('รันซ้ำแล้วล้ม — บันทึกว่าล้ม แต่บอกด้วยว่าไฟล์ที่ผ่านของรอบก่อนยังอยู่', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals', 5)] });
  await recordRun(folder, { ...BASE, outcomes: [failed('arrivals')] });

  const entry = (await readRunRecord(folder))?.reports['arrivals'];
  assert.equal(entry?.status, 'failed');
  assert.equal(entry?.status === 'failed' ? entry.previousOk?.rows : undefined, 5);
  assert.match(await readFile(path.join(folder, '_summary.txt'), 'utf8'), /the file that passed in an earlier run.*is still there/);
});

test('baseline ปัจจุบันของ (รายงาน, วันของข้อมูล) = โฟลเดอร์ baseline ล่าสุดที่วันนั้นผ่าน ข้ามโฟลเดอร์ที่วันนั้นล้ม (ใบ 09 — บันทึกด้วย id `<รายงาน>@<วัน>`)', async () => {
  const baselineDir = path.join(await mkdtemp(path.join(tmpdir(), 'baseline-')), 'baseline');
  const B = { ...BASE, kind: 'baseline' as const, latest: path.join(baselineDir, 'latest') };
  await recordRun(path.join(baselineDir, '2026-09-01'), { ...B, outcomes: [ok('postings@2026-08-30'), ok('postings@2026-08-31')] });
  await recordRun(path.join(baselineDir, '2026-10-01'), { ...B, outcomes: [failed('postings@2026-08-30'), ok('postings@2026-08-31')] });

  assert.equal(await currentBaselineFor(baselineDir, 'postings', '2026-08-30'), path.join(baselineDir, '2026-09-01'));
  assert.equal(await currentBaselineFor(baselineDir, 'postings', '2026-08-31'), path.join(baselineDir, '2026-10-01'));
  assert.equal(await currentBaselineFor(baselineDir, 'postings', '2026-08-29'), null);
});

test('baseline รันซ้ำวันเดียวกันแล้วล้ม — ไฟล์ที่ผ่านของรอบก่อนในโฟลเดอร์นั้นยังนับเป็น baseline ปัจจุบัน', async () => {
  const baselineDir = path.join(await mkdtemp(path.join(tmpdir(), 'baseline-')), 'baseline');
  const B = { ...BASE, kind: 'baseline' as const };
  await recordRun(path.join(baselineDir, '2026-10-01'), { ...B, outcomes: [ok('postings@2026-09-30')] });
  await recordRun(path.join(baselineDir, '2026-10-01'), { ...B, outcomes: [failed('postings@2026-09-30')] });
  assert.equal(await currentBaselineFor(baselineDir, 'postings', '2026-09-30'), path.join(baselineDir, '2026-10-01'));
});

test('ยังไม่เคยมี baseline เลย → null', async () => {
  assert.equal(await currentBaselineFor(path.join(tmpdir(), 'no-such-baseline-dir'), 'x', '2026-10-01'), null);
});

// พบจากของจริง 2026-10-19 (ขาอัปโหลด ticket 11): key ของ baseline/snapshot ปิดงวดเป็นแบบผสม (`<รายงาน>@<วัน>`,
// `<รายงาน>@period-close`) ไม่ใช่ชื่อรายงานตรง ๆ — เทียบ key ตรงกับชื่อรายงานแล้วหา as_of ไม่เจอ ปฏิเสธไฟล์จริงไปเฉย ๆ
test('findOutcomeForFile: key ตรงชื่อรายงานปกติ → หาเจอจากชื่อไฟล์', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals')] });
  const record = await readRunRecord(folder);
  const found = findOutcomeForFile(record!, '2026-10-05_2026-10-07__arrivals.csv');
  assert.equal(found?.report, 'arrivals');
});

test('findOutcomeForFile: key แบบผสม (baseline `<รายงาน>@<วัน>`) → ยังหาเจอจากชื่อไฟล์จริง ไม่ใช่เทียบ key ตรง ๆ', async () => {
  const baselineDir = path.join(await mkdtemp(path.join(tmpdir(), 'baseline-')), 'baseline');
  const folder = path.join(baselineDir, '2026-10-01');
  await recordRun(folder, { ...BASE, kind: 'baseline', outcomes: [ok('postings@2026-08-30')] });
  const record = await readRunRecord(folder);
  // entry.report ของไฟล์จริง (RawFileEntry) คือ "postings" เฉย ๆ — ไม่มี "@2026-08-30" ต่อท้ายเหมือน key ของ _run.json
  const found = findOutcomeForFile(record!, '2026-10-05_2026-10-07__postings@2026-08-30.csv');
  assert.equal(found?.report, 'postings@2026-08-30'); // key ที่เจอยังเป็น key ผสม แต่หาเจอถูกต้อง — ผู้เรียกใช้ finishedAt ได้ ไม่ต้องสน key
});

test('findOutcomeForFile: ไม่มีไฟล์นี้ใน _run.json เลย → undefined', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals')] });
  const record = await readRunRecord(folder);
  assert.equal(findOutcomeForFile(record!, 'ไม่มีไฟล์นี้.xlsx'), undefined);
});

test('findOutcomeForFile: entry ที่ล้ม (status: failed) ไม่มี files[] ให้เทียบ — ไม่ทำให้หาไฟล์ของใบอื่นผิด', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals'), failed('departures')] });
  const record = await readRunRecord(folder);
  assert.equal(findOutcomeForFile(record!, '2026-10-05_2026-10-07__arrivals.csv')?.report, 'arrivals');
  assert.equal(findOutcomeForFile(record!, '2026-10-05_2026-10-07__departures.csv'), undefined);
});

// ADR-0011: snapshot ถ่ายซ้ำรอบเย็นใช้ id `<รายงาน>@refresh` — ถ้าใช้ id เดียวกัน รอบเย็นจะแทน files[] ของรอบเที่ยง ไฟล์เที่ยงที่ยังค้างอัปโหลดหา as_of ไม่เจอ
test('findOutcomeForFile: snapshot รอบเที่ยงกับรอบเย็น (id `<รายงาน>@refresh`) ของรายงานเดียวกัน — ไฟล์ทั้งสองยังหา as_of ของตัวเองเจอ', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, finishedAt: new Date('2026-10-05T05:10:00Z'), outcomes: [ok('arrivals')] });
  await recordRun(folder, { ...BASE, finishedAt: new Date('2026-10-05T11:10:00Z'), outcomes: [ok('arrivals@refresh')] });
  const record = await readRunRecord(folder);
  assert.equal(findOutcomeForFile(record!, '2026-10-05_2026-10-07__arrivals.csv')?.finishedAt, '2026-10-05T05:10:00.000Z');
  assert.equal(findOutcomeForFile(record!, '2026-10-05_2026-10-07__arrivals@refresh.csv')?.finishedAt, '2026-10-05T11:10:00.000Z');
});

test('รันซ้ำในโฟลเดอร์เดิม: ใบที่รันใหม่แทนผลเดิมของใบนั้น ใบอื่นคงเดิม', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('arrivals'), failed('housekeeping')] });
  const retry = [ok('housekeeping')];
  await recordRun(folder, { ...BASE, outcomes: retry });
  assert.equal(exitCodeFor(retry), 0);
  const record = (await readRunRecord(folder))!;
  assert.deepEqual(Object.values(record.reports).map((r) => [r.report, r.status]).sort(), [['arrivals', 'ok'], ['housekeeping', 'ok']]);
});

// ticket 03: FoodStory รายเดือนไม่มี _raw/ — manifest อยู่ที่ _manifest.json ในโฟลเดอร์รอบ บรรทัดท้ายต้องชี้ถูกที่
test('_summary.txt ของรอบรายเดือน FoodStory ชี้ _manifest.json ไม่ใช่ _raw/', async () => {
  const folder = path.join(await mkdtemp(path.join(tmpdir(), 'run-record-')), 'monthly', '2026-09');
  await recordRun(folder, { ...BASE, site: 'foodstory', kind: 'monthly', dataThrough: '2026-09-30', outcomes: [ok('salebysumdate')] });
  const summary = await readFile(path.join(folder, '_summary.txt'), 'utf8');
  assert.match(summary, /FoodStory · monthly round/);
  assert.match(summary, /_manifest\.json/);
  assert.doesNotMatch(summary, /_raw\//);
});

// ticket 10: FoodStory รอบรายวันก็ไม่มี _raw/ เหมือนรายเดือน — บรรทัดท้ายตัดสินตาม Site ไม่ใช่ชนิดรอบ · daily/latest เลื่อนตาม
test('_summary.txt ของรอบรายวัน FoodStory ชี้ _manifest.json และ daily/latest ชี้โฟลเดอร์ของเมื่อวาน', async () => {
  const kindDir = path.join(await mkdtemp(path.join(tmpdir(), 'run-record-')), 'foodstory', 'daily');
  const folder = path.join(kindDir, '2026-10', '2026-10-11');
  await recordRun(folder, { ...BASE, site: 'foodstory', dataThrough: '2026-10-11', outcomes: [ok('salebysumdate')], latest: path.join(kindDir, 'latest') });
  const summary = await readFile(path.join(folder, '_summary.txt'), 'utf8');
  assert.match(summary, /FoodStory · daily round/);
  assert.match(summary, /_manifest\.json/);
  assert.doesNotMatch(summary, /_raw\//);
  assert.equal(await readlink(path.join(kindDir, 'latest')), path.join('2026-10', '2026-10-11'));
});

test('🔴 วางไฟล์ดิบลงโฟลเดอร์วันของข้อมูลที่ยังไม่มี — สร้างโฟลเดอร์เอง (FoodStory พักไฟล์นอกโฟลเดอร์รอบ · รันจริงใบ 06 rename ENOENT)', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'publish-raw-'));
  const staged = path.join(root, '_downloads', 'salebybill.xlsx');
  await mkdir(path.dirname(staged), { recursive: true });
  await writeFile(staged, 'raw bytes');
  const sha256 = createHash('sha256').update('raw bytes').digest('hex');
  const outDir = path.join(root, 'daily', '2026-10', '2026-10-12');
  const entry: RawFileEntry = {
    file: '2026-10-12__salebybill.xlsx', site: 'foodstory', report: 'salebybill', label: 'salebybill', family: 'per-day',
    runKind: 'daily', range: { from: '2026-10-12', to: '2026-10-12' }, actualRange: null, takenAt: '2026-10-13T12:00:00+07:00',
    sheets: [], bytes: 9, sha256, source: 'https://example.invalid', filterColumn: 'x', filterNote: 'x',
  };
  assert.deepEqual(await publishRawFiles(outDir, [{ staged, entry }], new Date()), []);
  assert.equal(await readFile(path.join(outDir, entry.file), 'utf8'), 'raw bytes');
  assert.equal(existsSync(staged), false);
});

test('🔴 _summary.txt ของโฟลเดอร์ที่มีแต่ snapshot ปิดงวด ไม่เขียนว่า "ข้อมูลถึง" (ชวนเข้าใจว่าเป็นรอบรายวันของวันนั้น — ใบ 05 → 07)', async () => {
  const { folder } = await dayFolder();
  const close = { ...ok('trial-balance@period-close'), range: { from: '2026-09-01', to: '2026-09-30' } };
  await recordRun(folder, { ...BASE, dataThrough: '2026-09-30', outcomes: [close] });
  const summary = await readFile(path.join(folder, '_summary.txt'), 'utf8');
  assert.doesNotMatch(summary.split('\n')[0]!, /data through/);
  assert.match(summary.split('\n')[0]!, /period-close snapshot[\s\S]*2026-09-30/);
});

// ticket 01 ของ exporter-upload-to-uploader: track สถานะอัปโหลดในเครื่อง

test('recordUploaded: บันทึก uploaded เข้า _manifest.json ของไฟล์เดียว ไม่กระทบไฟล์อื่น', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'raw-manifest-'));
  const base: Omit<RawFileEntry, 'file' | 'report'> = {
    site: 'hoteltime', label: 'Arrivals', family: 'per-day', runKind: 'daily',
    range: { from: '2026-10-14', to: '2026-10-14' }, actualRange: null, takenAt: '2026-10-14T12:00:00+07:00',
    sheets: ['export'], bytes: 100, sha256: 'aa'.repeat(32), source: 'https://example.invalid',
    filterColumn: 'Date', filterNote: 'x',
  };
  const entryA: RawFileEntry = { ...base, file: 'a.xlsx', report: 'arrivals' };
  const entryB: RawFileEntry = { ...base, file: 'b.xlsx', report: 'departures' };
  await recordPublished(folder, [entryA, entryB], [], new Set(['a.xlsx', 'b.xlsx']), '2026-10-14T05:00:00.000Z');

  await recordUploaded(folder, 'a.xlsx', { at: '2026-10-15T06:00:00.000Z', fileId: 'file123' });

  const manifest = JSON.parse(await readFile(path.join(folder, RAW_MANIFEST), 'utf8')) as RawManifest;
  assert.deepEqual(manifest.files.find((f) => f.file === 'a.xlsx')?.uploaded, { at: '2026-10-15T06:00:00.000Z', fileId: 'file123' });
  assert.equal(manifest.files.find((f) => f.file === 'b.xlsx')?.uploaded, undefined);
});

test('recordUploaded: โฟลเดอร์ที่ไม่มี _manifest.json เลย throw ข้อความชัดเจน', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'raw-manifest-empty-'));
  await assert.rejects(recordUploaded(folder, 'a.xlsx', { at: 'x', fileId: 'y' }), /no .*_manifest\.json/);
});

// ADR-0012 / ADR-0005: ไฟล์ดิบแบบ scrape (CSV) ดึงวันเดิมซ้ำ — ไบต์เหมือนกัน = เก็บชุดเดียว · ไบต์ต่าง = ฉบับเก่าย้ายไป _superseded/ ไม่ทับไม่ลบ
test('publishRawFiles กับ CSV แบบ scrape: ดึงซ้ำไบต์เดิม = ชุดเดียว · ไบต์ใหม่ = ฉบับเก่าไป _superseded/', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scrape-publish-'));
  const entry = (sha: string) => ({ file: 'hoteltime__2026-11-12__audit-trail.csv', sha256: sha }) as RawFileEntry;
  const stage = async (name: string, content: string) => {
    const p = path.join(dir, name);
    await writeFile(p, content, 'utf8');
    return p;
  };
  const sha = (c: string) => createHash('sha256').update(c).digest('hex');
  await publishRawFiles(dir, [{ staged: await stage('s1', 'a\n'), entry: entry(sha('a\n')) }], new Date('2026-11-14T01:00:00Z'));
  assert.deepEqual(await publishRawFiles(dir, [{ staged: await stage('s2', 'a\n'), entry: entry(sha('a\n')) }], new Date('2026-11-14T02:00:00Z')), []);
  const moved = await publishRawFiles(dir, [{ staged: await stage('s3', 'a\nb\n'), entry: entry(sha('a\nb\n')) }], new Date('2026-11-14T03:00:00Z'));
  assert.equal(moved.length, 1);
  assert.equal(await readFile(path.join(dir, 'hoteltime__2026-11-12__audit-trail.csv'), 'utf8'), 'a\nb\n');
  assert.equal(await readFile(path.join(dir, moved[0]!.to), 'utf8'), 'a\n');
});

// exporter-hoteltime-4h-rounds ticket 01: ดึงซ้ำ per-day แล้วไบต์เหมือนเดิม ต้องไม่ทำให้ไฟล์ที่ส่งแล้วกลับเป็น "ยังไม่ส่ง"
test('ดึงซ้ำไบต์เดิม: manifest ยังเก็บ uploaded และ takenAt เดิม · ไม่มี _superseded/ · ไบต์ต่างยังเป็นพฤติกรรมเดิม', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'refetch-same-'));
  const sha = (c: string) => createHash('sha256').update(c).digest('hex');
  const mk = (content: string, takenAt: string): RawFileEntry => ({
    file: '2026-11-16__arrivals.xlsx', site: 'hoteltime', report: 'arrivals', label: 'Arrivals', family: 'per-day', runKind: 'daily',
    range: { from: '2026-11-16', to: '2026-11-16' }, actualRange: null, takenAt, sheets: ['export'], bytes: content.length,
    sha256: sha(content), source: 'https://example.invalid', filterColumn: 'Date', filterNote: 'x',
  });
  const round = async (content: string, takenAt: string, at: Date) => {
    const staged = path.join(dir, `staged-${takenAt}`);
    await writeFile(staged, content, 'utf8');
    const entry = mk(content, takenAt);
    const moved = await publishRawFiles(dir, [{ staged, entry }], at);
    await recordPublished(dir, [entry], moved, new Set([entry.file]), at.toISOString());
    return moved;
  };
  const readManifest = async () => JSON.parse(await readFile(path.join(dir, RAW_MANIFEST), 'utf8')) as RawManifest;

  await round('v1', '2026-11-16T08:00:00+07:00', new Date('2026-11-16T01:00:00Z'));
  await recordUploaded(dir, '2026-11-16__arrivals.xlsx', { at: '2026-11-16T01:05:00.000Z', fileId: 'f1' });

  // ดึงซ้ำ ไบต์เดิม
  assert.deepEqual(await round('v1', '2026-11-16T12:00:00+07:00', new Date('2026-11-16T05:00:00Z')), []);
  let m = await readManifest();
  assert.equal(m.files.length, 1);
  assert.deepEqual(m.files[0]!.uploaded, { at: '2026-11-16T01:05:00.000Z', fileId: 'f1' });
  assert.equal(m.files[0]!.takenAt, '2026-11-16T08:00:00+07:00');
  assert.equal((m.superseded ?? []).length, 0);

  // ไบต์ต่าง: ฉบับเก่าไป _superseded/ รายการใหม่ ไม่มี uploaded
  const moved = await round('v2', '2026-11-16T16:00:00+07:00', new Date('2026-11-16T09:00:00Z'));
  assert.equal(moved.length, 1);
  assert.equal(await readFile(path.join(dir, moved[0]!.to), 'utf8'), 'v1');
  m = await readManifest();
  assert.equal(m.files[0]!.uploaded, undefined);
  assert.equal(m.files[0]!.sha256, sha('v2'));
  assert.equal(m.files[0]!.takenAt, '2026-11-16T16:00:00+07:00');
  assert.equal(m.superseded?.length, 1);
  assert.equal(m.superseded![0]!.was?.uploaded?.fileId, 'f1');
});

test('notes ของรอบ (เช่น per-day เปลี่ยนจากรอบก่อน) ขึ้นใน _summary.txt เป็นบรรทัดข้อมูล ไม่ใช่คำเตือน', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('postings')], notes: ['per-day files changed since the earlier round: postings 1 day'] });
  const summary = await readFile(path.join(folder, '_summary.txt'), 'utf8');
  assert.match(summary, /^per-day files changed since the earlier round: postings 1 day$/m);
  assert.doesNotMatch(summary, /⚠ per-day/);
  const second = await recordRun(folder, { ...BASE, outcomes: [ok('postings')] });
  assert.equal(second.runs.at(-1)!.notes, undefined);
  assert.doesNotMatch(await readFile(path.join(folder, '_summary.txt'), 'utf8'), /per-day files changed/);
});

// 4h-rounds ticket 07: as_of ต้องเป็นของรอบที่สร้างไฟล์ที่อยู่ในโฟลเดอร์จริง — ชื่อไฟล์ per-day ไม่มีเวลา ผลของหลายรอบจึงระบุไฟล์ชื่อเดียวกัน
test('findOutcomeForFile: ไฟล์ per-day ชื่อเดียวกันหลายรอบ → ได้ผลของรอบที่ไบต์ตรง (sha256) · ไบต์เหมือนกันหลายรอบ → รอบแรกที่ทำให้เกิดไฟล์', async () => {
  const { folder } = await dayFolder();
  const file = '2026-10-07__postings.xlsx';
  const outcome = (id: string, sha: string): ReportOutcome => ({
    report: id, status: 'ok', rows: 1, range: { from: '2026-10-07', to: '2026-10-07' }, actualRange: null, files: [{ file, sha256: sha }], attempts: 1,
  });
  const at = (iso: string) => ({ ...BASE, startedAt: new Date(iso), finishedAt: new Date(iso) });
  await recordRun(folder, { ...at('2026-10-07T01:00:00Z'), outcomes: [outcome('postings@round-08', 'aa'.repeat(32))] }); // D 08:00 (ตอนยังเป็นวันนี้)
  await recordRun(folder, { ...at('2026-10-08T01:00:00Z'), outcomes: [outcome('postings', 'bb'.repeat(32))] }); // D+1 08:00 เก็บตก
  await recordRun(folder, { ...at('2026-10-08T05:00:00Z'), outcomes: [outcome('postings@redo-12', 'cc'.repeat(32))] }); // D+1 12:00 ไบต์ใหม่
  await recordRun(folder, { ...at('2026-10-08T05:30:00Z'), outcomes: [outcome('postings@redo-12-again', 'cc'.repeat(32))] }); // ไบต์เดิมซ้ำ
  const record = (await readRunRecord(folder))!;
  assert.equal(findOutcomeForFile(record, file, 'cc'.repeat(32))?.finishedAt, '2026-10-08T05:00:00.000Z'); // ไฟล์ปัจจุบัน = ฉบับ redo 12:00
  assert.equal(findOutcomeForFile(record, file, 'bb'.repeat(32))?.finishedAt, '2026-10-08T01:00:00.000Z');
  assert.equal(findOutcomeForFile(record, file, 'dd'.repeat(32)), undefined);
  // ไม่ระบุ sha256 = ผลแรกที่เจอเหมือนเดิม (ผู้เรียกเก่า)
  assert.ok(findOutcomeForFile(record, file) !== undefined);
});

test('findOutcomeForFile: ไบต์ย้อนกลับเป็นฉบับเดิม (A → B → A) → ได้รอบที่สร้างไฟล์ปัจจุบัน ไม่ใช่รอบแรกที่เคยมี A (กัน as_of ถอยหลังแล้วถูกบล็อก)', async () => {
  const { folder } = await dayFolder();
  const file = '2026-10-07__postings.xlsx';
  const outcome = (id: string, sha: string): ReportOutcome => ({
    report: id, status: 'ok', rows: 1, range: { from: '2026-10-07', to: '2026-10-07' }, actualRange: null, files: [{ file, sha256: sha }], attempts: 1,
  });
  const at = (iso: string) => ({ ...BASE, startedAt: new Date(iso), finishedAt: new Date(iso) });
  const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
  await recordRun(folder, { ...at('2026-10-07T01:00:00Z'), outcomes: [outcome('postings@round-08', A)] });
  await recordRun(folder, { ...at('2026-10-07T05:00:00Z'), outcomes: [outcome('postings@round-12', B)] });
  await recordRun(folder, { ...at('2026-10-07T09:00:00Z'), outcomes: [outcome('postings@round-16', A)] });
  const record = (await readRunRecord(folder))!;
  // รายการ manifest ของไฟล์ปัจจุบัน (A ที่ถ่าย 16:00 เวลาไทย = 09:00Z)
  assert.equal(findOutcomeForFile(record, file, A, '2026-10-07T16:00:00+07:00')?.finishedAt, '2026-10-07T09:00:00.000Z');
  // ไบต์เดิมถูกดึงซ้ำ: manifest เก็บ takenAt ของฉบับแรก → รอบแรกที่ให้ไบต์นั้น
  assert.equal(findOutcomeForFile(record, file, B, '2026-10-07T12:00:00+07:00')?.finishedAt, '2026-10-07T05:00:00.000Z');
});

test('findOutcomeForFile: รอบที่สร้างไฟล์ปัจจุบันตายก่อนบันทึกผล (ไม่มีผลหลัง takenAt) → undefined ให้ผู้เรียกใช้ takenAt ของ manifest ไม่ใช่เวลาของรอบเก่า', async () => {
  const { folder } = await dayFolder();
  const file = '2026-10-07__postings.xlsx';
  const A = 'aa'.repeat(32);
  await recordRun(folder, {
    ...BASE, startedAt: new Date('2026-10-07T01:00:00Z'), finishedAt: new Date('2026-10-07T01:00:00Z'),
    outcomes: [{ report: 'postings@round-08', status: 'ok', rows: 1, range: { from: '2026-10-07', to: '2026-10-07' }, actualRange: null, files: [{ file, sha256: A }], attempts: 1 }],
  });
  const record = (await readRunRecord(folder))!;
  assert.equal(findOutcomeForFile(record, file, A, '2026-10-07T16:00:00+07:00'), undefined);
  assert.ok(findOutcomeForFile(record, file, A) !== undefined); // ไม่ระบุ takenAt = พฤติกรรมเดิม
});

test('recordRun adds errorKind to every failed report and leaves ok reports untouched', async () => {
  const { folder } = await dayFolder();
  const record = await recordRun(folder, {
    ...BASE,
    outcomes: [
      ok('a'),
      failed('dns-report', 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://th07.hoteltime.com/'),
      failed('form-report', 'WebFormsError: the form was rejected: * invalid date'),
      failed('unknown-report', 'something unexpected'),
    ],
  });
  const onDisk = JSON.parse(await readFile(path.join(folder, '_run.json'), 'utf8')) as typeof record;
  const r = onDisk.reports as Record<string, Record<string, unknown>>;
  assert.equal(r['dns-report']!['errorKind'], 'dns');
  assert.equal(r['form-report']!['errorKind'], 'form');
  assert.equal(r['unknown-report']!['errorKind'], 'other');
  assert.equal('errorKind' in r['a']!, false);
});

test('recordRun keeps an errorKind that the caller already set', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, {
    ...BASE,
    outcomes: [{ report: 'x', status: 'failed', error: 'page.goto: net::ERR_NAME_NOT_RESOLVED', attempts: 1, errorKind: 'network' }],
  });
  const onDisk = JSON.parse(await readFile(path.join(folder, '_run.json'), 'utf8')) as { reports: Record<string, { errorKind?: string }> };
  assert.equal(onDisk.reports['x']!.errorKind, 'network');
});

test('a re-run keeps old reports as they were and still classifies a new failure; previousOk survives', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('a'), failed('b', 'Error: getaddrinfo ENOTFOUND th07.hoteltime.com')] });
  await recordRun(folder, { ...BASE, outcomes: [failed('a', 'WebFormsError: * invalid date')] });
  const onDisk = JSON.parse(await readFile(path.join(folder, '_run.json'), 'utf8')) as { reports: Record<string, { errorKind?: string; previousOk?: unknown }> };
  assert.equal(onDisk.reports['b']!.errorKind, 'dns');
  assert.equal(onDisk.reports['a']!.errorKind, 'form');
  assert.ok(onDisk.reports['a']!.previousOk !== undefined);
});

test('an old _run.json without errorKind is still readable', async () => {
  const { folder } = await dayFolder();
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, '_run.json'), JSON.stringify({
    site: 'hoteltime', kind: 'daily', dataThrough: '2026-10-07', runs: [],
    reports: { x: { report: 'x', status: 'failed', error: 'old', attempts: 1, finishedAt: '2026-10-07T05:00:00.000Z' } }, skipped: [],
  }), 'utf8');
  const read = await readRunRecord(folder);
  assert.equal(read?.reports['x']?.status, 'failed');
});

type RunEntry = { failure?: { kind: string; failed: number; total: number; byKind: Record<string, number> }; skipped?: { count: number; reports: string[] }; reports: string[] };
const runsOf = async (folder: string) => (JSON.parse(await readFile(path.join(folder, '_run.json'), 'utf8')) as { runs: RunEntry[] }).runs;
const DNS_ERR = 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://th07.hoteltime.com/';

test('a run where every report failed for DNS gets one failure summary with kind dns', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [failed('a', DNS_ERR), failed('b', DNS_ERR), failed('c', DNS_ERR)] });
  const [run] = await runsOf(folder);
  assert.deepEqual(run!.failure, { kind: 'dns', failed: 3, total: 3, byKind: { dns: 3 } });
});

test('a mixed run counts failed against total and reports the most common kind with the full breakdown', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, {
    ...BASE,
    outcomes: [ok('a'), failed('b', DNS_ERR), failed('c', DNS_ERR), failed('d', DNS_ERR), failed('e', 'WebFormsError: * invalid date'), failed('f', 'locator.click: Timeout 60000ms exceeded.')],
  });
  const [run] = await runsOf(folder);
  assert.deepEqual(run!.failure, { kind: 'dns', failed: 5, total: 6, byKind: { dns: 3, form: 1, other: 1 } });
});

test('a tie between kinds is broken by cause priority: dns, network, login, form, other', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [failed('a', 'WebFormsError: * invalid date'), failed('b', 'Error: read ECONNRESET')] });
  const [run] = await runsOf(folder);
  assert.equal(run!.failure!.kind, 'network');
});

test('a run without any failure has no failure key, and a run without skipped reports has no skipped key', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [ok('a'), ok('b')] });
  const [run] = await runsOf(folder);
  assert.equal('failure' in run!, false);
  assert.equal('skipped' in run!, false);
});

test('skipped reports are summarised per run; the list is capped at 50 but the count is complete', async () => {
  const { folder } = await dayFolder();
  const skipped = Array.from({ length: 70 }, (_, i) => ({ report: `r${String(i).padStart(2, '0')}`, reason: 'not due' }));
  await recordRun(folder, { ...BASE, outcomes: [ok('a')], skipped });
  const [run] = await runsOf(folder);
  assert.equal(run!.skipped!.count, 70);
  assert.equal(run!.skipped!.reports.length, 50);
  assert.equal(run!.skipped!.reports[0], 'r00');
});

test('a re-run in the same folder appends its own run entry and leaves the first one untouched', async () => {
  const { folder } = await dayFolder();
  await recordRun(folder, { ...BASE, outcomes: [failed('a', DNS_ERR)] });
  const first = (await runsOf(folder))[0];
  await recordRun(folder, { ...BASE, outcomes: [ok('a')] });
  const runs = await runsOf(folder);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[0], first);
  assert.equal('failure' in runs[1]!, false);
});

test('the top-level skipped list is unchanged by the per-run summary', async () => {
  const { folder } = await dayFolder();
  const rec = await recordRun(folder, { ...BASE, outcomes: [ok('a')], skipped: [{ report: 's', reason: 'not due' }] });
  assert.deepEqual(rec.skipped, [{ report: 's', reason: 'not due' }]);
});
