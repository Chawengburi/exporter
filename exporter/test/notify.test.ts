import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { notifyLogPath } from '../src/core/discord.ts';
import { LOW_BALANCE_USD, lowBalanceMessage, notifyCaptchaBalance, notifyDiscord, notifyUpload } from '../src/notify.ts';
import type { UploadRunResult } from '../src/core/uploader.ts';
import { plannedReports } from '../src/sites/foodstory/reports/index.ts';
import { plannedReports as hoteltimePlanned } from '../src/sites/hoteltime/reports/index.ts';

// ใบ 08: แจ้งผลหลังรอบรายวัน — ใช้แคตตาล็อกจริงของทั้งสอง Site กับคลังปลอม + เซิร์ฟเวอร์ Discord ปลอม · ไม่ส่งซ้ำ · ส่งไม่ได้ไม่โยน error และบันทึกไว้ ·
// URL ของ webhook ไม่อยู่ในบันทึก

// ค่าใน shell ชนะ .env — เทสต์ใช้ .env ปลอมของตัวเองเท่านั้น
delete process.env.DISCORD_WEBHOOK_URL_EXPORT;
delete process.env.DISCORD_WEBHOOK_URL_UPLOAD;
delete process.env.EXPORTER_GO_LIVE;
delete process.env.TWOCAPTCHA_API_KEY;

const thai = (iso: string) => new Date(`${iso}+07:00`);
const dirs: string[] = [];
after(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

/** คลังปลอม: HotelTime วันที่ 13 — postings ล้ม ที่เหลือของรายงานตามวันไม่มี (แคตตาล็อกจริง 22 ตัว) */
async function fakeStore(): Promise<{ dataDir: string; envFile: (url: string | null) => Promise<string> }> {
  const root = await mkdtemp(path.join(tmpdir(), 'notify-'));
  dirs.push(root);
  const dataDir = path.join(root, 'data');
  const folder = path.join(dataDir, 'hoteltime', 'daily', '2026-10', '2026-10-13');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, '_run.json'), JSON.stringify({
    site: 'hoteltime', kind: 'daily', dataThrough: '2026-10-13', skipped: [],
    runs: [{ startedAt: '2026-10-14T05:00:00.000Z', finishedAt: '2026-10-14T05:10:00.000Z', reports: ['postings'] }],
    reports: { postings: { report: 'postings', status: 'failed', error: 'Timeout 60000ms exceeded', attempts: 3, finishedAt: '2026-10-14T05:10:00.000Z' } },
  }));
  return {
    dataDir,
    // url เดียวใช้แทนทั้งสอง channel (export/upload) — แต่ละเทสต์เรียก notifyDiscord หรือ notifyUpload อย่างเดียว ไม่เคยทั้งคู่
    envFile: async (url) => {
      const file = path.join(root, '.env');
      await writeFile(file, `EXPORTER_GO_LIVE=2026-10-13\n${url ? `DISCORD_WEBHOOK_URL_EXPORT=${url}\nDISCORD_WEBHOOK_URL_UPLOAD=${url}\n` : ''}`);
      return file;
    },
  };
}

// payload เป็น Discord Container (Components V2, เจ้าของระบบขอ 2026-10-18) — อาจมีหลาย Text Display คั่นด้วย
// Separator (เจ้าของระบบขอ 2026-10-19) รวม content ของทุก Text Display ในนั้นด้วย "\n" ให้ดูเหมือนข้อความเดียว
// (ไม่ต้องแก้ assertion เดิมทั้งไฟล์ที่เคยคาด Text Display ตัวเดียว)
type ContainerPayload = { readonly components: readonly [{ readonly components: readonly { readonly type: number; readonly content?: string }[] }] };
async function fakeDiscord(status = 204) {
  const bodies: { content: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const payload = JSON.parse(body) as ContainerPayload;
      const content = payload.components[0].components.map((c) => c.content).filter((c): c is string => c !== undefined).join('\n');
      bodies.push({ content });
      res.writeHead(status, { 'content-type': 'application/json' }).end(status === 204 ? undefined : JSON.stringify({ message: 'boom' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/api/webhooks/9/token-should-never-be-logged`, bodies, close: () => new Promise((r) => server.close(r)) };
}

test('🔴 ไม่ได้ตั้ง URL = ข้ามการส่ง ไม่โยน error ไม่เขียนบันทึก', async () => {
  const s = await fakeStore();
  const r = await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T18:10'), dataDir: s.dataDir, envFile: await s.envFile(null) });
  assert.equal(r.status, 'skipped');
  assert.equal(existsSync(notifyLogPath(s.dataDir)), false);
});

test('🔴 รอบ HotelTime ที่จบหลัง 18:00 = รอบสุดท้ายของวัน: ส่งสรุป + แจ้งรายงานที่ยังล้ม (ประเมินเหมือน 18:30) · เรียกซ้ำไม่ส่งซ้ำ · URL ไม่อยู่ในบันทึก', async () => {
  const s = await fakeStore();
  const discord = await fakeDiscord();
  try {
    const envFile = await s.envFile(discord.url);
    const first = await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T18:10'), dataDir: s.dataDir, envFile });
    assert.equal(first.status, 'sent');
    const all = discord.bodies.map((b) => b.content).join('\n');
    assert.match(all, /### Export finished with problems · 18:10/); // เวลาในหัวข้อ = เวลาจริงของรอบ ไม่ใช่เวลาประเมิน 18:30
    assert.match(all, /HotelTime daily run/);
    assert.match(all, /Data date 2026-10-13/);
    assert.match(all, /\*\*Failed \(1\)\*\*\n• HotelTime: postings: Timeout/);
    const count = discord.bodies.length;
    // รอบเดิมเวลาเดิมซ้ำ (เช่น Windmill ยิงซ้ำในนาทีเดียวกัน) ไม่ส่งซ้ำ — รอบใหม่ต่างเวลาได้สรุปของตัวเอง
    const again = await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T18:10'), dataDir: s.dataDir, envFile });
    assert.deepEqual(again, { status: 'sent', messages: 0 });
    assert.equal(discord.bodies.length, count);
    assert.doesNotMatch(await readFile(notifyLogPath(s.dataDir), 'utf8'), /token-should-never-be-logged|api\/webhooks/);
  } finally {
    await discord.close();
  }
});

test('🔴 รอบ FoodStory/HotelTime ที่เพิ่งจบ: ประเมินเหมือนรอบจบสนิทแล้ว (เวลาเริ่มรอบ + 50 นาที) · การสั่งมือใช้เวลาจริง', async () => {
  const s = await fakeStore();
  // FoodStory วันที่ 13: รายงานตามวันของแคตตาล็อกจริงครบ ยกเว้น salebybill ล้ม — เมื่อวานล้ม 1 ใบ: ก่อน 12:50 = รอบ 12 ลองซ้ำ (ไม่แจ้ง) · หลังจากนั้น = ปัญหา
  const ids = plannedReports().filter((r) => r.family === 'per-day').map((r) => r.id);
  const reports = Object.fromEntries(ids.map((id) => [id, id === 'salebybill'
    ? { report: id, status: 'failed', error: 'login ok แต่ export ไม่ผ่าน', attempts: 3, finishedAt: '2026-10-14T05:10:00.000Z' }
    : { report: id, status: 'ok', rows: 1, range: { from: '2026-10-13', to: '2026-10-13' }, actualRange: null, files: [], attempts: 1, finishedAt: '2026-10-14T05:10:00.000Z' }]));
  const folder = path.join(s.dataDir, 'foodstory', 'daily', '2026-10', '2026-10-13');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, '_run.json'), JSON.stringify({
    site: 'foodstory', kind: 'daily', dataThrough: '2026-10-13', skipped: [],
    runs: [{ startedAt: '2026-10-14T05:00:00.000Z', finishedAt: '2026-10-14T05:10:00.000Z', reports: ids }], reports,
  }));
  const envFile = await s.envFile('http://127.0.0.1:9/api/webhooks/1/x'); // dry run — ไม่ส่งจริง
  const alertKeys = async (trigger: 'manual' | 'foodstory-round', key: boolean) => {
    await writeFile(envFile, `EXPORTER_GO_LIVE=2026-10-13\nDISCORD_WEBHOOK_URL_EXPORT=http://127.0.0.1:9/api/webhooks/1/x\n${key ? 'TWOCAPTCHA_API_KEY=k\n' : ''}`);
    const r = await notifyDiscord({ trigger, summary: false, dryRun: true, now: thai('2026-10-14T12:10'), dataDir: s.dataDir, envFile });
    assert.equal(r.status, 'dry-run');
    return r.status === 'dry-run' ? r.messages.flatMap((m) => m.keys) : [];
  };
  const failedKey = 'failed@foodstory@2026-10-13@salebybill@2026-10-14';
  assert.ok((await alertKeys('foodstory-round', true)).includes(failedKey)); // รอบ 12 เพิ่งจบ → ประเมิน 12:50 → ปัญหา
  assert.ok(!(await alertKeys('manual', true)).includes(failedKey)); // สั่งเองตอน 12:10 ไม่ถูกเลื่อน → รอบ 12 ยังลองซ้ำ
});

test('สั่งมือตอน 07:30 (รอบ 08 ยังไม่จบ): ส่งสรุป แต่รายงานที่ยังไม่ได้ดึง/ล้มยังเป็น "รอ" ไม่ใช่ปัญหา — ไม่แจ้งเตือน ไม่ขึ้นสีปัญหา', async () => {
  const s = await fakeStore();
  const discord = await fakeDiscord();
  try {
    await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T07:30'), dataDir: s.dataDir, envFile: await s.envFile(discord.url) });
    const all = discord.bodies.map((b) => b.content).join('\n');
    assert.match(all, /### Export done · action needed · 07:30/);
    assert.doesNotMatch(all, /finished with problems|postings failed/); // postings ยังเป็น "รอ" ไม่ใช่ alert (บรรทัดใน section Failed ของสรุปไม่ใช่ alert)
  } finally {
    await discord.close();
  }
});

test('🔴 Discord ล่ม: ไม่โยน error · บันทึกว่าส่งไม่ได้ (ไม่มี URL) · ยังไม่นับว่าส่งแล้ว — ครั้งถัดไปส่งใหม่', async () => {
  const s = await fakeStore();
  const down = await fakeDiscord(500);
  try {
    const envFile = await s.envFile(down.url);
    const r = await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T18:10'), dataDir: s.dataDir, envFile });
    assert.equal(r.status, 'failed');
    const log = JSON.parse(await readFile(notifyLogPath(s.dataDir), 'utf8'));
    assert.equal(log.failures.length, 1);
    assert.match(log.failures[0].error, /500/);
    assert.deepEqual(log.sent, {});
    assert.doesNotMatch(JSON.stringify(log), /token-should-never-be-logged/);
  } finally {
    await down.close();
  }
  const up = await fakeDiscord();
  try {
    const r = await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T18:20'), dataDir: s.dataDir, envFile: await s.envFile(up.url) });
    assert.equal(r.status, 'sent');
    assert.ok(up.bodies.length >= 2);
  } finally {
    await up.close();
  }
});

test('🔴 สรุปที่ส่งไม่ได้ตอน 18:xx ไม่ค้าง: รอบถัดไป (แม้ trigger เป็น FoodStory) ส่งสรุปของรอบตัวเองตามปกติ', async () => {
  const s = await fakeStore();
  const down = await fakeDiscord(500);
  try {
    await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T18:10'), dataDir: s.dataDir, envFile: await s.envFile(down.url) });
  } finally {
    await down.close();
  }
  const up = await fakeDiscord();
  try {
    await notifyDiscord({ trigger: 'foodstory-daily', now: thai('2026-10-14T19:30'), dataDir: s.dataDir, envFile: await s.envFile(up.url) });
    assert.match(up.bodies.map((b) => b.content).join('\n'), /### Export (done|finished with problems) · 19:30[\s\S]*FoodStory run/);
  } finally {
    await up.close();
  }
});

// ticket 05 ของ exporter-upload-to-uploader: notifyUpload ใช้ log/ตัวส่งเดียวกับ notifyDiscord ของ export

const uploadResult = (overrides: Partial<UploadRunResult> = {}): UploadRunResult => ({
  site: 'hoteltime', sent: 2, duplicate: 0, rowsMismatch: 0, rejected: 0, blocked: 0, stuck: 0,
  results: [
    { file: 'a.xlsx', report: 'a', kind: 'sent', fileId: 'f1' },
    { file: 'b.xlsx', report: 'b', kind: 'sent', fileId: 'f2' },
  ],
  emptyReports: [],
  emptyResults: [],
  ...overrides,
});

test('notifyUpload: ไม่ได้ตั้ง URL = ข้ามการส่ง ไม่โยน error ไม่เขียนบันทึก', async () => {
  const s = await fakeStore();
  const r = await notifyUpload({ result: uploadResult(), now: thai('2026-10-15T12:00'), dataDir: s.dataDir, envFile: await s.envFile(null) });
  assert.equal(r.status, 'skipped');
  assert.equal(existsSync(notifyLogPath(s.dataDir)), false);
});

test('notifyUpload: ส่งสรุปสำเร็จ และไม่อยู่ในบันทึก URL', async () => {
  const s = await fakeStore();
  const discord = await fakeDiscord();
  try {
    const r = await notifyUpload({ result: uploadResult(), now: thai('2026-10-15T12:00'), dataDir: s.dataDir, envFile: await s.envFile(discord.url) });
    assert.equal(r.status, 'sent');
    assert.match(discord.bodies.map((b) => b.content).join('\n'), /### Upload done · 12:00[\s\S]*HotelTime/);
    assert.doesNotMatch(await readFile(notifyLogPath(s.dataDir), 'utf8'), /token-should-never-be-logged/);
  } finally {
    await discord.close();
  }
});

test('notifyUpload: ไม่มีไฟล์ไหนถูกประมวลผลเลย (no-op) → ไม่ส่งอะไรเลย', async () => {
  const s = await fakeStore();
  const discord = await fakeDiscord();
  try {
    const r = await notifyUpload({
      result: uploadResult({ sent: 0, results: [] }),
      now: thai('2026-10-15T12:00'),
      dataDir: s.dataDir,
      envFile: await s.envFile(discord.url),
    });
    assert.deepEqual(r, { status: 'sent', messages: 0 });
    assert.equal(discord.bodies.length, 0);
  } finally {
    await discord.close();
  }
});

test('notifyUpload: ไฟล์ปฏิเสธถาวร → แจ้งทันทีเป็นข้อความแยก และ export/upload ใช้บันทึกเดียวกัน (กันซ้ำร่วมกัน)', async () => {
  const s = await fakeStore();
  const discord = await fakeDiscord();
  try {
    const envFile = await s.envFile(discord.url);
    const withRejected = uploadResult({ rejected: 1, results: [{ file: 'c.xlsx', report: 'c', kind: 'rejected', reason: 'document_type ไม่รู้จัก' }] });
    const first = await notifyUpload({ result: withRejected, now: thai('2026-10-15T12:00'), dataDir: s.dataDir, envFile });
    assert.equal(first.status, 'sent');
    assert.match(discord.bodies.map((b) => b.content).join('\n'), /• c: document_type ไม่รู้จัก/);
    const countAfterFirst = discord.bodies.length;

    // เรียกซ้ำวันเดียวกัน ไฟล์เดิมเหตุผลเดิม — สรุปยังส่ง (เป็นรอบใหม่ มี c.xlsx ซ้ำได้ เพราะสรุปบอกสถานะปัจจุบันทุกรอบ
    // โดยตั้งใจ ไม่ใช่กันซ้ำแบบแจ้งเตือน) แต่ข้อความ "เรื่องที่ต้องดู" (แจ้งเตือนแยก) ต้องไม่ส่งซ้ำ
    await notifyUpload({ result: withRejected, now: thai('2026-10-15T15:00'), dataDir: s.dataDir, envFile });
    const newBodies = discord.bodies.slice(countAfterFirst).map((b) => b.content);
    assert.match(newBodies.join('\n'), /### Upload /); // มีสรุปรอบใหม่ (มี c.xlsx ในนี้ได้ ตามที่ตั้งใจ)
    assert.ok(!newBodies.some((b) => b.includes('Needs attention'))); // ไม่มีแจ้งเตือนแยกซ้ำ
  } finally {
    await discord.close();
  }
});

// เจ้าของระบบขอ 2026-10-18: แยก channel ของ export กับ upload — ขาหนึ่งตั้ง URL ไว้ อีกขาไม่ตั้ง ต้องไม่กระทบกัน
test('notifyDiscord/notifyUpload: คนละ channel กันจริง — ตั้งแค่ขา export ไม่กระทบขา upload และกลับกัน', async () => {
  const s = await fakeStore();
  const exportServer = await fakeDiscord();
  try {
    const file = await s.envFile(null);
    await writeFile(file, `EXPORTER_GO_LIVE=2026-10-13\nDISCORD_WEBHOOK_URL_EXPORT=${exportServer.url}\n`);
    const exported = await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T18:10'), dataDir: s.dataDir, envFile: file });
    assert.equal(exported.status, 'sent');
    assert.ok(exportServer.bodies.length > 0);
    const uploaded = await notifyUpload({ result: uploadResult(), now: thai('2026-10-15T12:00'), dataDir: s.dataDir, envFile: file });
    assert.equal(uploaded.status, 'skipped'); // ยังไม่ได้ตั้ง DISCORD_WEBHOOK_URL_UPLOAD — ไม่ไปส่งที่ channel export แทน
  } finally {
    await exportServer.close();
  }
});

test('dry run: คืนข้อความโดยไม่ส่งและไม่บันทึก', async () => {
  const s = await fakeStore();
  const discord = await fakeDiscord();
  try {
    const r = await notifyDiscord({ trigger: 'manual', summary: true, dryRun: true, now: thai('2026-10-14T18:40'), dataDir: s.dataDir, envFile: await s.envFile(discord.url) });
    assert.equal(r.status, 'dry-run');
    assert.ok(r.status === 'dry-run' && r.messages.length > 0);
    assert.equal(discord.bodies.length, 0);
    assert.equal(existsSync(notifyLogPath(s.dataDir)), false);
  } finally {
    await discord.close();
  }
});

// ── ยอดเงิน 2captcha ต่ำ (ADR-0010): เช็คหลังรอบ FoodStory ที่รันเอง · เตือนเมื่อต่ำกว่า $1 · วันละครั้ง ──

test('lowBalanceMessage: ต่ำกว่าเกณฑ์ → ข้อความเตือนมียอด · เท่ากับหรือสูงกว่า → ไม่มีข้อความ', () => {
  assert.equal(LOW_BALANCE_USD, 1);
  const m = lowBalanceMessage(0.8312, '2026-10-27');
  assert.ok(m !== null);
  assert.deepEqual(m.keys, ['captcha-balance@2026-10-27']);
  assert.match(m.content, /2captcha/);
  assert.match(m.content, /\$0\.83/);
  assert.equal(lowBalanceMessage(1, '2026-10-27'), null);
  assert.equal(lowBalanceMessage(9.98625, '2026-10-27'), null);
});

test('🔴 notifyCaptchaBalance: ยอดต่ำ → ส่งเข้า channel export หนึ่งครั้ง · เรียกซ้ำวันเดียวกันไม่ส่งซ้ำ · คีย์ API ไม่อยู่ในข้อความ', async () => {
  const s = await fakeStore();
  const d = await fakeDiscord();
  try {
    const envFile = await s.envFile(d.url);
    const getBalance = async () => 0.42;
    const first = await notifyCaptchaBalance({ getBalance, now: thai('2026-10-27T12:20'), dataDir: s.dataDir, envFile });
    assert.deepEqual(first, { status: 'sent', messages: 1 });
    assert.equal(d.bodies.length, 1);
    assert.match(d.bodies[0]!.content, /\$0\.42/);
    const again = await notifyCaptchaBalance({ getBalance, now: thai('2026-10-27T15:20'), dataDir: s.dataDir, envFile });
    assert.deepEqual(again, { status: 'sent', messages: 0 });
    assert.equal(d.bodies.length, 1);
    const nextDay = await notifyCaptchaBalance({ getBalance, now: thai('2026-10-28T12:20'), dataDir: s.dataDir, envFile });
    assert.deepEqual(nextDay, { status: 'sent', messages: 1 });
    assert.equal(d.bodies.length, 2);
  } finally {
    await d.close();
  }
});

test('notifyCaptchaBalance: ยอดพอ → ไม่ส่งอะไร · ดึงยอดไม่ได้ (error) → ข้ามเงียบ ๆ ไม่โยน · ไม่มี solver (ไม่มีคีย์) → ข้าม', async () => {
  const s = await fakeStore();
  const d = await fakeDiscord();
  try {
    const envFile = await s.envFile(d.url);
    const base = { now: thai('2026-10-27T12:20'), dataDir: s.dataDir, envFile };
    assert.deepEqual(await notifyCaptchaBalance({ ...base, getBalance: async () => 9.98 }), { status: 'sent', messages: 0 });
    const failed = await notifyCaptchaBalance({ ...base, getBalance: async () => { throw new Error('ERROR_WRONG_USER_KEY'); } });
    assert.equal(failed.status, 'skipped');
    assert.equal((await notifyCaptchaBalance({ ...base, getBalance: undefined })).status, 'skipped');
    assert.equal(d.bodies.length, 0);
  } finally {
    await d.close();
  }
});

test('notifyCaptchaBalance: ยอดต่ำแต่ไม่ได้ตั้ง URL webhook → ข้าม ไม่โยน error ไม่เขียนบันทึก', async () => {
  const s = await fakeStore();
  const r = await notifyCaptchaBalance({ getBalance: async () => 0.1, now: thai('2026-10-27T12:20'), dataDir: s.dataDir, envFile: await s.envFile(null) });
  assert.equal(r.status, 'skipped');
  assert.equal(existsSync(notifyLogPath(s.dataDir)), false);
});

test('🔴 audit-trail ล้ม (exporter-audit-trail ticket 03, story 32): แจ้งชื่อรายงานด้วยข้อความล้มเดิม รายงานตามวันอื่นที่สำเร็จไม่ถูกแตะ · ไม่มีเนื้อแถวในข้อความ', async () => {
  const s = await fakeStore();
  const ids = hoteltimePlanned().filter((r) => r.family === 'per-day').map((r) => r.id);
  assert.ok(ids.includes('audit-trail'));
  const reports = Object.fromEntries(ids.map((id) => [id, id === 'audit-trail'
    ? { report: id, status: 'failed', error: 'audit-trail: 0 แถวทั้งวัน (ถือว่าล้ม)', attempts: 3, finishedAt: '2026-10-14T05:10:00.000Z' }
    : { report: id, status: 'ok', rows: 1, range: { from: '2026-10-13', to: '2026-10-13' }, actualRange: null, files: [], attempts: 1, finishedAt: '2026-10-14T05:10:00.000Z' }]));
  const folder = path.join(s.dataDir, 'hoteltime', 'daily', '2026-10', '2026-10-13');
  await writeFile(path.join(folder, '_run.json'), JSON.stringify({
    site: 'hoteltime', kind: 'daily', dataThrough: '2026-10-13', skipped: [],
    runs: [{ startedAt: '2026-10-14T05:00:00.000Z', finishedAt: '2026-10-14T05:10:00.000Z', reports: ids }], reports,
  }));
  const discord = await fakeDiscord();
  try {
    await notifyDiscord({ trigger: 'hoteltime-daily', now: thai('2026-10-14T18:10'), dataDir: s.dataDir, envFile: await s.envFile(discord.url) });
    const all = discord.bodies.map((b) => b.content).join('\n');
    assert.match(all, /\*\*Failed \(1\)\*\*\n• HotelTime: audit-trail: /);
    assert.doesNotMatch(all, /Failed \([2-9]/);
  } finally {
    await discord.close();
  }
});

// ADR-0014 / 4h-rounds: the daily summary comes from rounds 12 and 23 (yesterday complete + upload at 12 · the day's snapshots at 23), not from every round
test('รอบดึง: trigger hoteltime-round ส่งสรุปเหมือนรอบรายวัน (label "HotelTime round") · รอบ 12/23 เท่านั้นที่เรียกสรุป', async () => {
  const { SUMMARY_ROUNDS } = await import('../src/core/run-planner.ts');
  assert.deepEqual([...SUMMARY_ROUNDS], ['12', '23']);
  const s = await fakeStore();
  const r = await notifyDiscord({ trigger: 'hoteltime-round', now: thai('2026-10-14T12:20'), dataDir: s.dataDir, envFile: await s.envFile(null), dryRun: true });
  assert.equal(r.status, 'dry-run');
  const text = r.status === 'dry-run' ? r.messages.map((m) => m.content).join('\n') : '';
  assert.match(text, /HotelTime round/);
  assert.match(text, /postings/); // รายงานที่ล้มของเมื่อวานยังถูกบอก
});

test('รอบดึง: label ของสรุปบอกชั่วโมงของรอบ (12:00 กับ 23:00 แยกออกจากกัน)', async () => {
  const s = await fakeStore();
  const r = await notifyDiscord({ trigger: 'hoteltime-round', label: 'HotelTime round 23:00', now: thai('2026-10-14T23:20'), dataDir: s.dataDir, envFile: await s.envFile(null), dryRun: true });
  const text = r.status === 'dry-run' ? r.messages.map((m) => m.content).join('\n') : '';
  assert.match(text, /HotelTime round 23:00/);
});
