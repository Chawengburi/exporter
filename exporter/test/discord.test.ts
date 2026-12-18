import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { DISCORD_COLOR, discordMessages, postDiscord, SECTION_BREAK, wholeRoundFailedAlert } from '../src/core/discord.ts';
import type { PlannedReport } from '../src/core/run-planner.ts';
import { loginFailureReason, type RunRecord } from '../src/core/run-record.ts';
import { buildStatus, type Folder, type StatusSetup, type StoreSnapshot } from '../src/core/status.ts';

// ใบ 08: ข้อความ Discord เป็นฟังก์ชันล้วนจากผลของ `exporter status` (seam S2 ขยาย) — สรุปวันละข้อความ + แจ้งเตือนเมื่อมีเรื่องต้องดู ·
// เรื่องเดียวกันไม่ส่งซ้ำ (กุญแจของแต่ละเรื่อง) · ตัวส่งทดสอบกับเซิร์ฟเวอร์ HTTP ปลอม · URL ของ webhook ไม่หลุดในข้อความผิดพลาด

const thai = (iso: string) => new Date(`${iso}+07:00`);
const HT: readonly PlannedReport[] = [
  { id: 'postings', family: 'per-day' }, { id: 'invoices', family: 'per-day' }, { id: 'cancelled', family: 'per-day' },
  { id: 'arrivals', family: 'picture', period: 'none' }, { id: 'trial-balance', family: 'picture', period: 'month' },
];
const FS: readonly PlannedReport[] = [
  { id: 'salebybill', family: 'per-day' }, { id: 'pay', family: 'per-day' }, { id: 'current_stock', family: 'picture', period: 'none' },
];
const SETUP: StatusSetup = { catalog: { hoteltime: HT, foodstory: FS }, goLive: '2026-10-12', webhookExport: true, webhookUpload: true, foodstoryScheduled: false };

type Result = 'data' | 'empty' | readonly ['failed', string];
const outcome = (id: string, r: Result, day: string): RunRecord['reports'][string] =>
  r === 'data' || r === 'empty'
    ? { report: id, status: 'ok', rows: r === 'data' ? 5 : 0, range: { from: day, to: day }, actualRange: null, files: [], attempts: 1, finishedAt: `${day}T06:00:00.000Z` }
    : { report: id, status: 'failed', error: r[1], attempts: 3, finishedAt: `${day}T06:00:00.000Z` };
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** โฟลเดอร์ของวัน D: รายงานตามวันดึงเที่ยงของ D+1 · snapshot ถ่ายเที่ยงของ D */
function folder(day: string, perDay?: Record<string, Result>, pictures?: Record<string, Result>): Folder {
  const reports: Record<string, RunRecord['reports'][string]> = {};
  const runs: RunRecord['runs'][number][] = [];
  if (pictures) {
    for (const [id, r] of Object.entries(pictures)) reports[id] = outcome(id, r, day);
    runs.push({ startedAt: `${day}T05:00:00.000Z`, finishedAt: `${day}T05:30:00.000Z`, reports: Object.keys(pictures) });
  }
  if (perDay) {
    for (const [id, r] of Object.entries(perDay)) reports[id] = outcome(id, r, day);
    runs.push({ startedAt: `${nextDay(day)}T05:00:00.000Z`, finishedAt: `${nextDay(day)}T05:30:00.000Z`, reports: Object.keys(perDay) });
  }
  return { day, record: { site: 'hoteltime', kind: 'daily', dataThrough: day, runs, reports, skipped: [] } };
}
const healthy = (): StoreSnapshot => ({
  hoteltime: [
    folder('2026-10-12', { postings: 'data', invoices: 'data', cancelled: 'empty' }, { arrivals: 'data', 'trial-balance': 'data' }),
    folder('2026-10-13', { postings: 'data', invoices: 'data', cancelled: 'empty' }, { arrivals: 'data', 'trial-balance': 'data' }),
    folder('2026-10-14', undefined, { arrivals: 'data', 'trial-balance': 'data' }),
  ],
  foodstoryDaily: [
    folder('2026-10-12', { salebybill: 'data', pay: 'data' }, { current_stock: 'data' }),
    folder('2026-10-13', { salebybill: 'data', pay: 'empty' }, { current_stock: 'data' }),
    folder('2026-10-14', undefined, { current_stock: 'data' }),
  ],
  foodstoryMonthly: [{ period: '2026-09', pulledOn: '2026-10-02', passed: 49, total: 49, failed: [] }],
});
const NONE = new Set<string>();
const keysOf = (ms: ReturnType<typeof discordMessages>) => ms.flatMap((m) => m.keys);

test('🔴 สรุปรอบ: แต่ละ Site บรรทัดเดียวแบบ log (ok/ว่าง/ล้ม + snapshot) — ภาษาอังกฤษ · ปกติ = ไม่มีแจ้งเตือน', () => {
  const r = buildStatus(healthy(), thai('2026-10-14T18:30'), SETUP);
  const ms = discordMessages(r, { summary: true, alreadySent: NONE });
  assert.equal(ms.length, 1);
  const [summary] = ms;
  assert.deepEqual(summary!.keys, ['summary@2026-10-14 18:30']); // กุญแจต่อรอบ (เวลาของรอบ) ไม่ใช่ต่อวัน
  assert.match(summary!.content, /Data date 2026-10-13/); // วันของข้อมูลที่สรุป — บรรทัดของมันเอง แยกจากเวลาที่ดำเนินการ
  assert.match(summary!.content, /\*\*HotelTime\*\* · 2 ok · 1 empty · snapshots 2\/2/);
  assert.match(summary!.content, /\*\*FoodStory\*\* · 1 ok · 1 empty · snapshots 1\/1/);
  assert.doesNotMatch(summary!.content, /Problems|Action needed|status/); // ปกติ = ไม่มีบรรทัดสถานะท้ายข้อความ (สีของ container กับหัวข้อบอกอยู่แล้ว)
  assert.match(summary!.content, /\*\*Empty · HotelTime\*\* \(1\)\n```\ncancelled\n```/); // ชื่อรายงานที่ว่างอยู่ในกลุ่มของตัวเอง
  assert.ok(summary!.content.length < 2000);
  // เจ้าของระบบขอ 2026-10-19/21: header H3 + subtext แบบ log เป็น section แยกจากรายละเอียดของแต่ละ site ด้วย Separator จริง
  assert.match(summary!.content, /^### Export done · 18:30\n-# Data date 2026-10-13\n-# 14 Oct 2026/);
  assert.doesNotMatch(summary!.content, /Failed \(/); // วันนี้ไม่มีอะไรล้ม — section นี้ไม่โชว์เลย
});

test('🔴 สรุปรอบ: โชว์ชื่อรายงานที่ export (ไม่มี site/วัน/นามสกุล) เป็นลิสต์แนวตั้ง แยกข้อมูลรายวันกับ snapshot', () => {
  const r = buildStatus(healthy(), thai('2026-10-14T18:30'), SETUP);
  const files = { hoteltime: ['hoteltime__2026-10-13__postings.xlsx', 'hoteltime__2026-10-13__invoices.xlsx', 'hoteltime__20261014T120000+0700__arrivals.xlsx'], foodstory: ['foodstory__2026-10-12__salebybill.xlsx', 'foodstory__2026-10-13__salebybill.xlsx'] };
  const [m] = discordMessages(r, { summary: true, alreadySent: NONE, run: { files } });
  assert.match(m!.content, /\*\*Exported data · HotelTime\*\* \(2\)\n```\npostings\ninvoices\n```/);
  assert.match(m!.content, /\*\*Exported snapshots · HotelTime\*\* \(1\)\n```\narrivals\n```/);
  assert.match(m!.content, /\*\*Exported data · FoodStory\*\* \(1\)\n```\nsalebybill ×2\n```/); // ชื่อเดียวกันหลายวันรวมกัน
  assert.doesNotMatch(m!.content, /\.xlsx|2026-10-13__/);
});

test('🔴 สรุปรอบ: รายชื่อยาวเกินเพดาน → ต่อเป็นข้อความถัดไปจนครบ ไม่มีรายงานไหนหาย · แต่ละข้อความไม่เกินเพดาน', () => {
  const r = buildStatus(healthy(), thai('2026-10-14T18:30'), SETUP);
  const long = Array.from({ length: 200 }, (_, i) => `foodstory__2026-10-13__report-number-${i}.xlsx`);
  const ms = discordMessages(r, { summary: true, alreadySent: NONE, run: { files: { foodstory: long } } });
  assert.ok(ms.length > 1, String(ms.length));
  for (const m of ms) assert.ok(m.content.split(SECTION_BREAK).join('\n').length <= 2000, String(m.content.length));
  const all = ms.map((m) => m.content).join('\n');
  for (let i = 0; i < 200; i++) assert.match(all, new RegExp(`^report-number-${i}$`, 'm'), String(i));
  assert.match(ms[1]!.content, /^### Exported files \(continued\)/);
  assert.match(all, /\*\*Exported data · FoodStory\*\* \(200, continued\)/);
  assert.equal(new Set(ms.flatMap((m) => m.keys)).size, ms.flatMap((m) => m.keys).length); // กุญแจไม่ซ้ำ
});

test('🔴 สรุปรอบ: สิ่งที่ต้องทำขึ้นเป็นรายการอังกฤษในข้อความเลย ไม่ใช่แค่ให้ไปรัน exporter status', () => {
  const r = buildStatus(healthy(), thai('2026-10-16T12:30'), SETUP); // FoodStory ไม่ได้กดมา 2 วัน
  const [m] = discordMessages(r, { summary: true, alreadySent: NONE });
  assert.match(m!.content, /• FoodStory not run for 2 days \(last run 2026-10-\d+\) — double-click "Exporter - FoodStory Daily" on the Desktop/);
  assert.equal(m!.content.split('FoodStory not run for 2 days').length - 1, 1); // ไม่ขึ้นซ้ำเป็น alert ในข้อความเดียวกัน
});

// เจ้าของระบบขอ 2026-10-19: ความล้มเหลว (รายงานตามวัน/รายงาน snapshot) ต้องมีชื่อรายงาน+เหตุผลแยกเป็น section ของตัวเอง
// ในข้อความสรุป (ไม่ใช่แค่ตัวเลข "ล้ม N" ปนอยู่กับสถิติปกติ) เพราะคนดูไม่ต้องเข้าใจโค้ดแต่จำชื่อรายงานได้
test('🔴 สรุปรอบ: รายงานที่ล้มขึ้นเป็น section "Failed" แยกต่างหาก พร้อมชื่อรายงานและเหตุผล ไม่ปนกับสถิติปกติ', () => {
  const s = healthy();
  const failing = { ...s, hoteltime: [s.hoteltime[0]!, folder('2026-10-13', { postings: ['failed', 'Timeout 60000ms exceeded'], invoices: 'data', cancelled: 'empty' }, { arrivals: 'data', 'trial-balance': 'data' }), s.hoteltime[2]!] };
  const r = buildStatus(failing, thai('2026-10-14T18:30'), SETUP);
  const [summary] = discordMessages(r, { summary: true, alreadySent: NONE });
  assert.match(summary!.content, /\*\*Failed \(1\)\*\*\n• HotelTime: postings: Timeout 60000ms exceeded/);
  // บรรทัดของ site มีแค่ตัวเลข "1 failed" — ชื่อรายงานและเหตุผลอยู่ใน section Failed เท่านั้น
  assert.doesNotMatch(summary!.content.split('Failed (')[0]!, /Timeout/);
});

test('🔴 แจ้งเตือนเมื่อรายงานของเมื่อวานยังล้มหลังรอบ 12 (รอบยืนยัน) — บอก Site วันของข้อมูล ชื่อรายงาน สาเหตุ · ก่อน 12:50 (รอบ 12 ยังลองซ้ำ) ไม่แจ้ง', () => {
  const s = healthy();
  const failing = { ...s, hoteltime: [s.hoteltime[0]!, folder('2026-10-13', { postings: ['failed', 'Timeout 60000ms exceeded'], invoices: 'data', cancelled: 'empty' }, { arrivals: 'data', 'trial-balance': 'data' }), s.hoteltime[2]!] };
  assert.deepEqual(discordMessages(buildStatus(failing, thai('2026-10-14T11:00'), SETUP), { summary: false, alreadySent: NONE }), []);
  const ms = discordMessages(buildStatus(failing, thai('2026-10-14T13:00'), SETUP), { summary: false, alreadySent: NONE });
  assert.equal(ms.length, 1);
  assert.match(ms[0]!.content, /HotelTime[^\n]*2026-10-13[^\n]*postings failed[^\n]*Timeout/);
  assert.deepEqual(ms[0]!.keys, ['failed@hoteltime@2026-10-13@postings@2026-10-14']);
});

test('🔴 แจ้งเตือนเมื่อรายงาน snapshot ของวันนี้ถ่ายไม่ได้ทุกรอบ · วันขาดเกินเพดาน · FoodStory ไม่ได้กดมา 2 วันขึ้นไป', () => {
  const s = healthy();
  const store: StoreSnapshot = {
    ...s,
    hoteltime: [s.hoteltime[0]!, s.hoteltime[1]!, folder('2026-10-14', undefined, { arrivals: 'data', 'trial-balance': ['failed', 'x'] })],
    foodstoryDaily: [s.foodstoryDaily[0]!], // กดล่าสุดวันที่ 13 (ได้ข้อมูลวันที่ 12) → วันที่ 14 = ไม่ได้กดมา 1 วัน ยังไม่เตือน
  };
  const r = buildStatus(store, thai('2026-10-14T18:30'), { ...SETUP, goLive: '2026-10-01' });
  const keys = keysOf(discordMessages(r, { summary: false, alreadySent: NONE }));
  assert.ok(keys.includes('picture@hoteltime@2026-10-14@trial-balance@2026-10-14'), keys.join());
  assert.ok(keys.includes('backlog@hoteltime@2026-10-14'), keys.join());
  assert.ok(!keys.some((k) => k.startsWith('not-pressed')), keys.join());
  const later = buildStatus(store, thai('2026-10-15T18:30'), { ...SETUP, goLive: '2026-10-01' });
  const content = discordMessages(later, { summary: false, alreadySent: NONE }).map((m) => m.content).join('\n');
  assert.match(content, /FoodStory not run for 2 days/);
});

test('🔴 เรื่องเดียวกันไม่ส่งซ้ำ: กุญแจที่ส่งแล้วไม่อยู่ในข้อความใหม่ · สรุปวันละครั้ง · เรื่องใหม่ยังส่ง', () => {
  const s = healthy();
  const failing = { ...s, hoteltime: [s.hoteltime[0]!, folder('2026-10-13', { postings: ['failed', 'x'], invoices: ['failed', 'y'], cancelled: 'empty' }, { arrivals: 'data', 'trial-balance': 'data' }), s.hoteltime[2]!] };
  const r = buildStatus(failing, thai('2026-10-14T18:30'), SETUP);
  // ไม่มีสรุป (เช่น `exporter notify` เปล่า ๆ) → แจ้งเตือนรายตัว · มีสรุป → ความล้มของวันล่าสุดอยู่ในก้อน "Failed" ไม่ขึ้นซ้ำเป็น alert
  const first = discordMessages(r, { summary: false, alreadySent: NONE });
  assert.deepEqual(keysOf(first).sort(), ['failed@hoteltime@2026-10-13@invoices@2026-10-14', 'failed@hoteltime@2026-10-13@postings@2026-10-14']);
  const again = discordMessages(r, { summary: false, alreadySent: new Set(keysOf(first)) });
  assert.deepEqual(again, []);
  const partly = discordMessages(r, { summary: false, alreadySent: new Set(['failed@hoteltime@2026-10-13@postings@2026-10-14']) });
  assert.deepEqual(keysOf(partly), ['failed@hoteltime@2026-10-13@invoices@2026-10-14']);
  assert.doesNotMatch(partly[0]!.content, /postings/);
  const withSummary = discordMessages(r, { summary: true, alreadySent: NONE });
  assert.deepEqual(keysOf(withSummary), ['summary@2026-10-14 18:30']);
  assert.match(withSummary[0]!.content, /\*\*Failed \(2\)\*\*/);
  assert.deepEqual(discordMessages(r, { summary: true, alreadySent: new Set(['summary@2026-10-14 18:30']) }), []);
});

// เจ้าของระบบขอ 2026-10-19 (รอบสอง): รวมสรุป+แจ้งเตือนเป็นข้อความเดียวเมื่อมีทั้งสองอย่างในการเรียกเดียวกัน — ไม่ต้องมี
// heartbeat/ข้อความแยกอีกต่อไปตามที่สั่ง (เดิมสองข้อความนี้ dedup คนละจังหวะกัน พอรวมกันแล้วไม่มีปัญหาเพราะทั้งคู่
// คำนวณจากการเรียกเดียวกันอยู่แล้ว)
test('🔴 discordMessages: มีทั้งสรุปและเรื่องที่ต้องดูในการเรียกเดียวกัน → รวมเป็นข้อความเดียว ไม่แยก 2 ข้อความอีกต่อไป', () => {
  const s = healthy();
  // ความล้มของวันเก่า (10-12) ไม่ใช่วันของข้อมูลล่าสุด → ไม่อยู่ในก้อน "Failed" ของสรุป จึงขึ้นเป็น "Needs attention" ในข้อความเดียวกัน
  const failing = { ...s, hoteltime: [folder('2026-10-12', { postings: ['failed', 'Timeout 60000ms exceeded'], invoices: 'data', cancelled: 'empty' }, { arrivals: 'data', 'trial-balance': 'data' }), s.hoteltime[1]!, s.hoteltime[2]!] };
  const r = buildStatus(failing, thai('2026-10-14T18:30'), SETUP);
  const messages = discordMessages(r, { summary: true, alreadySent: NONE });
  assert.equal(messages.length, 1); // ไม่ใช่ 2
  const [message] = messages;
  assert.match(message!.content, /### Export finished with problems/); // ส่วนสรุป (H3 เต็ม)
  assert.match(message!.content, /\*\*Needs attention\*\*/); // ส่วนแจ้งเตือน — แค่หัวข้อย่อย ไม่ใช่ H3 ซ้ำ เพราะมี H3 ของสรุปอยู่แล้ว
  assert.doesNotMatch(message!.content, /### Needs attention/); // ไม่มีหัวข้อใหญ่ซ้ำสองอันในข้อความเดียว
  assert.match(message!.content, /HotelTime data for 2026-10-12.*postings.*Timeout/);
  // key ของทั้งสรุปและแจ้งเตือนต้องรวมอยู่ในข้อความเดียวกันนี้ ให้ dedup ถูกทั้งคู่
  assert.ok(message!.keys.includes('summary@2026-10-14 18:30'));
  assert.ok(message!.keys.includes('failed@hoteltime@2026-10-12@postings@2026-10-14'));
});

test('🔴 discordMessages: ไม่มีสรุปในการเรียกนี้ (summary:false หรือส่งไปแล้ว) → แจ้งเตือนเดี่ยว ๆ ยังมี H3 เต็มของตัวเอง', () => {
  const s = healthy();
  const failing = { ...s, hoteltime: [s.hoteltime[0]!, folder('2026-10-13', { postings: ['failed', 'x'], invoices: 'data', cancelled: 'empty' }, { arrivals: 'data', 'trial-balance': 'data' }), s.hoteltime[2]!] };
  const r = buildStatus(failing, thai('2026-10-14T18:30'), SETUP);
  const messages = discordMessages(r, { summary: false, alreadySent: NONE });
  assert.equal(messages.length, 1);
  assert.match(messages[0]!.content, /^### Needs attention\n-# 14 Oct 2026/); // H3 เต็มของตัวเอง เพราะไม่มีสรุปมาให้หัวข้อร่วม
});

test('ข้อความยาวเกิน Discord (2000 ตัวอักษร) แบ่งเป็นหลายข้อความ — ไม่มีเรื่องไหนหาย', () => {
  const many: PlannedReport[] = Array.from({ length: 120 }, (_, i) => ({ id: `report-with-a-long-name-${i}`, family: 'per-day' }));
  const results = Object.fromEntries(many.map((r) => [r.id, ['failed', 'Timeout 60000ms exceeded while waiting for the table'] as const]));
  const store: StoreSnapshot = { hoteltime: [folder('2026-10-13', results)], foodstoryDaily: [], foodstoryMonthly: [] };
  const r = buildStatus(store, thai('2026-10-14T18:30'), { ...SETUP, catalog: { hoteltime: many, foodstory: FS } });
  const ms = discordMessages(r, { summary: false, alreadySent: NONE });
  assert.ok(ms.length > 1);
  for (const m of ms) assert.ok(m.content.length <= 2000, String(m.content.length));
  assert.equal(keysOf(ms).filter((k) => k.startsWith('failed@')).length, 120);
});

// พบจาก code review 2026-10-19: ตอน merge สรุป+แจ้งเตือนเป็นข้อความเดียว ก้อนแรกของแจ้งเตือนใช้หัวข้อย่อยสั้น ๆ
// (ไม่มี H2) เพราะไปรวมกับสรุปที่มี H2 อยู่แล้ว — แต่ถ้าแจ้งเตือนยาวเกินจนต้องแบ่งเป็นหลายข้อความ ก้อนที่ 2 เป็นต้นไป
// กลายเป็นข้อความเดี่ยว ๆ แยกออกไปเอง ต้องมี H2 เต็มของตัวเอง ไม่ใช่หัวข้อย่อยที่ยืมมาจากก้อนแรก
test('🔴 discordMessages: มีทั้งสรุปและแจ้งเตือนที่ยาวเกินจนแบ่งหลายข้อความ → ก้อนแรกรวมกับสรุป ก้อนที่ 2+ มี H2 เต็มของตัวเอง ไม่ใช่หัวข้อย่อยที่ยืมมา', () => {
  const many: PlannedReport[] = Array.from({ length: 120 }, (_, i) => ({ id: `report-with-a-long-name-${i}`, family: 'per-day' }));
  const results = Object.fromEntries(many.map((r) => [r.id, ['failed', 'Timeout 60000ms exceeded while waiting for the table'] as const]));
  const okResults = Object.fromEntries(many.map((r) => [r.id, 'data' as const]));
  const store: StoreSnapshot = { hoteltime: [folder('2026-10-12', results), folder('2026-10-13', okResults)], foodstoryDaily: [], foodstoryMonthly: [] };
  const r = buildStatus(store, thai('2026-10-14T18:30'), { ...SETUP, catalog: { hoteltime: many, foodstory: FS } });
  const ms = discordMessages(r, { summary: true, alreadySent: NONE });
  assert.ok(ms.length > 1, String(ms.length)); // แจ้งเตือนยาวจนต้องแบ่งแน่นอน
  assert.match(ms[0]!.content, /### Export finished with problems/); // ก้อนแรก = สรุป + หัวข้อย่อยของแจ้งเตือน
  assert.match(ms[0]!.content, /\*\*Needs attention\*\*/);
  for (const m of ms.slice(1)) {
    assert.match(m.content, /^### Needs attention\n-# 14 Oct 2026/, m.content.slice(0, 60)); // ก้อนที่ 2+ ต้องมีหัวข้อเต็มของตัวเอง
  }
  assert.equal(keysOf(ms).filter((k) => k.startsWith('failed@')).length, 120); // ไม่มีเรื่องไหนหาย
});

// ── ตัวส่ง ──

async function fakeDiscord(handler: (req: IncomingMessage, body: string, res: ServerResponse) => void) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => handler(req, body, res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/api/webhooks/123/super-secret-token-abc`, close: () => new Promise((r) => server.close(r)) };
}

// รูปแบบของ { flags, components: [Container → Text Display], allowed_mentions } — Discord Components V2 (เจ้าของระบบขอ 2026-10-18 แทน content เดิม)
type ContainerBody = {
  readonly flags: number;
  readonly components: readonly [{ readonly type: 17; readonly accent_color: number; readonly components: readonly ({ readonly type: 10; readonly content: string } | { readonly type: 14 })[] }];
  readonly allowed_mentions: { readonly parse: readonly [] };
};
test('🔴 ตัวส่ง: POST JSON ไปที่ webhook ไม่ mention ใคร เป็น Discord Container (Components V2) · สำเร็จ = คืนปกติ', async () => {
  let got: { method?: string; url?: string; body?: ContainerBody } = {};
  const fake = await fakeDiscord((req, body, res) => {
    got = { method: req.method, url: req.url, body: JSON.parse(body) };
    res.writeHead(204).end();
  });
  try {
    await postDiscord(fake.url, { content: 'ทดสอบ', accentColor: 0x57f287 });
    assert.equal(got.method, 'POST');
    // พังจริง 2026-10-18: Discord ตอบ 400 "Cannot send an empty message" ถ้าไม่มี with_components=true (verified กับ webhook จริง)
    assert.match(got.url ?? '', /[?&]with_components=true(&|$)/);
    assert.deepEqual(got.body, {
      flags: 1 << 15,
      components: [{ type: 17, accent_color: 0x57f287, components: [{ type: 10, content: 'ทดสอบ' }] }],
      allowed_mentions: { parse: [] },
    });
  } finally {
    await fake.close();
  }
});

// เจ้าของระบบขอ 2026-10-19: เส้นแบ่งระหว่างท่อนที่ไม่เกี่ยวกัน (header+เวลา / แต่ละ site / ไม่สำเร็จ) ต้องเป็น
// Separator component จริงของ Discord (type 14) ไม่ใช่เส้น "-" ในข้อความ — ฝังเป็น sentinel `SECTION_BREAK` ใน
// `content` string เดียว แล้วแยกเป็นหลาย Text Display คั่นด้วย Separator ตอนส่งจริงใน `containerPayload`
test('🔴 ตัวส่ง: content ที่มี SECTION_BREAK → แยกเป็นหลาย Text Display คั่นด้วย Separator (type 14) จริง', async () => {
  let got: { body?: ContainerBody } = {};
  const fake = await fakeDiscord((_req, body, res) => {
    got = { body: JSON.parse(body) };
    res.writeHead(204).end();
  });
  try {
    await postDiscord(fake.url, { content: `หัวข้อ${SECTION_BREAK}ท่อนที่สอง${SECTION_BREAK}ท่อนที่สาม`, accentColor: 0x57f287 });
    assert.deepEqual(got.body?.components[0]?.components, [
      { type: 10, content: 'หัวข้อ' },
      { type: 14 },
      { type: 10, content: 'ท่อนที่สอง' },
      { type: 14 },
      { type: 10, content: 'ท่อนที่สาม' },
    ]);
  } finally {
    await fake.close();
  }
});

test('🔴 ตัวส่ง: Discord ตอบผิดพลาด / rate limit / ต่อไม่ได้ = โยน error ที่ไม่มี URL หรือ token ของ webhook', async () => {
  const fake = await fakeDiscord((_req, _body, res) => {
    res.writeHead(429, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'You are being rate limited.', retry_after: 2.5 }));
  });
  try {
    await assert.rejects(postDiscord(fake.url, { content: 'x' }, { retries: 0 }), (err: Error) => {
      assert.match(err.message, /429/);
      assert.doesNotMatch(err.message, /super-secret-token-abc|api\/webhooks/);
      return true;
    });
  } finally {
    await fake.close();
  }
  await assert.rejects(postDiscord('http://127.0.0.1:1/api/webhooks/123/super-secret-token-abc', { content: 'x' }), (err: Error) => {
    assert.doesNotMatch(`${err.message}\n${err.stack}`, /super-secret-token-abc/);
    return true;
  });
});

// ── จาก code review ใบ 08 ──

test('🔴 เรื่องที่ยังไม่หาย เตือนซ้ำวันละครั้ง (spec: ไม่ซ้ำ "ในวันเดียวกัน") — พรุ่งนี้ยังล้มอยู่ = เตือนอีก', () => {
  const s = healthy();
  const failing = { ...s, hoteltime: [s.hoteltime[0]!, folder('2026-10-13', { postings: ['failed', 'x'], invoices: 'data', cancelled: 'empty' }, { arrivals: 'data', 'trial-balance': 'data' }), s.hoteltime[2]!] };
  const today = keysOf(discordMessages(buildStatus(failing, thai('2026-10-14T18:30'), SETUP), { summary: false, alreadySent: NONE }));
  const tomorrow = discordMessages(buildStatus(failing, thai('2026-10-15T18:30'), SETUP), { summary: false, alreadySent: new Set(today) });
  assert.ok(keysOf(tomorrow).includes('failed@hoteltime@2026-10-13@postings@2026-10-15'), keysOf(tomorrow).join());
});

test('🔴 รายงาน snapshot ของวันนี้ของ FoodStory ล้มหนึ่งครั้ง (พนักงานกดใหม่ได้) ยังไม่เตือนก่อน 18:30 — "ถ่ายไม่ได้ทุกรอบ"', () => {
  const s = healthy();
  const store = { ...s, foodstoryDaily: [s.foodstoryDaily[0]!, s.foodstoryDaily[1]!, folder('2026-10-14', undefined, { current_stock: ['failed', 'x'] })] };
  assert.deepEqual(keysOf(discordMessages(buildStatus(store, thai('2026-10-14T11:00'), SETUP), { summary: false, alreadySent: NONE })), []);
  assert.ok(keysOf(discordMessages(buildStatus(store, thai('2026-10-14T18:30'), SETUP), { summary: false, alreadySent: NONE }))
    .includes('picture@foodstory@2026-10-14@current_stock@2026-10-14'));
});

test('🔴 FoodStory "ยังไม่เคยกดเลย" เตือนเฉพาะเมื่อตั้งวันเริ่มใช้งานแล้ว (เหมือนวันขาดเกินเพดาน)', () => {
  const store = { ...healthy(), foodstoryDaily: [] };
  const noGoLive = discordMessages(buildStatus(store, thai('2026-10-14T18:30'), { ...SETUP, goLive: null }), { summary: false, alreadySent: NONE });
  assert.ok(!keysOf(noGoLive).some((k) => k.startsWith('not-pressed')), keysOf(noGoLive).join());
  const withGoLive = discordMessages(buildStatus(store, thai('2026-10-14T18:30'), SETUP), { summary: false, alreadySent: NONE });
  assert.ok(keysOf(withGoLive).some((k) => k.startsWith('not-pressed')));
});

// exporter-foodstory-scheduled-daily ใบ 01 — FoodStory รันตามเวลา (มีคีย์ 2captcha) แจ้งเตือนแบบ Site ที่รันเองเหมือน HotelTime
const SCHEDULED: StatusSetup = { ...SETUP, foodstoryScheduled: true };

test('🔴 FoodStory รันตามเวลา: ไม่ได้รันมา 2 วัน = แจ้งรายงานที่ยังไม่ได้ดึง (เหมือน HotelTime) ไม่ใช่ "ให้พนักงานดับเบิลคลิก"', () => {
  const r = buildStatus(healthy(), thai('2026-10-16T16:00'), SCHEDULED);
  const ms = discordMessages(r, { summary: true, alreadySent: NONE });
  const all = ms.map((m) => m.content).join('\n');
  assert.doesNotMatch(all, /double-click|ask staff|Exporter - FoodStory Daily|solve the captcha/);
  assert.ok(keysOf(ms).includes('missing@foodstory@2026-10-15@salebybill@2026-10-16'), keysOf(ms).join());
  assert.ok(!keysOf(ms).some((k) => k.startsWith('not-pressed')), keysOf(ms).join());
});

test('🔴 FoodStory รันตามเวลา: รายงาน snapshot ของวันนี้ยังไม่ได้ถ่ายหลัง 15:00 = แจ้งเตือน (โหมดพนักงานกดยังไม่เตือน)', () => {
  const s = healthy();
  const store = { ...s, foodstoryDaily: [s.foodstoryDaily[0]!, s.foodstoryDaily[1]!] }; // วันนี้ (14) ยังไม่ได้ถ่าย
  const key = 'picture@foodstory@2026-10-14@current_stock@2026-10-14';
  assert.ok(keysOf(discordMessages(buildStatus(store, thai('2026-10-14T16:00'), SCHEDULED), { summary: false, alreadySent: NONE })).includes(key));
  assert.ok(!keysOf(discordMessages(buildStatus(store, thai('2026-10-14T16:00'), SETUP), { summary: false, alreadySent: NONE })).includes(key));
});

// ใบ 02 — login ล้ม: ทุกรายงานในแผนล้มด้วยเหตุผลเดียว → Discord บอกบรรทัดเดียวว่า login ล้มเพราะอะไร ไม่ไล่ชื่อรายงานทีละใบ
const LOGIN = loginFailureReason('แก้ reCAPTCHA อัตโนมัติไม่สำเร็จ: ERROR_ZERO_BALANCE');
const loginFailed = (): StoreSnapshot => {
  const s = healthy();
  return { ...s, foodstoryDaily: [s.foodstoryDaily[0]!, folder('2026-10-13', { salebybill: ['failed', LOGIN], pay: ['failed', LOGIN] }, { current_stock: 'data' }),
    folder('2026-10-14', undefined, { current_stock: ['failed', LOGIN] })] };
};

test('🔴 FoodStory login ล้ม: สรุปรอบมี "login failed — <เหตุผล>" บรรทัดเดียวในก้อน Failed ไม่ไล่ชื่อรายงาน', () => {
  const [m] = discordMessages(buildStatus(loginFailed(), thai('2026-10-14T12:30'), SCHEDULED), { summary: true, alreadySent: NONE });
  assert.match(m!.content, /\*\*Failed \(1\)\*\*\n• FoodStory: login failed — แก้ reCAPTCHA อัตโนมัติไม่สำเร็จ: ERROR_ZERO_BALANCE/);
  assert.doesNotMatch(m!.content, /FoodStory: (salebybill|pay|current_stock)/);
});

test('🔴 FoodStory login ล้ม: แจ้งเตือน (หลังรอบเก็บตก) เป็นเรื่องเดียว กุญแจ login-failed — ไม่มี failed@/picture@ ของ FoodStory ทีละใบ', () => {
  const ms = discordMessages(buildStatus(loginFailed(), thai('2026-10-14T19:00'), SCHEDULED), { summary: false, alreadySent: NONE });
  const keys = keysOf(ms);
  assert.ok(keys.includes('login-failed@foodstory@2026-10-14'), keys.join());
  assert.ok(!keys.some((k) => /^(failed|picture)@foodstory@/.test(k)), keys.join());
  assert.match(ms.map((x) => x.content).join('\n'), /FoodStory login failed — แก้ reCAPTCHA อัตโนมัติไม่สำเร็จ: ERROR_ZERO_BALANCE/);
});

test('🔴 ตัวส่ง: rate limit / 5xx ลองซ้ำเองตาม retry_after (สูงสุด 2 ครั้ง) — ครั้งที่สองผ่าน = สำเร็จ', async () => {
  let calls = 0;
  const fake = await fakeDiscord((_req, _body, res) => {
    calls++;
    if (calls === 1) res.writeHead(429, { 'content-type': 'application/json' }).end(JSON.stringify({ retry_after: 0.05 }));
    else res.writeHead(204).end();
  });
  try {
    await postDiscord(fake.url, { content: 'x' });
    assert.equal(calls, 2);
  } finally {
    await fake.close();
  }
});

test('🔴 token ของ webhook ถูก redact แม้ URL มี query (?wait=true / ?thread_id=)', async () => {
  const fake = await fakeDiscord((_req, _body, res) => res.writeHead(400).end('bad token super-secret-token-abc'));
  try {
    await assert.rejects(postDiscord(`${fake.url}?thread_id=42`, { content: 'x' }, { retries: 0 }), (err: Error) => {
      assert.doesNotMatch(err.message, /super-secret-token-abc/);
      return true;
    });
  } finally {
    await fake.close();
  }
});

// ADR-0011: snapshot ถ่ายซ้ำรอบเย็นล้ม — รอบเที่ยงได้ครบแล้ว ไม่ใช่ปัญหา: สรุปยังบอก (ภาษาคน ไม่เปิดเผย id ภายใน `@refresh`) แต่ไม่มีแจ้งเตือน
test('snapshot ถ่ายซ้ำรอบเย็นล้ม: สรุปเป็น snapshots 2/2 + บอกว่า evening re-take ล้ม · ไม่มีแจ้งเตือน', () => {
  const setup: StatusSetup = { ...SETUP, catalog: { ...SETUP.catalog, hoteltime: HT.map((r) => (r.family === 'picture' ? { ...r, refreshAtHour: 18 } : r)) } };
  const s = healthy();
  const bad: StoreSnapshot = {
    ...s,
    hoteltime: [...s.hoteltime.filter((f) => f.day !== '2026-10-14'),
      folder('2026-10-14', undefined, { arrivals: 'data', 'trial-balance': 'data', 'arrivals@refresh': ['failed', 'Timeout'], 'trial-balance@refresh': 'data' })],
  };
  const ms = discordMessages(buildStatus(bad, thai('2026-10-14T18:30'), setup), { summary: true, alreadySent: NONE });
  const all = ms.map((m) => m.content).join('\n');
  assert.equal(ms.length, 1, all); // สรุปอย่างเดียว ไม่มีข้อความแจ้งเตือน
  assert.match(all, /snapshots 2\/2 · evening re-take failed: arrivals/);
  assert.doesNotMatch(all, /missing|arrivals@refresh/);
});

// ── ADR-0013: extra snapshot rounds ──
test('an extra round failing for some reports: the summary names the round ("23:00 re-take failed") · no alert · the 18:00 wording is unchanged', () => {
  const setup: StatusSetup = { ...SETUP, catalog: { ...SETUP.catalog, hoteltime: HT.map((r) => (r.family === 'picture' ? { ...r, refreshAtHour: 18 } : r)) } };
  const s = healthy();
  const bad: StoreSnapshot = {
    ...s,
    hoteltime: [...s.hoteltime.filter((f) => f.day !== '2026-10-14'),
      folder('2026-10-14', undefined, {
        arrivals: 'data', 'trial-balance': 'data', 'arrivals@refresh': ['failed', 'Timeout'], 'trial-balance@refresh': 'data',
        'arrivals@refresh-23': ['failed', 'Timeout'], 'trial-balance@refresh-23': 'data',
      })],
  };
  const ms = discordMessages(buildStatus(bad, thai('2026-10-14T23:30'), setup), { summary: true, alreadySent: NONE });
  const all = ms.map((m) => m.content).join('\n');
  assert.equal(ms.length, 1, all);
  assert.match(all, /snapshots 2\/2 · evening re-take failed: arrivals · 23:00 re-take failed: arrivals/);
  assert.doesNotMatch(all, /refresh-23/);
});

test('wholeRoundFailedAlert: only when every report of the round failed · login failure is told in one line · once per round per day', () => {
  const failed = [{ report: 'arrivals', error: 'Timeout' }, { report: 'departures', error: 'Timeout' }];
  const AT = '2026-10-14 23:05';
  assert.equal(wholeRoundFailedAlert({ round: '23', day: '2026-10-14', at: AT, total: 3, failed }), null); // partly failed = no alert
  assert.equal(wholeRoundFailedAlert({ round: '23', day: '2026-10-14', at: AT, total: 0, failed: [] }), null);
  const all = wholeRoundFailedAlert({ round: '23', day: '2026-10-14', at: AT, total: 2, failed })!;
  assert.match(all.content, /### HotelTime extraction round 23:00 failed/);
  assert.match(all.content, /all 2 reports failed/);
  assert.match(all.content, /arrivals, departures/);
  assert.deepEqual(all.keys, ['round-failed@hoteltime@23@2026-10-14']);
  assert.equal(all.accentColor, DISCORD_COLOR.problem);
  const login = wholeRoundFailedAlert({ round: '06', day: '2026-10-15', at: '2026-10-15 06:02', total: 1, failed: [{ report: 'arrivals', error: loginFailureReason('wrong password') }] })!;
  assert.match(login.content, /login failed — wrong password/);
  assert.deepEqual(login.keys, ['round-failed@hoteltime@06@2026-10-15']);
});

// ADR-0014 / 4h-rounds ticket 08: the extraction rounds 04–20 failing for some reports are told in the summary like the other re-takes (no alert)
test('an extraction round (12:00) failing for some reports: the summary names the round · snapshots still N/N from the 23:00 round · no alert', () => {
  const s = healthy();
  const bad: StoreSnapshot = {
    ...s,
    hoteltime: [...s.hoteltime.filter((f) => f.day !== '2026-10-14'),
      folder('2026-10-14', undefined, {
        'arrivals@round-23': 'data', 'trial-balance@round-23': 'data', 'arrivals@round-12': ['failed', 'Timeout'], 'trial-balance@round-12': 'data',
      })],
  };
  const ms = discordMessages(buildStatus(bad, thai('2026-10-14T23:30'), SETUP), { summary: true, alreadySent: NONE });
  const all = ms.map((m) => m.content).join('\n');
  assert.equal(ms.length, 1, all);
  assert.match(all, /snapshots 2\/2 · 12:00 re-take failed: arrivals/);
  assert.doesNotMatch(all, /missing|@round/);
});

test('🔴 รอบที่ควรรันแต่ไม่มีผลเลย (เมื่อวาน) ขึ้นเป็น alert ต่อรอบ — กุญแจต่อวัน/รอบ ไม่ซ้ำเมื่อส่งแล้ว', () => {
  const s = healthy();
  const pics = (hours: string[]) => Object.fromEntries(hours.flatMap((h) => [[`arrivals@round-${h}`, 'data'], [`trial-balance@round-${h}`, 'data']])) as Record<string, 'data'>;
  const snap = {
    ...s,
    hoteltime: [
      folder('2026-10-12', { postings: 'data', invoices: 'data', cancelled: 'empty' }, pics(['08', '12', '16', '20', '23'])),
      folder('2026-10-13', { postings: 'data', invoices: 'data', cancelled: 'empty' }, pics(['08', '12'])),
      folder('2026-10-14', undefined, pics(['08', '12'])),
    ],
  };
  const r = buildStatus(snap, thai('2026-10-14T12:30'), { ...SETUP, rounds: ['08', '12', '16', '20', '23'] });
  const ms = discordMessages(r, { summary: false, alreadySent: NONE });
  const keys = keysOf(ms);
  assert.ok(keys.some((k) => k.startsWith('round@hoteltime@2026-10-13@23')), keys.join('\n'));
  assert.ok(keys.some((k) => k.startsWith('round@hoteltime@2026-10-13@16')));
  assert.ok(ms.some((m) => /round 23:00 left no result/.test(m.content) && /no end-of-day snapshot/.test(m.content)));
  assert.deepEqual(keysOf(discordMessages(r, { summary: false, alreadySent: new Set(keys) })), []); // ส่งแล้วไม่ส่งซ้ำ
});

// ── failures with an infrastructure cause are one entry per site and cause, not one per report (ticket 07 of run-record v2) ──
const DNS_TEXT = 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://th07.hoteltime.com/pms/login/login.aspx';
const dnsDown = (): StoreSnapshot => {
  const s = healthy();
  return { ...s, hoteltime: [s.hoteltime[0]!, folder('2026-10-13', { postings: ['failed', DNS_TEXT], invoices: ['failed', DNS_TEXT], cancelled: ['failed', DNS_TEXT] }, { arrivals: 'data', 'trial-balance': 'data' }), s.hoteltime[2]!] };
};

test('summary: failures caused by DNS are one "Failed" entry with a count and the cause', () => {
  const r = buildStatus(dnsDown(), thai('2026-10-14T18:30'), SETUP);
  const [summary] = discordMessages(r, { summary: true, alreadySent: NONE });
  assert.match(summary!.content, /\*\*Failed \(1\)\*\*\n• HotelTime: 3 reports: DNS failure/);
  assert.doesNotMatch(summary!.content, /postings: page\.goto/);
});

test('alert: failures caused by DNS are one alert per day and cause, with a count', () => {
  const r = buildStatus(dnsDown(), thai('2026-10-14T18:30'), SETUP);
  const ms = discordMessages(r, { summary: false, alreadySent: NONE });
  assert.equal(ms.length, 1);
  assert.match(ms[0]!.content, /HotelTime[^\n]*2026-10-13[^\n]*3 reports failed[^\n]*DNS failure/);
  assert.deepEqual(ms[0]!.keys, ['failed@hoteltime@2026-10-13@dns@2026-10-14']);
  assert.deepEqual(keysOf(discordMessages(r, { summary: false, alreadySent: new Set(ms[0]!.keys) })), []); // sent once
});

test('wholeRoundFailedAlert ของ FoodStory (ADR-0017): หัวข้อและ key ระบุ Site · ไม่ชนกับของ HotelTime ที่รอบเดียวกัน · ไม่ใส่ site = HotelTime เหมือนเดิม', () => {
  const failed = [{ report: 'salebybill', error: 'x' }];
  const fs = wholeRoundFailedAlert({ round: '12', day: '2026-10-14', at: '2026-10-14 12:05', total: 1, failed, site: 'foodstory' })!;
  const ht = wholeRoundFailedAlert({ round: '12', day: '2026-10-14', at: '2026-10-14 12:05', total: 1, failed })!;
  assert.match(fs.content, /### FoodStory extraction round 12:00 failed/);
  assert.deepEqual(fs.keys, ['round-failed@foodstory@12@2026-10-14']);
  assert.deepEqual(ht.keys, ['round-failed@hoteltime@12@2026-10-14']);
});
