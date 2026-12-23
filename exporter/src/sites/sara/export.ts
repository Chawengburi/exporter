import path from 'node:path';
import chalk from 'chalk';
import { loginFailureReason } from '../../core/failure-kind.ts';
import { formatDMY, formatISO, OrderError, parseDMY, type DateRange } from '../../core/order.ts';
import { latestPointer, runFolder } from '../../core/placement.ts';
import { checkReachable, preflightEnabled } from '../../core/preflight.ts';
import { createRedactor, reasonLine, redactError, type Redactor } from '../../core/redact.ts';
import { admitRound, planRound, roundItems, roundLoginRetryBlocked, SARA_ROUNDS, storeStateFrom, type RoundHour } from '../../core/run-planner.ts';
import { exitCodeFor, readRunRecord, recordRun, type ReportOutcome, type RunRecord } from '../../core/run-record.ts';
import { thaiToday } from '../../core/thai-time.ts';
import { ConfigError, loadConfig, loadCredentials, type Config, type Credentials } from './config.ts';
import { isoRange } from './dates.ts';
import type { ShortenedRange } from '../../core/discord.ts';
import { isShortened, REPORTS, type Fetched, type FetchJob, type SaraReport } from './fetch-report.ts';
import { LIST_OF_REQUESTS } from './reports/list-of-requests.ts';
import { rangeForRound } from './round-range.ts';
import { login, LoginError, openSession, type Session } from './session.ts';

export const ALL_REPORTS = 'all';

export type SaraExportOptions = {
  readonly reportId: string;
  readonly from?: string;
  readonly to?: string;
  readonly headful: boolean;
  readonly slowMoMs?: number;
  readonly json: boolean;
  // โหมดของ Site อื่น — รับมาเพื่อปฏิเสธพร้อมบอกคำสั่งที่ใช้แทน
  readonly daily?: boolean;
  readonly round?: string;
  readonly date?: string;
  readonly lastDays?: string;
  readonly baseline?: boolean;
  readonly baselineIntervalDays?: string;
  /** เรื่องที่ต้องแจ้ง Discord แม้การรันสำเร็จ — เรียกเมื่อมีเท่านั้น */
  readonly onNotices?: (notices: SaraNotices) => void;
};
export type SaraNotices = {
  /** คำขอที่ตัวกันบล็อก (`METHOD path` ที่ปิดเลข/ชื่อแล้ว) */
  readonly blockedRequests: readonly string[];
  /** เว็บไม่ให้งานของปีก่อน ช่วงจึงเริ่มช้ากว่าที่ขอ */
  readonly shortened: ShortenedRange | null;
  /** id ของรายงานที่ได้ไฟล์แต่ยังไม่ยืนยันหัวตาราง */
  readonly unconfirmedHeaders: readonly string[];
};
/** สิ่งที่เทสต์สลับได้: เวลา เว็บปลายทาง คลัง และบัญชี */
export type SaraExportDeps = Partial<Pick<Config, 'baseUrl' | 'dataDir' | 'timeoutMs'>> & {
  readonly now?: () => Date;
  readonly credentials?: Credentials;
  readonly reports?: readonly SaraReport[];
};

const INSTEAD = `use --site sara --report ${LIST_OF_REQUESTS.id} --from DD/MM/YYYY --to DD/MM/YYYY`;

/** โหมดของ Site อื่นที่ไม่มีความหมายกับ SARA — ปฏิเสธก่อนแตะเว็บ พร้อมบอกคำสั่งที่ใช้แทน */
function refuseOtherModes(opts: SaraExportOptions): void {
  const notForSara = [
    opts.daily === true ? '--daily' : '', opts.baseline === true ? '--baseline' : '', opts.baselineIntervalDays !== undefined ? '--baseline-interval-days' : '',
    opts.lastDays !== undefined ? '--last-days' : '', opts.date !== undefined ? '--date' : '',
  ].filter((f) => f !== '');
  if (notForSara.length > 0) throw new ConfigError(`${notForSara.join(' and ')} cannot be used with --site sara — ${INSTEAD}, or --report ${ALL_REPORTS} --round HH`);
}

function resolveRange(opts: SaraExportOptions, today: Date): DateRange {
  if (opts.from === undefined || opts.to === undefined) throw new ConfigError(`--site sara needs both --from and --to — ${INSTEAD}`);
  const range = { from: parseDMY(opts.from), to: parseDMY(opts.to) };
  if (range.from.getTime() > range.to.getTime()) throw new ConfigError('--from must not be after --to');
  if (range.to.getTime() > today.getTime()) throw new ConfigError(`--to cannot be after today (${formatDMY(today)})`);
  return range;
}

/** งานของการรันหนึ่งครั้ง: รายงานพร้อม id ที่ใช้บันทึกผลและช่วงของตัวเอง ทุกใบลงโฟลเดอร์เดียวกัน · `range` = ช่วงที่กว้างที่สุดของการรัน */
type Work = {
  readonly kind: 'daily' | 'manual';
  readonly items: readonly { readonly report: SaraReport; readonly recordId: string; readonly range: DateRange }[];
  readonly range: DateRange;
  readonly outDir: string;
  readonly round?: FetchJob['round'];
};
/** ไม่มีอะไรต้องทำ (นอกหน้าต่างเวลา, ครบแล้ว, …) — จบด้วย 0 โดยไม่แตะเว็บ */
type Idle = { readonly idle: { readonly code: string; readonly text: string } };

function planBackfill(opts: SaraExportOptions, cfg: Config, reports: readonly SaraReport[], at: Date): Work {
  const chosen = opts.reportId === ALL_REPORTS ? reports : reports.filter((r) => r.id === opts.reportId);
  if (chosen.length === 0) throw new ConfigError(`unknown report "${opts.reportId}"\n  available: ${[...reports.map((r) => r.id), ALL_REPORTS].join(', ')}`);
  const range = resolveRange(opts, thaiToday(at));
  return { kind: 'manual', items: chosen.map((report) => ({ report, recordId: report.id, range })), range, outDir: runFolder(cfg.dataDir, 'sara', 'manual', range, at) };
}

/** รอบดึง (ADR-0014) — ทุกใบเป็นรายงาน snapshot ในโฟลเดอร์ของวันนี้ ผลใต้ `<report>@round-HH` · ใบที่สำเร็จแล้วในรอบนี้ไม่ดึงซ้ำ */
async function planSaraRound(opts: SaraExportOptions, cfg: Config, reports: readonly SaraReport[], at: Date): Promise<Work | Idle> {
  if (opts.from !== undefined || opts.to !== undefined) throw new ConfigError('--round cannot be combined with --from/--to — a round picks its own dates');
  if (opts.reportId !== ALL_REPORTS) throw new ConfigError(`--round takes --report ${ALL_REPORTS} — a round is the whole set of reports; for one report ${INSTEAD}`);
  const admission = admitRound({ now: at, round: opts.round!, enabled: SARA_ROUNDS, site: 'SARA' });
  if (!admission.admitted) {
    if (admission.kind === 'invalid') throw new ConfigError(admission.text);
    return { idle: admission };
  }
  const { round } = admission;
  const date = thaiToday(at);
  const today = formatISO(date);
  const outDir = runFolder(cfg.dataDir, 'sara', 'daily', { from: date, to: date }, at);
  let record: RunRecord | null;
  try {
    record = await readRunRecord(outDir);
  } catch (err) {
    // บันทึกผลต่อท้ายไฟล์นี้ไม่ได้อยู่แล้ว จึงหยุดก่อน login แทนที่จะดึงแล้วเสียผล
    throw new ConfigError(`could not read ${path.join(outDir, '_run.json')} (${reasonLine((err as Error).message)}) — nothing was done; repair or move that file`);
  }
  if (roundLoginRetryBlocked(record?.reports ?? {}, round)) {
    return { idle: { code: 'login_not_retried', text: `round ${round}: login already failed in this round for a reason a second try cannot fix — the next round tries again` } };
  }
  const planned = reports.map((r) => ({ id: r.id, family: 'picture' as const, ...(r.rounds !== undefined ? { rounds: r.rounds } : {}) }));
  const plan = planRound({ now: at, round, enabled: SARA_ROUNDS, reports: planned, state: storeStateFrom(record === null ? [] : [{ day: today, record }], planned) });
  const items = roundItems(plan, round).map((i) => {
    const report = reports.find((r) => r.id === i.report)!;
    return { report, recordId: i.recordId, range: rangeForRound(date, round, report.rangeRule) };
  });
  if (items.length === 0) return { idle: { code: 'nothing_to_do', text: `round ${round} of ${today}: nothing left to take — every report of this round is done; no login needed` } };
  const range = { from: items.map((i) => i.range.from).reduce((a, b) => (b < a ? b : a)), to: date }; // ทุกใบจบที่วันนี้
  return { kind: 'daily', items, range, outDir, round: { hour: round, today } };
}

const okOutcome = (report: string, requested: DateRange, { entry, range }: Fetched): ReportOutcome => ({
  report,
  status: 'ok',
  rows: entry?.rows ?? 0,
  range: isoRange(range),
  ...(isShortened(requested, range) ? { requestedRange: isoRange(requested) } : {}),
  actualRange: entry?.actualRange ?? null,
  files: entry === null ? [] : [{ file: entry.file, rows: entry.rows!, sha256: entry.sha256 }],
  attempts: 1,
});

/** ทำทุกงานใน login เดียว · login ไม่ผ่านหรือเข้าเว็บไม่ได้ = ทุกใบล้มด้วยเหตุผลเดียว · ใบหนึ่งล้มไม่หยุดใบอื่น · ไม่ลองซ้ำที่นี่ (รอบมี :30, การสั่งเองคนสั่งใหม่ได้) */
async function runWork(work: Work, opts: SaraExportOptions, cfg: Config, creds: Credentials, redact: Redactor, now: () => Date): Promise<{ outcomes: ReportOutcome[]; blockedRequests: string[]; unconfirmedHeaders: string[]; fileWarnings: string[] }> {
  // บรรทัดแรกเท่านั้น — call log ของ Playwright แนบ HTML ของหน้ามาได้ ซึ่งมีชื่อพนักงาน
  const reason = (err: unknown): string => reasonLine(redactError(err, redact));
  const allFailed = (error: string, attempts: number) => work.items.map((i): ReportOutcome => ({ report: i.recordId, status: 'failed', error, attempts }));
  if (work.round !== undefined && preflightEnabled()) {
    const probe = await checkReachable({ name: 'SARA', url: `${cfg.baseUrl}/` });
    if (!probe.ok) return { outcomes: allFailed(loginFailureReason(redact(probe.detail)), 0), blockedRequests: [], unconfirmedHeaders: [], fileWarnings: [] };
  }
  let session: Session;
  try {
    session = await openSession(cfg, opts);
  } catch (err) {
    return { outcomes: allFailed(reason(err), 1), blockedRequests: [], unconfirmedHeaders: [], fileWarnings: [] }; // เบราว์เซอร์เปิดไม่ได้ ยังไม่ได้ login — การรันซ้ำลองใหม่ได้
  }
  const outcomes: ReportOutcome[] = [];
  const unconfirmedHeaders: string[] = [];
  const fileWarnings: string[] = [];
  try {
    try {
      await login(session, cfg, creds);
    } catch (err) {
      // ตัวบอก "login ล้มทั้งรอบ" ห้ามการรันซ้ำที่ :30 (roundLoginRetryBlocked) — ใส่เฉพาะเมื่อเว็บปฏิเสธจริง · เน็ตสะดุดหรือเว็บล่มระหว่าง login ต้องลองใหม่ได้
      outcomes.push(...allFailed(err instanceof LoginError ? loginFailureReason(reason(err)) : reason(err), 1));
    }
    for (const { report, recordId, range } of outcomes.length > 0 ? [] : work.items) {
      try {
        const fetched = await report.fetch({ session, cfg, range, outDir: work.outDir, now, ...(work.round !== undefined ? { round: work.round } : {}) });
        if (fetched.entry?.headerUnconfirmed === true) unconfirmedHeaders.push(report.id);
        if (fetched.warning !== undefined) fileWarnings.push(`${report.id}: ${fetched.warning}`);
        outcomes.push(okOutcome(recordId, range, fetched));
      } catch (err) {
        outcomes.push({ report: recordId, status: 'failed', error: reason(err), attempts: 1 });
      }
    }
    return { outcomes, blockedRequests: session.guard.unexpected().map(redact), unconfirmedHeaders, fileWarnings };
  } finally {
    await session.close().catch(() => undefined);
  }
}

function print(json: boolean, work: Work, outcomes: readonly ReportOutcome[], warnings: readonly string[]): void {
  if (json) {
    const failed = outcomes.some((o) => o.status === 'failed');
    const totalRows = outcomes.reduce((n, o) => n + (o.status === 'ok' ? o.rows : 0), 0);
    console.log(JSON.stringify({ ok: !failed, code: failed ? 'export_failed' : 'exported', runKind: work.kind, range: isoRange(work.range), totalRows, reports: outcomes, warnings, outDir: work.outDir }, null, 2));
    return;
  }
  for (const o of outcomes) {
    if (o.status === 'failed') console.error(`${chalk.red('✘')} ${o.report}  failed\n${o.error}`);
    else if (o.files.length === 0) console.log(`${chalk.green('✔')} ${o.report}  empty — nothing in ${o.range.from}--${o.range.to}`);
    else for (const f of o.files) console.log(`${chalk.green('✔')} ${f.file}  ${f.rows} rows  ${chalk.dim(`(${o.range.from}--${o.range.to})`)}`);
  }
  console.log(`${chalk.dim('files in')}  ${work.outDir}/  ${chalk.dim('(summary in _summary.txt)')}`);
  for (const w of warnings) console.log(chalk.yellow(`⚠ ${w}`));
}

/**
 * `export --site sara` — `--round HH` = รอบดึง ลง `data/sara/daily/<วันนี้>/` · `--from/--to` = ช่วงที่ระบุ ลง `data/sara/backfill/<เวลา>/`
 * exit: 0 = ผ่านหมด (รวมว่าง) หรือไม่มีงาน · 2 = ผ่านบางใบ · 1 = ล้มทั้งหมดหรือคำสั่งผิด
 */
export async function runSaraExport(opts: SaraExportOptions, deps: SaraExportDeps = {}): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const reports = deps.reports ?? REPORTS;
  const startedAt = now();
  let redact: Redactor = createRedactor([]);
  let cfg: Config;
  let creds: Credentials;
  let work: Work;
  try {
    refuseOtherModes(opts);
    const base = loadConfig();
    cfg = { ...base, baseUrl: deps.baseUrl ?? base.baseUrl, dataDir: deps.dataDir ?? base.dataDir, timeoutMs: deps.timeoutMs ?? base.timeoutMs };
    const plan = opts.round === undefined ? planBackfill(opts, cfg, reports, startedAt) : await planSaraRound(opts, cfg, reports, startedAt);
    if ('idle' in plan) {
      if (opts.json) console.log(JSON.stringify({ ok: true, code: plan.idle.code, text: plan.idle.text, totalRows: 0, reports: [], warnings: [] }, null, 2));
      else console.log(`${chalk.green('✔')} ${plan.idle.text}`);
      return 0;
    }
    work = plan;
    creds = deps.credentials ?? loadCredentials();
    redact = createRedactor([creds.password, creds.username]);
  } catch (err) {
    if (!(err instanceof ConfigError || err instanceof OrderError)) throw err;
    if (opts.json) console.log(JSON.stringify({ ok: false, code: 'config', text: redact(err.message) }, null, 2));
    else console.error(`${chalk.red('✘ failed')}\n${redact(err.message)}`);
    return 1;
  }

  const { outcomes, blockedRequests, unconfirmedHeaders, fileWarnings } = await runWork(work, opts, cfg, creds, redact, now);
  // ใบที่ขอย้อนไกลสุดแทนทุกใบของการรัน
  const shortened = outcomes
    .flatMap((o) => (o.status === 'ok' && o.requestedRange !== undefined ? [{ askedFrom: o.requestedRange.from, from: o.range.from }] : []))
    .sort((a, b) => a.askedFrom.localeCompare(b.askedFrom))[0] ?? null;
  const warnings = [
    ...blockedRequests.map((r) => `blocked a request that SARA does not normally make: ${r}`),
    ...(shortened === null ? [] : [`asked for requests from ${shortened.askedFrom}, the site only gives them from ${shortened.from} — older ones are not in these files`]),
    ...unconfirmedHeaders.map((id) => `${id}: the columns of this file have never been checked against a real file — confirm them before using it`),
    ...fileWarnings,
  ];
  await recordRun(work.outDir, {
    site: 'sara', kind: work.kind, dataThrough: formatISO(work.range.to), startedAt, finishedAt: now(), outcomes, warnings,
    ...(work.kind === 'daily' && outcomes.some((o) => o.status === 'ok' && o.files.length > 0) ? { latest: latestPointer(cfg.dataDir, 'sara', 'daily') } : {}),
  });
  print(opts.json, work, outcomes, warnings);
  if (blockedRequests.length > 0 || shortened !== null || unconfirmedHeaders.length > 0) opts.onNotices?.({ blockedRequests, shortened, unconfirmedHeaders });
  return exitCodeFor(outcomes);
}
