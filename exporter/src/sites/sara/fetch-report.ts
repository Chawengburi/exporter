import { createHash } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Download } from 'playwright';
import { saveDownload } from '../../core/download.ts';
import type { DateRange } from '../../core/order.ts';
import { pictureFileName } from '../../core/placement.ts';
import { publishRawFiles, recordPublished, stampUploadPolicy, type RawFileEntry } from '../../core/raw-manifest.ts';
import type { RoundHour } from '../../core/run-planner.ts';
import { thaiIsoString, thaiToday } from '../../core/thai-time.ts';
import type { Config } from './config.ts';
import { isoRange } from './dates.ts';
import { exportList, exportSummaryTable, openChecklistReport, openRequestReport, readPageTotal, ReportPageError, requestsInRange, setDateRange, waitForTableRows, type LoadedRequest } from './report-page.ts';
import { CHECKLIST } from './reports/checklist.ts';
import { LIST_OF_REQUESTS } from './reports/list-of-requests.ts';
import { MANAGEMENT_REPORT } from './reports/management-report.ts';
import { SLA } from './reports/sla.ts';
import { SUMMARY_TABLES, type SummaryTable } from './reports/summary-tables.ts';
import type { RangeRule } from './round-range.ts';
import type { Session } from './session.ts';
import { countUnconfirmedRows, verifyListOfRequests, verifySummaryTable } from './verify.ts';

/** การดึงหนึ่งใบ: ช่วงที่ขอ โฟลเดอร์ปลายทาง และรอบ (ไม่มี = สั่งระบุช่วงเอง) */
export type FetchJob = {
  readonly session: Session;
  readonly cfg: Config;
  readonly range: DateRange;
  readonly outDir: string;
  readonly now: () => Date;
  readonly round?: { readonly hour: RoundHour; readonly today: string };
};
/** `entry` null = ช่วงนี้ว่าง · `range` = ช่วงที่เว็บให้จริง (สั้นกว่าที่ขอได้เฉพาะช่วงข้ามปี) */
export type Fetched = { readonly entry: RawFileEntry | null; readonly range: DateRange; /** ไฟล์เข้าคลังแล้วแต่คนต้องดู */ readonly warning?: string };
/** รายงานหนึ่งใบของ SARA — `fetch` วางไฟล์ลงคลังเมื่อผ่านทุกการตรวจ */
export type SaraReport = {
  readonly id: string;
  /** รอบที่ดึงใบนี้ — ไม่ใส่ = ทุกรอบ */
  readonly rounds?: readonly RoundHour[];
  /** กติกาช่วงวันที่ในรอบ — ไม่ใส่ = `look-back` */
  readonly rangeRule?: RangeRule;
  readonly fetch: (job: FetchJob) => Promise<Fetched>;
};

/** โหลดหน้า Report ใหม่และตั้งช่วงวันที่ · คืนช่วงที่ตั้งได้จริง ยอดบนหน้า และคำขอในช่วงนั้น */
async function openRange({ session: { page }, cfg, range: requested, now }: FetchJob): Promise<{ readonly range: DateRange; readonly pageTotal: number; readonly requests: readonly LoadedRequest[] }> {
  const today = thaiToday(now());
  const loaded = await openRequestReport(page, cfg, today, 'managementReport');
  const range = await setDateRange(page, requested, loaded, today);
  return { range, pageTotal: await readPageTotal(page, loaded, range, cfg.timeoutMs), requests: requestsInRange(loaded, range) };
}

export const isShortened = (requested: DateRange, got: DateRange): boolean => got.from.getTime() !== requested.from.getTime();

type Measured = Pick<RawFileEntry, 'actualRange' | 'sheets' | 'headerUnconfirmed'> & { readonly rows: number };

/** ตรวจไฟล์ที่พักไว้ แล้วย้ายเข้าคลังพร้อม manifest */
async function store(
  { cfg, range: requested, outDir, now, round }: FetchJob,
  range: DateRange,
  report: { readonly id: string; readonly label: string; readonly ext: 'csv' | 'xlsx'; readonly filterColumn?: string; readonly filterNote?: string },
  exportFile: () => Promise<Download>,
  verify: (staged: string, bytes: Buffer, sourceName: string) => Measured,
): Promise<RawFileEntry> {
  // พักไฟล์นอกโฟลเดอร์รอบ — ไฟล์ที่ไม่ผ่านจึงไม่เคยอยู่ในคลัง · ใต้ data/ เดียวกันเพราะ publishRawFiles ใช้ rename
  const staging = path.join(cfg.dataDir, 'sara', `_downloads-${process.pid}`);
  try {
    const download = await exportFile();
    const takenAt = now();
    const file = pictureFileName('sara', takenAt, report.id, report.ext);
    const staged = await saveDownload(download, staging, file);
    const bytes = await readFile(staged);
    const measured: RawFileEntry = {
      file, site: 'sara', report: report.id, label: report.label, family: 'picture', runKind: round === undefined ? 'manual' : 'daily',
      range: isoRange(range),
      ...(isShortened(requested, range) ? { requestedRange: isoRange(requested) } : {}),
      ...verify(staged, bytes, download.suggestedFilename()),
      takenAt: thaiIsoString(takenAt),
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      source: `${cfg.baseUrl}${MANAGEMENT_REPORT.path}`,
      sourceName: download.suggestedFilename(),
      filterColumn: report.filterColumn ?? MANAGEMENT_REPORT.filterColumn,
      filterNote: report.filterNote ?? MANAGEMENT_REPORT.filterNote,
      neverUpload: MANAGEMENT_REPORT.neverUpload,
    };
    const entry = round === undefined ? measured : stampUploadPolicy(measured, round.today, round.hour);
    const moved = await publishRawFiles(outDir, [{ staged, entry }], takenAt);
    await recordPublished(outDir, [entry], moved, new Set(await readdir(outDir)), thaiIsoString(takenAt));
    return entry;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function fetchListOfRequests(job: FetchJob): Promise<Fetched> {
  const { range, pageTotal } = await openRange(job);
  if (pageTotal === 0) return { entry: null, range }; // เว็บไม่สร้างไฟล์ของช่วงว่าง
  const entry = await store(job, range, { ...LIST_OF_REQUESTS, ext: 'csv' }, () => exportList(job.session.page), (_staged, bytes) => ({
    ...verifyListOfRequests(bytes.toString('utf8'), { range, pageTotal }), sheets: [],
  }));
  return { entry, range };
}

const COUNTED: Readonly<Record<SummaryTable['count']['of'], (r: LoadedRequest) => boolean>> = {
  all: () => true,
  closed: (r) => r.closed,
  withWorkFamily: (r) => r.withWorkFamily,
};

const summaryReport = (table: SummaryTable): SaraReport => ({
  id: table.id,
  rounds: ['23'],
  rangeRule: 'this-year',
  fetch: async (job) => {
    const { range, requests } = await openRange(job);
    const expected = requests.filter(COUNTED[table.count.of]).length;
    if (expected === 0) return { entry: null, range }; // เว็บให้ไฟล์เปล่าที่ไม่มีแม้แต่หัวตาราง
    const entry = await store(job, range, { ...table, ext: 'xlsx' }, () => exportSummaryTable(job.session.page, table), (staged, _bytes, sourceName) => ({
      ...verifySummaryTable(staged, table, sourceName, expected), actualRange: null, // ไฟล์ไม่มีคอลัมน์วันที่
    }));
    return { entry, range };
  },
});

/**
 * Checklist และ SLA (ใบ 08): ยังไม่เคยมีข้อมูลจริง จึงยังไม่ตรวจหัวตาราง — ไฟล์เก็บตามเดิมพร้อมธง `headerUnconfirmed` ·
 * จำนวนแถวเทียบกับข้อมูลที่หน้าโหลดมาด้วยเงื่อนไขเดียวกับโค้ดของเว็บ ไม่ตรง = เก็บไฟล์และเตือน (ไฟล์แรกห้ามหาย)
 */
const unconfirmedReport = (
  report: typeof CHECKLIST | typeof SLA,
  /** เปิดรายงาน ตั้งช่วงวันที่ แล้วบอกช่วงที่ได้และจำนวนแถวที่ต้องมี */
  open: (job: FetchJob, today: Date) => Promise<{ readonly range: DateRange; readonly expected: number }>,
): SaraReport => ({
  id: report.id,
  fetch: async (job) => {
    const { session: { page }, cfg, now } = job;
    const { range, expected } = await open(job, thaiToday(now()));
    await waitForTableRows(page, expected, cfg.timeoutMs);
    if (expected === 0) return { entry: null, range };
    let warning: string | undefined;
    const entry = await store(job, range, { ...report, ext: 'csv' }, () => exportList(page), (_staged, bytes) => {
      const counted = countUnconfirmedRows(bytes.toString('utf8'), expected);
      warning = counted.warning;
      return { rows: counted.rows, actualRange: null, sheets: [], headerUnconfirmed: true };
    });
    return { entry, range, ...(warning !== undefined ? { warning } : {}) };
  },
});

const checklistReport = unconfirmedReport(CHECKLIST, async ({ session: { page }, cfg, range: requested }, today) => {
  const closedOn = await openChecklistReport(page, cfg);
  const range = await setDateRange(page, requested, null, today);
  const { from, to } = isoRange(range);
  return { range, expected: closedOn.filter((day) => day >= from && day <= to).length };
});

const slaReport = unconfirmedReport(SLA, async ({ session: { page }, cfg, range: requested }, today) => {
  const loaded = await openRequestReport(page, cfg, today, 'slaReport');
  if (loaded.some((r) => r.inSla === null)) throw new ReportPageError('the request list no longer says which requests have an SLA — the site may have changed');
  const range = await setDateRange(page, requested, loaded, today);
  return { range, expected: requestsInRange(loaded, range).filter((r) => r.inSla === true).length };
});

export const REPORTS: readonly SaraReport[] = [{ id: LIST_OF_REQUESTS.id, fetch: fetchListOfRequests }, checklistReport, slaReport, ...SUMMARY_TABLES.map(summaryReport)];
