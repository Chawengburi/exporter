import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { formatISO, parseISODate, type DateRange } from '../../core/order.ts';
import { dailyFolder, dataFileName, latestPointer, pictureFileName } from '../../core/placement.ts';
import { applyUploadPolicy, publishRawFiles, recordPublished, stampUploadPolicy, type RawFileEntry } from '../../core/raw-manifest.ts';
import { createRedactor, redactError, type Redactor } from '../../core/redact.ts';
import { isTransientOnSamePage, withBrowserRetry } from '../../core/retry.ts';
import {
  FOODSTORY_DUE_HOUR, FOODSTORY_ROUNDS, ROUND_WINDOW, daysToRead, gateRound, isRoundHour, parseRoundId, periodCloseId, planDailyRun, planRound, planWarnings, roundItems, roundLoginRetryBlocked,
  storeStateFrom, type PlannedReport, type RoundHour, type WorkPlan,
} from '../../core/run-planner.ts';
import { checkReachable, preflightEnabled } from '../../core/preflight.ts';
import { exitCodeFor, readRunRecord, recordRun, type ReportOutcome, type RunRecord } from '../../core/run-record.ts';
import { thaiIsoString, thaiToday } from '../../core/thai-time.ts';
import { XlsxError, readSheetNames } from '../../core/xlsx.ts';
import { loadConfig, loadCredentials, type Config } from './config.ts';
import { foodstoryDailySteps, loginFailedSteps, type ReportStep } from './daily-steps.ts';
import { DateRangeNotAppliedError } from './interactions.ts';
import {
  chunkSummaryOf, closeSessionWithTimeout, exportOneReport, exportReservationReport, exportSaleByChannel, groupOf, resetSessionDateRange,
  type FoodStoryExportOptions, type FoodStoryReportResult,
} from './export.ts';
import { ID as RESERVATION_ID } from './reservation-report.ts';
import { ALL_IDS, REPORTS, familyOf, plannedReports } from './reports/index.ts';
import { login, openSession } from './session.ts';

/**
 * รอบรายวันของ FoodStory ตามโมเดลใหม่ (ADR-0008/0009, ใบ 06) — พนักงานกดปุ่มครั้งเดียว (captcha ครั้งเดียว) แล้วได้:
 * **รายงานตามวัน** ของเมื่อวาน พร้อม**รอบเก็บตก**วันของข้อมูลที่ยังไม่สำเร็จตั้งแต่วันเริ่มใช้งาน (ไม่เกินจำนวนวันสูงสุดต่อรอบ) ลงโฟลเดอร์ของวันนั้น ·
 * **รายงาน snapshot** ณ เวลาที่กดลงโฟลเดอร์ของวันนี้ · **snapshot ปิดงวด**ของ salebymonthsum ช่วงต้นปี · ชื่อไฟล์ ISO + `_manifest.json` รูปเดียวกับ HotelTime
 * (ใบ 02) · ไม่มีงาน = จบโดยไม่ login (ไม่ต้องกด captcha) · รอบรายเดือนยังเป็นแบบเดิม (export.ts)
 */

const SESSION_FILTER = 'session-level date range (sales day)';
const SESSION_FILTER_NOTE = 'FoodStory filters every report by the session date range, set once per round (source spec §4.2) — snapshot reports are not filtered by day';

/** ผลของรายงานหนึ่งตัวในวันหนึ่ง พร้อมว่าไปลงโฟลเดอร์ไหน */
type Done = { readonly step: ReportStep; readonly result: FoodStoryReportResult; readonly fetchedAt: Date };

/** Round mode: where a step's result is recorded (`<report>@round-HH`, `@redo-HH`, `@period-close` or the plain id) — the same ids as HotelTime so the planner and status read both Sites alike */
type RoundCtx = { readonly round: RoundHour; readonly recordIdOf: (step: ReportStep) => string };
const stepKey = (step: ReportStep) => `${step.kind === 'reservation' ? RESERVATION_ID : step.report}|${step.day}|${step.kind === 'report' && step.periodClose ? 'close' : 'open'}`;

export async function runFoodStoryDaily(opts: FoodStoryExportOptions): Promise<number> {
  let redact: Redactor = createRedactor([]);
  try {
    const cfg = loadConfig();
    const now = new Date();
    const today = formatISO(thaiToday(now));
    const folderOf = (day: string) => {
      const d = parseISODate(day)!;
      return dailyFolder(cfg.dataDir, 'foodstory', { from: d, to: d });
    };

    if (opts.reportId !== 'all' && !ALL_IDS.includes(opts.reportId)) {
      console.error(`unknown report "${opts.reportId}"`);
      return 1;
    }
    const planned: PlannedReport[] = plannedReports().filter((r) => opts.reportId === 'all' || r.id === opts.reportId);

    const warnings: string[] = [];
    const folders: { day: string; record: RunRecord }[] = [];
    for (const day of daysToRead({ now, goLive: cfg.goLive })) {
      try {
        const record = await readRunRecord(folderOf(day));
        if (record !== null) folders.push({ day, record });
      } catch (err) {
        warnings.push(`could not read the _run.json of ${day} (${(err as Error).message.split('\n')[0]}) — treating that day as not fetched yet`);
      }
    }
    const nothing = (code: string, text: string): number => {
      if (opts.json) console.log(JSON.stringify({ ok: true, code, text, warnings, reports: [], outDirs: [] }, null, 2));
      else console.log(`✔ ${text}`);
      return 0;
    };
    // ── extraction round (ADR-0014/0017): the same planner and the same result ids as HotelTime; fixed round hours, the day closes at midnight ──
    let roundCtx: RoundCtx | undefined;
    let workPlan: WorkPlan;
    let firstRun = true;
    if (opts.round !== undefined) {
      if (!isRoundHour(opts.round)) {
        console.error(`--round must be one of ${FOODSTORY_ROUNDS.join(', ')} — got ${JSON.stringify(opts.round)}`);
        return 1;
      }
      const round = opts.round;
      const gate = gateRound({ now, round, enabled: FOODSTORY_ROUNDS });
      if (gate.reason === 'disabled') return nothing('round_disabled', `round ${round} is not a FoodStory round (${FOODSTORY_ROUNDS.join(', ')}) — nothing done`);
      if (gate.reason === 'outside_window') {
        const w = ROUND_WINDOW[round];
        return nothing('round_window_passed', `round ${round} only runs between ${String(w.from).padStart(2, '0')}:00 and ${String(w.to).padStart(2, '0')}:00 Thai time — nothing done`);
      }
      const todayRecord = folders.find((f) => f.day === today)?.record;
      const ofThisRound = Object.entries(todayRecord?.reports ?? {}).filter(([id]) => parseRoundId(id)?.round === round);
      firstRun = ofThisRound.length === 0;
      // login failed earlier in this round for a reason a second login cannot fix (captcha, account, the 429 limit — each login costs a captcha solve and the limit grows with every try):
      // the next round is the retry (ADR-0017) · a network cause (dns/network) is retried by the :30 run
      if (roundLoginRetryBlocked(todayRecord?.reports ?? {}, round)) {
        return nothing('login_not_retried', `round ${round}: login already failed in this round for a reason a second try cannot fix (captcha / account / login limit) — the next round tries again; run --daily by hand to force`);
      }
      const rp = planRound({ now, round, enabled: FOODSTORY_ROUNDS, reports: planned, state: storeStateFrom(folders, planned), goLive: cfg.goLive, dueHour: FOODSTORY_DUE_HOUR });
      warnings.push(...rp.failingCloses.map((r) => `the period-close snapshot of ${r} keeps failing`));
      const ids = new Map(roundItems(rp, round).map((i) => [`${i.report}|${i.day}|${'periodClose' in i ? 'close' : 'open'}`, i.recordId]));
      roundCtx = { round, recordIdOf: (step) => ids.get(stepKey(step)) ?? (step.kind === 'reservation' ? RESERVATION_ID : step.report) };
      workPlan = { perDay: [...rp.catchUp, ...rp.redoYesterday, ...rp.today], pictures: rp.pictures, refreshes: [], periodCloses: rp.periodCloses };
    } else {
      const dp = planDailyRun({ now, reports: planned, state: storeStateFrom(folders, planned), goLive: cfg.goLive });
      warnings.push(...planWarnings(dp, cfg.goLive, { dateOption: false }));
      workPlan = dp;
    }
    const steps = foodstoryDailySteps(workPlan);
    if (!opts.json) for (const w of warnings) console.log(`⚠ ${w}`);

    if (steps.length === 0) {
      return nothing('nothing_to_do', roundCtx === undefined
        ? "nothing left to do — the reports of the days that are due and today's snapshot reports are complete; no login needed"
        : `round ${roundCtx.round} of ${today}: nothing left to take — every report of this round is done; no login needed`);
    }

    const failed = (step: Done['step'], note: string): FoodStoryReportResult => {
      const id = step.kind === 'reservation' ? RESERVATION_ID : step.report;
      return { id, label: id, group: groupOf(id), path: '', status: 'failed', rowCountReported: null, rowsExported: null, files: [], note };
    };

    // can the site be reached at all? DNS + the front page only — never the login page (logins are rate limited, and a login needs a captcha, ADR-0010).
    // Not reachable = every job of the plan is recorded as failed with one reason, in the same shape as "login failed for the whole round"
    const probe = preflightEnabled() ? await checkReachable({ name: 'FoodStory', url: `${cfg.baseUrl}/` }) : null;
    if (probe !== null && !probe.ok) {
      const unreachable: Done[] = [];
      for (const f of loginFailedSteps(steps, probe.detail)) unreachable.push({ step: f.step, result: failed(f.step, f.error), fetchedAt: new Date() });
      if (!opts.json) console.error(`✘ ${probe.detail} — ${unreachable.length} jobs recorded as failed (the next round tries again by itself)`);
      return await finish(opts, cfg, unreachable, folderOf, today, warnings, now, 'login_failed', roundCtx, firstRun);
    }

    const creds = loadCredentials();
    redact = createRedactor([creds.password, creds.email, cfg.captchaApiKey]);
    const session = await openSession({ ...cfg, headless: opts.headful ? false : cfg.headless, slowMoMs: opts.slowMoMs ?? cfg.slowMoMs });
    const { page } = session;
    // ลองใหม่บน page เดิมที่ล็อกอินค้างไว้ — ไม่ล็อกอินใหม่ เพราะ login ใหม่ต้องแก้ captcha อีกรอบ (ADR-0010)
    const retry = <T>(task: () => Promise<T>, label: string, isRetryable = isTransientOnSamePage) =>
      withBrowserRetry(task, {
        label, describe: (err) => redactError(err, redact), isRetryable,
        ...(opts.json ? {} : { log: (line: string) => console.log(line) }),
      });

    const done: Done[] = [];
    const todo = steps.filter((s) => s.kind !== 'set-range').length;
    // login ล้ม (ใบ 02 ของ exporter-foodstory-scheduled-daily) = บันทึกทุกงานในแผนเป็นล้มด้วยเหตุผลที่มีตัวบอก login ล้ม แทนที่จะจบโดยไม่มีบันทึก
    // (เดิม status/Discord จึงเข้าใจว่า "ยังไม่มีใครรัน" แล้วบอกให้ไปดับเบิลคลิก) · รอบเก็บตกถัดไปลองใหม่เอง · เก็บแค่ข้อความ (status/Discord อ่านเป็น
    // บรรทัดเดียว) — stack ลง stderr ให้ log ของรอบ (Windmill) ใช้ไล่สาเหตุ
    const loginError = await login(session, cfg, creds).then(() => null, (err: unknown) => {
      console.error(redactError(err, redact));
      return redact(err instanceof Error ? err.message : String(err));
    });
    if (loginError !== null) {
      await closeSessionWithTimeout(session);
      for (const f of loginFailedSteps(steps, loginError)) done.push({ step: f.step, result: failed(f.step, f.error), fetchedAt: new Date() });
      if (!opts.json) console.error(`✘ login failed — ${done.length} jobs recorded as failed (the next round tries again by itself)`);
      return await finish(opts, cfg, done, folderOf, today, warnings, now, 'login_failed', roundCtx, firstRun);
    }

    try {
      if (!opts.json) console.log(`✔ login succeeded — ${todo} jobs`);
      let range: DateRange | null = null;
      let rangeError: string | null = null; // ตั้งช่วงไม่สำเร็จ = ทุกรายงานของช่วงนั้นล้ม (ไม่ export ผิดช่วง)
      let onReservationHost = false;
      for (const step of steps) {
        if (step.kind === 'set-range') {
          const d = parseISODate(step.day)!;
          range = { from: d, to: d };
          const r = range;
          // ช่วงไม่ขึ้นตามที่พิมพ์ = ตั้งใหม่ทั้งขั้น (resetSessionDateRange เปิด salebysumdate ใหม่) — ดู DateRangeNotAppliedError
          const outcome = await retry(
            () => resetSessionDateRange(page, cfg, r), `set range ${step.day}`,
            (err) => err instanceof DateRangeNotAppliedError || isTransientOnSamePage(err),
          );
          rangeError = outcome.ok ? null : `setting the date range ${step.day} failed: ${redactError(outcome.error, redact)}`;
          continue;
        }
        const staging = path.join(cfg.downloadDir, step.kind === 'reservation' ? RESERVATION_ID : step.report);
        let result: FoodStoryReportResult;
        if (step.kind === 'reservation') {
          const d = parseISODate(step.day)!;
          const navigate = !onReservationHost;
          const outcome = await retry(() => exportReservationReport(page, cfg, { from: d, to: d }, staging, step.day, navigate), RESERVATION_ID);
          onReservationHost = true;
          result = outcome.ok ? outcome.value : failed(step, redactError(outcome.error, redact));
        } else if (rangeError !== null || range === null) {
          result = failed(step, rangeError ?? 'the date range was not set');
        } else {
          const r = range;
          const report = REPORTS.find((x) => x.id === step.report);
          const outcome = await retry(
            () => (report ? exportOneReport(page, cfg, report, r, staging, step.day) : exportSaleByChannel(page, cfg, r, staging, step.day)),
            step.report,
          );
          result = outcome.ok ? outcome.value : failed(step, redactError(outcome.error, redact));
        }
        done.push({ step, result, fetchedAt: new Date() });
        if (!opts.json) {
          const tail = result.status === 'failed' ? (result.note ?? '') : `${String(result.rowsExported ?? '-').padStart(6)} rows`;
          const label = step.kind === 'report' && step.periodClose ? `${result.id} (period-close snapshot)` : result.id;
          console.log(`[${done.length}/${todo}] ${step.day}  ${result.status.padEnd(9)} ${label.padEnd(28)} ${tail.split('\n')[0]}`);
        }
      }
    } finally {
      await closeSessionWithTimeout(session);
    }

    return await finish(opts, cfg, done, folderOf, today, warnings, now, 'exported_all', roundCtx, firstRun);
  } catch (err) {
    const text = redactError(err, redact);
    if (opts.json) console.log(JSON.stringify({ ok: false, code: 'export_failed', text }, null, 2));
    else console.error(`✘ failed\n${text}`);
    return 1;
  }
}

/** ชื่อไฟล์ ISO (ADR-0007): รายงานตามวัน = วันของข้อมูล · snapshot = เวลาที่ได้ไฟล์ · snapshot ปิดงวด = ช่วงของงวด (ปี) · ผ่าครึ่งหลายไฟล์ = `<id>_part<n>` */
function rawName(d: Done, file: string, index: number, count: number): string {
  const id = d.result.id;
  const slug = count > 1 ? `${id}_part${index + 1}` : id;
  const ext = path.extname(file).slice(1) || 'xlsx';
  const day = parseISODate(d.step.day)!;
  if (d.step.kind === 'report' && d.step.periodClose) {
    return dataFileName('foodstory', { from: parseISODate(`${d.step.day.slice(0, 4)}-01-01`)!, to: day }, slug, ext);
  }
  return familyOf(id) === 'picture' ? pictureFileName('foodstory', d.fetchedAt, slug, ext) : dataFileName('foodstory', { from: day, to: day }, slug, ext);
}

async function entryOf(d: Done, file: string, name: string, cfg: Config): Promise<RawFileEntry> {
  const bytes = await readFile(file);
  const periodClose = d.step.kind === 'report' && d.step.periodClose;
  const range = periodClose ? { from: `${d.step.day.slice(0, 4)}-01-01`, to: d.step.day } : { from: d.step.day, to: d.step.day };
  let sheets: readonly string[] = [];
  if (file.endsWith('.xlsx')) {
    try {
      sheets = readSheetNames(file);
    } catch (err) {
      if (!(err instanceof XlsxError)) throw err;
    }
  }
  return {
    file: name,
    site: 'foodstory',
    report: d.result.id,
    label: d.result.label,
    family: familyOf(d.result.id),
    runKind: 'daily',
    range,
    actualRange: null,
    takenAt: thaiIsoString(d.fetchedAt),
    ...(d.result.files.length === 1 && d.result.rowsExported !== null ? { rows: d.result.rowsExported } : {}),
    sheets,
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    source: d.result.path.startsWith('http') ? d.result.path : `${cfg.baseUrl}${d.result.path}`,
    filterColumn: SESSION_FILTER,
    filterNote: SESSION_FILTER_NOTE,
    ...(periodClose ? { periodClose: true as const } : {}),
  };
}

/**
 * วางไฟล์ของแต่ละผลลงโฟลเดอร์ของวันนั้น (ไม่ลบไม่ทับ — `_superseded/` ADR-0005) · บันทึก `_manifest.json` ทันทีต่อรายงาน (crash กลางทางแล้ว manifest ไม่ค้าง) · แล้ว `_run.json`
 * ต่อโฟลเดอร์ (เก่าไปใหม่ — `latest` เลื่อนเฉพาะโฟลเดอร์ของวันนี้ · คำเตือนบันทึกเฉพาะโฟลเดอร์ใหม่สุด) · truncated = ล้ม ไม่วางไฟล์ที่ไม่ครบ
 */
async function finish(
  opts: FoodStoryExportOptions,
  cfg: Config,
  done: readonly Done[],
  folderOf: (day: string) => string,
  today: string,
  warnings: readonly string[],
  startedAt: Date,
  code: 'exported_all' | 'login_failed' = 'exported_all',
  roundCtx?: RoundCtx,
  firstRun = true,
): Promise<number> {
  const days = [...new Set(done.map((d) => d.step.day))].sort();
  const outcomes: ReportOutcome[] = [];
  const outDirs: string[] = [];
  for (const day of days) {
    const outDir = folderOf(day);
    outDirs.push(outDir);
    const folderOutcomes: ReportOutcome[] = [];
    for (const d of done.filter((x) => x.step.day === day)) {
      const recordId = roundCtx !== undefined ? roundCtx.recordIdOf(d.step) : d.step.kind === 'report' && d.step.periodClose ? periodCloseId(d.result.id) : d.result.id;
      const attempts = d.result.attempts ?? 1;
      const { status } = d.result;
      if (status === 'failed' || status === 'truncated') {
        folderOutcomes.push({ report: recordId, status: 'failed', error: d.result.note ?? status, attempts });
        continue;
      }
      const placed = await Promise.all(d.result.files.map(async (f, i) => {
        const name = rawName(d, f, i, d.result.files.length);
        const entry = await entryOf(d, f, name, cfg);
        // round mode: dayComplete + the upload policy are set when the file is placed, so a round that dies half-way leaves no unflagged file for the upload leg (same as HotelTime)
        return { staged: f, entry: roundCtx === undefined ? entry : stampUploadPolicy(entry, today, roundCtx.round) };
      }));
      // ว่างแบบไม่มีไฟล์ (reservation-report 0 แถวไม่มีอะไรให้ดาวน์โหลด) — ไม่มีอะไรให้วาง และโฟลเดอร์อาจยังไม่มีถ้ารายงานอื่นของวันนั้นล้มหมด
      // (รันจริงใบ 06: readdir ENOENT ล้มทั้งรอบ) · `recordRun` สร้างโฟลเดอร์เอง
      if (placed.length > 0) {
        const movedAt = new Date();
        const moved = await publishRawFiles(outDir, placed, movedAt);
        await recordPublished(outDir, placed.map((p) => p.entry), moved, new Set(await readdir(outDir)), thaiIsoString(movedAt));
        // identical bytes keep the old manifest entry: refresh its flags (a yesterday re-take at 08/12 turns dayComplete true and releases the upload hold)
        if (roundCtx !== undefined) await applyUploadPolicy(outDir, placed.map((p) => p.entry.file), today, roundCtx.round);
      }
      folderOutcomes.push({
        report: recordId,
        status: 'ok',
        rows: status === 'empty' ? 0 : (d.result.rowsExported ?? 0),
        range: { from: d.step.day, to: d.step.day },
        actualRange: null,
        files: placed.map((p) => ({ file: p.entry.file, ...(p.entry.rows !== undefined ? { rows: p.entry.rows } : {}), sha256: p.entry.sha256 })),
        ...chunkSummaryOf(status, placed.length, { from: d.step.day, to: d.step.day }),
        attempts,
      });
    }
    await recordRun(outDir, {
      site: 'foodstory', kind: 'daily', dataThrough: day, startedAt, finishedAt: new Date(), outcomes: folderOutcomes,
      ...(day === days.at(-1) ? { warnings } : {}),
      ...(day === today ? { latest: latestPointer(cfg.dataDir, 'foodstory', 'daily') } : {}),
    });
    outcomes.push(...folderOutcomes);
  }

  const failedCount = outcomes.filter((o) => o.status === 'failed').length;
  if (roundCtx !== undefined) opts.onRoundDone?.({ firstRun, total: outcomes.length, failed: failedCount });
  if (opts.json) {
    console.log(JSON.stringify({ ok: failedCount === 0, code, reports: outcomes, warnings, outDirs }, null, 2));
  } else {
    console.log(`\nsucceeded ${outcomes.length - failedCount}/${outcomes.length} — failed ${failedCount}`);
    for (const d of outDirs) console.log(`files in ${path.relative(cfg.dataDir, d)}/ (summary in _summary.txt)`);
    for (const w of warnings) console.log(`⚠ ${w}`);
  }
  return exitCodeFor(outcomes);
}
