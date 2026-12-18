import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore — plain ESM without types (windmill/plan.mjs is data for setup.mjs, tested here without a Windmill)
import { desiredSchedules, FOODSTORY_ROUND_HOURS, FOODSTORY_TAG, FS_PIPELINE_JOBS, HOTELTIME_TAG, JOBS, PIPELINE_JOBS, renderScript, HOTELTIME_ROUND_HOURS } from '../../windmill/plan.mjs';
import { HOTELTIME_ROUNDS, FOODSTORY_ROUNDS, ROUND_HOURS as EXPORTER_ROUND_HOURS } from '../src/core/run-planner.ts';

/** exporter-hoteltime-4h-rounds ticket 10: what Windmill runs, as plain data */

type Sched = { job: { name: string }; suffix?: string; cron: string; summary: string; enabled: boolean; create: boolean };
const plan = (pipelineInstalled = true, fsPipelineInstalled = true): Sched[] => desiredSchedules({ pipelineInstalled, fsPipelineInstalled });
const find = (s: Sched[], name: string, suffix?: string) => s.find((x) => x.job.name === name && x.suffix === suffix);

test('ชั่วโมงรอบอยู่ที่เดียว (rounds.json): exporter กับ setup อ่านไฟล์เดียวกัน · รอบตายตัวในโค้ด ไม่มี env HOTELTIME_ROUNDS แล้ว', () => {
  assert.deepEqual([...HOTELTIME_ROUND_HOURS], [...EXPORTER_ROUND_HOURS]);
  assert.deepEqual([...HOTELTIME_ROUNDS], [...EXPORTER_ROUND_HOURS]);
});

test('รอบ HotelTime: 6 รอบ + retry เปิดเสมอ · pipeline ตามหลังทุกรอบ (+20/+50 นาที) · ของเก่า (เที่ยง/15:00/18:00/slot) ปิด', () => {
  const s = plan();
  for (const hh of HOTELTIME_ROUND_HOURS as string[]) {
    const first = find(s, 'pms_export_round', hh === '04' ? undefined : `r${hh}`)!;
    const retry = find(s, 'pms_export_round', `r${hh}retry`)!;
    assert.equal(first.cron, `0 0 ${Number(hh)} * * *`);
    assert.equal(retry.cron, `0 30 ${Number(hh)} * * *`);
    assert.equal(first.enabled && retry.enabled, true, hh);
    const pipe = find(s, 'ht_pipeline_daily', `r${hh}`)!;
    assert.equal(pipe.cron, `0 20 ${Number(hh)} * * *`);
    assert.equal(pipe.enabled, true, `pipeline ${hh}`);
    // อีกครั้งที่ :50 หลัง retry :30 — รอบที่ login ล้มแล้ว retry สำเร็จ D1 ไม่ต้องรอรอบ pipeline ถัดไป
    const after = find(s, 'ht_pipeline_daily', `r${hh}b`)!;
    assert.equal(after.cron, `0 50 ${Number(hh)} * * *`);
    assert.equal(after.enabled, true, `pipeline ${hh}:50`);
  }
  assert.equal(find(s, 'pms_export_daily')!.enabled, false);
  assert.equal(find(s, 'pms_export_daily_catchup')!.enabled, false);
  assert.equal(find(s, 'pms_export_snapshot_2300')!.enabled, false); // retired
  assert.equal(find(s, 'pms_export_snapshot_2300', 'retry')!.enabled, false);
  assert.equal(find(s, 'ht_pipeline_daily')!.enabled, false); // 19:00 เดิม
  assert.equal(find(s, 'ht_pipeline_daily', '1245')!.enabled, false);
  assert.equal(find(s, 'ht_pipeline_daily', '2320')!.enabled, false);
});

test('schedule เก่าทั้งหมด (HotelTime + FoodStory) = retired: ปิดของที่มีอยู่ ไม่สร้างใหม่', () => {
  const s = plan();
  for (const [name, suffix] of [['pms_export_daily'], ['pms_export_daily_catchup'], ['pms_export_snapshot_0600'], ['pms_export_snapshot_0600', 'retry'], ['pms_export_snapshot_2300'], ['pms_export_snapshot_2300', 'retry'], ['ht_pipeline_daily'], ['ht_pipeline_daily', '1245'], ['ht_pipeline_daily', '0620'], ['ht_pipeline_daily', '2320']] as [string, string?][]) {
    const d = find(s, name, suffix)!;
    assert.deepEqual([d.enabled, d.create], [false, false], `${name} ${suffix ?? ''}`);
  }
});

test('FoodStory และ weekly verify ไม่เปลี่ยนตามโหมด HotelTime · schedule เก่าของ FoodStory ปิดเสมอและไม่สร้างใหม่ · weekly verify (อาทิตย์ 00:30) ไม่ชนเวลาใดของรอบหรือ pipeline', () => {
  for (const s of [plan()]) {
    for (const old of ['foodstory_export_daily', 'foodstory_export_daily_catchup']) {
      assert.deepEqual([find(s, old)!.enabled, find(s, old)!.create], [false, false], old); // retired (ADR-0017): ปิดของที่มีอยู่แล้ว ไม่สร้างเพิ่ม
    }
    assert.equal(find(s, 'ht_pipeline_weekly_verify')!.enabled, true);
  }
  const times = plan().filter((x) => x.job.name !== 'ht_pipeline_weekly_verify' && x.job.name.startsWith('pms_export_round') || x.job.name === 'ht_pipeline_daily').map((x) => x.cron);
  assert.ok(!times.includes('0 30 0 * * *'));
  assert.ok(!times.some((c) => /^0 30 0 /.test(c)));
});

test('รอบ FoodStory (ADR-0017): ชั่วโมงใน setup ตรงกับ FOODSTORY_ROUNDS ของ exporter · 6 รอบ (รวม 04 ทดลอง) + retry :30 เปิดเสมอ (ไม่มีสวิตช์ .env)', () => {
  assert.deepEqual([...FOODSTORY_ROUND_HOURS], [...FOODSTORY_ROUNDS]);
  for (const s of [plan()]) {
    const r = s.filter((x) => x.job.name === 'foodstory_export_round');
    assert.equal(r.length, FOODSTORY_ROUND_HOURS.length * 2);
    assert.ok(r.every((x) => x.enabled && x.create));
    assert.deepEqual(r.map((x) => x.cron).sort(), FOODSTORY_ROUND_HOURS.flatMap((h: string) => [`0 0 ${Number(h)} * * *`, `0 30 ${Number(h)} * * *`]).sort());
    assert.ok(r.some((x) => x.cron === '0 0 4 * * *') && r.some((x) => x.cron === '0 30 4 * * *'));
  }
});

test('ไม่ติดตั้ง pipeline = ไม่มีงาน pipeline เลย · ชื่อ (path) ของสคริปต์เก่าไม่เปลี่ยน · ไม่มีชื่อสคริปต์/สรุปซ้ำ · summary แบบ "[Tool] System (times) What"', () => {
  assert.equal(plan(false).some((x) => x.job.name.startsWith('ht_pipeline')), false);
  const names = [...JOBS, ...PIPELINE_JOBS, ...FS_PIPELINE_JOBS].map((j: { name: string }) => j.name);
  for (const old of ['pms_export_daily', 'pms_export_daily_catchup', 'foodstory_export_daily', 'foodstory_export_daily_catchup', 'pms_export_snapshot_0600', 'pms_export_snapshot_2300', 'ht_pipeline_daily', 'ht_pipeline_weekly_verify']) {
    assert.ok(names.includes(old), old);
  }
  assert.equal(new Set(names).size, names.length);
  const all = plan();
  const paths = all.map((x) => `${x.job.name}_${x.suffix ?? ''}`);
  assert.equal(new Set(paths).size, paths.length); // ไม่มี schedule path ซ้ำ
  for (const x of all) assert.match(x.summary, /^\[(Exporter|Pipeline)\] (HotelTime|FoodStory) \(/, x.summary);
});

test('สคริปต์รอบ: ชั่วโมงรอบในลูป shell ตรงกับ ROUND_HOURS · อัปโหลดเฉพาะรอบ 12 และไม่เมื่อรอบปิด/นอกหน้าต่าง (รหัสที่ export พิมพ์จริง)', async () => {
  const { readFileSync } = await import('node:fs');
  const script = readFileSync(new URL('../../windmill/scripts/pms_export_round.sh', import.meta.url), 'utf8');
  // the loop hours are not written in the script: a placeholder that setup.mjs fills from rounds.json (renderScript)
  assert.match(script, /for r in @HOTELTIME_ROUND_HOURS@; do/);
  const loop = /for r in ([0-9 ]+); do/.exec(renderScript(script))?.[1]?.trim().split(/\s+/);
  assert.deepEqual(loop, [...(HOTELTIME_ROUND_HOURS as string[])]);
  const fsScript = readFileSync(new URL('../../windmill/scripts/foodstory_export_round.sh', import.meta.url), 'utf8');
  assert.match(fsScript, /for r in @FOODSTORY_ROUND_HOURS@; do/);
  assert.deepEqual(/for r in ([0-9 ]+); do/.exec(renderScript(fsScript))?.[1]?.trim().split(/\s+/), [...FOODSTORY_ROUNDS]);
  assert.ok(!/@[A-Z_]+_ROUND_HOURS@/.test(renderScript(script) + renderScript(fsScript)), 'every placeholder must be filled');
  const exportSrc = readFileSync(new URL('../src/core/run-planner.ts', import.meta.url), 'utf8');
  for (const code of ['round_disabled', 'round_window_passed']) {
    assert.ok(script.includes(code), `script must not upload on ${code}`);
    assert.ok(exportSrc.includes(`'${code}'`), `admitRound (run-planner.ts) no longer emits ${code}`);
  }
  assert.match(script, /\[ "\$ROUND" = "12" \]/);
});

test('FoodStory pipeline: registered only when fs-pipeline/.env exists · +20 และ +50 นาทีหลังทุกรอบ FoodStory · 1 hour · no weekly job', () => {
  assert.equal(plan(true, false).some((x) => x.job.name.startsWith('fs_pipeline')), false);
  for (const s of [plan(false, true), plan(true, true)]) {
    const fs = s.filter((x) => x.job.name.startsWith('fs_')) as (Sched & { job: { timeout: number } })[];
    assert.equal(fs.length, FOODSTORY_ROUND_HOURS.length * 2);
    assert.ok(fs.every((d) => d.job.name === 'fs_pipeline_daily' && d.enabled && d.create && d.job.timeout === 3600 && /^\[Pipeline\] FoodStory \(/.test(d.summary)));
    assert.equal(fs.filter((d) => d.suffix === undefined).length, 1); // ตัวแรกใช้ path ของสคริปต์
    assert.deepEqual(fs.map((d) => d.cron).sort(), FOODSTORY_ROUND_HOURS.flatMap((h: string) => [`0 20 ${Number(h)} * * *`, `0 50 ${Number(h)} * * *`]).sort());
  }
});

test('แต่ละ Site มี worker ของตัวเอง: งาน FoodStory (export + pipeline) ใช้ tag chromium-foodstory · งาน HotelTime ไม่ตั้ง tag = chromium', () => {
  assert.equal(HOTELTIME_TAG, 'chromium');
  assert.equal(FOODSTORY_TAG, 'chromium-foodstory');
  for (const j of [...JOBS, ...FS_PIPELINE_JOBS, ...PIPELINE_JOBS] as { name: string; tag?: string }[]) {
    const foodstory = j.name.startsWith('foodstory_') || j.name.startsWith('fs_');
    assert.equal(j.tag ?? HOTELTIME_TAG, foodstory ? FOODSTORY_TAG : HOTELTIME_TAG, j.name);
  }
});
