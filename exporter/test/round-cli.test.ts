import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

/**
 * exporter-hoteltime-4h-rounds ticket 04: `export --round HH` ผ่าน CLI จริง — เฉพาะทางที่ไม่ต้องใช้เบราว์เซอร์/credential/นาฬิกาจริง
 * (กติกาหน้าต่าง/แผนอยู่ที่ rounds.test.ts และ round-plan.test.ts)
 */
const run = (args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, ['src/index.ts', 'export', ...args], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    env: { ...process.env, HOTELTIME_USERNAME: '', HOTELTIME_PASSWORD: '', DISCORD_WEBHOOK_URL_EXPORT: '', ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

test('ชั่วโมงที่ไม่ใช่รอบถูกปฏิเสธ (หน้าต่างเวลาทดสอบที่ gateRound ใน rounds.test.ts)', () => {
  const r = run(['--report', 'all', '--round', '99'], {});
  assert.equal(r.code, 1);
  assert.match(r.out, /--round must be one of/);
});

test('--round ใช้ร่วมกับโหมดอื่นไม่ได้ · --snapshot-slot เลิกแล้ว (ADR-0017)', () => {
  const combined = run(['--report', 'all', '--round', '12', '--daily']);
  assert.equal(combined.code, 1);
  assert.match(combined.out, /cannot be combined/);
  const gone = run(['--report', 'all', '--snapshot-slot', '23']);
  assert.equal(gone.code, 1);
  assert.match(gone.out, /unknown option/);
});

test('FoodStory --round (ADR-0017): ใช้ได้เฉพาะ --report all โดดเดี่ยว · ไม่ปนกับ --daily/--from/--to/รายงานเดียว · ชั่วโมงที่ไม่ใช่รอบ (99) ปฏิเสธก่อน login', () => {
  for (const extra of [['--daily'], ['--from', '01/12/2026', '--to', '02/12/2026']]) {
    const bad = run(['--site', 'foodstory', '--report', 'all', '--round', '12', ...extra]);
    assert.equal(bad.code, 1, extra.join(' '));
    assert.match(bad.out, /whole extraction round/);
  }
  const single = run(['--site', 'foodstory', '--report', 'salebybill', '--round', '12']);
  assert.equal(single.code, 1);
  assert.match(single.out, /whole extraction round/);
  const wrongHour = run(['--site', 'foodstory', '--report', 'all', '--round', '99']);
  assert.equal(wrongHour.code, 1); // ไม่ใช่ชั่วโมงรอบ — ล้มก่อน login แบบเดียวกับ HotelTime (04 เป็นรอบของ FoodStory แล้ว จึงใช้ 99 ไม่ให้เทสต์ผูกกับนาฬิกา)
  assert.match(wrongHour.out, /--round must be one of/);
});

test('--round รับเฉพาะ --report all (รอบดึงคือชุดเต็ม)', () => {
  const r = run(['--report', 'postings', '--round', '12'], { HOTELTIME_ROUNDS: '12' });
  assert.equal(r.code, 1);
  assert.match(r.out, /--report all/);
});

test('รายงานล่วงหน้า (ADR-0015): --report arrival-ahead --round HH สั่งมือได้โดยไม่ต้อง --report all · ผ่านด่านตรวจ flag แล้วไปล้มที่ credential (ไม่ login จริง)', () => {
  const r = run(['--report', 'arrival-ahead', '--round', '12'], { HOTELTIME_ROUNDS: 'off', HOTELTIME_LOOKAHEAD_DAYS: '' });
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /--report all/);
  assert.doesNotMatch(r.out, /switched off/); // สั่งมือไม่ผูกกับ HOTELTIME_ROUNDS หรือหน้าต่างเวลา
  assert.match(r.out, /HOTELTIME_USERNAME|HOTELTIME_PASSWORD|credential|บัญชี/i);
});

test('รายงานล่วงหน้า: --round กับรายงานอื่นที่ไม่ใช่ all ยังถูกปฏิเสธ · ชั่วโมงผิดถูกปฏิเสธก่อน', () => {
  const other = run(['--report', 'postings', '--round', '12'], { HOTELTIME_ROUNDS: '12' });
  assert.equal(other.code, 1);
  assert.match(other.out, /--report all/);
  const badHour = run(['--report', 'arrival-ahead', '--round', '99']);
  assert.equal(badHour.code, 1);
  assert.match(badHour.out, /--round must be one of/);
});
