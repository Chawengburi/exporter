import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { uploadDiscordMessages, wholeRoundFailedAlert } from '../src/core/discord.ts';
import { utcDate } from '../src/core/order.ts';
import { SITE_IDS, SITE_LABEL, dailyFolder } from '../src/core/placement.ts';
import { SARA_ROUNDS, assertRoundsFile, roundId } from '../src/core/run-planner.ts';
import { recordRun } from '../src/core/run-record.ts';
import { documentTypeFor } from '../src/core/uploader.ts';
import { notifyRound } from '../src/notify.ts';
import { uploadFolder } from '../src/upload.ts';

/** exporter-sara ticket 02: ระบบกลางรับ Site ที่ 3 โดยไม่ตกไปใช้ชื่อหรือเส้นทางของ HotelTime · พฤติกรรมของ Site เดิมอยู่ในเทสต์เดิม */

const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, ['src/index.ts', ...args], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    timeout: 20_000,
    // ค่าว่าง = ถ้าหลุดไปเส้นทางของ Site อื่นจะล้มที่ credential ไม่ใช่ login จริง
    env: {
      ...process.env, HOTELTIME_USERNAME: '', HOTELTIME_PASSWORD: '', FOODSTORY_EMAIL: '', FOODSTORY_PASSWORD: '', SARA_USERNAME: '', SARA_PASSWORD: '',
      UPLOADER_URL: '', UPLOADER_EMAIL: '', UPLOADER_PASSWORD: '', DISCORD_WEBHOOK_URL_EXPORT: '', DISCORD_WEBHOOK_URL_UPLOAD: '',
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

test('ทุก Site มีชื่อแสดงของตัวเอง', () => {
  assert.deepEqual([...SITE_IDS], ['hoteltime', 'foodstory', 'sara']);
  assert.deepEqual(SITE_LABEL, { hoteltime: 'HotelTime', foodstory: 'FoodStory', sara: 'SARA' });
});

test('รอบของ SARA มาจาก rounds.json · ไฟล์ที่ไม่มี sara หรือชั่วโมงผิดล้มตอนโหลด', () => {
  assert.deepEqual([...SARA_ROUNDS], ['04', '08', '12', '16', '20', '23']);
  const ok = { hoteltime: ['04', '08'], foodstory: ['08'], sara: ['08'] };
  assert.doesNotThrow(() => assertRoundsFile(ok));
  assert.throws(() => assertRoundsFile({ hoteltime: ['08'], foodstory: ['08'] } as never), /sara has no list of round hours/);
  assert.throws(() => assertRoundsFile({ ...ok, sara: ['9'] }), /sara has "9", which is not a known round hour/);
  assert.throws(() => assertRoundsFile({ ...ok, sara: ['08', '08'] }), /sara lists an hour twice/);
  assert.throws(() => assertRoundsFile({ ...ok, sara: ['12'] }), /SARA round 12 is not a HotelTime round/);
});

test('รอบล้มทั้งชุด: หัวข้อและ key เป็นของ SARA · อ่านผลจากคลังของ SARA', async () => {
  const alert = wholeRoundFailedAlert({ site: 'sara', round: '12', day: '2026-12-23', at: '2026-12-23 12:10', total: 1, failed: [{ report: 'list-of-requests', error: 'Timeout' }] })!;
  assert.match(alert.content, /^### SARA extraction round 12:00 failed/);
  assert.deepEqual(alert.keys, ['round-failed@sara@12@2026-12-23']);

  const now = new Date('2026-12-23T12:10:00+07:00');
  const day = utcDate(2026, 12, 23);
  const dataDir = await mkdtemp(path.join(tmpdir(), 'third-site-'));
  await recordRun(dailyFolder(dataDir, 'sara', { from: day, to: day }), {
    site: 'sara', kind: 'daily', dataThrough: '2026-12-23', startedAt: now, finishedAt: now,
    outcomes: [{ report: roundId('list-of-requests', '12'), status: 'failed', error: 'Timeout', attempts: 1 }],
  });
  const opts = { round: '12', now, dataDir, envFile: path.join(dataDir, 'none.env'), dryRun: true };
  const sara = await notifyRound({ ...opts, site: 'sara' });
  assert.match(sara.status === 'dry-run' ? sara.messages[0]!.content : '', /^### SARA /);
  assert.deepEqual(await notifyRound(opts), { status: 'sent', messages: 0 }); // HotelTime ไม่มีผลของรอบนี้
});

test('ชื่อไฟล์ของ SARA ถูกย่อเป็นชื่อรายงาน ทั้งแบบตามวันและ snapshot', () => {
  const text = uploadDiscordMessages(
    {
      site: 'sara', sent: 2, duplicate: 0, rowsMismatch: 0, rejected: 0, blocked: 0, stuck: 0, emptyReports: [], emptyResults: [],
      results: ['sara__2026-12-23__list-of-requests.csv', 'sara__20261223T120000+0700__sla.csv'].map((file) => ({ file, report: 'x', kind: 'sent' as const, fileId: 'f' })),
    },
    { at: '2026-12-23T05:10:00.000Z', alreadySent: new Set(), run: {} },
  ).map((m) => m.content).join('\n');
  assert.match(text, /Uploaded data · SARA/);
  assert.match(text, /Uploaded snapshots · SARA/);
  assert.doesNotMatch(text, /sara__/);
});

test('SARA ไม่มี document_type — ไม่ได้ชื่อแบบ hoteltime_* จึงส่ง uploader ไม่ได้', () => {
  assert.equal(documentTypeFor('sara', 'list-of-requests'), undefined);
  assert.equal(documentTypeFor('hoteltime', 'arrivals'), 'hoteltime_arrivals');
});

test('upload --folder ของคลัง SARA ถูกปฏิเสธก่อน login uploader', async (t) => {
  const day = utcDate(2026, 12, 23);
  const at = new Date('2026-12-23T12:10:00+07:00');
  const dataDir = await mkdtemp(path.join(tmpdir(), 'third-site-upload-'));
  const folder = dailyFolder(dataDir, 'sara', { from: day, to: day });
  await recordRun(folder, {
    site: 'sara', kind: 'daily', dataThrough: '2026-12-23', startedAt: at, finishedAt: at,
    outcomes: [{ report: 'list-of-requests', status: 'failed', error: 'Timeout', attempts: 1 }],
  });
  await writeFile(path.join(folder, '_manifest.json'), '{"files":[]}');
  const fetched = t.mock.method(globalThis, 'fetch', async () => { throw new Error('must not reach the network'); });
  await assert.rejects(
    uploadFolder({ folder, dataDir, config: { url: 'http://127.0.0.1:1' } as never, credentials: { email: 'a@example.com', password: 'x' } as never }),
    /SARA files are not sent to the uploader/,
  );
  assert.equal(fetched.mock.callCount(), 0);
});

test('คำสั่งของ sara ที่ยังไม่ทำ ปฏิเสธชัดเจน ไม่ตกไปเส้นทางของ HotelTime', () => {
  for (const [args, code] of [
    [['login', '--site', 'sara'], 1],
    [['sweep', '--site', 'sara'], 1],
    [['reports', '--site', 'sara'], 1],
    [['upload', '--site', 'sara'], 2],
  ] as const) {
    const r = cli(...args);
    assert.equal(r.code, code, args.join(' '));
    assert.match(r.out, new RegExp(`SARA: \`exporter ${args[0]}\` is not available yet`), args.join(' '));
    assert.doesNotMatch(r.out, /HOTELTIME_|HotelTime/, args.join(' '));
  }
  // export แบบระบุช่วงทำได้แล้ว (ใบ 03) — โหมดอื่นปฏิเสธก่อน login (รายละเอียดใน sara-export.test.ts) · ห้ามเรียก --round ที่ถูกต้องที่นี่ จะไปเว็บจริง
  for (const flags of [['--daily'], ['--baseline']]) {
    const r = cli('export', '--site', 'sara', '--report', 'all', ...flags);
    assert.equal(r.code, 1);
    assert.match(r.out, new RegExp(`${flags[0]}.*sara.*--from DD/MM/YYYY`));
  }
});
