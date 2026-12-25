import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
// @ts-ignore — plain ESM without types (windmill/plan.mjs is data for setup.mjs, tested here without a Windmill)
import { desiredSchedules, FOODSTORY_ROUND_HOURS, FOODSTORY_TAG, FS_PIPELINE_JOBS, HOTELTIME_TAG, JOBS, PIPELINE_JOBS, renderScript, HOTELTIME_ROUND_HOURS, SARA_JOBS, SARA_PIPELINE_JOBS, SARA_TAG, SARA_TIMEOUT_S, saraSwitch, wantedJobs } from '../../windmill/plan.mjs';
import { HOTELTIME_ROUNDS, FOODSTORY_ROUNDS, SARA_ROUNDS, SARA_SCHEDULED_FROM, ROUND_HOURS as EXPORTER_ROUND_HOURS } from '../src/core/run-planner.ts';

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
  for (const x of all) assert.match(x.summary, /^\[(Exporter|Pipeline)\] (HotelTime|FoodStory|SARA) \(/, x.summary);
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

/** exporter-sara ใบ 10 */
const saraPlan = (saraScheduled: boolean): Sched[] => desiredSchedules({ pipelineInstalled: true, fsPipelineInstalled: true, saraScheduled });
const isSara = (x: Sched) => x.job.name.startsWith('sara_');

test('SARA ปิดสวิตช์: ไม่มีสคริปต์ให้ลง ไม่มี schedule ให้สร้าง (ตัวที่เคยเปิดไว้ถูกปิด) · งานของ Site อื่นเหมือนกันทุกตัวไม่ว่าเปิดหรือปิด', () => {
  const jobs = (saraScheduled: boolean) => wantedJobs({ pipelineInstalled: true, fsPipelineInstalled: true, saraScheduled }) as { name: string }[];
  assert.deepEqual(jobs(false).filter((j) => j.name.startsWith('sara_')), []);
  assert.ok(saraPlan(false).filter(isSara).every((x) => !x.enabled && !x.create));
  assert.deepEqual(jobs(true).filter((j) => !j.name.startsWith('sara_')), jobs(false));
  assert.deepEqual(saraPlan(true).filter((x) => !isSara(x)), saraPlan(false).filter((x) => !isSara(x)));
});

test('SARA เปิดสวิตช์: 6 รอบ + retry :30 บน worker ของตัวเอง · ยังไม่ติดตั้ง pipeline ก็ไม่มีงาน pipeline · จบก่อนการรันถัดไปและก่อนเที่ยงคืน', () => {
  const s = saraPlan(true).filter(isSara);
  assert.equal(s.length, 12);
  assert.ok(s.every((x) => x.enabled && x.create && x.job.name === 'sara_export_round' && /^\[Exporter\] SARA \(/.test(x.summary)));
  assert.deepEqual(s.map((x) => x.cron).sort(), SARA_ROUNDS.flatMap((h) => [`0 0 ${Number(h)} * * *`, `0 30 ${Number(h)} * * *`]).sort());
  assert.equal(new Set(s.map((x) => x.suffix)).size, 12);
  assert.equal(SARA_TAG, 'chromium-sara');
  const [job] = SARA_JOBS as { tag: string; timeout: number }[];
  assert.deepEqual([job!.tag, job!.timeout], [SARA_TAG, SARA_TIMEOUT_S]);
  assert.ok(SARA_TIMEOUT_S < 30 * 60);
});

test('สวิตช์ของ SARA อ่านจาก rounds.json ที่เดียวกับ exporter status: null = ปิด · วันที่ = เปิด · ค่าอื่นไม่เดา', () => {
  const byDefault = (desiredSchedules({ pipelineInstalled: false }) as Sched[]).filter(isSara);
  assert.equal(byDefault.every((x) => x.create), SARA_SCHEDULED_FROM !== null);
  assert.deepEqual([saraSwitch(null), saraSwitch(undefined), saraSwitch('2026-12-28')], [false, false, true]);
  for (const bad of ['', '28/12/2026', '2026-02-30', true]) assert.throws(() => saraSwitch(bad), /saraScheduledFrom/);
});

test('สคริปต์รอบ SARA รันจริงกับ node/date ปลอม: รอบจากเวลาไทย · บังคับ headless · ไม่อัปโหลด · คืนเจ้าของไฟล์ · exit code คงเดิม', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sara-round-script-'));
  const bin = path.join(dir, 'bin');
  await mkdir(bin);
  await mkdir(path.join(dir, 'exporter', 'data'), { recursive: true });
  const calls = path.join(dir, 'calls');
  const fake = async (name: string, body: string) => { await writeFile(path.join(bin, name), `#!/bin/bash\n${body}\n`); await chmod(path.join(bin, name), 0o755); };
  await fake('date', '[ "$TZ" = Asia/Bangkok ] && echo "$FAKE_HH"');
  await fake('node', `echo "node headless=$SARA_HEADLESS $*" >>'${calls}'; exit "$FAKE_RC"`);
  await fake('chown', `echo "chown $*" >>'${calls}'`);
  const source = await readFile(new URL('../../windmill/scripts/sara_export_round.sh', import.meta.url), 'utf8');
  assert.match(source, /for r in @SARA_ROUND_HOURS@; do/);
  const script = path.join(dir, 'round.sh');
  await writeFile(script, renderScript(source).replaceAll('/workspace/exporter', path.join(dir, 'exporter')));
  for (const [hh, round, rc] of [['04', '04', 0], ['08', '08', 1], ['09', '08', 2], ['12', '12', 0], ['23', '23', 1], ['00', '23', 0]] as const) {
    await writeFile(calls, '');
    const code = await new Promise((done) => {
      execFile('bash', [script], { env: { PATH: `${bin}:${process.env.PATH}`, FAKE_HH: hh, FAKE_RC: String(rc), SARA_HEADLESS: 'false' } }, (err) => done(err === null ? 0 : err.code));
    });
    assert.equal(code, rc, `exit code at ${hh}`);
    const lines = (await readFile(calls, 'utf8')).trim().split('\n');
    assert.equal(lines.length, 2, lines.join('\n')); // ดึงหนึ่งครั้ง + คืนเจ้าของไฟล์ — ไม่มี upload
    assert.equal(lines[0], `node headless=true src/index.ts export --site sara --report all --round ${round} --json`);
    assert.match(lines[1]!, /^chown -R --reference=/);
  }
});

test('worker ของ SARA ใน docker-compose ใช้ค่าร่วม (image, RAM 2 GiB, mount) ชุดเดียวกับตัวเดิม', async () => {
  const compose = await readFile(new URL('../../windmill/docker-compose.yml', import.meta.url), 'utf8');
  assert.match(compose, /\n {2}windmill_worker_custom_sara:\n {4}<<: \*custom-worker\n {4}environment:\n {6}<<: \*custom-env\n {6}WORKER_GROUP: "custom_sara"\n/);
});

/** sara-schema-deploy ใบ 03 */
const withSaraPipeline = (saraPipelineInstalled: boolean, saraScheduled: boolean): Sched[] => desiredSchedules({ pipelineInstalled: true, fsPipelineInstalled: true, saraPipelineInstalled, saraScheduled });
const isSaraPipeline = (x: Sched) => x.job.name === 'sara_pipeline_daily';

test('SARA pipeline: เกิดเมื่อติดตั้งแล้ว (sara-pipeline/.env) และเปิดรอบ SARA · +20 และ +50 นาทีหลังทุกรอบ · worker ของ SARA · 1 ชั่วโมง', () => {
  const s = withSaraPipeline(true, true).filter(isSaraPipeline) as (Sched & { job: { timeout: number; tag: string } })[];
  assert.equal(s.length, SARA_ROUNDS.length * 2);
  assert.ok(s.every((x) => x.enabled && x.create && x.job.tag === SARA_TAG && x.job.timeout === 3600 && /^\[Pipeline\] SARA \(/.test(x.summary)));
  assert.equal(s.filter((x) => x.suffix === undefined).length, 1);
  assert.equal(new Set(s.map((x) => x.suffix)).size, s.length);
  assert.deepEqual(s.map((x) => x.cron).sort(), SARA_ROUNDS.flatMap((h) => [`0 20 ${Number(h)} * * *`, `0 50 ${Number(h)} * * *`]).sort());
  assert.equal(SARA_PIPELINE_JOBS.length, 1);
});

test('SARA pipeline: ไม่ติดตั้ง = ไม่แตะอะไรของมัน · ปิดรอบ SARA = schedule ถูกปิด ไม่สร้าง · งานอื่นไม่เปลี่ยน', () => {
  assert.deepEqual(withSaraPipeline(false, true).filter(isSaraPipeline), []);
  for (const installed of [true, false]) {
    const off = withSaraPipeline(installed, false).filter(isSaraPipeline);
    assert.equal(off.length, SARA_ROUNDS.length * 2);
    assert.ok(off.every((x) => !x.enabled && !x.create));
  }
  const jobs = (saraPipelineInstalled: boolean, saraScheduled: boolean) => (wantedJobs({ pipelineInstalled: true, fsPipelineInstalled: true, saraPipelineInstalled, saraScheduled }) as { name: string }[]).map((j) => j.name);
  assert.ok(!jobs(true, false).includes('sara_pipeline_daily'));
  assert.ok(!jobs(false, true).includes('sara_pipeline_daily'));
  assert.deepEqual(jobs(true, true).filter((n) => n !== 'sara_pipeline_daily'), jobs(false, true));
  assert.deepEqual(withSaraPipeline(true, true).filter((x) => !isSaraPipeline(x)), withSaraPipeline(false, true).filter((x) => !isSaraPipeline(x)));
});

test('สคริปต์ pipeline SARA รันจริงกับ python3 ปลอม: ไม่มีชื่อ D1 = ล้ม · exit 0/1 = สำเร็จ, 2 = ล้ม · last-run.json · เจอ lock ไม่จด · คืนเจ้าของ state', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sara-pipeline-script-'));
  const [bin, pipe, state, calls] = ['bin', 'sara-pipeline', 'sara-pipeline-state', 'calls'].map((n) => path.join(dir, n)) as [string, string, string, string];
  await mkdir(bin);
  await mkdir(pipe);
  const fake = async (name: string, body: string) => { await writeFile(path.join(bin, name), `#!/bin/bash\n${body}\n`); await chmod(path.join(bin, name), 0o755); };
  await fake('python3', `[ "$1" = -c ] && exit 0\necho "python3 $*" >>'${calls}'; echo "$FAKE_OUT"; exit "$FAKE_RC"`);
  await fake('chown', `echo "chown $*" >>'${calls}'`);
  const script = path.join(dir, 'job.sh');
  await writeFile(script, (await readFile(new URL('../../windmill/scripts/sara_pipeline_daily.sh', import.meta.url), 'utf8')).replaceAll('/workspace', dir));
  const run = async (env: string, rc = 0, out = 'push diff: 0 rows changed') => {
    await writeFile(calls, '');
    await writeFile(path.join(pipe, '.env'), env);
    const code = await new Promise((done) => {
      execFile('bash', [script], { env: { PATH: `${bin}:${process.env.PATH}`, FAKE_RC: String(rc), FAKE_OUT: out } }, (err) => done(err === null ? 0 : err.code));
    });
    return { code, lines: (await readFile(calls, 'utf8')).trim().split('\n') };
  };
  const lastRun = () => readFile(path.join(state, 'last-run.json'), 'utf8').then((t) => JSON.parse(t).exit, () => null);

  const empty = await run('SARA_D1_DATABASE=\nCLOUDFLARE_API_TOKEN=x\n');
  assert.equal(empty.code, 2);
  assert.ok(!empty.lines.some((l) => l.startsWith('python3')), 'no run without a database name');
  assert.equal(await lastRun(), null);

  const busy = await run('SARA_D1_DATABASE=some-db\n', 0, 'another run is going on silver.sqlite: asked it to run once more');
  assert.equal(busy.code, 0);
  assert.equal(await lastRun(), null);

  for (const [rc, code] of [[0, 0], [1, 0], [2, 2]] as const) {
    const r = await run('SARA_D1_DATABASE=some-db\n', rc);
    assert.equal(r.code, code, `run_daily exit ${rc}`);
    assert.equal(r.lines[0], `python3 -I pipeline/run_daily.py --bronze ${dir}/exporter/data/sara --silver ${state}/silver.sqlite --database some-db --env ${pipe}/.env --notify`);
    assert.ok(r.lines.some((l) => l === `chown -R --reference=${pipe} ${state}`));
    assert.equal(await lastRun(), rc);
  }

  // a crash of run_daily.py also exits 1: it must not pass as "ok with warnings"
  const crash = await run('SARA_D1_DATABASE=some-db\n', 1, 'Traceback (most recent call last):');
  assert.equal(crash.code, 2);
  assert.equal(await lastRun(), 2);
});

test('เครื่อง Ubuntu: worker mount โค้ด pipeline ของ SARA แบบอ่านอย่างเดียว state แบบเขียนได้ · สคริปต์ติดตั้งสร้างสองโฟลเดอร์ก่อน docker compose up', async () => {
  const compose = await readFile(new URL('../../windmill/docker-compose.yml', import.meta.url), 'utf8');
  assert.match(compose, /\n {6}- \.\.\/sara-pipeline:\/workspace\/sara-pipeline:ro\n/);
  assert.match(compose, /\n {6}- \.\.\/sara-pipeline-state:\/workspace\/sara-pipeline-state:rw\n/);
  const install = await readFile(new URL('../../deploy/ubuntu/install.sh', import.meta.url), 'utf8');
  assert.match(install, /^mkdir -p .*"\$ROOT\/sara-pipeline" "\$ROOT\/sara-pipeline-state"/m);
});
