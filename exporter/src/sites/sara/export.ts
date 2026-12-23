import { createHash } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import chalk from 'chalk';
import { saveDownload } from '../../core/download.ts';
import { formatDMY, formatISO, OrderError, parseDMY, type DateRange } from '../../core/order.ts';
import { pictureFileName, runFolder } from '../../core/placement.ts';
import { publishRawFiles, recordPublished, type RawFileEntry } from '../../core/raw-manifest.ts';
import { createRedactor, reasonLine, redactError, type Redactor } from '../../core/redact.ts';
import { exitCodeFor, recordRun, type ReportOutcome } from '../../core/run-record.ts';
import { thaiIsoString, thaiToday } from '../../core/thai-time.ts';
import { ConfigError, loadConfig, loadCredentials, type Config, type Credentials } from './config.ts';
import { exportListOfRequests, openManagementReport, readPageTotal, REPORT_PATH, setDateRange } from './report-page.ts';
import { login, openSession, type Session } from './session.ts';
import { FILTER_COLUMN, verifyListOfRequests } from './verify.ts';

export const LIST_OF_REQUESTS = { id: 'list-of-requests', label: 'List of Requests' } as const;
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
};
/** สิ่งที่เทสต์สลับได้: เวลา เว็บปลายทาง คลัง และบัญชี */
export type SaraExportDeps = Partial<Pick<Config, 'baseUrl' | 'dataDir' | 'timeoutMs'>> & {
  readonly now?: () => Date;
  readonly credentials?: Credentials;
};

/** ตรวจคำสั่งทั้งหมดก่อนเปิดเบราว์เซอร์ */
function resolveRange(opts: SaraExportOptions, today: Date): DateRange {
  const instead = `use --site sara --report ${LIST_OF_REQUESTS.id} --from DD/MM/YYYY --to DD/MM/YYYY`;
  if (opts.round !== undefined) throw new ConfigError(`--round of sara is not available yet — ${instead}`);
  const notForSara = [
    opts.daily === true ? '--daily' : '', opts.baseline === true ? '--baseline' : '', opts.baselineIntervalDays !== undefined ? '--baseline-interval-days' : '',
    opts.lastDays !== undefined ? '--last-days' : '', opts.date !== undefined ? '--date' : '',
  ].filter((f) => f !== '');
  if (notForSara.length > 0) throw new ConfigError(`${notForSara.join(' and ')} cannot be used with --site sara — ${instead}`);
  if (opts.reportId !== LIST_OF_REQUESTS.id && opts.reportId !== ALL_REPORTS) {
    throw new ConfigError(`unknown report "${opts.reportId}"\n  available: ${LIST_OF_REQUESTS.id}, ${ALL_REPORTS}`);
  }
  if (opts.from === undefined || opts.to === undefined) throw new ConfigError(`--site sara needs both --from and --to — ${instead}`);
  const range = { from: parseDMY(opts.from), to: parseDMY(opts.to) };
  if (range.from.getTime() > range.to.getTime()) throw new ConfigError('--from must not be after --to');
  if (range.to.getTime() > today.getTime()) throw new ConfigError(`--to cannot be after today (${formatDMY(today)})`);
  return range;
}

/** ดึง List of Requests หนึ่งช่วงลง `outDir` — ไฟล์เข้าคลังเฉพาะเมื่อผ่านทุกการตรวจ · `null` = ช่วงนี้ไม่มีงาน */
async function fetchListOfRequests(session: Session, cfg: Config, range: DateRange, outDir: string, now: () => Date): Promise<RawFileEntry | null> {
  const { page } = session;
  const loaded = await openManagementReport(page, cfg);
  await setDateRange(page, range);
  const pageTotal = await readPageTotal(page, loaded, range, cfg.timeoutMs);
  if (pageTotal === 0) return null; // เว็บไม่สร้างไฟล์ของช่วงว่าง

  // พักไฟล์นอกโฟลเดอร์รอบ — ไฟล์ที่ไม่ผ่านจึงไม่เคยอยู่ในคลัง · ใต้ data/ เดียวกันเพราะ publishRawFiles ใช้ rename
  const staging = path.join(cfg.dataDir, 'sara', `_downloads-${process.pid}`);
  try {
    const download = await exportListOfRequests(page);
    const takenAt = now();
    const file = pictureFileName('sara', takenAt, LIST_OF_REQUESTS.id, 'csv');
    const staged = await saveDownload(download, staging, file);
    const bytes = await readFile(staged);
    const verified = verifyListOfRequests(bytes.toString('utf8'), { range, pageTotal });
    const entry: RawFileEntry = {
      file, site: 'sara', report: LIST_OF_REQUESTS.id, label: LIST_OF_REQUESTS.label, family: 'picture', runKind: 'manual',
      range: { from: formatISO(range.from), to: formatISO(range.to) },
      actualRange: verified.actualRange,
      takenAt: thaiIsoString(takenAt),
      rows: verified.rows,
      sheets: [],
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      source: `${cfg.baseUrl}${REPORT_PATH}`,
      sourceName: download.suggestedFilename(),
      filterColumn: FILTER_COLUMN,
      filterNote: 'filtered by the created date (Thai time, both ends included)',
      neverUpload: true, // ไฟล์มีชื่อพนักงาน — ไม่ส่ง uploader จนกว่าเจ้าของตัดสินใจ (spec)
    };
    const moved = await publishRawFiles(outDir, [{ staged, entry }], takenAt);
    await recordPublished(outDir, [entry], moved, new Set(await readdir(outDir)), thaiIsoString(takenAt));
    return entry;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function okOutcome(range: DateRange, entry: RawFileEntry | null): ReportOutcome {
  return {
    report: LIST_OF_REQUESTS.id,
    status: 'ok',
    rows: entry?.rows ?? 0,
    range: { from: formatISO(range.from), to: formatISO(range.to) },
    actualRange: entry?.actualRange ?? null,
    files: entry === null ? [] : [{ file: entry.file, rows: entry.rows!, sha256: entry.sha256 }],
    attempts: 1,
  };
}

function print(opts: SaraExportOptions, outcome: ReportOutcome, outDir: string, warnings: readonly string[]): void {
  if (outcome.status === 'failed') {
    if (opts.json) console.log(JSON.stringify({ ok: false, code: 'export_failed', text: outcome.error, warnings, outDir }, null, 2));
    else console.error(`${chalk.red('✘ failed')}\n${outcome.error}`);
  } else if (opts.json) {
    const { report, range, actualRange, files, rows } = outcome;
    console.log(JSON.stringify({ ok: true, code: 'exported', report, runKind: 'manual', range, actualRange, totalRows: rows, files, warnings, outDir }, null, 2));
  } else {
    const span = `${outcome.range.from}--${outcome.range.to}`;
    if (outcome.files.length === 0) console.log(`${chalk.green('✔')} ${outcome.report}  empty — no request was created in ${span}`);
    for (const f of outcome.files) console.log(`${chalk.green('✔')} ${f.file}  ${f.rows} rows  ${chalk.dim(`(${span})`)}`);
  }
  if (!opts.json) {
    console.log(`${chalk.dim('files in')}  ${outDir}/  ${chalk.dim('(summary in _summary.txt)')}`);
    for (const w of warnings) console.log(chalk.yellow(`⚠ ${w}`));
  }
}

/** `export --site sara` แบบระบุช่วง — ลง `data/sara/backfill/<เวลา>/` · login ครั้งเดียว ไม่ลองซ้ำ (คนสั่งเห็นผลและสั่งใหม่ได้) · 0 = สำเร็จหรือช่วงว่าง, 1 = ล้ม */
export async function runSaraExport(opts: SaraExportOptions, deps: SaraExportDeps = {}): Promise<number> {
  const now = deps.now ?? (() => new Date());
  let cfg: Config;
  let creds: Credentials;
  let range: DateRange;
  try {
    range = resolveRange(opts, thaiToday(now()));
    const base = loadConfig();
    cfg = { ...base, baseUrl: deps.baseUrl ?? base.baseUrl, dataDir: deps.dataDir ?? base.dataDir, timeoutMs: deps.timeoutMs ?? base.timeoutMs };
    creds = deps.credentials ?? loadCredentials();
  } catch (err) {
    if (!(err instanceof ConfigError || err instanceof OrderError)) throw err;
    if (opts.json) console.log(JSON.stringify({ ok: false, code: 'config', text: err.message }, null, 2));
    else console.error(`${chalk.red('✘ failed')}\n${err.message}`);
    return 1;
  }

  const redact: Redactor = createRedactor([creds.password, creds.username]);
  const startedAt = now();
  const outDir = runFolder(cfg.dataDir, 'sara', 'manual', range, startedAt);
  let session: Session | undefined;
  let outcome: ReportOutcome;
  try {
    session = await openSession(cfg, opts);
    await login(session, cfg, creds);
    outcome = okOutcome(range, await fetchListOfRequests(session, cfg, range, outDir, now));
  } catch (err) {
    // บรรทัดแรกเท่านั้น — call log ของ Playwright แนบ HTML ของหน้ามาได้ ซึ่งมีชื่อพนักงาน
    outcome = { report: LIST_OF_REQUESTS.id, status: 'failed', error: reasonLine(redactError(err, redact)), attempts: 1 };
  }
  const warnings = (session?.guard.unexpected() ?? []).map((r) => `blocked a request that SARA does not normally make: ${r}`);
  await session?.close().catch(() => undefined);
  await recordRun(outDir, { site: 'sara', kind: 'manual', dataThrough: formatISO(range.to), startedAt, finishedAt: now(), outcomes: [outcome], warnings });
  print(opts, outcome, outDir, warnings);
  return exitCodeFor([outcome]);
}
