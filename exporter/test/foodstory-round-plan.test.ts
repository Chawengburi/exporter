import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOODSTORY_DUE_HOUR, FOODSTORY_ROUNDS, PER_DAY_DUE_HOUR, planRound, type PlannedReport, type RoundHour, type StoreState } from '../src/core/run-planner.ts';

/** exporter-foodstory-rounds ticket 03: แผนรอบของ FoodStory ใช้ planRound เดียวกับ HotelTime แต่ตารางรอบคงที่ + เวลาตัดวัน (เที่ยงคืน) ของ Site เอง */

const REPORTS: readonly PlannedReport[] = [
  { id: 'salebybill', family: 'per-day' },
  { id: 'salebyproduct', family: 'per-day' },
  { id: 'stock', family: 'picture' },
];
const thai = (hhmm: string, day = '2026-11-18') => new Date(`${day}T${hhmm}:00+07:00`);
const store = (...entries: [string, 'data' | 'empty' | 'failed'][]): StoreState => new Map(entries);
const plan = (round: RoundHour, hhmm: string, state: StoreState = new Map(), goLive: string | null = null) =>
  planRound({ now: thai(hhmm), round, enabled: FOODSTORY_ROUNDS, reports: REPORTS, state, goLive, dueHour: FOODSTORY_DUE_HOUR });
const days = (items: readonly { report: string; day: string }[]) => items.map((i) => `${i.report}@${i.day}`);
const TODAY = '2026-11-18';
const YESTERDAY = '2026-11-17';

test('ตารางรอบของ FoodStory = 04, 08, 12, 16, 20, 23 (04 เปิดเป็นรอบทดลองตั้งแต่ 2026-12-18) · ตัดวันที่เที่ยงคืน ไม่ใช่ 07:00 ของ HotelTime', () => {
  assert.deepEqual([...FOODSTORY_ROUNDS], ['04', '08', '12', '16', '20', '23']);
  assert.equal(FOODSTORY_DUE_HOUR, 0);
  assert.equal(PER_DAY_DUE_HOUR, 7);
});

test('รอบ 04 (ทดลอง 2026-12-18): รันได้ — วันนี้ + snapshot · ไม่ดึงซ้ำเมื่อวาน (นั่นเป็นของรอบ 08/12)', () => {
  const p = plan('04', '04:05');
  assert.equal(p.run, true);
  assert.ok(p.today.length > 0 && p.pictures.length > 0);
  assert.deepEqual(p.redoYesterday, []);
  assert.equal(plan('04', '07:00').run, false); // นอกหน้าต่าง 04:00–06:00
});

test('รอบ 08: วันนี้ + snapshot + ดึงซ้ำเมื่อวานแม้สำเร็จแล้ว', () => {
  const p = plan('08', '08:05', store([`salebybill@${YESTERDAY}`, 'data'], [`salebyproduct@${YESTERDAY}`, 'data']));
  assert.deepEqual(days(p.today), [`salebybill@${TODAY}`, `salebyproduct@${TODAY}`]);
  assert.deepEqual(days(p.pictures), [`stock@${TODAY}`]);
  assert.deepEqual(days(p.redoYesterday), [`salebybill@${YESTERDAY}`, `salebyproduct@${YESTERDAY}`]);
});

test('FoodStory เมื่อวานถึงกำหนดตั้งแต่เที่ยงคืน: รอบแรกของวันที่ยังไม่เคยมีเมื่อวานเลยเก็บตกเมื่อวานได้ ไม่ต้องรอ 07:00', () => {
  const p = plan('08', '08:05'); // state ว่าง + goLive=null → ดูแค่เมื่อวาน
  assert.deepEqual(days(p.catchUp), [`salebybill@${YESTERDAY}`, `salebyproduct@${YESTERDAY}`]);
});

test('รอบ 16/20/23: วันนี้ + snapshot เท่านั้น ไม่ดึงเมื่อวานซ้ำ', () => {
  for (const [round, hhmm] of [['16', '16:05'], ['20', '20:05'], ['23', '23:05']] as const) {
    const p = plan(round, hhmm, store([`salebybill@${YESTERDAY}`, 'data'], [`salebyproduct@${YESTERDAY}`, 'data']));
    assert.deepEqual(days(p.today), [`salebybill@${TODAY}`, `salebyproduct@${TODAY}`], round);
    assert.deepEqual(p.redoYesterday, [], round);
  }
});

test('HotelTime ไม่เปลี่ยน: ไม่ส่ง dueHour = 07:00 เหมือนเดิม (รอบ 08 ก่อน 07:00 ไม่เกิดจริง แต่ lastDueDay ของ 04:05 ยังเป็นวันก่อนเมื่อวาน)', () => {
  const p = planRound({ now: thai('04:05'), round: '04', enabled: ['04'], reports: REPORTS, state: new Map(), goLive: null });
  assert.deepEqual(p.redoYesterday, []);
  assert.deepEqual(p.catchUp, []);
});

test('login ล้มในรอบเดียวกันด้วยเหตุที่ login ซ้ำไม่ช่วย (captcha/บัญชี/429) → retry :30 ไม่ login ซ้ำ · เหตุเครือข่ายยัง retry ได้ · รอบอื่น/ผลดีไม่ทำให้ถูกกัน', async () => {
  const { roundLoginRetryBlocked } = await import('../src/core/run-planner.ts');
  const { loginFailureReason } = await import('../src/core/failure-kind.ts');
  const failed = (error: string) => ({ status: 'failed' as const, error, attempts: 1, finishedAt: 'x' });
  const ok = { status: 'ok' as const, rows: 1, range: { from: 'a', to: 'a' }, actualRange: null, files: [], attempts: 1, finishedAt: 'x' };
  const reports = (id: string, o: unknown) => ({ [id]: o }) as never;
  assert.equal(roundLoginRetryBlocked(reports('salebybill@round-12', failed(loginFailureReason('CaptchaError: solver says no'))), '12'), true);
  assert.equal(roundLoginRetryBlocked(reports('salebybill@round-12', failed(loginFailureReason('LoginError: 429 too many requests'))), '12'), true);
  assert.equal(roundLoginRetryBlocked(reports('salebybill@round-12', failed(loginFailureReason('page.goto: net::ERR_NAME_NOT_RESOLVED'))), '12'), false);
  assert.equal(roundLoginRetryBlocked(reports('salebybill@round-12', failed('ScrapeError: table missing')), '12'), false);
  assert.equal(roundLoginRetryBlocked(reports('salebybill@round-08', failed(loginFailureReason('CaptchaError: no'))), '12'), false);
  assert.equal(roundLoginRetryBlocked(reports('salebybill@round-12', ok), '12'), false);
});
