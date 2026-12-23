#!/usr/bin/env node
import { Command, Option } from 'commander';
import { ALL_REPORTS, runExport } from './sites/hoteltime/export.ts';
import { runLoginCheck } from './sites/hoteltime/login.ts';
import { runSweep } from './sites/hoteltime/sweep.ts';
import { DEFAULT_BASELINE_INTERVAL_DAYS } from './core/order.ts';
import { SITE_IDS, SITE_LABEL, type SiteId } from './core/placement.ts';
import type { SaraNotices } from './sites/sara/export.ts';
import { SARA_SCHEDULED_FROM, shouldSendRoundSummary } from './core/run-planner.ts';
import { reportIds } from './sites/hoteltime/reports/index.ts';
import { ALL_REPORTS as FOODSTORY_ALL_REPORTS, runFoodStoryExport } from './sites/foodstory/export.ts';
import { runFoodStoryLoginCheck } from './sites/foodstory/login.ts';
import { reportIds as foodstoryReportIds } from './sites/foodstory/reports/index.ts';

/**
 * `--site` เป็น flag แบบเส้นเดียวตรง ๆ ไม่ได้สร้าง multi-site dispatch abstraction (ADR-0004) — แค่ if/else ในแต่ละ command เพราะแต่ละ Site มี shape ของ
 * option ต่างกันจริง (FoodStory มีรายเดือน + `--daily` ตามโมเดลใหม่ แต่ไม่มี baseline/format/`--date` — ADR-0006, ใบ 06)
 * `sara` (exporter-sara ใบ 03) มีแค่ `export` (ระบุช่วง หรือ `--round`) — คำสั่งอื่นที่มี `--site` ต้องผ่าน `refusedForSara` ก่อน ไม่งั้นจะตกไปเส้นทาง HotelTime
 *
 * ใช้ Option.choices() ของ commander เอง เพื่อให้ error ของค่าที่ไม่รู้จักออกมาเป็นข้อความ CLI ปกติ (พร้อม exit code 1) ไม่ใช่ stack trace ดิบจาก throw เอง
 */
function siteOption(description: string): Option {
  return new Option('--site <id>', description).choices(SITE_IDS).default('hoteltime');
}

/** true = ปฏิเสธแล้ว (พิมพ์เหตุผลและตั้ง exit code) ผู้เรียก return ทันที · เอาออกทีละคำสั่งเมื่อทำของ SARA เสร็จ */
function refusedForSara(site: string | undefined, command: string, exitCode = 1): boolean {
  if (site !== 'sara') return false;
  console.error(`${SITE_LABEL.sara}: \`exporter ${command}\` is not available yet — nothing was done (no login)`);
  process.exitCode = exitCode;
  return true;
}

const program = new Command();

// เดิมชื่อ 'pms-export' — rename เป็น 'exporter' 2026-09-28 ตาม ADR-0004 (ticket 13)
program
  .name('exporter')
  .description('Export reports from web-only systems with Playwright and save them to disk (hoteltime, foodstory, sara)')
  .version('0.1.0');

program
  .command('login')
  .description('Check that the credentials in .env can really log in')
  .addOption(siteOption('site to check'))
  .option('--check', 'log in, then quit (the only behaviour for now)', true)
  .option('--headful', 'show the browser window instead of running headless', false)
  .option('--json', 'print the result as JSON', false)
  .action(async (opts: { site: string; headful: boolean; json: boolean }) => {
    if (refusedForSara(opts.site, 'login')) return;
    process.exitCode = opts.site === 'foodstory'
      ? await runFoodStoryLoginCheck({ headful: opts.headful, json: opts.json })
      : await runLoginCheck({ headful: opts.headful, json: opts.json });
  });

program
  .command('export')
  .description('Export reports and keep the raw files as the Site gives them (.xlsx), with their provenance in _manifest.json')
  .addOption(siteOption('site to export from'))
  .requiredOption(
    '-r, --report <id|all>',
    `reports to export — hoteltime: ${reportIds().join(' | ')} | ${ALL_REPORTS}\n` +
      `                      foodstory: ${foodstoryReportIds().join(' | ')} | salebychannel | reservation-report | ${FOODSTORY_ALL_REPORTS}\n` +
      `                      ${ALL_REPORTS} for hoteltime: --daily runs every report, other modes skip the daily-only reports (ADR-0003)\n` +
      `                      ${FOODSTORY_ALL_REPORTS} for foodstory: every report above (reservation-report runs last)\n` +
      '                      sara: list-of-requests | checklist | sla | request-families | requestors | owners | locations | request-titles | work-families | all — needs --from and --to (created date; checklist: closed date), or all with --round; the files are never sent to the uploader',
  )
  .option('--from <DD/MM/YYYY>', 'start date (default 01/01/2024) — cannot be combined with --last-days')
  .option('--to <DD/MM/YYYY>', 'end date (default today) — cannot be combined with --last-days')
  .option('--last-days <n>', 'export the last N days up to and including today (n >= 1) — instead of --from/--to')
  .option(
    '--daily',
    "daily round — hoteltime: the per-day reports of yesterday, one file per day, plus today's snapshot reports; only what is not done yet (safe to re-run all day) · " +
      'foodstory: the same in one login (one captcha) · cannot be combined with --from/--to/--last-days/--baseline',
    false,
  )
  .option(
    '--round <HH>',
    'one extraction round (ADR-0014/0017) — 04, 08, 12, 16, 20 or 23 (Thai time) — sara: list-of-requests, checklist and sla for the last 7 days; round 23 from 1 January or 60 days back, plus the six summary tables of this year · hoteltime, foodstory: snapshot set + today\'s per-day reports + (08/12) a re-take of yesterday + capped catch-up · needs --report all · a round outside its time window does nothing',
  )
  .option(
    '--date <YYYY-MM-DD>',
    'hoteltime: take the per-day reports of that one data day again (the old version is kept) · no snapshot reports · cannot be combined with --daily/--from/--to/--last-days/--baseline',
  )
  .option(
    '--baseline',
    'hoteltime: take the per-day reports of days already taken again, one file per data day (same names as the daily round), into baseline/<run date>/ · without --from/--to = ' +
      'the default range up to yesterday (--baseline-interval-days days) · snapshot reports have no baseline · cannot be combined with --last-days/--daily',
    false,
  )
  .option(
    '--baseline-interval-days <n>',
    `how far this baseline round is meant to reach, and the number of days of the default range (default ${DEFAULT_BASELINE_INTERVAL_DAYS} — not confirmed with real data yet)`,
  )
  // เลิกใช้แล้ว — ยังรับไว้แบบซ่อนเพื่อบอกเหตุผลให้คนที่พิมพ์ตามคู่มือเก่า แทน "unknown option" เฉย ๆ
  .addOption(new Option('-f, --format <x>').hideHelp())
  .addOption(new Option('--overlap-days <n>').hideHelp())
  .addOption(new Option('--retry-failed').hideHelp())
  .option('--headful', 'show the browser window while it works', false)
  .option('--slow-mo <ms>', 'slow every action by this many milliseconds so a person can follow (use with --headful)')
  .option('--json', 'print the result as JSON', false)
  .action(async (opts: {
    site: string; report: string; from?: string; to?: string; lastDays?: string;
    daily: boolean; round?: string; date?: string; overlapDays?: string; retryFailed?: boolean; baseline: boolean; baselineIntervalDays?: string;
    format?: string; headful: boolean; slowMo?: string; json: boolean;
  }) => {
    if (opts.format !== undefined) {
      console.error(
        '--format is gone — the exporter keeps only the raw files as the Site gives them (.xlsx) with _manifest.json and no longer writes CSV (ADR-0007) · remove --format',
      );
      process.exitCode = 1;
      return;
    }
    if (opts.overlapDays !== undefined || opts.retryFailed) {
      console.error(
        `${opts.overlapDays !== undefined ? '--overlap-days' : '--retry-failed'} is gone — --daily takes yesterday, one file per day, and does only` +
          ' what is not done yet, every time (ADR-0008); there is no overlap and no separate catch-up to order · remove this flag',
      );
      process.exitCode = 1;
      return;
    }
    const slowMo = opts.slowMo === undefined ? undefined : Number(opts.slowMo);
    if (slowMo !== undefined && (!Number.isFinite(slowMo) || slowMo < 0)) {
      console.error(`--slow-mo must be a number >= 0 — got ${JSON.stringify(opts.slowMo)}`);
      process.exitCode = 1;
      return;
    }

    if (opts.site === 'sara') {
      const { runSaraExport } = await import('./sites/sara/export.ts');
      let notices: SaraNotices | null = null;
      process.exitCode = await runSaraExport({ ...opts, reportId: opts.report, slowMoMs: slowMo, onNotices: (n) => { notices = n; } });
      if (opts.round !== undefined || notices !== null) {
        const { describeNotify, notifySara } = await import('./notify.ts');
        const line = describeNotify(await notifySara({ round: opts.round, ...((notices as SaraNotices | null) ?? { blockedRequests: [] }), startedAt: new Date(performance.timeOrigin), durationMs: Math.round(performance.now()) }));
        if (opts.json) console.error(line);
        else console.log(line);
      }
      return;
    }

    if (opts.site === 'foodstory') {
      // FoodStory มีรอบรายเดือน (ค่าเริ่มต้น / --from --to) กับรอบรายวัน --daily (ใบ 06: เมื่อวาน + รอบเก็บตก + รายงาน snapshot) — ไม่มี baseline/format/
      // เก็บตก · ปฏิเสธตรง ๆ แทนที่จะเงียบ ๆ เพิกเฉย flag ที่ผู้ใช้ตั้งใจส่งมา
      if (opts.round !== undefined && (opts.daily || opts.from !== undefined || opts.to !== undefined || opts.report !== 'all')) {
        console.error('--round of foodstory is the whole extraction round: use `--report all --round HH` alone (not with --daily, --from/--to or a single report)');
        process.exitCode = 1;
        return;
      }
      if (opts.baseline || opts.lastDays !== undefined || opts.baselineIntervalDays !== undefined || opts.date !== undefined) {
        console.error(
          '--baseline/--last-days/--baseline-interval-days/--date ' +
            'cannot be used with --site foodstory (it has only the monthly round and --daily · use --from/--to ' +
            'instead to skip last month)',
        );
        process.exitCode = 1;
        return;
      }
      if (opts.daily && (opts.from !== undefined || opts.to !== undefined)) {
        console.error("--daily of foodstory picks its own days (yesterday + the missing ones) — cannot be combined with --from/--to (use --from/--to alone instead)");
        process.exitCode = 1;
        return;
      }
      let fsRoundResult: { firstRun: boolean; total: number; failed: number } | null = null;
      process.exitCode = await runFoodStoryExport({
        reportId: opts.report,
        from: opts.from,
        to: opts.to,
        headful: opts.headful,
        slowMoMs: slowMo,
        json: opts.json,
        daily: opts.daily,
        ...(opts.round !== undefined ? { round: opts.round, onRoundDone: (r: { firstRun: boolean; total: number; failed: number }) => { fsRoundResult = r; } } : {}),
      });
      if (opts.daily) await notifyAfterDaily('foodstory-daily', opts.json);
      // extraction round (ADR-0017): same Discord rules as HotelTime — one alert when every report of the round failed, the daily summary only from rounds 12 and 23 and only when the round really worked
      if (opts.round !== undefined) {
        const { describeNotify, notifyRound } = await import('./notify.ts');
        const line = describeNotify(await notifyRound({ round: opts.round, site: 'foodstory' }));
        if (opts.json) console.error(line);
        else console.log(line);
        // every FoodStory round that really logged in spent a 2captcha solve — check the balance after each one (the warning itself is once a day)
        if (fsRoundResult !== null) await warnLowCaptchaBalance(opts.json);
        if (fsRoundResult !== null && shouldSendRoundSummary({ round: opts.round, ...(fsRoundResult as { firstRun: boolean; total: number; failed: number }) })) {
          await notifyAfterDaily('foodstory-round', opts.json, `FoodStory round ${opts.round}:00`);
        }
      }
      return;
    }

    // ตัวเลขไม่ถูกต้อง (ไม่ใช่จำนวนเต็มบวก, ใช้ปนกับโหมดอื่น) ถูกปฏิเสธใน resolveRunPlan()
    // ที่เดียว — ไม่ซ้ำ validation ที่นี่ เพื่อให้กฎเรื่องช่วงวันที่/โหมดอยู่ที่จุดเดียว
    const lastDays = opts.lastDays === undefined ? undefined : Number(opts.lastDays);
    const baselineIntervalDays =
      opts.baselineIntervalDays === undefined ? undefined : Number(opts.baselineIntervalDays);
    let roundResult: { firstRun: boolean; total: number; failed: number } | null = null;
    process.exitCode = await runExport({
      reportId: opts.report,
      from: opts.from,
      to: opts.to,
      lastDays,
      daily: opts.daily,
      date: opts.date,
      round: opts.round,
      onRoundDone: (r) => {
        roundResult = r;
      },
      baseline: opts.baseline,
      baselineIntervalDays,
      headful: opts.headful,
      slowMoMs: slowMo,
      json: opts.json,
    });
    // --date (สั่งเองวันเดียว) ไม่แจ้ง — คนสั่งเห็นผลบนจออยู่แล้ว
    if (opts.daily && opts.date === undefined) await notifyAfterDaily('hoteltime-daily', opts.json);
    // extraction round (ADR-0014): one alert only when every report of the round failed — no status evaluation
    // เฉพาะรอบเต็ม (`--report all`): การสั่งมือรายงานล่วงหน้าใบเดียว (ADR-0015) ไม่เพิ่มการแจ้งใหม่ — คนสั่งเห็นผลบนจออยู่แล้ว และ "ทุกรายงานล้ม" ของใบเดียวไม่ใช่รอบล้มทั้งชุด
    if (opts.round !== undefined && opts.report === 'all') {
      const { describeNotify, notifyRound } = await import('./notify.ts');
      const line = describeNotify(await notifyRound({ round: opts.round }));
      if (opts.json) console.error(line);
      else console.log(line);
      // the daily summary comes from rounds 12 and 23 only, and only when the round really did work (not out of window / nothing left — e.g. the :30 retry)
      if (roundResult !== null && shouldSendRoundSummary({ round: opts.round, ...(roundResult as { firstRun: boolean; total: number; failed: number }) })) await notifyAfterDaily('hoteltime-round', opts.json, `HotelTime round ${opts.round}:00`);
    }
  });

/**
 * แจ้งผลผ่าน Discord หลังรอบรายวัน (ใบ 08) · ระยะเวลาในข้อความ = เวลาตั้งแต่โปรเซสเริ่ม (หนึ่งโปรเซสต่อหนึ่งรอบ) — ไม่เปลี่ยน exit code ของรอบไม่ว่าส่งได้หรือไม่ · โหมด --json พิมพ์ลง stderr (stdout เป็น JSON ของรอบ)
 */
async function notifyAfterDaily(trigger: 'hoteltime-daily' | 'hoteltime-round' | 'foodstory-daily' | 'foodstory-round', json: boolean, label?: string): Promise<void> {
  const { describeNotify, notifyDiscord } = await import('./notify.ts');
  const line = describeNotify(await notifyDiscord({ trigger, durationMs: Math.round(performance.now()), ...(label !== undefined ? { label } : {}) }));
  if (json) console.error(line);
  else console.log(line);
  if (trigger === 'foodstory-daily') await warnLowCaptchaBalance(json);
}

/**
 * ยอดเงิน 2captcha ต่ำ → เตือนเข้า channel export (ADR-0010) · เตือนอย่างมากวันละครั้ง (key ต่อวัน) จึงเรียกได้ทุกรอบ FoodStory ที่ทำงานจริง (แต่ละรอบเสียเงินหนึ่งครั้ง) ·
 * ไม่มีคีย์ = ไม่เช็ค · ไม่เปลี่ยน exit code · พิมพ์เฉพาะตอนมีเรื่อง (เตือนแล้ว/ส่งไม่ได้) — ยอดพอหรือไม่มีคีย์ไม่ต้องรก log
 */
async function warnLowCaptchaBalance(json: boolean): Promise<void> {
  const { describeNotify, notifyCaptchaBalance } = await import('./notify.ts');
  const { loadConfig } = await import('./sites/foodstory/config.ts');
  const { captchaSolverFromConfig } = await import('./sites/foodstory/two-captcha.ts');
  const solver = captchaSolverFromConfig(loadConfig());
  const balance = await notifyCaptchaBalance({ getBalance: solver?.balance?.bind(solver) });
  if (balance.status === 'failed' || (balance.status === 'sent' && balance.messages > 0)) {
    if (json) console.error(describeNotify(balance));
    else console.log(describeNotify(balance));
  }
}

program
  .command('sweep')
  .description(
    'sweep every page of the menu read-only (no clicks, no typing) and record which pages have ' +
      'an export button, mandatory fields, date fields — used to pick which page to recon in depth next',
  )
  .addOption(siteOption('site to sweep'))
  .option('--headful', 'show the browser window while it works', false)
  .option('--json', 'print the summary as JSON', false)
  .option('--out <path>', 'path of the result file (default recon/menu-sweep.json)')
  .action(async (opts: { site: string; headful: boolean; json: boolean; out?: string }) => {
    if (refusedForSara(opts.site, 'sweep')) return;
    process.exitCode = await runSweep({ headful: opts.headful, json: opts.json, out: opts.out });
  });

program
  .command('probe')
  .description(
    'preliminary check (HotelTime): try every candidate page read-only to see whether export really works, whether there is data, ' +
      'and which kind of daily round fits — the result goes to recon/PROBE.md + recon/probe-<date>.json',
  )
  .option('--only <hrefs>', 'check only the listed pages, comma separated (paths as in the sweep result, e.g. reports/PostingsReport.aspx)')
  .option('--keep-dates', "do not set the date range; use the page's default", false)
  .option('--out <name>', 'name of the result file in recon/ (default PROBE → PROBE.md + probe-<day>.json)')
  .option('--headful', 'show the browser window while it works', false)
  .option('--json', 'print the summary as JSON', false)
  .action(async (opts: { only?: string; keepDates: boolean; out?: string; headful: boolean; json: boolean }) => {
    const { runProbe } = await import('./sites/hoteltime/probe.ts');
    process.exitCode = await runProbe({
      headful: opts.headful,
      json: opts.json,
      keepDates: opts.keepDates,
      ...(opts.only ? { only: opts.only } : {}),
      ...(opts.out ? { outName: opts.out } : {}),
    });
  });

program
  .command('migrate-legacy')
  .description(
    'move the old results in downloads/ + downloads-archive/ (and downloads-backfill/, downloads-baseline/) into the data/ store — ' +
      'by default only shows the plan · --apply copies and checks sha256 · the old folders are not deleted',
  )
  .option('--apply', 'really copy as planned (does nothing at all if there is a conflict)', false)
  .option('--json', 'print the result as JSON', false)
  .action(async (opts: { apply: boolean; json: boolean }) => {
    const { runMigrateLegacy } = await import('./migration/run.ts');
    process.exitCode = await runMigrateLegacy({ apply: opts.apply, json: opts.json });
  });

program
  .command('status')
  .description('one-page summary of whether the system is healthy — reads the data/ store only, never opens a browser (exit 0 = fine / something to do · 1 = a problem · 2 = wrong usage)')
  .option('--json', 'print the result as JSON', false)
  .option('--days <n>', 'how many days to look back', '7')
  .option('--data <dir>', 'data store folder (default exporter/data)')
  .option('--at <time>', 'judge as if it were this time (looking back / testing) — without a timezone it is Thai time, e.g. 2026-10-12T20:00')
  .action(async (opts: { json: boolean; days: string; data?: string; at?: string }) => {
    const { buildStatus, defaultDataDir, readDaily, readStoreSnapshot, renderStatus } = await import('./core/status.ts');
    const { saraSection } = await import('./sites/sara/status.ts');
    const { statusSetup } = await import('./status-setup.ts');
    const { existsSync } = await import('node:fs');
    const usage = (message: string) => {
      console.error(message);
      process.exitCode = 2; // แยกจาก 1 (= ระบบมีปัญหา) ให้ cron/การแจ้งเตือนรู้ว่าเป็นแค่สั่งผิด
    };
    const days = Number(opts.days);
    // ไม่มี timezone = เวลาไทย (คนอ่านเวลาไทย) · วันที่อย่างเดียว = เที่ยงคืนเวลาไทย
    const atText = opts.at && !/(Z|[+-]\d{2}:?\d{2})$/.test(opts.at) ? `${opts.at.includes('T') ? opts.at : `${opts.at}T00:00`}+07:00` : opts.at;
    const at = atText ? new Date(atText) : new Date();
    if (!Number.isInteger(days) || days < 2) return usage('--days must be a whole number of 2 or more');
    if (Number.isNaN(at.getTime())) return usage('--at cannot be read — use 2026-10-12T20:00 (Thai time) or 2026-10-12T13:00:00Z');
    const dataDir = opts.data ?? defaultDataDir();
    if (!existsSync(dataDir)) return usage(`data store folder ${dataDir} not found — give a correct --data, or run from an installed exporter folder`);
    const { readUploadBacklog } = await import('./upload.ts');
    const uploadBacklog = await Promise.all((['hoteltime', 'foodstory'] as const).map((site) => readUploadBacklog(dataDir, site)));
    // ค่าตั้งอ่านจาก exporter/.env ของโค้ดชุดนี้ (ไม่ใช่ของ --data) — อ่านแค่วันเริ่มใช้งานกับว่ามี URL webhook ไหม
    const report = buildStatus(await readStoreSnapshot(dataDir), at, statusSetup(), { windowDays: days, uploadBacklog, sara: saraSection(await readDaily(dataDir, 'sara'), at, SARA_SCHEDULED_FROM) });
    process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderStatus(report));
    process.exitCode = report.verdict === 'problem' ? 1 : 0;
  });

program
  .command('notify')
  .description("report through Discord (ticket 08) — sends what needs a look and has not been sent yet (+ today's summary with --summary) · the export --daily round already calls it")
  .option('--summary', "also send today's summary (once a day — not sent again once sent)", false)
  .option('--dry-run', 'print the messages that would be sent; nothing is sent or recorded', false)
  .option('--data <dir>', 'data store folder (default exporter/data)')
  .action(async (opts: { summary: boolean; dryRun: boolean; data?: string }) => {
    const { describeNotify, notifyDiscord } = await import('./notify.ts');
    const result = await notifyDiscord({ trigger: 'manual', summary: opts.summary, dryRun: opts.dryRun, ...(opts.data ? { dataDir: opts.data } : {}) });
    if (result.status === 'dry-run') for (const m of result.messages) console.log(`── ${m.keys.join(', ')}\n${m.content}\n`);
    console.log(describeNotify(result));
    process.exitCode = result.status === 'failed' ? 1 : 0;
  });

program
  .command('upload')
  .description(
    'send the raw files to the uploader for real (tickets 01-07 of exporter-upload-to-uploader — HotelTime and FoodStory · ' +
      'retries transient failures by itself, guards against a backdated as_of, skips empty reports and reports to Discord) ' +
      'give --folder for one folder, or --site for every folder of that site that is still pending (the way Windmill calls it)',
  )
  .option('--folder <path>', 'the folder of one round that holds _manifest.json/_run.json, e.g. data/hoteltime/daily/2026-10/2026-10-15 — cannot be combined with --site')
  .addOption(new Option('--site <id>', 'send every pending folder of this site (ticket 07) — cannot be combined with --folder').choices(SITE_IDS))
  .option('--data <dir>', 'data store folder (default exporter/data) — the as_of / empty-report state is kept here')
  .option('--json', 'print the result as JSON', false)
  .action(async (opts: { folder?: string; site?: string; data?: string; json: boolean }) => {
    const usage = (message: string) => {
      console.error(message);
      process.exitCode = 2; // แยกจาก 1 (= มีไฟล์ค้าง/ปฏิเสธ) ให้รู้ว่าเป็นแค่สั่งผิด เหมือนคำสั่ง status
    };
    if (refusedForSara(opts.site, 'upload', 2)) return;
    if (opts.folder !== undefined && opts.site !== undefined) return usage('give either --folder or --site, not both');
    if (opts.folder === undefined && opts.site === undefined) return usage('give --folder <path> or --site <hoteltime|foodstory>');
    const { describeUploadResult, uploadFolder, uploadSite } = await import('./upload.ts');
    const { notifyUpload, describeNotify } = await import('./notify.ts');
    try {
      const result = opts.folder !== undefined
        ? await uploadFolder({ folder: opts.folder, ...(opts.data ? { dataDir: opts.data } : {}) })
        : await uploadSite({ site: opts.site as SiteId, ...(opts.data ? { dataDir: opts.data } : {}) });
      process.stdout.write(opts.json ? `${JSON.stringify(result, null, 2)}\n` : describeUploadResult(result));
      const { loadUploaderSetup } = await import('./uploader-config.ts');
      const notified = await notifyUpload({ result, durationMs: Math.round(performance.now()), sendEmpty: loadUploaderSetup().config.sendEmpty, ...(opts.data ? { dataDir: opts.data } : {}) });
      if (!opts.json) console.log(describeNotify(notified)); // Discord ไม่ทำให้รอบอัปโหลดล้ม — แค่รายงานไว้
      process.exitCode = result.stuck > 0 || result.rejected > 0 ? 1 : 0;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

program
  .command('reports')
  .description('list every supported report')
  .addOption(siteOption('site to list'))
  .action(async (opts: { site: string }) => {
    if (refusedForSara(opts.site, 'reports')) return;
    if (opts.site === 'foodstory') {
      const { REPORTS } = await import('./sites/foodstory/reports/index.ts');
      for (const r of REPORTS) {
        console.log(`${r.id}\n  ${r.label}  ·  ${r.path}\n`);
      }
      console.log(`salebychannel\n  sales by sales channel  ·  /th/salebychannel  (not a Report shape — see salebychannel.ts)\n`);
      return;
    }
    const { REPORTS } = await import('./sites/hoteltime/reports/index.ts');
    for (const r of REPORTS) {
      console.log(`${r.id}\n  ${r.label}  ·  /pms/${r.path}`);
      console.log(`  chunking: ${r.chunk.kind === 'monthly' ? 'monthly' : 'whole range'} — ${r.chunk.reason}`);
      console.log(`  filter column: ${r.dateColumn}\n`);
    }
  });

await program.parseAsync(process.argv);
