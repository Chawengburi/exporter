import { mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunKind } from './order.ts';
import { thaiClock } from './thai-time.ts';
import { SITE_LABEL, type SiteId } from './placement.ts';
import { classifyFailure, dominantKind, type ErrorKind } from './failure-kind.ts';
import { reasonLine } from './redact.ts';
import { PERIOD_CLOSE_SUFFIX } from './run-planner.ts';

/**
 * บันทึกผลรอบ — `_run.json` (เครื่องอ่าน) + `_summary.txt` (คนอ่าน) ในโฟลเดอร์รอบ และตัวชี้ `latest`
 *
 * ใช้ร่วมทุก Site · รันซ้ำในโฟลเดอร์เดิม (รอบเก็บตก หรือรันรายงานใบเดียวซ้ำ) **รวม**กับผลเดิม
 * ใบที่รันใหม่แทนผลเดิมของใบนั้น ใบอื่นคงเดิม — หนึ่งวันจึงมีสรุปเดียวที่บอกสถานะล่าสุดเสมอ
 * · `_run.json` เป็นสัญญากับปลายทางในอนาคต (uploader) เปลี่ยน shape ต้องคิดถึงคนอ่านด้วย
 */

type OkOutcome = Extract<ReportOutcome, { status: 'ok' }>;

export type ReportOutcome =
  | {
      readonly report: string;
      readonly status: 'ok';
      readonly rows: number;
      /** ช่วงที่ได้ (ตรวจแล้วว่าปูเต็มไม่มีรู) — เท่ากับช่วงที่ขอ เว้นแต่มี `requestedRange` */
      readonly range: { readonly from: string; readonly to: string };
      /** ช่วงที่ขอ — มีเฉพาะเมื่อเว็บให้สั้นกว่าที่ขอ (`range` คือช่วงที่ได้) */
      readonly requestedRange?: { readonly from: string; readonly to: string };
      /** ช่วงวันที่ที่พบจริงในข้อมูล · null = ไม่มีแถวเลย */
      readonly actualRange: { readonly from: string; readonly to: string } | null;
      /**
       * ไฟล์ข้อมูลที่คนเปิดใช้ (ชื่อ relative กับโฟลเดอร์รอบ) · `rows` ไม่มี = ไม่รู้จำนวนต่อไฟล์ (FoodStory ที่ผ่าเป็นหลายไฟล์ รู้แค่ยอดรวม)
       */
      readonly files: readonly { readonly file: string; readonly rows?: number; readonly sha256: string }[];
      /** How a report fetched in several chunks went: how many chunks, how many had data, how many were empty. Counts only. Absent in older files and where the Site does not chunk. */
      readonly chunks?: { readonly total: number; readonly withData: number; readonly empty: number };
      /** Date ranges (ISO) of the empty chunks — dates only, never cell values. Capped at {@link EMPTY_RANGES_CAP}; `chunks.empty` always counts them all. */
      readonly emptyRanges?: readonly { readonly from: string; readonly to: string }[];
      /** จำนวนแถวที่ชื่อแขกหรือ room type ว่าง — เฉพาะรายงานที่ขอให้นับ (`Report.warnIfBlank`, รายงานล่วงหน้า) · เตือนอย่างเดียว ไม่ใช่ความล้มเหลว · ไม่เก็บค่าเซลล์ */
      readonly blankRows?: number;
      readonly attempts: number;
    }
  | {
      readonly report: string;
      readonly status: 'failed';
      /** ข้อความที่ redact แล้ว — ห้ามส่ง error ดิบที่อาจมี credential เข้ามา */
      readonly error: string;
      /** Why it failed, as a closed set readers can group by. Set by `recordRun` (from `error`) unless the caller already gave one; absent in files written before this field existed. */
      readonly errorKind?: ErrorKind;
      readonly attempts: number;
    };

export type SkippedReport = { readonly report: string; readonly reason: string };

/** Why a run (one execution) had failures: the most common kind, how many reports failed out of how many ran, and the breakdown by kind. */
export type RunFailure = {
  readonly kind: ErrorKind;
  readonly failed: number;
  readonly total: number;
  readonly byKind: Readonly<Partial<Record<ErrorKind, number>>>;
};

/** Reports the planner left out of one run; `reports` is capped (the count is always complete). */
export type RunSkipped = { readonly count: number; readonly reports: readonly string[] };

const SKIPPED_LIST_CAP = 50;

/** Longest list of empty chunk ranges kept in `_run.json` (a daily split over a year would otherwise list ~400); the count is never capped. */
export const EMPTY_RANGES_CAP = 50;

/** ชนิดรอบในคลัง — ของ HotelTime (`RunKind`) + รอบรายเดือนของ FoodStory */
export type StoreKind = RunKind | 'monthly';

export type RunRecordInput = {
  readonly site: SiteId;
  readonly kind: StoreKind;
  /** วันสุดท้ายที่ข้อมูลของรอบนี้ครอบคลุม (YYYY-MM-DD) */
  readonly dataThrough: string;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly outcomes: readonly ReportOutcome[];
  readonly skipped?: readonly SkippedReport[];
  /** path ของตัวชี้ `latest` — เลื่อนมาที่โฟลเดอร์นี้เมื่อรอบนี้ผ่านอย่างน้อยหนึ่งใบ · ไม่ใส่ = ไม่แตะ */
  readonly latest?: string;
  /** คำเตือนของรอบนี้ที่คนต้องเห็น (เช่น วันที่ขาดเกินเพดาน, ยังไม่ได้ตั้งวันเริ่มใช้งาน) — บันทึกไว้ในรายการรอบและ `_summary.txt` */
  readonly warnings?: readonly string[];
  /** บรรทัดข้อมูลของรอบนี้ (ไม่ใช่คำเตือน) เช่น "per-day เปลี่ยนจากรอบก่อน: …" — บันทึกในรายการรอบและ `_summary.txt` */
  readonly notes?: readonly string[];
};

export type RecordedOutcome =
  | (OkOutcome & { readonly finishedAt: string })
  | (Extract<ReportOutcome, { status: 'failed' }> & {
      readonly finishedAt: string;
      readonly previousOk?: OkOutcome & { readonly finishedAt: string };
    });

export type RunRecord = {
  readonly site: SiteId;
  readonly kind: StoreKind;
  readonly dataThrough: string;
  readonly runs: readonly {
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly reports: readonly string[];
    readonly warnings?: readonly string[];
    readonly notes?: readonly string[];
    /** Present only when something failed in this run (absent in files written before this field existed). */
    readonly failure?: RunFailure;
    /** Present only when this run skipped reports. The top-level `skipped` below is unchanged. */
    readonly skipped?: RunSkipped;
  }[];
  /**
   * สถานะล่าสุดของแต่ละใบ · ใบที่ล้มในรอบนี้แต่เคยผ่านในโฟลเดอร์เดียวกันมาก่อน มี `previousOk` — ไฟล์ของ
   * รอบนั้นยังอยู่ เพราะการแทนไฟล์เกิดเฉพาะตอนผ่าน
   */
  readonly reports: Readonly<Record<string, RecordedOutcome>>;
  readonly skipped: readonly SkippedReport[];
};

const RECORD_FILE = '_run.json';
const SUMMARY_FILE = '_summary.txt';

// The "login failed for the whole round" wrapper (writer and readers) lives in failure-kind.ts so classification and the wrapper share one definition (no import cycle).
export { isLoginFailureReason, loginFailureDetail, loginFailureReason } from './failure-kind.ts';

/**
 * 0 = ผ่านหมด · 2 = ผ่านบางใบ · 1 = ไม่ได้อะไรเลย (ConfigError ของทั้งรอบ ผู้เรียกคืน 1 เองก่อนถึงตรงนี้)
 * · ไม่มีใบไหนต้องรันเลย (ทุกใบถูกข้าม) = 0 เพราะไม่มีอะไรล้ม — พฤติกรรมเดิมก่อนมีบันทึกผลรอบ
 */
export function exitCodeFor(outcomes: readonly ReportOutcome[]): 0 | 1 | 2 {
  if (outcomes.length === 0) return 0;
  const passed = outcomes.filter((o) => o.status === 'ok').length;
  if (passed === 0) return 1;
  return passed === outcomes.length ? 0 : 2;
}

export async function readRunRecord(folder: string): Promise<RunRecord | null> {
  try {
    return JSON.parse(await readFile(path.join(folder, RECORD_FILE), 'utf8')) as RunRecord;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** The kind is worked out here, once, so both Sites get it without classifying themselves; a kind the caller already set is kept. */
function withErrorKind(outcome: ReportOutcome): ReportOutcome {
  return outcome.status === 'failed' && outcome.errorKind === undefined ? { ...outcome, errorKind: classifyFailure(outcome.error) } : outcome;
}

/** `{ failure }` for a run that had failures, `{}` otherwise — spread into the run entry so the key is absent when nothing failed. */
function failureOf(outcomes: readonly ReportOutcome[]): { failure?: RunFailure } {
  const byKind: Partial<Record<ErrorKind, number>> = {};
  let failed = 0;
  for (const o of outcomes) {
    if (o.status !== 'failed') continue;
    failed++;
    const kind = o.errorKind ?? 'other';
    byKind[kind] = (byKind[kind] ?? 0) + 1;
  }
  return failed === 0 ? {} : { failure: { kind: dominantKind(byKind), failed, total: outcomes.length, byKind } };
}

function skippedOf(skipped: readonly SkippedReport[]): { skipped?: RunSkipped } {
  return skipped.length === 0 ? {} : { skipped: { count: skipped.length, reports: skipped.slice(0, SKIPPED_LIST_CAP).map((s) => s.report) } };
}

export async function recordRun(folder: string, input: RunRecordInput): Promise<RunRecord> {
  await mkdir(folder, { recursive: true });
  const previous = await readRunRecord(folder);
  const finishedAt = input.finishedAt.toISOString();

  const outcomes = input.outcomes.map(withErrorKind);
  const reports: Record<string, RecordedOutcome> = { ...(previous?.reports ?? {}) };
  for (const o of outcomes) {
    const before = reports[o.report];
    const previousOk = before?.status === 'ok' ? before : before?.previousOk;
    reports[o.report] = o.status === 'failed' && previousOk !== undefined
      ? { ...o, finishedAt, previousOk }
      : { ...o, finishedAt };
  }

  const record: RunRecord = {
    site: input.site,
    kind: input.kind,
    dataThrough: input.dataThrough,
    runs: [
      ...(previous?.runs ?? []),
      {
        startedAt: input.startedAt.toISOString(),
        finishedAt,
        reports: outcomes.map((o) => o.report),
        ...failureOf(outcomes),
        ...skippedOf(input.skipped ?? []),
        ...(input.warnings !== undefined && input.warnings.length > 0 ? { warnings: input.warnings } : {}),
        ...(input.notes !== undefined && input.notes.length > 0 ? { notes: input.notes } : {}),
      },
    ],
    reports,
    skipped: mergeSkipped(previous?.skipped ?? [], input.skipped ?? [], input.outcomes),
  };

  await writeFile(path.join(folder, RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  await writeFile(path.join(folder, SUMMARY_FILE), renderSummary(record), 'utf8');
  if (input.latest !== undefined && input.outcomes.some((o) => o.status === 'ok')) {
    await pointLatest(input.latest, folder);
  }
  return record;
}

/**
 * baseline ปัจจุบันของ (รายงาน, **วันของข้อมูล**) = โฟลเดอร์ baseline ล่าสุดที่วันนั้นของรายงานนั้นมีไฟล์ที่ผ่านอยู่ (ADR-0002/0005, ใบ 09 —
 * baseline ไฟล์ละวัน บันทึกใน `_run.json` ด้วย id `<รายงาน>@<วัน>`)
 *
 * รอบ baseline ที่บางวันล้มไม่ถูกทิ้งทั้งรอบ — วันที่ผ่านใช้ได้ทันที วันที่ล้มใช้ของโฟลเดอร์ก่อนหน้าไปก่อน
 * · วันที่ล้มในการรันซ้ำวันเดียวกันแต่มี `previousOk` ยังนับ เพราะไฟล์ของรอบที่ผ่านยังอยู่ในโฟลเดอร์นั้น
 * · คืน null ถ้ายังไม่เคยมี baseline ที่วันนั้นผ่านเลย
 */
export async function currentBaselineFor(baselineDir: string, reportId: string, day: string): Promise<string | null> {
  let names: string[];
  try {
    names = await readdir(baselineDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  // ชื่อโฟลเดอร์ baseline คือ YYYY-MM-DD (ดู runFolder ใน placement.ts) — เรียงตามตัวอักษร = เรียงตามวัน
  // · ไม่มี production code เรียกตอนนี้ ปลายทางที่จะใช้คือขาส่งเข้า uploader (ticket 08 เดิม)
  for (const name of names.filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().reverse()) {
    const folder = path.join(baselineDir, name);
    const entry = (await readRunRecord(folder))?.reports[`${reportId}@${day}`];
    if (entry?.status === 'ok' || (entry?.status === 'failed' && entry.previousOk !== undefined)) return folder;
  }
  return null;
}

/**
 * หา `RecordedOutcome` ที่ `files[]` มีไฟล์นี้อยู่จริง — ใช้ชื่อไฟล์จับคู่ ไม่ใช่เทียบ key ของ `reports` ตรง ๆ กับ
 * ชื่อรายงาน เพราะ key ไม่ใช่ชื่อรายงานเสมอไป (baseline เก็บเป็น `<รายงาน>@<วัน>`, snapshot ปิดงวดเก็บเป็น
 * `<รายงาน>@period-close` — ดู `currentBaselineFor`/`PERIOD_CLOSE_SUFFIX`) ชื่อไฟล์เองไม่มีวันชนกันในโฟลเดอร์
 * เดียว จึงจับคู่ตรงได้เสมอไม่ว่า key จะอยู่ในรูปไหน (ขาอัปโหลด — ticket 11 ของ exporter-upload-to-uploader,
 * พบจากของจริง 2026-10-19: 12 ไฟล์ของ baseline/snapshot ปิดงวดถูกปฏิเสธเพราะโค้ดเดิมเทียบ key ตรงกับชื่อรายงาน)
 * เฉพาะ entry ที่ `status: 'ok'` เท่านั้นที่มี `files[]` ให้เทียบ (`'failed'` ไม่มี field นี้ตาม type อยู่แล้ว)
 */
export function findOutcomeForFile(runRecord: RunRecord, file: string, sha256?: string, takenAt?: string): RecordedOutcome | undefined {
  const matches = Object.values(runRecord.reports).filter((o) => o.status === 'ok' && o.files.some((f) => f.file === file && (sha256 === undefined || f.sha256 === sha256)));
  if (sha256 === undefined) return matches[0];
  // ชื่อไฟล์ per-day ไม่มีเวลา — หลายรอบ (@round-HH ตอนยังเป็นวันนี้, เก็บตก, @redo-HH) ระบุไฟล์เดียวกันได้ · ไบต์ที่อยู่ในโฟลเดอร์ตอนนี้เกิดจากรอบแรกที่ให้ sha256 นี้
  // **หลังจากถ่ายฉบับนี้** (`takenAt` ของรายการใน manifest — ไบต์ที่ย้อนกลับเป็นฉบับเดิม A → B → A ต้องไม่ไปเจอรอบเก่าที่ให้ A ก่อนหน้า) แล้ว `as_of` ต้องเป็นเวลาของรอบนั้น
  // (รอบหลังที่ไบต์เหมือนเดิมถูกทิ้งตอนวางไฟล์ รายการเดิมกับ takenAt เดิมถูกเก็บไว้)
  const since = takenAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(takenAt);
  const after = Number.isNaN(since) ? matches : matches.filter((o) => Date.parse(o.finishedAt) >= since);
  // ไม่มีผลหลังเวลาถ่าย = รอบที่สร้างไฟล์ปัจจุบันตายก่อนบันทึกผล → undefined ให้ผู้เรียกใช้ `takenAt` ของ manifest (ตรงกับไฟล์ปัจจุบัน) ไม่ใช่เวลาของรอบเก่า
  return after.sort((a, b) => Date.parse(a.finishedAt) - Date.parse(b.finishedAt))[0];
}

/** รายการที่ข้ามสะสมข้ามรอบเหมือนผลรายใบ — ใบที่รอบนี้รันจริงหลุดออกจากรายการ ใบที่ข้ามใหม่แทนเหตุผลเดิม */
function mergeSkipped(
  previous: readonly SkippedReport[],
  now: readonly SkippedReport[],
  outcomes: readonly ReportOutcome[],
): SkippedReport[] {
  const replaced = new Set([...now.map((s) => s.report), ...outcomes.map((o) => o.report)]);
  return [...previous.filter((s) => !replaced.has(s.report)), ...now];
}

const KIND_LABEL: Readonly<Record<StoreKind, string>> = {
  daily: 'daily round',
  baseline: 'baseline',
  manual: 'back-fill',
  monthly: 'monthly round',
};

/** เวลาไทย (ticket 27) — ไม่ใช้ getter แบบ local เพราะ job บน Windmill เป็น UTC */
function localTime(iso: string): string {
  const c = thaiClock(new Date(iso));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${c.year}-${p(c.month)}-${p(c.day)} ${p(c.hour)}:${p(c.minute)}`;
}

function renderSummary(record: RunRecord): string {
  const all = Object.values(record.reports).sort((a, b) => a.report.localeCompare(b.report));
  const passed = all.filter((r) => r.status === 'ok');
  const failedList = all.filter((r) => r.status === 'failed');
  const width = Math.max(12, ...all.map((r) => r.report.length), ...record.skipped.map((s) => s.report.length));
  const last = record.runs[record.runs.length - 1]!;

  const lines = [
    // โฟลเดอร์ที่มีแต่ snapshot ปิดงวด (วันสุดท้ายของงวดก่อนวันเริ่มใช้งาน/ก่อนเครื่องเริ่มเก็บ) ไม่ใช่รอบรายวันของวันนั้น (ใบ 07)
    all.length > 0 && all.every((r) => r.report.endsWith(PERIOD_CLOSE_SUFFIX))
      ? `${SITE_LABEL[record.site]} · period-close snapshot of the period that ended on ${record.dataThrough} (no report of that day in this folder)`
      : `${SITE_LABEL[record.site]} · ${KIND_LABEL[record.kind]} · data through ${record.dataThrough}`,
    `last run ${localTime(last.finishedAt)} (${record.runs.length} run(s) in this folder)`,
    ...(last.warnings ?? []).map((w) => `⚠ ${w}`),
    ...(last.notes ?? []),
    '',
    `passed ${passed.length}/${all.length}` +
      (failedList.length > 0 ? ` · failed ${failedList.length}` : '') +
      (record.skipped.length > 0 ? ` · skipped ${record.skipped.length}` : ''),
    '',
  ];
  for (const r of all) {
    if (r.status === 'ok') {
      const span = r.range.from === r.range.to ? r.range.from : `${r.range.from} → ${r.range.to}`;
      const retry = r.attempts > 1 ? `  (${r.attempts} attempts)` : '';
      lines.push(`✔ ${r.report.padEnd(width)}  ${String(r.rows).padStart(6)} rows  ${span}${retry}`);
    } else {
      const firstLine = reasonLine(r.error);
      lines.push(`✘ ${r.report.padEnd(width)}  failed (${r.attempts} attempts): ${firstLine}`);
      if (r.previousOk !== undefined) {
        lines.push(`  ${' '.repeat(width)}  the file that passed in an earlier run (${localTime(r.previousOk.finishedAt)}, ${r.previousOk.rows} rows) is still there`);
      }
    }
  }
  for (const s of record.skipped) lines.push(`⏭ ${s.report.padEnd(width)}  skipped: ${s.reason}`);
  // FoodStory (รายเดือนและรายวัน): xlsx คือไฟล์ข้อมูลเลย ไม่มี _raw/ — manifest อยู่ที่ _manifest.json (ticket 03/10)
  const provenance = record.site === 'foodstory'
    ? 'the provenance of each file and the sales cross-check are in _manifest.json'
    : 'the raw files are in this folder (ISO names) · the provenance of each file is in _manifest.json';
  lines.push('', `${provenance} · the full data of the round is in _run.json`, '');
  return lines.join('\n');
}

/**
 * สลับ `latest` ให้ชี้ `folder` แบบ atomic (สร้างตัวชี้ชั่วคราวแล้ว rename ทับ) · path เป็น relative
 * เพื่อให้คลังทั้งก้อนย้ายเครื่องหรือ mount ที่อื่นได้ · ระบบที่สร้าง symlink ไม่ได้ ใช้ไฟล์ข้อความแทน
 */
async function pointLatest(latest: string, folder: string): Promise<void> {
  const target = path.relative(path.dirname(latest), folder);
  const tmp = `${latest}.tmp-${process.pid}`;
  await rm(tmp, { force: true });
  try {
    await symlink(target, tmp);
  } catch (err) {
    // เฉพาะระบบที่สร้าง symlink ไม่ได้จริง ๆ (เช่น บาง mount ของ Windows/SMB) — error อื่นต้องดังออกไป
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') throw err;
    await writeFile(`${latest}.txt`, `${target}\n`, 'utf8');
    return;
  }
  await rename(tmp, latest);
}
