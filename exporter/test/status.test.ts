import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { PlannedReport } from '../src/core/run-planner.ts';
import { loginFailureReason, type RunRecord } from '../src/core/run-record.ts';
import { buildStatus, readSetupValues, renderStatus, type Folder, type MonthRun, type StatusSetup, type StoreSnapshot } from '../src/core/status.ts';

// `exporter status` (Ubuntu ticket 05 → ใบ 07 ของ exporter-daily-per-day-raw) — สรุปภาษาไทยหน้าเดียว ตามโมเดลใหม่: สถานะต่อ **วันของข้อมูล**
// (มีข้อมูล / ว่าง / ล้ม / ยังไม่ได้ดึง) + รายงาน snapshot ของแต่ละวัน + snapshot ปิดงวดแยก + สิ่งที่ต้องทำ (seam S2: ฟังก์ชันล้วน "คลัง + เวลา + ค่าตั้ง" → สรุป
// และรันคำสั่งจริงกับคลังปลอม) · HotelTime รันเอง: ขาด/ล้ม = ปัญหา · FoodStory คนกด: ยังไม่ได้กด = สิ่งที่ต้องทำ · snapshot ของวันที่ผ่านไปแล้วหาย =
// บอกว่าหายถาวร (เติมไม่ได้ ไม่มีอะไรให้ทำ)

/** เวลาไทย → instant (UTC+7) */
const thai = (iso: string) => new Date(`${iso}+07:00`);

const HT: readonly PlannedReport[] = [
  { id: 'postings', family: 'per-day' }, { id: 'invoices', family: 'per-day' }, { id: 'cancelled', family: 'per-day' },
  { id: 'arrivals', family: 'picture', period: 'none' }, { id: 'trial-balance', family: 'picture', period: 'month' },
];
const FS: readonly PlannedReport[] = [
  { id: 'salebybill', family: 'per-day' }, { id: 'pay', family: 'per-day' },
  { id: 'current_stock', family: 'picture', period: 'none' }, { id: 'salebymonthsum', family: 'picture', period: 'year' },
];
const SETUP: StatusSetup = { catalog: { hoteltime: HT, foodstory: FS }, goLive: '2026-10-08', webhookExport: true, webhookUpload: true, foodstoryScheduled: false };

type Result = 'data' | 'empty' | readonly ['failed', string];
const outcome = (id: string, r: Result, from: string, to: string): RunRecord['reports'][string] =>
  r === 'data' || r === 'empty'
    ? { report: id, status: 'ok', rows: r === 'data' ? 5 : 0, range: { from, to }, actualRange: null, files: [], attempts: 1, finishedAt: `${to}T06:00:00.000Z` }
    : { report: id, status: 'failed', error: r[1], attempts: 3, finishedAt: `${to}T06:00:00.000Z` };
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * โฟลเดอร์ของวัน D ตามโมเดลใหม่: รายงานตามวันของ D ดึงตอนเที่ยงของ D+1 · snapshot ถ่ายตอนเที่ยงของ D · snapshot ปิดงวด (`<id>@period-close`) ถ่ายตอน D+1
 * · `sameDay` = รอบรูปแบบเดิมที่ดึงรายงานตามวันในวันนั้นเอง (ได้ครึ่งวัน — เป็นประวัติ ไม่นับ)
 */
function folder(day: string, parts: {
  perDay?: Record<string, Result>; pictures?: Record<string, Result>; closes?: Record<string, Result>; sameDay?: Record<string, Result>;
}): Folder {
  const runs: { startedAt: string; finishedAt: string; reports: string[] }[] = [];
  const reports: Record<string, RunRecord['reports'][string]> = {};
  const add = (on: string, entries: Record<string, Result> | undefined, range: (id: string) => [string, string], key = (id: string) => id) => {
    if (!entries) return;
    for (const [id, r] of Object.entries(entries)) reports[key(id)] = outcome(key(id), r, ...range(id));
    runs.push({ startedAt: `${on}T05:00:00.000Z`, finishedAt: `${on}T06:00:00.000Z`, reports: Object.keys(entries).map(key) });
  };
  add(day, parts.sameDay, () => [day, day]);
  add(day, parts.pictures, () => [`${day.slice(0, 8)}01`, day]);
  add(nextDay(day), parts.perDay, () => [day, day]);
  add(nextDay(day), parts.closes, () => [`${day.slice(0, 8)}01`, day], (id) => `${id}@period-close`);
  runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return { day, record: { site: 'hoteltime', kind: 'daily', dataThrough: day, runs, reports, skipped: [] } };
}
const ALL_HT = { postings: 'data', invoices: 'data', cancelled: 'empty' } as const;
const PICS_HT = { arrivals: 'data', 'trial-balance': 'data' } as const;
const ALL_FS = { salebybill: 'data', pay: 'data' } as const;
const PICS_FS = { current_stock: 'data', salebymonthsum: 'data' } as const;
const month = (period: string, failures = 0): MonthRun => ({
  period, pulledOn: '2026-10-12', passed: 49 - failures, total: 49,
  failed: Array.from({ length: failures }, (_, i) => ({ report: `r${i}`, error: 'x' })),
});
/** 8–13 ครบทั้งสอง Site · snapshot ของวันนี้ (14) ถ่ายแล้ว · รายเดือน ก.ย. มีแล้ว */
const healthy = (): StoreSnapshot => ({
  hoteltime: [
    ...['2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13'].map((d) => folder(d, { perDay: ALL_HT, pictures: PICS_HT })),
    folder('2026-10-14', { pictures: PICS_HT }),
  ],
  foodstoryDaily: [
    ...['2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13'].map((d) => folder(d, { perDay: ALL_FS, pictures: PICS_FS })),
    folder('2026-10-14', { pictures: PICS_FS }),
  ],
  foodstoryMonthly: [month('2026-09')],
});
const replace = (folders: readonly Folder[], f: Folder) => [...folders.filter((x) => x.day !== f.day), f];
const without = (folders: readonly Folder[], day: string) => folders.filter((x) => x.day !== day);
const text = (r: ReturnType<typeof buildStatus>) => r.sections.flatMap((s) => [s.title, ...s.lines.map((l) => l.text)]).join('\n');
const EVENING_14 = thai('2026-10-14T20:05');

test('ทุกอย่างปกติ: ปกติ ไม่มีปัญหา ไม่มีสิ่งต้องทำ · แสดงต่อวันของข้อมูลว่ามีข้อมูล/ว่างกี่รายงาน (ว่างบอกชื่อ) และ snapshot ของวันนั้นครบ', () => {
  const r = buildStatus(healthy(), EVENING_14, SETUP);
  assert.equal(r.verdict, 'ok', text(r));
  assert.deepEqual([r.problems, r.actions], [[], []]);
  assert.match(text(r), /2026-10-13[^\n]*with data 2[^\n]*empty 1 \(cancelled\)[^\n]*snapshot complete 2\/2/);
  assert.match(text(r), /2026-10-14[^\n]*snapshot complete 2\/2/);
});

test('🔴 สี่สถานะต่อวันของข้อมูล: ล้ม (บอกชื่อและสาเหตุ) และยังไม่ได้ดึง (บอกชื่อ) ของ HotelTime วันที่ผ่านมา = ปัญหา', () => {
  const s = healthy();
  const r = buildStatus({
    ...s,
    hoteltime: replace(replace(s.hoteltime,
      folder('2026-10-12', { perDay: { postings: 'data', invoices: ['failed', 'Timeout 60000ms exceeded'] }, pictures: PICS_HT })),
    folder('2026-10-11', { perDay: { postings: 'data' }, pictures: PICS_HT })),
  }, EVENING_14, SETUP);
  assert.equal(r.verdict, 'problem');
  const problems = r.problems.join('\n');
  assert.match(problems, /2026-10-12[^\n]*failed 1 \(invoices[^\n]*Timeout[^\n]*not fetched 1 \(cancelled\)/);
  assert.match(problems, /2026-10-11[^\n]*not fetched 2 \(invoices, cancelled\)/);
});

test('HotelTime เมื่อวานยังไม่ได้ดึง: ก่อน 08:50 = รอรอบ 08 · หลังนั้น = ปัญหา ชี้ไปดู Windmill · ล้มบางใบ = รอบ 12 ลองซ้ำ (ข้อมูลเฉย ๆ) จน 12:50 แล้วเป็นปัญหา (ADR-0017)', () => {
  const s = healthy();
  const noYesterday = { ...s, hoteltime: replace(without(s.hoteltime, '2026-10-14'), folder('2026-10-13', { pictures: PICS_HT })) };
  const early = buildStatus(noYesterday, thai('2026-10-14T08:30'), SETUP);
  assert.equal(early.verdict, 'ok', text(early));
  assert.match(text(early), /2026-10-13[^\n]*waiting for the 08:00 round/);
  const late = buildStatus(noYesterday, thai('2026-10-14T09:00'), SETUP);
  assert.equal(late.verdict, 'problem');
  assert.match(late.problems.join('\n'), /2026-10-13[\s\S]*Windmill/);
  const failing = { ...s, hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: { ...ALL_HT, postings: ['failed', 'x'] }, pictures: PICS_HT })) };
  assert.equal(buildStatus(failing, thai('2026-10-14T08:30'), SETUP).verdict, 'ok'); // รอรอบ 08
  const between = buildStatus(failing, thai('2026-10-14T11:00'), SETUP);
  assert.equal(between.verdict, 'ok'); // รอบ 08 เสร็จแล้ว รอบ 12 ลองซ้ำ — ข้อมูลเฉย ๆ
  assert.match(text(between), /2026-10-13[^\n]*the 12:00 round tries again/);
  assert.match(buildStatus(failing, thai('2026-10-14T13:00'), SETUP).problems.join('\n'), /postings/);
});

test('🔴 รายงาน snapshot: ของวันนี้ยังไม่ได้ถ่าย HotelTime หลัง 15:00 = ปัญหา · snapshot ของวันที่ผ่านไปแล้วหาย = บอกว่าหายถาวร เติมไม่ได้ (ไม่ใช่ปัญหาที่แก้ได้)', () => {
  const s = healthy();
  const r = buildStatus({
    ...s,
    hoteltime: replace(replace(s.hoteltime, folder('2026-10-14', { pictures: { arrivals: 'data' } })),
      folder('2026-10-11', { perDay: ALL_HT, pictures: { arrivals: 'data', 'trial-balance': ['failed', 'x'] } })),
  }, thai('2026-10-14T16:00'), SETUP);
  assert.match(r.problems.join('\n'), /2026-10-14[^\n]*snapshot[^\n]*trial-balance/);
  assert.doesNotMatch(r.problems.join('\n'), /2026-10-11/);
  assert.match(text(r), /2026-10-11[^\n]*snapshot[^\n]*trial-balance[^\n]*the snapshot of that day is lost, but its figures can be pulled again from a later day/);
  assert.doesNotMatch(text(r), /2026-10-11[^\n]*lost for good/);
  const early = buildStatus({ ...s, hoteltime: without(s.hoteltime, '2026-10-14') }, thai('2026-10-14T11:00'), SETUP);
  assert.equal(early.verdict, 'ok', text(early));
});

test('a failed snapshot that is NOT known to be re-pullable (arrivals) keeps the "lost for good" wording; a mix with trial-balance does too', () => {
  const s = healthy();
  for (const pictures of [{ arrivals: ['failed', 'x'], 'trial-balance': 'data' }, { arrivals: ['failed', 'x'], 'trial-balance': ['failed', 'x'] }] as const) {
    const r = buildStatus({
      ...s,
      hoteltime: replace(replace(s.hoteltime, folder('2026-10-14', { pictures: { arrivals: 'data' } })), folder('2026-10-11', { perDay: ALL_HT, pictures })),
    }, thai('2026-10-14T16:00'), SETUP);
    assert.match(text(r), /2026-10-11[^\n]*snapshot[^\n]*lost for good, cannot be filled in/);
  }
});

test('🔴 FoodStory ไม่ได้กดมา 3 วัน = สิ่งที่ต้องทำ บอกจำนวนวันและให้ดับเบิลคลิก · วันที่ยังไม่ได้ดึงบอกชื่อ (กดครั้งถัดไปเติมให้) ไม่ใช่ปัญหา', () => {
  const s = healthy();
  const fs = s.foodstoryDaily.filter((f) => f.day <= '2026-10-10'); // กดล่าสุดวันที่ 11 (ได้ข้อมูลวันที่ 10) — หลังจากนั้นไม่มีใครกด
  const r = buildStatus({ ...s, foodstoryDaily: fs }, EVENING_14, SETUP);
  assert.equal(r.verdict, 'action', text(r));
  assert.deepEqual(r.problems, []);
  assert.match(r.actions.join('\n'), /not run for 3 days[\s\S]*double-click/);
  assert.match(text(r), /2026-10-13[^\n]*not fetched 2 \(salebybill, pay\)/);
  assert.match(text(r), /2026-10-12[^\n]*snapshot[^\n]*lost for good/);
});

test('FoodStory ดึงแล้วแต่มีรายงานล้ม = ปัญหา (ให้กดใหม่)', () => {
  const s = healthy();
  const r = buildStatus({ ...s, foodstoryDaily: replace(s.foodstoryDaily, folder('2026-10-13', { perDay: { ...ALL_FS, pay: ['failed', 'x'] }, pictures: PICS_FS })) }, EVENING_14, SETUP);
  assert.equal(r.verdict, 'problem');
  assert.match(r.problems.join('\n'), /2026-10-13[^\n]*pay/);
});

// ── FoodStory รันตามเวลา (exporter-foodstory-scheduled-daily ใบ 01) — เครื่องที่มีคีย์ 2captcha: Windmill รัน FoodStory 12:00 + เก็บตก 15:00/18:00
// เหมือน HotelTime จึงใช้กติกาเวลาและคำพูดแบบ Site ที่รันเอง ไม่ใช่ "พนักงานกด" ──
const SCHEDULED: StatusSetup = { ...SETUP, foodstoryScheduled: true };
const STAFF_WORDING = /ดับเบิลคลิก|กด captcha|ไม่ได้กด|กดใหม่|กดซ้ำ|กดครั้งถัดไป|พนักงานกด/;
/** คำอังกฤษที่ส่งเข้า Discord (`notes`) ต้องไม่มีคำของ "พนักงานกด" เช่นกัน */
const STAFF_WORDING_EN = /double-click|solve the captcha|press again|Exporter - FoodStory Daily/;
const notesOf = (r: ReturnType<typeof buildStatus>) => [...r.notes.problems, ...r.notes.actions].join('\n');

test('🔴 FoodStory รันตามเวลา: เมื่อวานยังไม่ได้ดึงก่อน 08:50 = รอรอบ 08 · หลังนั้น = ปัญหาชี้ Windmill · ไม่มีคำของ "พนักงานกด" เลย', () => {
  const s = healthy();
  const noYesterday = { ...s, foodstoryDaily: replace(without(s.foodstoryDaily, '2026-10-14'), folder('2026-10-13', { pictures: PICS_FS })) };
  const early = buildStatus(noYesterday, thai('2026-10-14T08:30'), SCHEDULED);
  assert.equal(early.verdict, 'ok', text(early));
  assert.match(text(early), /FoodStory daily \(runs by itself in rounds 08 · 12 · 16 · 20 · 23\)/); // ADR-0017: same rounds as HotelTime
  assert.match(text(early), /2026-10-13[^\n]*waiting for the 08:00 round/);
  assert.doesNotMatch(text(early), STAFF_WORDING);
  const late = buildStatus(noYesterday, thai('2026-10-14T09:30'), SCHEDULED);
  assert.equal(late.verdict, 'problem');
  assert.match(late.problems.join('\n'), /2026-10-13[\s\S]*Windmill/);
  assert.doesNotMatch(text(late), STAFF_WORDING);
  assert.doesNotMatch(notesOf(late), STAFF_WORDING_EN);
  assert.equal(late.sites[1]!.mode, 'auto');
  assert.equal(late.setup.foodstoryScheduled, true);
  // เครื่องที่ไม่มีคีย์ = พนักงานกดเหมือนเดิม
  const manual = buildStatus(noYesterday, thai('2026-10-14T09:30'), SETUP);
  assert.equal(manual.sites[1]!.mode, 'manual');
  assert.match(text(manual), /FoodStory daily \(pressed by hand\)/);
  assert.equal(manual.setup.foodstoryScheduled, false);
});

test('🔴 FoodStory รันตามเวลา: รายงานของเมื่อวานล้มก่อน 12:50 = รอบ 12 ลองซ้ำ · หลังจากนั้น = ปัญหา (ไม่ให้ไปกดใหม่)', () => {
  const s = healthy();
  const failing = { ...s, foodstoryDaily: replace(s.foodstoryDaily, folder('2026-10-13', { perDay: { ...ALL_FS, pay: ['failed', 'x'] }, pictures: PICS_FS })) };
  assert.equal(buildStatus(failing, thai('2026-10-14T11:00'), SCHEDULED).verdict, 'ok');
  const evening = buildStatus(failing, thai('2026-10-14T19:00'), SCHEDULED);
  assert.equal(evening.verdict, 'problem');
  assert.match(evening.problems.join('\n'), /2026-10-13[^\n]*pay/);
  assert.doesNotMatch(text(evening), STAFF_WORDING);
});

test('🔴 FoodStory รันตามเวลา: ยังไม่เคยมีรอบเลย = ปัญหาให้เช็ค Windmill (เหมือน HotelTime) · ขาดเกินเพดาน = รอบ Windmill ถัดไปเติมเอง', () => {
  const s = healthy();
  const never = buildStatus({ ...s, foodstoryDaily: [] }, EVENING_14, SCHEDULED);
  assert.match(never.problems.join('\n'), /no FoodStory round has ever run[\s\S]*Windmill/);
  assert.ok(never.notes.problems.some((n) => /No FoodStory run has ever been recorded/.test(n)), never.notes.problems.join('\n'));
  assert.doesNotMatch(text(never), STAFF_WORDING);
  const backlog = buildStatus(s, EVENING_14, { ...SCHEDULED, goLive: '2026-10-01' });
  assert.match(backlog.actions.join('\n'), /FoodStory[^\n]*is 4 days of data behind[^\n]*Windmill/);
  assert.doesNotMatch(backlog.actions.join('\n'), STAFF_WORDING);
  assert.doesNotMatch(`${notesOf(never)}\n${notesOf(backlog)}`, STAFF_WORDING_EN);
});

test('FoodStory รันตามเวลา: รายเดือนไม่บอกให้กด captcha / --headful (login แก้ captcha เองแล้ว) · ไม่มีคีย์ = ข้อความเดิม', () => {
  const s = { ...healthy(), foodstoryMonthly: [] };
  const scheduled = buildStatus(s, EVENING_14, SCHEDULED);
  assert.match(scheduled.actions.join('\n'), /monthly reports of 2026-09[^\n]*--report all/);
  assert.doesNotMatch([...scheduled.actions, ...scheduled.notes.actions].join('\n'), /--headful|captcha/);
  const failed = buildStatus({ ...healthy(), foodstoryMonthly: [month('2026-09', 2)] }, EVENING_14, SCHEDULED);
  assert.doesNotMatch([...failed.problems, ...failed.notes.problems].join('\n'), /--headful|captcha/);
  assert.match(buildStatus(s, EVENING_14, SETUP).actions.join('\n'), /--headful \(captcha needs a person\)/);
});

// ── login ล้ม (exporter-foodstory-scheduled-daily ใบ 02) — รอบที่ login ไม่ผ่านบันทึกทุกรายงานในแผนเป็นล้มด้วยเหตุผลที่มีตัวบอก login ล้ม ·
// status พูดบรรทัดเดียวว่า login ไม่สำเร็จเพราะอะไร แทนที่จะให้คนอ่านไล่ชื่อรายงานที่ล้มด้วยเหตุผลเดียวกัน ──
const LOGIN = loginFailureReason('แก้ reCAPTCHA อัตโนมัติไม่สำเร็จ: ERROR_ZERO_BALANCE');
const loginFailed = (s: StoreSnapshot): StoreSnapshot => ({
  ...s,
  foodstoryDaily: replace(replace(s.foodstoryDaily,
    folder('2026-10-13', { perDay: { salebybill: ['failed', LOGIN], pay: ['failed', LOGIN] }, pictures: PICS_FS })),
  folder('2026-10-14', { pictures: { current_stock: ['failed', LOGIN], salebymonthsum: ['failed', LOGIN] } })),
});

test('🔴 FoodStory login ล้ม (รันตามเวลา): บรรทัดเดียวบอกเหตุผล · ก่อนรอบ 08 จบ = รอ · หลังจากนั้น = ปัญหาชี้ Windmill · ไม่ใช่ "ให้ไปกด"', () => {
  const noon = buildStatus(loginFailed(healthy()), thai('2026-10-14T07:30'), SCHEDULED);
  const line = noon.sections.flatMap((x) => x.lines).filter((l) => /login failed/.test(l.text));
  assert.equal(line.length, 1, text(noon));
  assert.equal(line[0]!.level, 'wait');
  assert.match(line[0]!.text, /FoodStory login failed — แก้ reCAPTCHA อัตโนมัติไม่สำเร็จ: ERROR_ZERO_BALANCE[^\n]*retries by itself/);
  const evening = buildStatus(loginFailed(healthy()), thai('2026-10-14T19:00'), SCHEDULED);
  assert.equal(evening.verdict, 'problem');
  // บรรทัดเดียว "แทน" การไล่รายงาน — บรรทัดของวันที่ล้มเพราะ login อย่างเดียวไม่นับซ้ำเป็นปัญหา (code review ใบ 02)
  assert.equal(evening.problems.length, 1, evening.problems.join('\n'));
  assert.match(evening.problems[0]!, /^FoodStory login failed[^\n]*ERROR_ZERO_BALANCE[^\n]*Windmill/);
  assert.match(text(evening), /2026-10-13[^\n]*failed because of login 2/);
  // ตัวบอกภายในไม่หลุดไปให้คนอ่าน
  assert.doesNotMatch(renderStatus(evening), /login ล้มทั้งรอบ|login failed for the whole round|exporter:login-failed/);
  const en = evening.notes.problems.filter((n) => /login failed/.test(n));
  assert.equal(en.length, 1, evening.notes.problems.join('\n'));
  assert.match(en[0]!, /^FoodStory login failed — แก้ reCAPTCHA อัตโนมัติไม่สำเร็จ: ERROR_ZERO_BALANCE — [^\n]*Windmill/);
  assert.doesNotMatch(text(evening), STAFF_WORDING);
  assert.doesNotMatch(notesOf(evening), STAFF_WORDING_EN);
});

test('FoodStory login ล้ม (พนักงานกด): บรรทัดเดียวบอกเหตุผล ให้ดับเบิลคลิกใหม่ · รายงานล้มแบบอื่นไม่มีบรรทัด login', () => {
  const r = buildStatus(loginFailed(healthy()), thai('2026-10-14T19:00'), SETUP);
  assert.match(r.problems.join('\n'), /FoodStory login failed[^\n]*ERROR_ZERO_BALANCE[^\n]*double-click again/);
  const s = healthy();
  const other = buildStatus({ ...s, foodstoryDaily: replace(s.foodstoryDaily, folder('2026-10-13', { perDay: { ...ALL_FS, pay: ['failed', 'x'] }, pictures: PICS_FS })) }, thai('2026-10-14T19:00'), SCHEDULED);
  assert.doesNotMatch(`${text(other)}\n${notesOf(other)}`, /login/);
});

test('🔴 สิ่งที่ต้องทำ: ยังไม่ตั้งวันเริ่มใช้งาน · ยังไม่ตั้ง URL ของ webhook · วันขาดเกินที่รอบเดียวเติมได้', () => {
  const s = healthy();
  const unset = buildStatus(s, EVENING_14, { ...SETUP, goLive: null, webhookExport: false, webhookUpload: false });
  assert.equal(unset.verdict, 'action');
  assert.match(unset.actions.join('\n'), /EXPORTER_GO_LIVE/);
  assert.match(unset.actions.join('\n'), /DISCORD_WEBHOOK_URL/);
  // ตั้งวันเริ่มใช้งานย้อนไปวันที่ 1 แต่คลังมีตั้งแต่วันที่ 8 — HotelTime ขาด 1–7 (7 วัน) รอบเดียวเติม 3 → เกิน 4
  const backlog = buildStatus(s, EVENING_14, { ...SETUP, goLive: '2026-10-01' });
  assert.match(backlog.actions.join('\n'), /HotelTime[^\n]*is 4 days of data behind/);
  assert.match(backlog.actions.join('\n'), /FoodStory[^\n]*is 4 days of data behind/);
});

test('🔴 คลังที่มีรอบรูปแบบเดิม (ช่วงเหลื่อม 3 วัน, ดึงวันนั้นเอง) อ่านได้ไม่ล้ม — แสดงเป็นประวัติ ไม่นับเป็นขาด/ล้ม ก่อนวันเริ่มใช้งาน', () => {
  const s = healthy();
  const old = folder('2026-10-07', { sameDay: { postings: 'data', invoices: ['failed', 'Timeout'] }, pictures: PICS_HT });
  const r = buildStatus({ ...s, hoteltime: [old, ...s.hoteltime] }, EVENING_14, SETUP, { windowDays: 8 });
  assert.equal(r.verdict, 'ok', text(r));
  assert.match(text(r), /2026-10-07[^\n]*old-format[^\n]*history/);
  // ไม่ตั้งวันเริ่มใช้งาน: วันแรกที่มีผลแบบใหม่เป็นจุดเริ่ม — วันก่อนหน้านั้นเป็นประวัติ ไม่ใช่ "ยังไม่ได้ดึง"
  const fresh = buildStatus({ ...s, hoteltime: [old, ...s.hoteltime.filter((f) => f.day >= '2026-10-12')] }, EVENING_14, { ...SETUP, goLive: null }, { windowDays: 8 });
  assert.deepEqual(fresh.problems, [], text(fresh));
});

test('🔴 snapshot ปิดงวดแยกจากรายงาน snapshot ที่ถ่ายในวันนั้น: ล้ม = เรื่องของงวด (บอกว่าลองซ้ำได้ถึงวันไหน) ไม่ใช่ความล้มของวันที่ 30', () => {
  const s = healthy();
  const sep30 = folder('2026-09-30', { closes: { 'trial-balance': ['failed', 'Timeout'] } });
  const r = buildStatus({ ...s, hoteltime: [sep30, ...s.hoteltime] }, thai('2026-10-03T20:00'), { ...SETUP, goLive: '2026-09-01' });
  assert.match(r.problems.join('\n'), /period-close snapshot[^\n]*2026-09[^\n]*trial-balance[^\n]*2026-10-07/);
  const ht = r.sites.find((x) => x.site === 'hoteltime')!;
  assert.deepEqual(ht.days.find((d) => d.day === '2026-09-30')!.pictures!.failed, []);
  assert.deepEqual(ht.closes.map((c) => [c.periodEnd, c.failed.map((f) => f.report)]), [['2026-09-30', ['trial-balance']]]);
  const done = buildStatus({ ...s, hoteltime: [folder('2026-09-30', { closes: { 'trial-balance': 'data' } }), ...s.hoteltime] },
    thai('2026-10-03T20:00'), { ...SETUP, goLive: '2026-09-01' });
  assert.match(text(done), /period-close snapshot[^\n]*2026-09[^\n]*complete 1\/1/);
});

test('🔴 --json: ต่อ Site × วันของข้อมูล มีรายชื่อว่าง/ล้ม/ยังไม่ได้ดึง และ snapshot หาย — โครงสร้างที่ใบ 08 ใช้สร้างข้อความ Discord', () => {
  const s = healthy();
  const r = buildStatus({ ...s, hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: { postings: ['failed', 'x'], invoices: 'data' }, pictures: { arrivals: 'data' } })) },
    EVENING_14, SETUP);
  const ht = r.sites.find((x) => x.site === 'hoteltime')!;
  const d13 = ht.days.find((d) => d.day === '2026-10-13')!;
  assert.deepEqual(d13.perDay, { total: 3, data: 1, empty: [], failed: [{ report: 'postings', error: 'x', errorKind: 'other' }], notFetched: ['cancelled'] });
  assert.deepEqual(d13.pictures, { total: 2, taken: 1, empty: [], failed: [], refreshFailed: [], missing: ['trial-balance'] });
  assert.equal(ht.days.find((d) => d.day === '2026-10-14')!.perDay, null); // วันนี้ยังไม่ถึงกำหนด
  assert.deepEqual(r.setup, { goLive: '2026-10-08', webhookExport: true, webhookUpload: true, foodstoryScheduled: false });
});

test('FoodStory รายเดือนของเดือนที่แล้ว: ยังไม่มีก่อนวันที่ 5 = แสดงเฉย ๆ · หลังวันที่ 5 = ต้องทำ · มีแต่ล้ม = ปัญหา', () => {
  const s = healthy();
  const noMonth = { ...s, foodstoryMonthly: [] };
  const early = buildStatus(noMonth, thai('2026-10-04T10:00'), SETUP);
  assert.doesNotMatch(early.actions.join('\n'), /2026-09/);
  assert.match(text(early), /monthly reports of 2026-09/);
  assert.match(buildStatus(noMonth, thai('2026-10-14T10:00'), SETUP).actions.join('\n'), /2026-09/);
  assert.equal(buildStatus({ ...s, foodstoryMonthly: [month('2026-09', 2)] }, EVENING_14, SETUP).verdict, 'problem');
});

test('ตัดวันตามเวลาไทย: 00:30 ของวันที่ 15 (ยังเป็นวันที่ 14 ใน UTC) วันนี้คือ 15 — ข้อมูลวันที่ 14 ยังไม่ถึงกำหนด (07:00) ไม่ใช่ขาด', () => {
  const r = buildStatus(healthy(), thai('2026-10-15T00:30'), SETUP);
  assert.match(text(r), /2026-10-15/);
  assert.doesNotMatch(r.problems.join('\n'), /2026-10-14/);
});

test('ยังไม่เคยมีรอบ HotelTime เลย = ปัญหา บอกให้ตั้งค่า Windmill · โฟลเดอร์ที่ยังไม่มีบันทึกผล (กำลังรัน) วันนี้ = รอ · _run.json อ่านไม่ได้ = ปัญหา', () => {
  const none = buildStatus({ hoteltime: [], foodstoryDaily: [], foodstoryMonthly: [] }, EVENING_14, SETUP);
  assert.equal(none.verdict, 'problem');
  assert.match(none.problems.join('\n'), /Windmill/);
  const s = healthy();
  const running = buildStatus({ ...s, hoteltime: replace(s.hoteltime, { day: '2026-10-14', record: 'running' }) }, thai('2026-10-14T13:00'), SETUP);
  assert.match(text(running), /running/);
  assert.equal(running.verdict, 'ok', text(running));
  const bad = buildStatus({ ...s, hoteltime: replace(s.hoteltime, { day: '2026-10-11', record: 'unreadable' }), foodstoryMonthly: [{ ...month('2026-09'), state: 'unreadable' }] },
    EVENING_14, SETUP);
  assert.equal(bad.problems.filter((p) => /cannot be read/.test(p)).length, 2);
});

test('มีทั้งปัญหาและสิ่งที่ต้องทำ: บรรทัดสุดท้ายต้องเป็น ✘ (คนอ่านแค่บรรทัดท้ายต้องไม่พลาดปัญหา)', () => {
  const out = renderStatus(buildStatus({ hoteltime: [], foodstoryDaily: [], foodstoryMonthly: [] }, EVENING_14, { ...SETUP, webhookExport: false, webhookUpload: false })).trimEnd().split('\n');
  assert.match(out.at(-1)!, /^✘/);
});

// ── คำสั่งจริงกับคลังปลอม ──
const EXPORTER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dirs: string[] = [];
after(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
async function writeFolder(dataDir: string, site: string, f: Folder): Promise<void> {
  const dir = path.join(dataDir, site, 'daily', f.day.slice(0, 7), f.day);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, '_run.json'), typeof f.record === 'string' ? '{}' : JSON.stringify({ ...f.record, site }));
}
function status(dataDir: string, at: string, env: Record<string, string>, json = false) {
  const r = spawnSync(process.execPath, ['src/index.ts', 'status', '--data', dataDir, '--at', at, ...(json ? ['--json'] : [])],
    { cwd: EXPORTER, encoding: 'utf8', env: { ...process.env, EXPORTER_GO_LIVE: '', DISCORD_WEBHOOK_URL_EXPORT: '', DISCORD_WEBHOOK_URL_UPLOAD: '', TWOCAPTCHA_API_KEY: '', ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test('exporter status กับคลังปลอม: แคตตาล็อกจริงของทั้งสอง Site · ค่าตั้งจาก env · exit 1 เมื่อมีปัญหา · --json ไม่มี URL ของ webhook', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'status-data-'));
  dirs.push(dataDir);
  await writeFolder(dataDir, 'hoteltime', folder('2026-10-13', { perDay: { postings: 'data' } }));
  const env = { EXPORTER_GO_LIVE: '2026-10-13', DISCORD_WEBHOOK_URL_EXPORT: 'https://discord.com/api/webhooks/1/secret-token' };
  const r = status(dataDir, '2026-10-14T20:00', env, true);
  assert.equal(r.code, 1, r.out); // HotelTime วันที่ 13 ยังไม่ได้ดึงเกือบทุกรายงานของแคตตาล็อกจริง
  const parsed = JSON.parse(r.out);
  assert.deepEqual(parsed.setup, { goLive: '2026-10-13', webhookExport: true, webhookUpload: false, foodstoryScheduled: false });
  assert.doesNotMatch(r.out, /secret-token/);
  // มีคีย์ 2captcha = FoodStory รันตามเวลา · บอกแค่ว่ามี ไม่เคยแสดงค่าคีย์
  const keyed = JSON.parse(status(dataDir, '2026-10-14T20:00', { ...env, TWOCAPTCHA_API_KEY: 'secret-captcha-key' }, true).out);
  assert.equal(keyed.setup.foodstoryScheduled, true);
  assert.equal(keyed.sites[1].mode, 'auto');
  assert.doesNotMatch(JSON.stringify(keyed), /secret-captcha-key/);
  const d13 = parsed.sites[0].days.find((d: { day: string }) => d.day === '2026-10-13');
  assert.equal(d13.perDay.total, 25); // 22 + audit-trail (ADR-0012) + vat-output (gold-feed ticket 01) + vat-inspection (ticket 04)
  assert.equal(d13.perDay.data, 1); // postings เป็นรายงานตามวันจริงของ HotelTime

  await writeFolder(dataDir, 'hoteltime', { day: '2026-10-12', record: 'unreadable' });
  const shaped = status(dataDir, '2026-10-14T20:00', env);
  assert.match(shaped.out, /2026-10-12[\s\S]*cannot be read/);
  assert.doesNotMatch(shaped.out, /TypeError|at .*\.ts:/);
});

test('exporter status: โฟลเดอร์คลังไม่มีอยู่ = บอกว่าหาไม่เจอ (ไม่โทษ Windmill) exit 2 · option ผิด exit 2 · --at ไม่มี timezone = เวลาไทย', async () => {
  const missing = status('/nonexistent/exporter-data', '2026-10-12T13:05:00Z', {});
  assert.equal(missing.code, 2, missing.out);
  assert.match(missing.out, /data store folder[^\n]*not found/);
  assert.doesNotMatch(missing.out, /Windmill/);
  const dataDir = await mkdtemp(path.join(tmpdir(), 'status-data-'));
  dirs.push(dataDir);
  const badOpt = spawnSync(process.execPath, ['src/index.ts', 'status', '--data', dataDir, '--days', '1'], { cwd: EXPORTER, encoding: 'utf8' });
  assert.equal(badOpt.status, 2);
  const local = status(dataDir, '2026-10-12T00:30', {}, true);
  assert.equal(JSON.parse(local.out).at, '2026-10-12 00:30');
});

// ── จาก code review ใบ 07 ──

test('🔴 --json: ทุกวันและทุกงวดมี level + note ตามกติกาของรอบ — ใบ 08 ไม่ต้องคิดกติกาเวลาซ้ำ · บอกว่าไม่ได้กดมากี่วันเป็นตัวเลข', () => {
  const s = healthy();
  const failing = { ...s, hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: { ...ALL_HT, postings: ['failed', 'x'] }, pictures: PICS_HT })) };
  const morning = buildStatus(failing, thai('2026-10-14T08:30'), SETUP).sites[0]!.days.find((d) => d.day === '2026-10-13')!;
  assert.equal(morning.level, 'wait');
  assert.match(morning.note, /08:00 round/);
  const midday = buildStatus(failing, thai('2026-10-14T11:00'), SETUP).sites[0]!.days.find((d) => d.day === '2026-10-13')!;
  assert.equal(midday.level, 'info');
  assert.match(midday.note, /12:00 round tries again/);
  const evening = buildStatus(failing, thai('2026-10-14T19:00'), SETUP).sites[0]!.days.find((d) => d.day === '2026-10-13')!;
  assert.equal(evening.level, 'problem');
  const fs = buildStatus({ ...s, foodstoryDaily: s.foodstoryDaily.filter((f) => f.day <= '2026-10-10') }, EVENING_14, SETUP).sites[1]!;
  assert.equal(fs.daysSinceLastRun, 3);
});

test('🔴 FoodStory กดวันนี้แล้วแต่ยังขาดเกินที่กดครั้งเดียวเติมได้ — ไม่บอกว่า "ยังไม่ได้กดวันนี้"', () => {
  const s = healthy();
  // กดวันนี้ (14) ได้ snapshot ของวันนี้ + วันที่ 13 แต่วันที่ 9–12 ยังขาด
  const fs = [folder('2026-10-08', { perDay: ALL_FS }), { ...folder('2026-10-13', { perDay: ALL_FS }) }, folder('2026-10-14', { pictures: PICS_FS })];
  const r = buildStatus({ ...s, foodstoryDaily: fs }, EVENING_14, SETUP);
  assert.doesNotMatch(r.actions.join('\n'), /not run today yet/);
  assert.match(r.actions.join('\n'), /ran today but some days are still missing/);
});

test('🔴 วันเริ่มใช้งานอยู่หลังวันนี้ = สิ่งที่ต้องทำ (พิมพ์ผิด? ยังไม่ดึงรายงานตามวันเลย) · ตั้งผิดรูปแบบ = สิ่งที่ต้องทำ บอกค่าที่อ่านไม่ออก', () => {
  const future = buildStatus(healthy(), EVENING_14, { ...SETUP, goLive: '2027-01-01' });
  assert.match(future.actions.join('\n'), /2027-01-01[^\n]*after today/);
  const typo = buildStatus(healthy(), EVENING_14, { ...SETUP, goLive: null, goLiveError: 'EXPORTER_GO_LIVE ต้องเป็นวันที่จริง — ได้มา "2026-13-01"' });
  assert.match(typo.actions.join('\n'), /2026-13-01/);
  assert.equal(typo.setup.goLiveError !== undefined, true);
});

test('🔴 snapshot ปิดงวดที่ถึงกำหนดแต่ยังไม่มีรอบไหนลองเลย (เครื่องดับวันที่ 1) ไม่เงียบ — HotelTime ก่อนรอบเที่ยงของวันที่ 1 = รอ · หลังจากนั้น = ปัญหา', () => {
  const s = { ...healthy(), hoteltime: [folder('2026-09-30', { perDay: ALL_HT, pictures: PICS_HT })] };
  const setup = { ...SETUP, goLive: '2026-09-01' };
  const morning = buildStatus(s, thai('2026-10-01T09:00'), setup).sites[0]!.closes;
  assert.deepEqual(morning.map((c) => [c.periodEnd, c.level, c.missing]), [['2026-09-30', 'wait', ['trial-balance']]]);
  const later = buildStatus(s, thai('2026-10-02T20:00'), setup);
  assert.match(later.problems.join('\n'), /period-close snapshot of month 2026-09[^\n]*trial-balance[^\n]*2026-10-07/);
});

test('ข้ามปี: 2027-01-02 — ข้อมูลวันที่ 1 ม.ค. ถึงกำหนด · snapshot ปิดงวดของ ธ.ค. และปี 2026 อยู่ในโฟลเดอร์ 2026-12-31 · รายเดือนที่ต้องมีคือ 2026-12', () => {
  const s: StoreSnapshot = {
    hoteltime: [folder('2026-12-31', { perDay: ALL_HT, pictures: PICS_HT, closes: { 'trial-balance': 'data' } }), folder('2027-01-01', { perDay: ALL_HT, pictures: PICS_HT })],
    foodstoryDaily: [folder('2026-12-31', { perDay: ALL_FS, pictures: PICS_FS, closes: { salebymonthsum: 'data' } }), folder('2027-01-01', { perDay: ALL_FS, pictures: PICS_FS })],
    foodstoryMonthly: [],
  };
  const r = buildStatus(s, thai('2027-01-02T20:00'), { ...SETUP, goLive: '2026-12-31' });
  assert.match(text(r), /yesterday 2027-01-01[^\n]*with data 2/);
  assert.match(text(r), /period-close snapshot of month 2026-12[^\n]*complete 1\/1/);
  assert.match(text(r), /period-close snapshot of year 2026[^\n]*complete 1\/1/);
  assert.match(text(r), /monthly reports of 2026-12/); // ก่อนวันที่ 5 = แสดงเฉย ๆ
});

test('โฟลเดอร์ของวันที่ผ่านมาที่ไม่มีบันทึกผล (รอบตายกลางทาง) = ปัญหา · HotelTime', () => {
  const s = healthy();
  const r = buildStatus({ ...s, hoteltime: replace(s.hoteltime, { day: '2026-10-10', record: 'running' }) }, EVENING_14, SETUP);
  assert.match(r.problems.join('\n'), /2026-10-10[^\n]*did not finish/);
});

test('🔴 คลังรอบรูปแบบเดิมจริง (ไฟล์ CSV, ช่วงเหลื่อม 3 วัน, runs ว่างของ ticket 11, ใบที่ไม่อยู่ในแคตตาล็อก) อ่านได้ไม่ล้ม — เป็นประวัติ', () => {
  const csvEra: Folder = {
    day: '2026-10-05',
    record: {
      site: 'hoteltime', kind: 'daily', dataThrough: '2026-10-05', skipped: [], runs: [],
      reports: {
        postings: { report: 'postings', status: 'ok', rows: 30, range: { from: '2026-10-03', to: '2026-10-05' }, actualRange: { from: '2026-10-03', to: '2026-10-05' },
          files: [{ file: '2026-10-03_2026-10-05__postings.csv', rows: 30, sha256: 'ab'.repeat(32) }], attempts: 1, finishedAt: '2026-10-05T06:00:00.000Z' },
        'retired-report': { report: 'retired-report', status: 'failed', error: 'x', attempts: 1, finishedAt: '2026-10-05T06:00:00.000Z' },
      },
    },
  };
  const s = healthy();
  const r = buildStatus({ ...s, hoteltime: [csvEra, ...s.hoteltime] }, thai('2026-10-10T20:00'), { ...SETUP, goLive: '2026-10-08' });
  assert.match(text(r), /2026-10-05[^\n]*old-format[^\n]*history/);
  assert.doesNotMatch(r.problems.join('\n'), /2026-10-05|retired-report/);
});

test('🔴 snapshot ปิดงวดแบบรายงานตามวัน (เจ้าของเลือก 2026-10-14): HotelTime ล้มวันที่ 1 = ปัญหา (รอบถัดไปลองซ้ำเอง) · พ้นช่วงลองซ้ำ = ปัญหา "หายถาวร" (ให้คนเห็นว่าหายจริง)', () => {
  const s = { ...healthy(), hoteltime: [folder('2026-09-30', { perDay: ALL_HT, pictures: PICS_HT, closes: { 'trial-balance': ['failed', 'Timeout'] } })] };
  const setup = { ...SETUP, goLive: '2026-09-01' };
  const close = (at: string) => buildStatus(s, thai(at), setup).sites[0]!.closes[0]!;
  assert.equal(close('2026-10-01T16:00').level, 'problem');
  assert.equal(close('2026-10-01T19:00').level, 'problem');
  assert.equal(close('2026-10-03T10:00').level, 'problem');
  const lost = buildStatus(s, thai('2026-10-09T10:00'), setup);
  assert.match(lost.problems.join('\n'), /period-close snapshot of month 2026-09[^\n]*lost for good/);
});

// ticket 06 ของ exporter-upload-to-uploader: backlog ของขาอัปโหลด — `opts.uploadBacklog` เป็น optional โดยตั้งใจ
// (เรียกแบบเดิมไม่ใส่ต้องให้ผลเหมือนเดิมทุกตัวอักษร ไม่ใช่แค่ไม่พัง)

test('ไม่ใส่ uploadBacklog เลย (เรียกแบบเดิม) → ไม่มี section ใหม่ ผลเหมือนก่อนมี ticket 06 ทุกตัวอักษร', () => {
  const withOpt = buildStatus(healthy(), EVENING_14, SETUP, {});
  const withoutOpt = buildStatus(healthy(), EVENING_14, SETUP);
  assert.deepEqual(withOpt, withoutOpt);
  assert.doesNotMatch(text(withOpt), /Upload leg/);
});

test('uploadBacklog: ไม่มีไฟล์ค้างเลยทั้งสอง site → section บอกว่าไม่มีไฟล์ค้าง ไม่กระทบ verdict', () => {
  const r = buildStatus(healthy(), EVENING_14, SETUP, {
    uploadBacklog: [
      { site: 'hoteltime', pending: 0, blocked: 0, stuck: 0, empty: 0 },
      { site: 'foodstory', pending: 0, blocked: 0, stuck: 0, empty: 0 },
    ],
  });
  assert.equal(r.verdict, 'ok');
  assert.match(text(r), /HotelTime: no file waiting/);
  assert.match(text(r), /FoodStory: no file waiting/);
});

test('uploadBacklog: มีไฟล์รอส่ง/ว่างเฉย ๆ (ไม่ผิดปกติ) → โชว์ตัวเลขแยกกัน แต่ไม่ดึง verdict ให้แย่ลง', () => {
  const r = buildStatus(healthy(), EVENING_14, SETUP, {
    uploadBacklog: [
      { site: 'hoteltime', pending: 5, blocked: 0, stuck: 0, empty: 3 },
      { site: 'foodstory', pending: 0, blocked: 0, stuck: 0, empty: 0 },
    ],
  });
  assert.equal(r.verdict, 'ok');
  assert.deepEqual([r.problems, r.actions], [[], []]);
  assert.match(text(r), /HotelTime: waiting to be sent 5[^\n]*empty, not announced 3/);
});

test('uploadBacklog: ไฟล์ค้างถาวร (stuck) → เป็นปัญหา (ปนไปที่ verdict) แยกตัวเลขจากรอส่งชัดเจน', () => {
  const r = buildStatus(healthy(), EVENING_14, SETUP, {
    uploadBacklog: [
      { site: 'hoteltime', pending: 2, blocked: 0, stuck: 1, empty: 0 },
      { site: 'foodstory', pending: 0, blocked: 0, stuck: 0, empty: 0 },
    ],
  });
  assert.equal(r.verdict, 'problem');
  assert.match(r.problems.join('\n'), /HotelTime[^\n]*stuck for good 1/);
  assert.match(text(r), /waiting to be sent 2[^\n]*stuck for good 1/); // ตัวเลขแยกกัน ไม่ปนเป็นก้อนเดียว
});

test('uploadBacklog: ไฟล์ถูกบล็อกเพราะ as_of ย้อนหลัง (ไม่มี stuck) → เป็นสิ่งที่ต้องทำ ไม่ใช่ปัญหาหนักสุด', () => {
  const r = buildStatus(healthy(), EVENING_14, SETUP, {
    uploadBacklog: [
      { site: 'hoteltime', pending: 0, blocked: 2, stuck: 0, empty: 0 },
      { site: 'foodstory', pending: 0, blocked: 0, stuck: 0, empty: 0 },
    ],
  });
  assert.equal(r.verdict, 'action');
  assert.match(r.actions.join('\n'), /HotelTime[^\n]*blocked \(as_of\) 2[^\n]*talk to the uploader team/);
});

// ── ADR-0011: snapshot ที่ถ่ายซ้ำรอบเย็น ──
const WITH_REFRESH_SETUP: StatusSetup = {
  ...SETUP,
  catalog: { ...SETUP.catalog, hoteltime: HT.map((r) => (r.family === 'picture' ? { ...r, refreshAtHour: 18 } : r)) },
};

test('snapshot ถ่ายซ้ำรอบเย็นล้ม (รอบเที่ยงได้แล้ว) = ไม่ใช่ปัญหา แต่ยังบอกในสรุป · จำนวน snapshot ยังนับต่อรายงาน ไม่เบิ้ล', () => {
  const s = healthy();
  const bad = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-14', { pictures: { ...PICS_HT, 'arrivals@refresh': ['failed', 'Timeout'] } })),
  }, EVENING_14, WITH_REFRESH_SETUP);
  assert.equal(bad.verdict, 'ok', text(bad));
  assert.deepEqual(bad.problems, []);
  assert.match(text(bad), /2026-10-14[^\n]*snapshot complete 2\/2[^\n]*evening re-take failed 1 \(arrivals\)/);

  const good = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-14', { pictures: { ...PICS_HT, 'arrivals@refresh': 'data' } })),
  }, EVENING_14, WITH_REFRESH_SETUP);
  assert.equal(good.verdict, 'ok', text(good));
  assert.match(text(good), /2026-10-14[^\n]*snapshot complete 2\/2/);
});

// review ความปลอดภัย: รอบเย็นที่ล้มทั้งรอบ (login/รหัสผ่านเปลี่ยน/เบราว์เซอร์พัง) ต้องไม่ถูกลดระดับเป็นแค่ info — ล้มบางใบ = info · ล้มทุกใบ = ปัญหา
test('🔴 รอบเย็นถ่ายซ้ำล้มทุกใบ (ทั้งรอบล้ม) = ปัญหา · ล้มบางใบ = แค่บอกในสรุป', () => {
  const s = healthy();
  const withRefresh = (refresh: Record<string, Result>) => buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-14', { pictures: { ...PICS_HT, ...refresh } })),
  }, EVENING_14, WITH_REFRESH_SETUP);
  const all = withRefresh({ 'arrivals@refresh': ['failed', 'Timeout'], 'trial-balance@refresh': ['failed', 'Timeout'] });
  assert.equal(all.verdict, 'problem', text(all));
  const some = withRefresh({ 'arrivals@refresh': ['failed', 'Timeout'], 'trial-balance@refresh': 'data' });
  assert.equal(some.verdict, 'ok', text(some));
});

// ── ADR-0013: extra snapshot rounds (06 and 23) are judged like the 18:00 re-take, each on its own ──
test('extra round 23:00 failed for some reports = not a problem, only said in the summary; "snapshot N/N" is not double counted', () => {
  const s = healthy();
  const r = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-14', { pictures: { ...PICS_HT, 'arrivals@refresh-23': ['failed', 'Timeout'], 'trial-balance@refresh-23': 'data' } })),
  }, EVENING_14, WITH_REFRESH_SETUP);
  assert.equal(r.verdict, 'ok', text(r));
  assert.deepEqual(r.problems, []);
  assert.match(text(r), /2026-10-14[^\n]*snapshot complete 2\/2[^\n]*23:00 re-take failed 1 \(arrivals\)/);
});

test('🔴 an extra round where every report failed (login/browser) = problem, even though the noon snapshots are fine', () => {
  const s = healthy();
  const all = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-14', { pictures: { ...PICS_HT, 'arrivals@refresh-06': ['failed', 'Timeout'], 'trial-balance@refresh-06': ['failed', 'Timeout'] } })),
  }, EVENING_14, WITH_REFRESH_SETUP);
  assert.equal(all.verdict, 'problem', text(all));
});

test('the rounds are judged separately: slot 23 half failed and slot 06 all ok stays ok; the 18:00 wording is unchanged', () => {
  const s = healthy();
  const r = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-14', {
      pictures: { ...PICS_HT, 'arrivals@refresh': ['failed', 'Timeout'], 'arrivals@refresh-06': 'data', 'trial-balance@refresh-06': 'data', 'arrivals@refresh-23': ['failed', 'x'], 'trial-balance@refresh-23': 'data' },
    })),
  }, EVENING_14, WITH_REFRESH_SETUP);
  assert.equal(r.verdict, 'ok', text(r));
  assert.match(text(r), /evening re-take failed 1 \(arrivals\)/);
  assert.match(text(r), /23:00 re-take failed 1 \(arrivals\)/);
  assert.doesNotMatch(text(r), /06:00 re-take/);
});

test('a slot-only run does not make the day look like the noon round ran (lastRunDay ignores it); a normal run does', () => {
  const s = healthy();
  const only = (pictures: Record<string, Result>): StoreSnapshot => ({ ...s, hoteltime: [folder('2026-10-14', { pictures })] });
  const lastRun = (snap: StoreSnapshot) => buildStatus(snap, thai('2026-10-14T08:00'), WITH_REFRESH_SETUP).sites.find((x) => x.site === 'hoteltime')?.lastRunDay;
  assert.equal(lastRun(only({ 'arrivals@refresh-06': 'data', 'trial-balance@refresh-06': 'data' })), null);
  assert.equal(lastRun(only({ arrivals: 'data' })), '2026-10-14');
});

// ── ADR-0014 / 4h-rounds ticket 08: รอบดึง (`@round-HH`, `@redo-HH`) ──
test('รอบดึง: snapshot ของวัน = ฉบับรอบ 23:00 (@round-23) นับ "N/N" · วันที่ผ่านไปแล้วที่มีแต่ผลรอบดึงก็ครบ', () => {
  const s = healthy();
  const r = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: ALL_HT, pictures: { 'arrivals@round-23': 'data', 'trial-balance@round-23': 'data' } })),
  }, EVENING_14, SETUP);
  assert.equal(r.verdict, 'ok', text(r));
  assert.match(text(r), /2026-10-13[^\n]*snapshot complete 2\/2/);
});

test('🔴 รอบ 23:00 ล้มบางรายงาน = วันนั้นไม่มี snapshot ของรายงานนั้น และสถานะบอกชื่อชัด (ไม่ใช่ครบ)', () => {
  const s = healthy();
  const r = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: ALL_HT, pictures: { 'arrivals@round-23': ['failed', 'Timeout'], 'trial-balance@round-23': 'data' } })),
  }, EVENING_14, SETUP);
  assert.match(text(r), /2026-10-13[^\n]*per-day 3[^\n]*snapshot got 1\/2[^\n]*arrivals — Timeout/);
  assert.doesNotMatch(text(r), /2026-10-13[^\n]*per-day 3[^\n]*snapshot complete/);
});

test('รอบดึงอื่น (04–20) ล้มบางรายงานเป็นข้อมูลเสริม ไม่ใช่ปัญหา · ล้มทุกใบ = ปัญหา · รอบ 23 ที่ครบไม่เบิ้ลใน N/N', () => {
  const s = healthy();
  const withRound = (round: Record<string, Result>) => buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-14', { pictures: { ...PICS_HT, 'arrivals@round-23': 'data', 'trial-balance@round-23': 'data', ...round } })),
  }, EVENING_14, SETUP);
  const some = withRound({ 'arrivals@round-12': ['failed', 'Timeout'], 'trial-balance@round-12': 'data' });
  assert.equal(some.verdict, 'ok', text(some));
  assert.match(text(some), /2026-10-14[^\n]*snapshot complete 2\/2[^\n]*12:00 re-take failed 1 \(arrivals\)/);
  const all = withRound({ 'arrivals@round-16': ['failed', 'Timeout'], 'trial-balance@round-16': ['failed', 'Timeout'] });
  assert.equal(all.verdict, 'problem', text(all));
});

test('per-day: ผลต่อรอบ (@round-HH ของวันนี้, @redo-HH ของเมื่อวาน) ไม่นับเป็น "สำเร็จ" ของวัน — มีแต่ id รอบ = ยังไม่ได้ดึง · redo ล้มแต่ id ปกติมี = ไม่ใช่ปัญหา', () => {
  const s = healthy();
  const onlyRounds = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: {}, sameDay: { 'postings@round-12': 'data', 'invoices@round-12': 'data', 'cancelled@round-12': 'data' }, pictures: PICS_HT })),
  }, EVENING_14, SETUP);
  assert.match(text(onlyRounds), /2026-10-13[^\n]*not fetched 3/);
  const redoFailed = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: { ...ALL_HT, 'postings@redo-12': ['failed', 'Timeout'] }, pictures: PICS_HT })),
  }, EVENING_14, SETUP);
  assert.equal(redoFailed.verdict, 'ok', text(redoFailed));
  assert.match(text(redoFailed), /2026-10-13[^\n]*with data 2/);
});

test('id เดิม (@refresh, @refresh-06, @refresh-23, @period-close) ในโฟลเดอร์ย้อนหลังยังอ่านได้ ไม่ขึ้นเป็นขาด — คู่กับผลรอบดึงในวันอื่น', () => {
  const s = healthy();
  const r = buildStatus({
    ...s,
    hoteltime: replace(replace(s.hoteltime,
      folder('2026-10-12', { perDay: ALL_HT, pictures: { ...PICS_HT, 'arrivals@refresh': 'data', 'arrivals@refresh-06': 'data', 'arrivals@refresh-23': 'data' } })),
    folder('2026-10-13', { perDay: ALL_HT, pictures: { 'arrivals@round-23': 'data', 'trial-balance@round-23': 'data' } })),
  }, EVENING_14, WITH_REFRESH_SETUP);
  assert.equal(r.verdict, 'ok', text(r));
  assert.deepEqual(r.problems, []);
});

test('🔴 ฉบับรอบ 23:00 ชนะ id ปกติเมื่อมีทั้งคู่ (วันสลับตาราง) — N/N ตามรอบที่ส่ง uploader ทั้งสองทิศ', () => {
  const s = healthy();
  const failedLegacyOkRound = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: ALL_HT, pictures: { arrivals: ['failed', 'Timeout'], 'trial-balance': 'data', 'arrivals@round-23': 'data' } })),
  }, EVENING_14, SETUP);
  assert.match(text(failedLegacyOkRound), /2026-10-13[^\n]*per-day 3[^\n]*snapshot complete 2\/2/);
  const okLegacyFailedRound = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: ALL_HT, pictures: { arrivals: 'data', 'trial-balance': 'data', 'arrivals@round-23': ['failed', 'Timeout'] } })),
  }, EVENING_14, SETUP);
  assert.match(text(okLegacyFailedRound), /2026-10-13[^\n]*per-day 3[^\n]*snapshot got 1\/2/);
});

test('🔴 วันนี้ก่อนรอบ 23:00: snapshot ของรอบก่อนหน้า (ล่าสุดของแต่ละรายงาน) นับเป็นที่ถ่ายแล้ว ไม่ขึ้น "ยังไม่ได้ถ่าย" ทั้งบ่าย', () => {
  const s = healthy();
  const afternoon = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-14', { pictures: { 'arrivals@round-08': 'data', 'trial-balance@round-08': 'data', 'arrivals@round-12': 'data' } })),
  }, thai('2026-10-14T14:00'), SETUP);
  assert.equal(afternoon.verdict, 'ok', text(afternoon));
  assert.match(text(afternoon), /today 2026-10-14[^\n]*snapshot complete 2\/2/);
  // วันที่ผ่านไปแล้ว ไม่มีรอบ 23:00 = ไม่ครบ (snapshot ย้อนไม่ได้)
  const past = buildStatus({
    ...s,
    hoteltime: replace(s.hoteltime, folder('2026-10-13', { perDay: ALL_HT, pictures: { 'arrivals@round-12': 'data', 'trial-balance@round-12': 'data' } })),
  }, EVENING_14, SETUP);
  assert.match(text(past), /2026-10-13[^\n]*per-day 3[^\n]*snapshot got 0\/2/);
});

// ── รอบที่ไม่มีผลเลย (27–28/11/2026: Windmill ไม่สั่งรัน → ไม่มี _run.json ไม่มี Discord · status เห็นแค่ "0/N" ของฉบับ 23:00) ──
const ROUNDED = { ...SETUP, rounds: ['08', '12', '16', '20', '23'] } as StatusSetup;
const roundPics = (hours: readonly string[]) => Object.fromEntries(hours.flatMap((h) => [[`arrivals@round-${h}`, 'data'], [`trial-balance@round-${h}`, 'data']])) as Record<string, Result>;
const withRounds = (byDay: Record<string, readonly string[]>, perDay = true): StoreSnapshot => {
  const s = healthy();
  let ht = s.hoteltime;
  for (const [day, hours] of Object.entries(byDay)) ht = replace(ht, folder(day, { ...(perDay && day < '2026-10-14' ? { perDay: ALL_HT } : {}), pictures: roundPics(hours) }));
  return { ...s, hoteltime: ht };
};
const dayOf = (r: ReturnType<typeof buildStatus>, day: string) => r.sites[0]!.days.find((d) => d.day === day)!;

test('🔴 รอบที่เปิดอยู่แต่ไม่มีผลเลย = ปัญหา ระบุชื่อรอบ · รอบ 23:00 ขาดบอกว่าไม่มีฉบับสิ้นวัน แต่ยังมีผลรอบเช้า (ไม่ใช่ "ไม่มีข้อมูลเลย")', () => {
  // เหมือน 27/11: รันแค่รอบ 08 กับ 12 · วันก่อนหน้ารันครบ
  const r = buildStatus(withRounds({ '2026-10-12': ['08', '12', '16', '20', '23'], '2026-10-13': ['08', '12'], '2026-10-14': ['08', '12'] }), EVENING_14, ROUNDED);
  assert.equal(r.verdict, 'problem', text(r));
  assert.deepEqual(dayOf(r, '2026-10-13').pictures?.roundsMissed, ['16', '20', '23']);
  assert.deepEqual(dayOf(r, '2026-10-13').pictures?.roundsRan, ['08', '12']);
  assert.equal(dayOf(r, '2026-10-13').level, 'problem');
  assert.match(text(r), /2026-10-13[^\n]*end-of-day snapshot \(23:00 round\) missing · rounds with a result 08, 12 · 16, 20, 23 left no result/);
  assert.match(text(r), /2026-10-13[^\n]*a round that should have run left no result[^\n]*Windmill/);
  assert.deepEqual(dayOf(r, '2026-10-12').pictures?.roundsMissed, []); // ครบ
  // วันนี้ 20:05: รอบ 16 พ้นหน้าต่าง (16–18) ไม่มีผล = ขาด · รอบ 20 ยังอยู่ในหน้าต่าง (20–22) · รอบ 23 ยังไม่ถึง
  assert.deepEqual(dayOf(r, '2026-10-14').pictures?.roundsMissed, ['16']);
});

test('รอบที่ปิดไว้ใน HOTELTIME_ROUNDS ไม่ถูกนับว่าขาด · ไม่ตั้ง rounds ใน setup = ไม่ตรวจ · วันก่อนเริ่มใช้ตารางรอบ ไม่ตรวจ', () => {
  const snap = withRounds({ '2026-10-12': ['12', '23'], '2026-10-13': ['12', '23'] });
  const only = buildStatus(snap, EVENING_14, { ...SETUP, rounds: ['12', '23'] } as StatusSetup);
  assert.deepEqual(dayOf(only, '2026-10-13').pictures?.roundsMissed, []);
  const off = buildStatus(withRounds({ '2026-10-13': ['08'] }), EVENING_14, SETUP);
  assert.equal(dayOf(off, '2026-10-13').pictures?.roundsMissed, undefined);
  // 10-12 ไม่มีผลรอบเลย (ก่อนเริ่มใช้ตารางรอบ) → ไม่ถูกนับ · 10-13 วันแรกที่มีรอบ: รอบเช้ากว่ารอบแรกที่มีผล (08) ไม่นับว่าขาด
  const first = buildStatus(withRounds({ '2026-10-13': ['12', '16', '20', '23'] }), EVENING_14, ROUNDED);
  assert.equal(dayOf(first, '2026-10-12').pictures?.roundsMissed, undefined);
  assert.deepEqual(dayOf(first, '2026-10-13').pictures?.roundsMissed, ['08'].filter(() => false));
});

test('รอบขาดของวันที่เก่ากว่าเมื่อวาน = บอกเฉย ๆ (ย้อนถ่ายไม่ได้) ไม่ใช่ปัญหา', () => {
  const r = buildStatus(withRounds({ '2026-10-12': ['08', '12', '16', '20', '23'], '2026-10-13': ['08', '12'] }), thai('2026-10-16T09:00'), ROUNDED);
  assert.equal(dayOf(r, '2026-10-13').level, 'info');
  assert.match(dayOf(r, '2026-10-13').note, /cannot be taken again/);
});

test('readSetupValues: รอบ HotelTime ตายตัวในโค้ด — HOTELTIME_ROUNDS ใน env ไม่มีผลแล้ว', () => {
  assert.deepEqual(readSetupValues('/nonexistent/.env', {}).rounds, ['04', '08', '12', '16', '20', '23']);
  assert.deepEqual(readSetupValues('/nonexistent/.env', { HOTELTIME_ROUNDS: '12,23' }).rounds, ['04', '08', '12', '16', '20', '23']);
});

// ── failures with an infrastructure cause (dns / network) read as one count, not one line per report (ticket 07 of run-record v2) ──
const DNS_TEXT = 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://th07.hoteltime.com/pms/login/login.aspx';
const withPerDay = (perDay: Record<string, Result>, day = '2026-10-13'): StoreSnapshot => {
  const s = healthy();
  return { ...s, hoteltime: replace(s.hoteltime, folder(day, { perDay, pictures: PICS_HT })) };
};
const lineOf = (r: ReturnType<typeof buildStatus>, day: string) => text(r).split('\n').find((l) => l.includes(day)) ?? '';

test('failures caused by DNS collapse into one count; the raw error text and the report names are not repeated', () => {
  const r = buildStatus(withPerDay({ postings: ['failed', DNS_TEXT], invoices: ['failed', DNS_TEXT], cancelled: ['failed', DNS_TEXT] }), EVENING_14, SETUP);
  const line = lineOf(r, '2026-10-13');
  assert.match(line, /failed because of DNS 3/);
  assert.doesNotMatch(line, /ERR_NAME_NOT_RESOLVED/);
  assert.doesNotMatch(line, /failed 3 \(/);
});

test('a mixed day shows the infrastructure failures as a count and keeps the other failures as before', () => {
  const r = buildStatus(withPerDay({ postings: ['failed', DNS_TEXT], invoices: ['failed', DNS_TEXT], cancelled: ['failed', 'Timeout 60000ms exceeded'] }), EVENING_14, SETUP);
  const line = lineOf(r, '2026-10-13');
  assert.match(line, /failed 1 \(cancelled — Timeout 60000ms exceeded\)/);
  assert.match(line, /failed because of DNS 2/);
});

test('connection problems read as a network count', () => {
  const r = buildStatus(withPerDay({ postings: ['failed', 'page.goto: net::ERR_CONNECTION_TIMED_OUT at https://th07.hoteltime.com/'], invoices: 'data', cancelled: 'empty' }), EVENING_14, SETUP);
  assert.match(lineOf(r, '2026-10-13'), /failed because of the network 1/);
});

test('a failure with a recorded errorKind uses it, even when the text alone would not say what it is', () => {
  const s = withPerDay({ postings: ['failed', 'something unrecognisable'], invoices: 'data', cancelled: 'empty' });
  const day = s.hoteltime.find((f) => f.day === '2026-10-13')!;
  assert.ok(typeof day.record === 'object');
  (day.record.reports as Record<string, unknown>)['postings'] = { ...(day.record.reports['postings'] as object), errorKind: 'network' };
  const r = buildStatus(s, EVENING_14, SETUP);
  assert.match(lineOf(r, '2026-10-13'), /failed because of the network 1/);
});

test('the failed report in the JSON view carries its errorKind (recorded, or worked out from the text for old files)', () => {
  const r = buildStatus(withPerDay({ postings: ['failed', DNS_TEXT], invoices: 'data', cancelled: 'empty' }), EVENING_14, SETUP);
  const failed = r.sites[0]!.days.find((d) => d.day === '2026-10-13')!.perDay!.failed;
  assert.equal(failed[0]!.errorKind, 'dns');
});

test('failures that are neither dns nor network keep today\'s wording (names and the first error line)', () => {
  const r = buildStatus(withPerDay({ postings: ['failed', 'Timeout 60000ms exceeded'], invoices: 'data', cancelled: 'empty' }), EVENING_14, SETUP);
  assert.match(lineOf(r, '2026-10-13'), /failed 1 \(postings — Timeout 60000ms exceeded\)/);
});

// A close that waits for a staff press is a flag on the view, not a Thai sentence that other code searches for (ticket 08 of run-record v2).
test('closeLevel marks a close that a person has to press (manual mode, nothing tried yet) with waitsForPress, whatever its wording', async () => {
  const { closeLevel } = await import('../src/core/status.ts');
  const { thaiClock } = await import('../src/core/thai-time.ts');
  const at = new Date('2026-10-14T12:00:00+07:00');
  const now = { clock: thaiClock(at), today: '2026-10-14', due: '2026-10-13', minutes: 12 * 60 };
  const untried = { periodEnd: '2026-09-30', period: 'month' as const, total: 1, ok: 0, failed: [], missing: ['trial-balance'], retryUntil: '2026-10-07' };
  assert.equal(closeLevel({ ...untried, retryUntil: '2026-10-20' }, 'manual', now).waitsForPress, true);
  // everything else does not wait for a press
  assert.equal(closeLevel({ ...untried, retryUntil: '2026-10-20' }, 'auto', now).waitsForPress, undefined);
  assert.equal(closeLevel({ ...untried, ok: 1, failed: [], missing: [], retryUntil: '2026-10-20' }, 'manual', now).waitsForPress, undefined);
  assert.equal(closeLevel({ ...untried, failed: [{ report: 'trial-balance', error: 'x' }], missing: [], retryUntil: '2026-10-20' }, 'manual', now).waitsForPress, undefined);
});

test('closeLevel in the rounds regime: waits for the 08:00 round on the 1st, then says the rounds retry it (never "the daily round")', async () => {
  const { closeLevel } = await import('../src/core/status.ts');
  const untried = { periodEnd: '2026-11-30', period: 'month' as const, total: 6, ok: 0, failed: [], missing: ['trial-balance'], retryUntil: '2026-12-07' };
  const at = (today: string, hhmm: string) => ({ today, minutes: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) }) as Parameters<typeof closeLevel>[2];
  assert.deepEqual(closeLevel(untried, 'auto', at('2026-12-01', '07:00'), '08'), { level: 'wait', note: 'waiting for the 08:00 round' });
  const later = closeLevel(untried, 'auto', at('2026-12-01', '21:11'), '08');
  assert.equal(later.level, 'problem');
  assert.match(later.note, /extraction rounds retry it by themselves/);
  assert.doesNotMatch(later.note, /daily round/);
  assert.deepEqual(closeLevel(untried, 'auto', at('2026-12-01', '09:00'), '12'), { level: 'wait', note: 'waiting for the 12:00 round' });
  assert.match(closeLevel(untried, 'auto', at('2026-12-08', '09:00'), '08').note, /lost for good/);
});

// ── wording and rules of the rounds regime (ADR-0017): deadlines follow the rounds, not 15:00 / 18:30 ──
test('the section titles name the rounds of each Site (HotelTime 04.., FoodStory 08..) — there is no noon schedule any more', () => {
  const rounded = buildStatus(healthy(), thai('2026-10-14T11:00'), { ...ROUNDED, foodstoryScheduled: true });
  assert.match(text(rounded), /HotelTime \(runs by itself in rounds 08 · 12 · 16 · 20 · 23\)/);
  assert.match(text(rounded), /FoodStory daily \(runs by itself in rounds 08 · 12 · 16 · 20 · 23\)/);
  const defaults = buildStatus(healthy(), thai('2026-10-14T11:00'), SETUP);
  assert.match(text(defaults), /HotelTime \(runs by itself in rounds 04 · 08 · 12 · 16 · 20 · 23\)/);
  assert.doesNotMatch(text(defaults), /every day 12:00|catch-up 15:00/);
});

test('yesterday not fetched: the note always names the 08:00 round and the problem appears 50 minutes after it starts (08:50), not at 15:00', () => {
  const s = healthy();
  const noYesterday = { ...s, hoteltime: replace(without(s.hoteltime, '2026-10-14'), folder('2026-10-13', { pictures: PICS_HT })) };
  for (const at of ['2026-10-14T07:10', '2026-10-14T08:49']) {
    const r = buildStatus(noYesterday, thai(at), ROUNDED);
    assert.equal(r.verdict, 'ok', at);
    assert.match(text(r), /2026-10-13[^\n]*waiting for the 08:00 round/);
  }
  const late = buildStatus(noYesterday, thai('2026-10-14T08:50'), ROUNDED);
  assert.equal(late.verdict, 'problem');
  assert.doesNotMatch(late.problems.join('\n'), /noon round|catch-up|rounds so far/);
  assert.match(late.problems.join('\n'), /2026-10-13[\s\S]*Windmill/);
});

test("a due day older than yesterday (HotelTime before 07:00) is judged as overdue at once — both of its rounds are long gone", () => {
  const s = healthy();
  const noOld = { ...s, hoteltime: replace(without(without(s.hoteltime, '2026-10-14'), '2026-10-13'), folder('2026-10-12', { pictures: PICS_HT })) };
  const r = buildStatus(noOld, thai('2026-10-14T05:30'), ROUNDED);
  assert.match(r.problems.join('\n'), /2026-10-12/);
});

test("today's snapshot: one failed or missing round is information while rounds remain · two settled rounds in a row = problem · after the last round = lost for good", () => {
  const roundFolder = (rounds: Record<string, 'data' | readonly ['failed', string]>): Folder => {
    const reports: Record<string, RunRecord['reports'][string]> = {};
    for (const [h, r] of Object.entries(rounds)) {
      reports[`arrivals@round-${h}`] = outcome(`arrivals@round-${h}`, r, '2026-10-14', '2026-10-14');
      reports[`trial-balance@round-${h}`] = outcome(`trial-balance@round-${h}`, 'data', '2026-10-14', '2026-10-14'); // the other snapshot report is fine in every round
    }
    return { day: '2026-10-14', record: { site: 'hoteltime', kind: 'daily', dataThrough: '2026-10-14', runs: [], reports, skipped: [] } };
  };
  const one = { ...healthy(), hoteltime: replace(healthy().hoteltime, roundFolder({ '08': 'data', '12': ['failed', 'x'] })) };
  const at = (hhmm: string) => buildStatus(one, thai(`2026-10-14T${hhmm}`), ROUNDED).sites[0]!.days.find((d) => d.day === '2026-10-14')!;
  assert.equal(at('13:00').level, 'info');
  assert.equal(at('13:00').note, 'the next round takes it');
  const two = { ...healthy(), hoteltime: replace(healthy().hoteltime, roundFolder({ '08': ['failed', 'x'], '12': ['failed', 'x'] })) };
  const d2 = buildStatus(two, thai('2026-10-14T13:00'), ROUNDED).sites[0]!.days.find((d) => d.day === '2026-10-14')!;
  assert.equal(d2.pictures?.staleRounds, 2);
  assert.equal(d2.level, 'problem');
  assert.match(d2.note, /2 rounds in a row/);
  const late = buildStatus(one, thai('2026-10-14T23:55'), ROUNDED).sites[0]!.days.find((d) => d.day === '2026-10-14')!;
  assert.equal(late.level, 'problem');
  assert.match(late.note, /lost for good/);
});

test("the 04:00 trial round never counts: before the 08:00 round has settled today's missing snapshot is only waiting", () => {
  const s = healthy();
  const missing = { ...s, hoteltime: without(s.hoteltime, '2026-10-14') };
  const r = buildStatus(missing, thai('2026-10-14T06:00'), ROUNDED);
  assert.equal(r.verdict, 'ok', text(r));
}) ;

test('FoodStory ตัดวันที่เที่ยงคืน (ADR-0017): 03:00 เมื่อวานของ FoodStory ถึงกำหนดแล้ว แต่ของ HotelTime ยังเป็นวันก่อนเมื่อวาน (07:00)', () => {
  const s = healthy();
  const noYesterdayFs = { ...s, foodstoryDaily: replace(without(s.foodstoryDaily, '2026-10-14'), folder('2026-10-12', { pictures: PICS_FS })) };
  const r = buildStatus(noYesterdayFs, thai('2026-10-15T03:00'), SCHEDULED);
  const fsDay = r.sites[1]!.days.find((d) => d.day === '2026-10-14');
  assert.ok(fsDay !== undefined && (fsDay.perDay?.notFetched.length ?? 0) > 0, 'FoodStory: 2026-10-14 is due at 03:00 and missing');
  assert.match(text(r), /2026-10-14[^\n]*waiting for the 08:00 round/);
});
