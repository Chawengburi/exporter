import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { RAW_MANIFEST, applyUploadPolicy, dayCompleteFor, isDayComplete, recordPublished, stampManualDayState, stampUploadPolicy, type RawFileEntry, type RawManifest } from '../src/core/raw-manifest.ts';

/** exporter-foodstory-rounds ticket 02: ธง `dayComplete` — ฉบับยังไม่ครบ (ดึงก่อนวันของข้อมูลจบ) กับฉบับยืนยัน, ทั้งสอง Site */

const entry = (over: Partial<RawFileEntry>): RawFileEntry => ({
  file: 'f.xlsx', site: 'hoteltime', report: 'r', label: 'r', family: 'per-day', runKind: 'daily', range: { from: '2026-11-18', to: '2026-11-18' },
  actualRange: null, takenAt: '2026-11-18T12:00:00+07:00', sheets: [], bytes: 1, sha256: 'aa', source: 'x', filterColumn: 'x', filterNote: 'x', ...over,
});
const TODAY = '2026-11-18';

test('per-day: วันของข้อมูลถึงวันนี้ = ยังไม่ครบ · เมื่อวานหรือเก่ากว่า = ครบ — เหมือนกันทั้งสอง Site', () => {
  for (const site of ['hoteltime', 'foodstory'] as const) {
    assert.equal(dayCompleteFor(entry({ site, range: { from: '2026-11-18', to: '2026-11-18' } }), TODAY), false);
    assert.equal(dayCompleteFor(entry({ site, range: { from: '2026-11-17', to: '2026-11-17' } }), TODAY), true);
    assert.equal(dayCompleteFor(entry({ site, range: { from: '2026-11-01', to: '2026-11-10' } }), TODAY), true);
  }
});

test('snapshot (picture) ไม่มีวันให้ปิด → ไม่มีธง', () => {
  assert.equal(dayCompleteFor(entry({ family: 'picture' }), TODAY), undefined);
});

test('manifest เก่าที่ไม่มีธงอ่านเป็นครบ (ย้อนหลังเข้ากันได้) · ธงชัด ๆ ใช้ตามนั้น', () => {
  assert.equal(isDayComplete(entry({})), true);
  assert.equal(isDayComplete(entry({ dayComplete: false })), false);
  assert.equal(isDayComplete(entry({ dayComplete: true })), true);
});

test('stampUploadPolicy ใส่ธงตอนวางไฟล์: วันนี้ false · เมื่อวาน true · snapshot ไม่มี', () => {
  assert.equal(stampUploadPolicy(entry({ range: { from: TODAY, to: TODAY } }), TODAY, '12').dayComplete, false);
  assert.equal(stampUploadPolicy(entry({ range: { from: '2026-11-17', to: '2026-11-17' } }), TODAY, '12').dayComplete, true);
  assert.equal('dayComplete' in stampUploadPolicy(entry({ family: 'picture' }), TODAY, '12'), false);
});

test('applyUploadPolicy: รอบ redo วันถัดไปที่ได้ไบต์เดิมเปลี่ยนธง false → true โดยไม่ต้องมีไฟล์ใหม่', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'day-complete-'));
  const e = entry({ file: 'd.xlsx', range: { from: TODAY, to: TODAY } });
  await recordPublished(folder, [stampUploadPolicy(e, TODAY, '20')], [], new Set(['d.xlsx']), '2026-11-18T13:00:00.000Z');
  const read = async () => (JSON.parse(await readFile(path.join(folder, RAW_MANIFEST), 'utf8')) as RawManifest).files[0]!;
  assert.equal((await read()).dayComplete, false);
  await applyUploadPolicy(folder, ['d.xlsx'], '2026-11-19', '08');
  assert.equal((await read()).dayComplete, true);
});

test('การรันมือ (--from/--to/--last-days): ไฟล์ per-day ที่ครอบคลุมวันนี้ = ไม่ครบ + ถือส่งถึงวันถัดไป · วันที่ครบแล้วและ snapshot ไม่เปลี่ยน', () => {
  const today = stampManualDayState(entry({ runKind: 'manual', range: { from: '2026-11-15', to: TODAY } }), TODAY);
  assert.equal(today.dayComplete, false);
  assert.deepEqual(today.upload, { notBefore: '2026-11-19' });
  const past = entry({ runKind: 'manual', range: { from: '2026-11-10', to: '2026-11-17' } });
  assert.equal(stampManualDayState(past, TODAY), past);
  const snap = entry({ family: 'picture', runKind: 'manual' });
  assert.equal(stampManualDayState(snap, TODAY), snap);
});
