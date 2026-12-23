import { createHash } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Download } from 'playwright';
import { saveDownload } from '../../core/download.ts';
import type { DateRange } from '../../core/order.ts';
import { pictureFileName } from '../../core/placement.ts';
import { publishRawFiles, recordPublished, stampUploadPolicy, type RawFileEntry } from '../../core/raw-manifest.ts';
import type { RoundHour } from '../../core/run-planner.ts';
import { thaiIsoString } from '../../core/thai-time.ts';
import type { Config } from './config.ts';
import { isoRange } from './dates.ts';
import { exportListOfRequests, exportSummaryTable, openManagementReport, readPageTotal, requestsInRange, setDateRange, type LoadedRequest } from './report-page.ts';
import { LIST_OF_REQUESTS } from './reports/list-of-requests.ts';
import { MANAGEMENT_REPORT } from './reports/management-report.ts';
import { SUMMARY_TABLES, type SummaryTable } from './reports/summary-tables.ts';
import type { RangeRule } from './round-range.ts';
import type { Session } from './session.ts';
import { verifyListOfRequests, verifySummaryTable } from './verify.ts';

/** การดึงหนึ่งใบ: ช่วงที่ขอ โฟลเดอร์ปลายทาง และรอบ (ไม่มี = สั่งระบุช่วงเอง) */
export type FetchJob = {
  readonly session: Session;
  readonly cfg: Config;
  readonly range: DateRange;
  readonly outDir: string;
  readonly now: () => Date;
  readonly round?: { readonly hour: RoundHour; readonly today: string };
};
/** รายงานหนึ่งใบของ SARA — `fetch` วางไฟล์ลงคลังเมื่อผ่านทุกการตรวจ · `null` = ช่วงนี้ว่าง */
export type SaraReport = {
  readonly id: string;
  /** รอบที่ดึงใบนี้ — ไม่ใส่ = ทุกรอบ */
  readonly rounds?: readonly RoundHour[];
  /** กติกาช่วงวันที่ในรอบ — ไม่ใส่ = `look-back` */
  readonly rangeRule?: RangeRule;
  readonly fetch: (job: FetchJob) => Promise<RawFileEntry | null>;
};

/** โหลดหน้า Report ใหม่และตั้งช่วงวันที่ · คืนยอดบนหน้าและคำขอในช่วงนั้น */
async function openRange({ session: { page }, cfg, range }: FetchJob): Promise<{ readonly pageTotal: number; readonly requests: readonly LoadedRequest[] }> {
  const loaded = await openManagementReport(page, cfg);
  await setDateRange(page, range);
  return { pageTotal: await readPageTotal(page, loaded, range, cfg.timeoutMs), requests: requestsInRange(loaded, range) };
}

type Measured = Pick<RawFileEntry, 'actualRange' | 'sheets'> & { readonly rows: number };

/** ตรวจไฟล์ที่พักไว้ แล้วย้ายเข้าคลังพร้อม manifest */
async function store(
  { cfg, range, outDir, now, round }: FetchJob,
  report: { readonly id: string; readonly label: string; readonly ext: 'csv' | 'xlsx' },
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
      ...verify(staged, bytes, download.suggestedFilename()),
      takenAt: thaiIsoString(takenAt),
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      source: `${cfg.baseUrl}${MANAGEMENT_REPORT.path}`,
      sourceName: download.suggestedFilename(),
      filterColumn: MANAGEMENT_REPORT.filterColumn,
      filterNote: MANAGEMENT_REPORT.filterNote,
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

async function fetchListOfRequests(job: FetchJob): Promise<RawFileEntry | null> {
  const { pageTotal } = await openRange(job);
  if (pageTotal === 0) return null; // เว็บไม่สร้างไฟล์ของช่วงว่าง
  return store(job, { ...LIST_OF_REQUESTS, ext: 'csv' }, () => exportListOfRequests(job.session.page), (_staged, bytes) => ({
    ...verifyListOfRequests(bytes.toString('utf8'), { range: job.range, pageTotal }), sheets: [],
  }));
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
    const { requests } = await openRange(job);
    const expected = requests.filter(COUNTED[table.count.of]).length;
    if (expected === 0) return null; // เว็บให้ไฟล์เปล่าที่ไม่มีแม้แต่หัวตาราง
    return store(job, { ...table, ext: 'xlsx' }, () => exportSummaryTable(job.session.page, table), (staged, _bytes, sourceName) => ({
      ...verifySummaryTable(staged, table, sourceName, expected), actualRange: null, // ไฟล์ไม่มีคอลัมน์วันที่
    }));
  },
});

export const REPORTS: readonly SaraReport[] = [{ id: LIST_OF_REQUESTS.id, fetch: fetchListOfRequests }, ...SUMMARY_TABLES.map(summaryReport)];
