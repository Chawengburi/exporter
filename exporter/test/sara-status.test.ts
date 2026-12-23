import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseISODate } from '../src/core/order.ts';
import { dailyFolder } from '../src/core/placement.ts';
import { assertRoundsFile, roundId, SARA_SCHEDULED_FROM, type RoundHour } from '../src/core/run-planner.ts';
import { loginFailureReason, recordRun, type ReportOutcome } from '../src/core/run-record.ts';
import { buildStatus, readDaily, readStoreSnapshot, renderStatus, type StatusSetup } from '../src/core/status.ts';
import { notifyDiscord, notifySara, type NotifyResult } from '../src/notify.ts';
import { saraSection } from '../src/sites/sara/status.ts';

/** exporter-sara ใบ 06: SARA ใน `exporter status` และ Discord */

const ID = 'list-of-requests';
const thai = (s: string) => new Date(`${s}:00+07:00`);
const SETUP: StatusSetup = { catalog: { hoteltime: [], foodstory: [] }, goLive: '2026-12-01', webhookExport: true, webhookUpload: true, foodstoryScheduled: true };
const OFF = null;
const ON = '2026-12-23'; // เปิดตั้งแต่วันนี้
const newStore = () => mkdtemp(path.join(tmpdir(), 'sara-status-'));
const ok = (id: string, rows = 88): ReportOutcome => ({
  report: id, status: 'ok', rows, range: { from: '2026-12-16', to: '2026-12-23' }, actualRange: null, files: [{ file: `sara__20261223T120000+0700__${id.split('@')[0]}.csv`, rows, sha256: 'x' }], attempts: 1,
});
const failed = (id: string, error = 'ReportPageError: the page may have changed'): ReportOutcome => ({ report: id, status: 'failed', error, attempts: 1 });

async function ran(store: string, at: string, round: RoundHour, make: (id: string) => ReportOutcome, ids: readonly string[] = [ID, 'sla']): Promise<void> {
  const day = parseISODate(at.slice(0, 10))!;
  await recordRun(dailyFolder(store, 'sara', { from: day, to: day }), {
    site: 'sara', kind: 'daily', dataThrough: at.slice(0, 10), startedAt: thai(at), finishedAt: thai(at), outcomes: ids.map((id) => make(roundId(id, round))),
  });
}
/** ส่วน SARA ของหน้า status · `verdict` = ระดับหนักสุดของส่วนนี้ */
async function section(store: string, at: string, scheduledFrom: string | null) {
  const s = saraSection(await readDaily(store, 'sara'), thai(at), scheduledFrom);
  const verdict = (['problem', 'action'] as const).find((l) => s.lines.some((x) => x.level === l)) ?? 'ok';
  return { title: s.title, verdict, lines: s.lines.map((l) => `${l.level}|${l.text}`) };
}

test('สวิตช์อยู่ใน rounds.json ที่เดียว: null หรือวันที่ · ค่าผิดล้มตอนโหลด', () => {
  assert.ok(SARA_SCHEDULED_FROM === null || /^\d{4}-\d{2}-\d{2}$/.test(SARA_SCHEDULED_FROM));
  const file = { hoteltime: ['08'], foodstory: ['08'], sara: ['08'] };
  assert.throws(() => assertRoundsFile({ ...file, saraScheduledFrom: '28/12/2026' }), /saraScheduledFrom must be null or a date/);
  assert.throws(() => assertRoundsFile({ ...file, saraScheduledFrom: true }), /saraScheduledFrom must be null or a date/);
  assert.doesNotThrow(() => assertRoundsFile({ ...file, saraScheduledFrom: '2026-12-28' }));
});

test('รอบอัตโนมัติปิด: แสดงผลล่าสุดต่อรายงาน · รอบที่ไม่ได้รันไม่เป็นปัญหา · ใบที่ล้มเห็นพร้อมครั้งล่าสุดที่สำเร็จ', async () => {
  const store = await newStore();
  const none = await section(store, '2026-12-23T23:55', OFF);
  assert.match(none.title, /^SARA \(automatic rounds are off/);
  assert.deepEqual([none.verdict, none.lines.length], ['ok', 1]);

  await ran(store, '2026-12-22T12:01', '12', ok);
  const nextDay = await section(store, '2026-12-23T23:55', OFF);
  assert.equal(nextDay.verdict, 'ok');
  assert.deepEqual(nextDay.lines, [
    `ok|${ID}  2026-12-22 12:01 (round 12) · 88 rows · created 2026-12-16 to 2026-12-23`,
    'ok|sla  2026-12-22 12:01 (round 12) · 88 rows · created 2026-12-16 to 2026-12-23',
  ]);

  await ran(store, '2026-12-23T12:01', '12', (id) => (id.startsWith('sla') ? failed(id) : ok(id, 0)));
  const partly = await section(store, '2026-12-23T12:10', OFF);
  assert.equal(partly.verdict, 'action');
  assert.match(partly.lines[0]!, /^ok\|list-of-requests  2026-12-23 12:01 \(round 12\) · empty/);
  assert.match(partly.lines[1]!, /^action\|sla  failed 2026-12-23 12:01 \(round 12\) — ReportPageError: the page may have changed — last success 2026-12-22 12:01/);
});

test('รอบอัตโนมัติเปิด: รอบที่ขาดเป็นปัญหา ยกเว้นรอบทดลอง 04 ที่ล้ม · ข้อความไม่พูดถึง captcha หรือ "หายถาวร"', async () => {
  const never = await section(await newStore(), '2026-12-23T12:55', ON);
  assert.equal(never.verdict, 'problem');
  assert.match(never.lines[0]!, /no SARA round has ever run/);

  const store = await newStore();
  await ran(store, '2026-12-23T04:01', '04', failed);
  assert.notEqual((await section(store, '2026-12-23T04:55', ON)).verdict, 'problem');
  await ran(store, '2026-12-23T08:01', '08', ok);
  assert.equal((await section(store, '2026-12-23T11:00', ON)).verdict, 'ok');

  const gap = await section(store, '2026-12-23T15:00', ON);
  assert.equal(gap.verdict, 'problem');
  assert.match(gap.lines.join('\n'), /rounds 12 left no result/);

  await ran(store, '2026-12-23T12:01', '12', ok);
  for (const r of ['16', '20', '23'] as const) await ran(store, `2026-12-23T${r}:01`, r, (id) => failed(id, loginFailureReason('LoginError: wrong email or password')));
  const text = (await section(store, '2026-12-23T23:55', ON)).lines.join('\n');
  assert.match(text, /problem\|SARA login failed — LoginError: wrong email or password/);
  assert.doesNotMatch(text, /captcha|lost for good/);
});

test('รอบอัตโนมัติเปิด: ล้มรอบเดียวไม่เป็นปัญหา สองรอบติดหรือรอบ 23 เป็น · รอบ 04 ไม่นับ · รอบที่ขาดของเมื่อวานเป็นปัญหา', async () => {
  const levelAfter = async (...rounds: [string, RoundHour, typeof ok | typeof failed][]) => {
    const store = await newStore();
    for (const [at, r, make] of rounds) await ran(store, at, r, make);
    return (await section(store, rounds.at(-1)![0].replace(':01', ':55'), '2026-12-20')).lines.map((l) => l.split('|')[0])[0];
  };
  assert.equal(await levelAfter(['2026-12-23T08:01', '08', ok], ['2026-12-23T12:01', '12', failed]), 'info');
  assert.equal(await levelAfter(['2026-12-23T08:01', '08', failed], ['2026-12-23T12:01', '12', failed]), 'problem');
  assert.equal(await levelAfter(['2026-12-22T20:01', '20', ok], ['2026-12-22T23:01', '23', failed]), 'problem');
  assert.equal(await levelAfter(['2026-12-23T04:01', '04', failed], ['2026-12-23T08:01', '08', failed]), 'info');

  // ก่อนการรันซ้ำที่ :30 จบ ยังไม่เป็นปัญหา
  const early = await newStore();
  await ran(early, '2026-12-22T20:01', '20', ok);
  await ran(early, '2026-12-22T23:01', '23', failed);
  assert.equal((await section(early, '2026-12-22T23:05', '2026-12-22')).verdict, 'ok');

  // ใบหนึ่งล้มสองรอบติด (รอบหลังล้มเพราะ login) ต้องไม่ถูกบรรทัด login ของใบอื่นที่เบากว่าบัง
  const mixed = await newStore();
  await ran(mixed, '2026-12-23T08:01', '08', (id) => (id.startsWith('sla') ? failed(id) : ok(id)));
  await ran(mixed, '2026-12-23T12:01', '12', (id) => failed(id, loginFailureReason('LoginError: refused')));
  assert.equal((await section(mixed, '2026-12-23T12:55', ON)).verdict, 'problem');

  const store = await newStore();
  await ran(store, '2026-12-22T08:01', '08', ok);
  await ran(store, '2026-12-22T12:01', '12', ok);
  await ran(store, '2026-12-22T16:01', '16', ok);
  const next = await section(store, '2026-12-23T07:00', '2026-12-20');
  assert.match(next.lines.at(-1)!, /problem\|yesterday 2026-12-22  rounds 20, 23 left no result/);

  // ผลที่สั่งด้วยมือก่อนวันเปิดไม่ทำให้รอบระหว่างนั้นขาด
  const manual = await newStore();
  await ran(manual, '2026-12-20T09:01', '08', ok);
  assert.equal((await section(manual, '2026-12-23T15:00', '2026-12-23')).verdict, 'ok');
  assert.equal((await section(manual, '2026-12-24T09:00', '2026-12-23')).verdict, 'problem');
});

test('ใบที่ดึงแค่รอบ 23 ยังเห็นในวันถัดไป', async () => {
  const store = await newStore();
  await ran(store, '2026-12-22T23:01', '23', failed, [ID, 'table']);
  await ran(store, '2026-12-23T08:01', '08', ok, [ID]);
  assert.match((await section(store, '2026-12-23T08:55', OFF)).lines.join('\n'), /action\|table  failed 2026-12-22 23:01/);
});

test('exporter status เต็มหน้ามีส่วน SARA · ไฟล์ _run.json เสียเป็นปัญหา', async () => {
  const store = await newStore();
  await ran(store, '2026-12-23T12:01', '12', ok);
  const full = buildStatus(await readStoreSnapshot(store), thai('2026-12-23T12:10'), SETUP, { sara: saraSection(await readDaily(store, 'sara'), thai('2026-12-23T12:10'), OFF) });
  assert.match(renderStatus(full), /\nSARA \(automatic rounds are off/);

  const day = parseISODate('2026-12-23')!;
  await writeFile(path.join(dailyFolder(store, 'sara', { from: day, to: day }), '_run.json'), '{');
  assert.equal((await section(store, '2026-12-23T12:10', OFF)).verdict, 'problem');
});

const contents = (r: NotifyResult) => (r.status === 'dry-run' ? r.messages : (assert.deepEqual(r, { status: 'sent', messages: 0 }), []));
const notify = (store: string, at: string, round: RoundHour | undefined, blockedRequests: readonly string[] = []) =>
  notifySara({ round, blockedRequests, startedAt: thai(at), dataDir: store, envFile: path.join(store, 'none.env'), dryRun: true, durationMs: 5_000 });
/** ส่งจริงผ่าน fetch ปลอม — คืนเนื้อข้อความที่ Discord ได้รับ */
async function fakeDiscord(t: TestContext, store: string) {
  const state = { down: false, sent: [] as string[] };
  t.mock.method(globalThis, 'fetch', async (_url: string, init: { body: string }) => {
    if (state.down) return new Response('no', { status: 400 });
    state.sent.push(init.body);
    return new Response(null, { status: 204 });
  });
  const envFile = path.join(store, 'on.env');
  await writeFile(envFile, 'DISCORD_WEBHOOK_URL_EXPORT=https://discord.com/api/webhooks/1/abc\n');
  const send = (at: string, round: RoundHour | undefined, blockedRequests: readonly string[] = []) => notifySara({ round, blockedRequests, startedAt: thai(at), dataDir: store, envFile });
  return { state, send };
}

test('Discord: ล้มทุกใบแจ้งชื่อ SARA หนึ่งข้อความ · ล้มบางใบไม่แจ้ง · รอบ 12 ไม่มีสรุป', async () => {
  const store = await newStore();
  await ran(store, '2026-12-23T12:01', '12', failed);
  const all = contents(await notify(store, '2026-12-23T12:02', '12'));
  assert.equal(all.length, 1);
  assert.match(all[0]!.content, /^### SARA extraction round 12:00 failed/);
  assert.deepEqual(all[0]!.keys, ['round-failed@sara@12@2026-12-23']);

  await ran(store, '2026-12-23T16:01', '16', (id) => (id.startsWith('sla') ? failed(id) : ok(id)));
  assert.deepEqual(contents(await notify(store, '2026-12-23T16:02', '16')), []);
});

test('Discord: List of Requests ล้มใบเดียวแจ้งทันที หนึ่งครั้งต่อรอบต่อวัน · รอบ 23 อยู่ในสรุปแล้ว ไม่แจ้งซ้ำ', async (t) => {
  const store = await newStore();
  const mainFailed = (id: string) => (id.startsWith(ID) ? failed(id) : ok(id));
  const { state, send } = await fakeDiscord(t, store);
  await ran(store, '2026-12-23T12:01', '12', mainFailed);
  await send('2026-12-23T12:02', '12');
  await send('2026-12-23T12:32', '12');
  assert.equal(state.sent.length, 1);
  assert.match(state.sent[0]!, /SARA round 12:00: list-of-requests failed/);
  assert.match(state.sent[0]!, /ReportPageError/);

  await ran(store, '2026-12-23T16:01', '16', failed);
  await send('2026-12-23T16:02', '16');
  await ran(store, '2026-12-23T16:31', '16', mainFailed); // ลองซ้ำแล้วใบอื่นผ่าน — รอบเดิมแจ้งไปแล้ว
  await send('2026-12-23T16:32', '16');
  assert.equal(state.sent.length, 2);
  assert.match(state.sent[1]!, /round 16:00 failed/);

  await ran(store, '2026-12-23T23:01', '23', mainFailed);
  const night = contents(await notify(store, '2026-12-23T23:02', '23'));
  assert.deepEqual(night.map((m) => m.keys[0]!.split('@')[0]), ['summary']);
});

test('Discord: สรุปของ SARA ส่งที่รอบ 23 เท่านั้น มีใบที่ล้ม และไม่มี Site อื่น', async () => {
  const store = await newStore();
  await ran(store, '2026-12-23T23:01', '23', (id) => (id.startsWith('sla') ? failed(id) : ok(id)));
  const [m, ...rest] = contents(await notify(store, '2026-12-23T23:02', '23'));
  assert.equal(rest.length, 0);
  assert.match(m!.content, /SARA round 23:00/);
  assert.match(m!.content, /\*\*SARA\*\* · 1 of 2 reports taken/);
  assert.match(m!.content, /sla \(round 23\): ReportPageError/);
  assert.doesNotMatch(m!.content, /HotelTime|FoodStory|no data fetched/);
  assert.ok(m!.keys[0]!.startsWith('summary@sara@'), m!.keys.join());
});

test('Discord: คำขอเขียนที่ถูกบล็อกแจ้งหนึ่งครั้งต่อวันต่อ path', async (t) => {
  const store = await newStore();
  await ran(store, '2026-12-23T12:01', '12', ok);
  const blocked = ['POST /index.php/logging', 'DELETE /index.php/api/v2/sections/:n'];
  const [m] = contents(await notify(store, '2026-12-23T12:02', '12', blocked));
  assert.match(m!.content, /SARA/);
  assert.match(m!.content, /POST \/index\.php\/logging/);
  assert.deepEqual(m!.keys, blocked.map((b) => `blocked@sara@${b}@2026-12-23`));

  const { state, send } = await fakeDiscord(t, store);
  await send('2026-12-23T12:02', '12', ['POST /a']);
  await send('2026-12-23T16:02', undefined, ['POST /a', 'POST /b']); // สั่งระบุช่วงเองก็แจ้ง
  await send('2026-12-24T12:02', '12', ['POST /a']);
  assert.deepEqual(state.sent.map((b) => [b.includes('/a'), b.includes('/b')]), [[true, false], [false, true], [true, false]]);
});

test('Discord: สรุปรอบ 23 ไม่ซ้ำเมื่อผลเดิม · ส่งเมื่อ retry ซ่อมได้บางใบ หรือครั้งก่อนส่งไม่สำเร็จ', async (t) => {
  const store = await newStore();
  const { state, send } = await fakeDiscord(t, store);
  await ran(store, '2026-12-23T23:01', '23', failed);
  await send('2026-12-23T23:00', '23');
  assert.match(state.sent.join(), /round 23:00 failed/);
  await ran(store, '2026-12-23T23:31', '23', ok, [ID]);
  state.down = true;
  assert.equal((await send('2026-12-23T23:30', '23')).status, 'failed');
  state.down = false;
  await send('2026-12-23T23:40', '23');
  await send('2026-12-23T23:45', '23');
  assert.equal(state.sent.length, 2);
  assert.match(state.sent[1]!, /1 of 2 reports taken/);
});

test('ข้อความของ HotelTime/FoodStory ไม่พูดถึง SARA แม้ SARA มีปัญหา', async () => {
  const store = await newStore();
  await ran(store, '2026-12-23T12:01', '12', failed);
  const r = await notifyDiscord({ trigger: 'hoteltime-round', now: thai('2026-12-23T12:10'), dataDir: store, envFile: path.join(store, 'none.env'), dryRun: true, summary: true });
  assert.ok(r.status === 'dry-run' && r.messages.length > 0);
  assert.doesNotMatch(JSON.stringify(r), /SARA|sara/);
});

test('ใบที่ดึงแค่รอบ 23 พลาดเพราะ login ล้ม แต่รอบหลังเข้าได้: ไม่ฟ้องว่า login ยังล้ม · เว้นวันแล้วใบที่ล้มยังเห็น', async () => {
  const store = await newStore();
  await ran(store, '2026-12-22T23:01', '23', (id) => failed(id, loginFailureReason('LoginError: refused')), [ID, 'owners', 'locations']);
  await ran(store, '2026-12-23T04:01', '04', ok, [ID]);
  await ran(store, '2026-12-23T08:01', '08', ok, [ID]);
  const s = await section(store, '2026-12-23T09:00', '2026-12-22');
  assert.equal(s.verdict, 'ok', s.lines.join());
  assert.match(s.lines.join('\n'), /info\|locations, owners  not taken 2026-12-22 23:01 because the login failed then; it works again — the next round 23 takes them/);

  const gap = await newStore();
  await ran(gap, '2026-12-20T23:01', '23', failed, ['owners']);
  await ran(gap, '2026-12-23T08:01', '08', ok, [ID]);
  assert.match((await section(gap, '2026-12-23T09:00', OFF)).lines.join('\n'), /action\|owners  failed 2026-12-20/);
});
