import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOTELTIME_ROUNDS, ROUND_HOURS, TRIAL_ROUNDS, admitRound, assertRoundsFile, gateRound, roundAlreadyStarted, parseRefreshId, parseRoundId, roundId } from '../src/core/run-planner.ts';

/**
 * exporter-hoteltime-4h-rounds ticket 02: ตารางรอบดึง 6 รอบ + สวิตช์ HOTELTIME_ROUNDS + id ต่อรอบ (seam 1 — ตัวผังรอบ)
 */

const thai = (hhmm: string, day = '2026-11-18') => new Date(`${day}T${hhmm}:00+07:00`);

test('ตารางรอบ = 04, 08, 12, 16, 20, 23 · ค่าเริ่ม = ครบ 6 รอบ (04 เปิดเป็นรอบทดลอง 2026-12-17)', () => {
  assert.deepEqual([...ROUND_HOURS], ['04', '08', '12', '16', '20', '23']);
  assert.deepEqual([...HOTELTIME_ROUNDS], ['04', '08', '12', '16', '20', '23']);
});

test('รอบที่ไม่อยู่ในรายการ → ไม่มีแผน (ไม่ login) แม้อยู่ในหน้าต่าง', () => {
  assert.deepEqual(gateRound({ now: thai('08:05'), round: '08', enabled: ['12'] }), { run: false, reason: 'disabled' });
  assert.deepEqual(gateRound({ now: thai('04:05'), round: '04', enabled: ['08', '12', '16', '20', '23'] }), { run: false, reason: 'disabled' }); // 04 ปิดได้ด้วย HOTELTIME_ROUNDS
  assert.deepEqual(gateRound({ now: thai('04:05'), round: '04', enabled: HOTELTIME_ROUNDS }), { run: true, reason: null });
});

test('รอบนอกหน้าต่าง → ไม่มีแผน · รอบที่เปิดและอยู่ในหน้าต่าง → รัน', () => {
  assert.deepEqual(gateRound({ now: thai('08:00'), round: '08', enabled: HOTELTIME_ROUNDS }), { run: true, reason: null });
  assert.deepEqual(gateRound({ now: thai('08:35'), round: '08', enabled: HOTELTIME_ROUNDS }), { run: true, reason: null }); // retry +30 นาที
  assert.deepEqual(gateRound({ now: thai('07:59'), round: '08', enabled: HOTELTIME_ROUNDS }), { run: false, reason: 'outside_window' });
  assert.deepEqual(gateRound({ now: thai('10:00'), round: '08', enabled: HOTELTIME_ROUNDS }), { run: false, reason: 'outside_window' });
  assert.deepEqual(gateRound({ now: thai('14:00'), round: '12', enabled: HOTELTIME_ROUNDS }), { run: false, reason: 'outside_window' });
});

test('รอบ 23:00 รันได้เฉพาะ 23:00–23:59 — ไม่ข้ามเที่ยงคืนลงโฟลเดอร์วันถัดไป', () => {
  assert.equal(gateRound({ now: thai('23:00'), round: '23', enabled: HOTELTIME_ROUNDS }).run, true);
  assert.equal(gateRound({ now: thai('23:59'), round: '23', enabled: HOTELTIME_ROUNDS }).run, true);
  assert.equal(gateRound({ now: thai('00:05', '2026-11-19'), round: '23', enabled: HOTELTIME_ROUNDS }).run, false);
  assert.equal(gateRound({ now: thai('22:59'), round: '23', enabled: HOTELTIME_ROUNDS }).run, false);
});

test('หน้าต่างของรอบไม่ทับกัน — เวลาหนึ่งเข้าได้อย่างมากหนึ่งรอบ', () => {
  for (let h = 0; h < 24; h++) for (const m of ['00', '30', '59']) {
    const now = thai(`${String(h).padStart(2, '0')}:${m}`);
    const hits = ROUND_HOURS.filter((r) => gateRound({ now, round: r, enabled: ROUND_HOURS }).run);
    assert.ok(hits.length <= 1, `${h}:${m} → ${hits.join(',')}`);
  }
});

test('id ต่อรอบไม่ชนกันและไม่ชน id เดิม · id เดิมยังอ่านออก', () => {
  const ids = ROUND_HOURS.map((h) => roundId('arrivals', h));
  assert.equal(new Set(ids).size, ROUND_HOURS.length);
  assert.equal(roundId('arrivals', '12'), 'arrivals@round-12');
  assert.deepEqual(parseRoundId('arrivals@round-12'), { base: 'arrivals', round: '12' });
  assert.equal(parseRoundId('arrivals@refresh-23'), null);
  assert.equal(parseRoundId('arrivals'), null);
  // id เดิม: parseRefreshId อ่านได้เหมือนเดิม และไม่เห็น id รอบใหม่เป็น refresh
  assert.deepEqual(parseRefreshId('arrivals@refresh'), { base: 'arrivals', slot: null });
  assert.deepEqual(parseRefreshId('arrivals@refresh-06'), { base: 'arrivals', slot: '06' });
  assert.deepEqual(parseRefreshId('arrivals@refresh-23'), { base: 'arrivals', slot: '23' });
  assert.equal(parseRefreshId('arrivals@round-12'), null);
  assert.equal(parseRefreshId('trial-balance@period-close'), null);
});

test('admitRound: ทางเข้าเดียวของทั้งสอง Site — ชั่วโมงเพี้ยน = invalid · ไม่ใช่รอบของ Site/นอกหน้าต่าง = idle พร้อมรหัสที่สคริปต์ Windmill อ่าน · skipGate ตรวจแค่ชั่วโมง', () => {
  const base = { enabled: ['08', '12', '16', '20', '23'] as const, site: 'FoodStory' }; // an explicit list: the helper is generic, the Sites' own tables are in rounds.json
  assert.deepEqual(admitRound({ ...base, now: thai('08:10'), round: '08' }), { admitted: true, round: '08' });
  const bad = admitRound({ ...base, now: thai('08:10'), round: '99' });
  assert.equal(bad.admitted, false);
  assert.match((bad as { text: string }).text, /--round must be one of 08, 12, 16, 20, 23 — got "99"/);
  const off = admitRound({ ...base, now: thai('04:10'), round: '04' });
  assert.deepEqual([off.admitted, (off as { code?: string }).code], [false, 'round_disabled']);
  assert.match((off as { text: string }).text, /round 04 is not a FoodStory round/);
  const late = admitRound({ ...base, now: thai('10:30'), round: '08' });
  assert.deepEqual([late.admitted, (late as { code?: string }).code], [false, 'round_window_passed']);
  assert.equal(admitRound({ ...base, now: thai('10:30'), round: '08', skipGate: true }).admitted, true);
  assert.equal(admitRound({ ...base, now: thai('10:30'), round: '99', skipGate: true }).admitted, false);
});

test('roundAlreadyStarted: มีผล @round-HH ของรอบนี้ = เคยเริ่มแล้ว (retry :30 ไม่ใช่ครั้งแรก) · รอบอื่น/ไม่มี _run.json = ยัง', () => {
  const reports = { 'a@round-08': { status: 'ok' } } as never;
  assert.equal(roundAlreadyStarted(reports, '08'), true);
  assert.equal(roundAlreadyStarted(reports, '12'), false);
  assert.equal(roundAlreadyStarted(undefined, '08'), false);
});

test('assertRoundsFile: ไฟล์ชั่วโมงรอบที่เพี้ยนล้มตอนโหลด — ชั่วโมงที่ไม่มีหน้าต่าง · พิมพ์ผิด · ซ้ำ · FoodStory มีรอบที่ HotelTime ไม่มี', () => {
  const ok = { hoteltime: ['04', '08'], foodstory: ['08'], sara: ['08'] };
  assert.doesNotThrow(() => assertRoundsFile(ok));
  assert.throws(() => assertRoundsFile({ ...ok, hoteltime: ['04', '09'] }), /not a known round hour/);
  assert.throws(() => assertRoundsFile({ ...ok, hoteltime: ['4', '08'] }), /not a known round hour/);
  assert.throws(() => assertRoundsFile({ ...ok, hoteltime: [4, '08'] }), /not a known round hour/);
  assert.throws(() => assertRoundsFile({ ...ok, foodstory: ['08', '08'] }), /twice/);
  assert.throws(() => assertRoundsFile({ ...ok, hoteltime: ['08'], foodstory: ['04'] }), /not a HotelTime round/);
  assert.throws(() => assertRoundsFile({ ...ok, trial: ['12'] }), /trial round 12/);
  assert.doesNotThrow(() => assertRoundsFile({ ...ok, trial: ['04'] }));
});

test('TRIAL_ROUNDS = 04 (ทดลองทั้งสอง Site) · เป็นรอบที่รันจริงแต่ status ไม่นับ — ที่เดียวคือ rounds.json', () => {
  assert.deepEqual([...TRIAL_ROUNDS], ['04']);
  assert.ok(HOTELTIME_ROUNDS.includes('04'));
});
