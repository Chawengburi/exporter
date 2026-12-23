import { existsSync, readFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseDotenv } from 'dotenv';
import { addDaysISO, formatISO, utcDate } from './order.ts';
import { SITE_LABEL, type SiteId } from './placement.ts';
import {
  CATCH_UP_CAP_DAYS, HOTELTIME_ROUNDS, FOODSTORY_DUE_HOUR, FOODSTORY_ROUNDS, TRIAL_ROUNDS, GO_LIVE_ENV, LOOKAHEAD_REPORT_ID, PERIOD_CLOSE_SUFFIX, PERIOD_CLOSE_WINDOW_DAYS, isDone, lastDueDay, parseGoLive, parseRefreshId, parseRoundId, ROUND_HOURS, ROUND_WINDOW, roundId, type RoundHour, SNAPSHOT_SLOTS, periodCloseRetryUntil, planDailyRun, refreshId, slotRefreshId,
  stateKey, storeStateFrom, type DayStatus, type PlannedItem, type PlannedReport,
} from './run-planner.ts';
import { reasonLine } from './redact.ts';
import { isInfraKind, kindOfFailure, type ErrorKind } from './failure-kind.ts';
import { isLoginFailureReason, loginFailureDetail, type RunRecord } from './run-record.ts';
import { thaiClock, thaiDateOf, thaiToday, type ThaiClock } from './thai-time.ts';
import type { UploadBacklogView } from './uploader.ts';

/**
 * `exporter status` (Ubuntu ticket 05 → ใบ 07 ของ exporter-daily-per-day-raw) — สรุปภาษาไทยหน้าเดียวว่าระบบปกติไหม สำหรับเครื่องที่ไม่มี AI
 * ช่วยอ่าน อ่านจาก `_run.json` ในคลัง + ค่าตั้งสองค่าใน `.env` (ไม่เปิดเบราว์เซอร์ ไม่อ่านรหัสผ่าน)
 *
 * พูดภาษาของโมเดลใหม่ (ADR-0008/0009, CONTEXT.md): ต่อ Site × **วันของข้อมูล** — รายงานตามวันแต่ละตัวเป็น มีข้อมูล / ว่าง / ล้ม / ยังไม่ได้ดึง
 * (สถานะเดียวกับที่ตัววางแผนใช้ตัดสินว่าต้องดึงอะไร — `storeStateFrom`) · รายงาน snapshot ที่ถ่ายในวันนั้น · snapshot ปิดงวดแยกเป็นเรื่องของงวด
 *
 * กติกา:
 * - Site ที่รันเองตามเวลา (Windmill รอบดึง — HotelTime เสมอ, FoodStory เมื่อเครื่องมีคีย์ 2captcha; ADR-0017): กำหนดตัดสินตาม **รอบ** ไม่ใช่นาฬิกา —
*   รายการเลยกำหนดเมื่อรอบที่รับผิดชอบจบ (เริ่มรอบ + 50 นาที = รอบ + รอบลองซ้ำ :30) · เมื่อวานยังไม่ได้ดึงหลัง 08:50 = ปัญหา (ก่อนนั้น = รอรอบ 08) ·
*   ล้มบางใบ = ข้อมูลเฉย ๆ (รอบ 12 ลองซ้ำ) จนถึง 12:50 แล้วเป็นปัญหา · วันก่อนหน้าที่ขาด/ล้ม = ปัญหา (รอบถัดไปเติมเอง) ·
*   snapshot ของวันนี้: ขาด/ล้มรอบเดียว = ข้อมูลเฉย ๆ ตราบที่ยังมีรอบเหลือ · สองรอบที่จบแล้วติดกัน = ปัญหา · หลังรอบสุดท้ายจบ (23:50) = หายถาวร ·
*   รอบ 04:00 ของ HotelTime (รอบทดลอง) ไม่นับเป็นรอบที่ "รับผิดชอบ" รายการใดจนกว่าเจ้าของจะตัดสิน
* - FoodStory คนกด (เครื่องที่ไม่มีคีย์ 2captcha): ยังไม่ได้ดึง / รายงาน snapshot ของวันนี้ยังไม่ได้ถ่าย = สิ่งที่ต้องทำบรรทัดเดียว "กด" (บอกว่าไม่ได้กด
 *   มากี่วัน) · ล้ม = ปัญหา
 * - รายงาน snapshot ของวันที่ผ่านไปแล้วที่หาย = บอกว่าหายถาวร เติมไม่ได้ (ไม่ใช่ปัญหา — ไม่มีอะไรให้ทำ · user story 30)
 * - วันก่อน **วันเริ่มใช้งาน** (หรือก่อนวันแรกที่มีผลแบบใหม่ ถ้ายังไม่ได้ตั้ง) ไม่นับว่าขาด · โฟลเดอร์ของรอบรูปแบบเดิมแสดงเป็นประวัติ
 * - วันขาดเกินที่รอบเดียวเติมได้ / ยังไม่ตั้ง (หรือตั้งผิด) วันเริ่มใช้งาน / ยังไม่ตั้ง URL ของ webhook = สิ่งที่ต้องทำ · `_run.json` อ่านไม่ได้ = ปัญหาเสมอ
 * - snapshot ปิดงวด: ตามรอบ (รอรอบแรกหลัง 04 ของวันแรกของงวดถัดไป ถ้ายังไม่มีรอบไหนลอง) · พ้นช่วงลองซ้ำ = ปัญหา "หายถาวร" (เจ้าของเลือก 2026-10-14)
 * - FoodStory รายเดือนของเดือนที่แล้ว: ยังไม่มีหลังวันที่ 5 = สิ่งที่ต้องทำ · มีใบที่ไม่เคยผ่านเลย = ปัญหา
 *
 * `--json` = `StatusReport` ทั้งก้อน — `sites` (ทุกวัน/ทุกงวดมี `level` + `note` ตามกติกาข้างบน) คือโครงสร้างที่ใบ 08 ใช้สร้างข้อความ Discord
 * โดยไม่ต้องคิดกติกาเวลาซ้ำ
 */

/**
 * ชื่อตัวแปรใน `.env` ของ URL webhook ของ Discord — แยก channel ระหว่างการ export กับการ upload (เจ้าของระบบขอ
 * 2026-10-18) ใบ 08 ใช้ชื่อนี้ · status บอกแค่ว่าตั้งแล้วหรือยัง ไม่เคยแสดงค่า
 */
export const WEBHOOK_ENV_EXPORT = 'DISCORD_WEBHOOK_URL_EXPORT';
export const WEBHOOK_ENV_UPLOAD = 'DISCORD_WEBHOOK_URL_UPLOAD';
/** ชนิดของ webhook — ตัวส่ง (ใบ 08) ใช้เลือกว่าจะอ่าน URL ของ channel ไหน */
export type WebhookChannel = 'export' | 'upload';
const WEBHOOK_ENV: Readonly<Record<WebhookChannel, string>> = { export: WEBHOOK_ENV_EXPORT, upload: WEBHOOK_ENV_UPLOAD };
/**
 * คีย์ 2captcha ของ FoodStory (ADR-0010) — มีคีย์ = `login()` แก้ reCAPTCHA เอง → Windmill รัน FoodStory ตามเวลาได้ status จึงพูดแบบ Site ที่รันเอง ·
 * ไม่มี = พนักงานกด (exporter-foodstory-scheduled-daily ใบ 01) · ความลับ: status ดูแค่ว่ามีหรือไม่ ไม่เคยอ่านค่าออกมาใช้
 */
export const TWOCAPTCHA_KEY_ENV = 'TWOCAPTCHA_API_KEY';

export type FailedReport = { readonly report: string; readonly error: string; readonly errorKind?: ErrorKind };
/** `running` = มีโฟลเดอร์แต่ยังไม่มี `_run.json` (กำลังรัน หรือรอบนั้นตายกลางทาง) · `unreadable` = `_run.json` เสีย/ผิดรูป */
export type RunState = 'running' | 'unreadable';
/** โฟลเดอร์รายวันหนึ่งโฟลเดอร์ · `day` = วันของโฟลเดอร์ (วันของข้อมูล / วันที่ถ่ายรายงาน snapshot / วันสุดท้ายของงวด) */
export type Folder = { readonly day: string; readonly record: RunRecord | RunState };
type Counts = {
  readonly passed: number;
  readonly total: number;
  readonly failed: readonly FailedReport[];
  /** ใบที่ล้มรอบหลังสุดแต่ไฟล์ที่ผ่านของรอบก่อนยังอยู่ — นับว่าได้ */
  readonly fromEarlier?: number;
  readonly state?: 'unreadable';
};
/** รอบรายเดือนของเดือนหนึ่ง รวมทุกโฟลเดอร์ของเดือนนั้น · `pulledOn` = วันที่ดึงล่าสุด (เวลาไทย) */
export type MonthRun = Counts & { readonly period: string; readonly pulledOn: string };
export type StoreSnapshot = {
  readonly hoteltime: readonly Folder[];
  readonly foodstoryDaily: readonly Folder[];
  readonly foodstoryMonthly: readonly MonthRun[];
};
/** แคตตาล็อก (ตระกูล/งวด) ของแต่ละ Site + ค่าตั้งของเครื่อง · `goLiveError` = ตั้งไว้แต่อ่านไม่ออก */
export type StatusSetup = {
  readonly catalog: { readonly hoteltime: readonly PlannedReport[]; readonly foodstory: readonly PlannedReport[] };
  readonly goLive: string | null;
  readonly goLiveError?: string;
  readonly webhookExport: boolean;
  readonly webhookUpload: boolean;
  /** FoodStory รันตามเวลาบน Windmill (เครื่องมีคีย์ 2captcha) · false = พนักงานกด */
  readonly foodstoryScheduled: boolean;
  /** รอบดึงของ HotelTime (ตายตัวในโค้ด — `HOTELTIME_ROUNDS`; ADR-0017) — ไม่ใส่ = ไม่ตรวจว่ารอบไหนไม่มีผล (ใช้ในเทสต์) */
  readonly rounds?: readonly RoundHour[];
};

export type StatusLevel = 'ok' | 'info' | 'wait' | 'action' | 'problem';
/** ระดับตามกติกาของ status + คำแนะนำสั้น ๆ (ว่าง = ไม่มี) — ใบ 08 ใช้ตัดสินว่าต้องแจ้งเตือนไหม */
/** `waitsForPress` = a person has to press something for this to happen (manual mode) — a flag, so no code has to search the wording of `note` */
type Judged = { readonly level: StatusLevel; readonly note: string; readonly waitsForPress?: true };

/** รายงานตามวันของวันของข้อมูลหนึ่งวัน — รายชื่อเรียงตามแคตตาล็อก */
export type PerDayView = {
  readonly total: number;
  readonly data: number;
  readonly empty: readonly string[];
  readonly failed: readonly FailedReport[];
  readonly notFetched: readonly string[];
};
/** รายงาน snapshot ที่ถ่ายในวันหนึ่ง · `taken` = มีข้อมูล + ว่าง */
export type PictureView = {
  readonly total: number;
  readonly taken: number;
  readonly empty: readonly string[];
  readonly failed: readonly FailedReport[];
  readonly missing: readonly string[];
  /** snapshot ถ่ายซ้ำรอบเย็นที่ล้ม (ADR-0011) — id `<รายงาน>@refresh` · รอบเที่ยงได้แล้วจึงไม่ใช่ปัญหา บอกเฉย ๆ ไม่นับใน `failed`/`missing` */
  readonly refreshFailed: readonly FailedReport[];
  /** รอบดึง (`@round-HH`) ที่มีผลในโฟลเดอร์ของวันนี้ (ล้มก็นับ) — HotelTime เท่านั้น */
  readonly roundsRan?: readonly RoundHour[];
  /** รอบที่เปิดอยู่ พ้นหน้าต่างเวลาแล้ว แต่ไม่มีผลเลย (ไม่ได้รัน หรือตายก่อนบันทึก) — รอบ 23:00 ที่ขาด = ไม่มี snapshot ฉบับสิ้นวัน */
  readonly roundsMissed?: readonly RoundHour[];
  /** ids (base, no round suffix) of the failed snapshots known to be re-pullable (see {@link RE_PULLABLE_SNAPSHOTS}) — a later pull can still produce those figures (the picture of that moment is what is lost) */
  readonly rePullableFailed?: readonly string[];
  /** today, rounds mode: the most rounds in a row (counted back from the latest settled round) in which one snapshot report failed or was not taken — 2 or more = a problem */
  readonly staleRounds?: number;
};
/** หนึ่งวันในช่วงที่ดู · `perDay` null = ยังไม่ถึงกำหนด / ก่อนวันเริ่ม · `legacy` = มีแต่ผลของรอบรูปแบบเดิม (ประวัติ) */
export type DayView = Judged & {
  readonly day: string;
  readonly state?: RunState;
  readonly legacy: boolean;
  readonly perDay: PerDayView | null;
  readonly pictures: PictureView | null;
};
/** snapshot ปิดงวดของงวดหนึ่ง (โฟลเดอร์ของวันสุดท้ายของงวด) · `retryUntil` = วันสุดท้ายที่รอบรายวันยังลองถ่ายซ้ำ */
export type CloseView = Judged & {
  readonly periodEnd: string;
  readonly period: 'month' | 'year';
  readonly total: number;
  readonly ok: number;
  readonly failed: readonly FailedReport[];
  /** ยังไม่ได้ถ่าย (รวมงวดที่ถึงกำหนดแต่ยังไม่มีรอบไหนลองเลย) */
  readonly missing: readonly string[];
  readonly retryUntil: string;
};
export type SiteView = {
  readonly site: SiteId;
  /** รันเองตามเวลา หรือรอคนกด — ใบ 08 ใช้ตัดสินว่าจะเตือนแบบไหน (ไม่เดาจากชื่อ Site) */
  readonly mode: Mode;
  /** วันของข้อมูลแรกที่นับสถานะ — วันเริ่มใช้งาน หรือวันแรกที่มีผลแบบใหม่ · null = ยังไม่มีเลย */
  readonly start: string | null;
  readonly days: readonly DayView[];
  readonly closes: readonly CloseView[];
  /** วันของข้อมูลที่ขาดเกินที่รอบเดียวเติมได้ (ต้องมีวันเริ่มใช้งาน) */
  readonly backlogDays: number;
  /** วันที่ (เวลาไทย) ของรอบล่าสุด และห่างจากวันนี้กี่วัน (FoodStory: ไม่ได้กดมากี่วัน) */
  readonly lastRunDay: string | null;
  readonly daysSinceLastRun: number | null;
  /** login ล้มทั้งรอบ (ใบ 02 ของ exporter-foodstory-scheduled-daily) ในช่วงที่ดู — รายละเอียดล่าสุด + ระดับตามกติกาเวลา · ไม่มี = null */
  readonly loginFailure: LoginFailure | null;
  /** รายงานล่วงหน้า (ADR-0015) — ไม่เคยมีผลเลย (ปิดอยู่) = null */
  readonly lookahead: LookaheadView | null;
};
export type LoginFailure = { readonly detail: string; readonly level: StatusLevel };

/**
 * ผลล่าสุดของ **รายงานล่วงหน้า** `arrival-ahead` (ADR-0015) — อ่านจาก `arrival-ahead@round-<HH>` ใน `_run.json` · แยกจาก "snapshot N/N" และสถานะวัน:
 * ล้มไม่ทำให้วันใดไม่ครบ ไม่ถูกเก็บตก (รอบถัดไปถ่ายใหม่เอง) · มีแต่จำนวนแถวและช่วงวัน ไม่มีค่าเซลล์
 */
export type LookaheadResult =
  | { readonly state: 'ok'; readonly at: string; readonly round: string; readonly rows: number; readonly range: { readonly from: string; readonly to: string } }
  | { readonly state: 'failed'; readonly at: string; readonly round: string; readonly error: string };
export type LookaheadView = {
  /** ผลล่าสุดไม่ว่าสำเร็จหรือล้ม */
  readonly latest: LookaheadResult;
  /** ครั้งล่าสุดที่สำเร็จ (ถ้าผลล่าสุดล้ม) — ไม่เคยสำเร็จเลย = null */
  readonly lastOk: Extract<LookaheadResult, { state: 'ok' }> | null;
};

export type StatusLine = { readonly level: StatusLevel; readonly text: string };
export type StatusSection = { readonly title: string; readonly lines: readonly StatusLine[] };
export type StatusReport = {
  /** เวลาไทย `YYYY-MM-DD HH:MM` */
  readonly at: string;
  readonly verdict: 'ok' | 'action' | 'problem';
  readonly problems: readonly string[];
  readonly actions: readonly string[];
  /** ข้อความอังกฤษของปัญหา/สิ่งที่ต้องทำที่ส่งเข้า Discord ได้ตรง ๆ (เฉพาะรายการที่มีคำอังกฤษ — ที่เหลือ Discord แจ้งแยกเป็น alert อยู่แล้ว) */
  readonly notes: { readonly problems: readonly string[]; readonly actions: readonly string[] };
  readonly sections: readonly StatusSection[];
  readonly sites: readonly SiteView[];
  readonly setup: {
    readonly goLive: string | null; readonly goLiveError?: string; readonly webhookExport: boolean; readonly webhookUpload: boolean;
    readonly foodstoryScheduled: boolean;
  };
};

const WINDMILL_RUNS = 'http://localhost:8000/runs';
/**
 * Deadlines follow the ROUNDS, not the clock (ADR-0017): something is overdue when the round that should have taken it has finished — its start plus this many minutes
 * (the run itself, then the :30 retry in windmill/plan.mjs).
 */
export const ROUND_SETTLED_AFTER_MIN = 50;
export const roundSettledMin = (h: RoundHour): number => ROUND_WINDOW[h].from * 60 + ROUND_SETTLED_AFTER_MIN;
/** The first round that must have fetched yesterday's per-day reports (both Sites: 08:00; 12:00 is the confirming one) */
const FIRST_DUE_ROUND: RoundHour = '08';
const CONFIRMING_ROUND: RoundHour = '12';
/** The 04:00 round of HotelTime is a trial (4h-rounds ticket 11, night audit): no result is ever judged late because of it — until the owner decides */
const responsibleRounds = (rounds: readonly RoundHour[] | undefined): readonly RoundHour[] => (rounds ?? HOTELTIME_ROUNDS).filter((h) => !TRIAL_ROUNDS.includes(h));
/** Title: both Sites run in rounds */
const hoteltimeTitle = (rounds: readonly RoundHour[]): string => `(runs by itself in rounds ${rounds.join(' · ')})`;
const RETRY_BY_HAND = 'double-click again; if it still fails, tell the administrator';
const MONTHLY_DUE_DAY = 5;
const NAMES_SHOWN = 6;

const pad2 = (n: number) => String(n).padStart(2, '0');
const SEVERITY: readonly StatusLevel[] = ['ok', 'info', 'wait', 'action', 'problem'];
const worst = (levels: readonly StatusLevel[]): StatusLevel =>
  levels.reduce((a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a), 'ok' as StatusLevel);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

function names(ids: readonly string[]): string {
  const more = ids.length > NAMES_SHOWN ? ` and ${ids.length - NAMES_SHOWN} more` : '';
  return `${ids.slice(0, NAMES_SHOWN).join(', ')}${more}`;
}
function failSummary(failed: readonly FailedReport[]): string {
  return `${names(failed.map((f) => f.report))} — ${reasonLine(failed[0]?.error ?? '')}`;
}
const counted = (r: Counts) => `${r.passed}/${r.total}${r.fromEarlier ? ` (${r.fromEarlier} taken from the file of an earlier round)` : ''}`;

type Clock = { readonly clock: ThaiClock; readonly today: string; readonly due: string; readonly minutes: number };
/** รันเองตามเวลา (HotelTime เสมอ · FoodStory เมื่อมีคีย์ 2captcha) · รอคนกด (FoodStory ที่ไม่มีคีย์) */
export type Mode = 'auto' | 'manual';

// ── ระดับของแต่ละเรื่อง (กติกาที่หัวไฟล์) ──

function perDayLevel(v: PerDayView, day: string, mode: Mode, now: Clock): Judged {
  if (v.failed.length === 0 && v.notFetched.length === 0) return { level: 'ok', note: '' };
  if (mode === 'manual') {
    return v.failed.length > 0
      ? { level: 'problem', note: RETRY_BY_HAND }
      : { level: 'info', note: 'the next press fills it in' };
  }
  if (day === now.due) {
    // yesterday is due from the 08:00 round (12:00 confirms it) · a due day older than yesterday (HotelTime before 07:00) had both of those rounds long ago
    const firstOver = day < addDaysISO(now.today, -1) || now.minutes >= roundSettledMin(FIRST_DUE_ROUND);
    if (!firstOver) return { level: 'wait', note: `waiting for the ${FIRST_DUE_ROUND}:00 round` };
    if (v.notFetched.length > 0) return { level: 'problem', note: `still not fetched after the ${FIRST_DUE_ROUND}:00 round — see Windmill at ${WINDMILL_RUNS}` };
    const confirmOver = day < addDaysISO(now.today, -1) || now.minutes >= roundSettledMin(CONFIRMING_ROUND);
    return confirmOver
      ? { level: 'problem', note: "still failing after the confirming round — see that day's _summary.txt" }
      : { level: 'info', note: `the ${CONFIRMING_ROUND}:00 round tries again` };
  }
  return v.notFetched.length > 0
    ? { level: 'problem', note: `the next round fills it in by itself (up to ${CATCH_UP_CAP_DAYS} days per round) — if it is still missing, see Windmill at ${WINDMILL_RUNS}` }
    : { level: 'problem', note: "the next round retries by itself — if it still fails, see that day's _summary.txt" };
}

/** รายงาน snapshot ที่ถ่ายในวันหนึ่ง — วันที่ผ่านไปแล้ว = หายถาวร (บอกเฉย ๆ) */
/**
 * ผลถ่ายซ้ำ/รอบเสริมของ snapshot ที่คนอ่านเห็นเป็น "ข้อมูลเสริม": `@refresh`, `@refresh-<HH>` (ADR-0011/0013) และผลต่อรอบของรอบดึง `@round-<HH>` (ADR-0014)
 * ยกเว้นรอบ 23 — ฉบับ 23:00 คือ snapshot ของวัน (ฉบับที่ส่ง uploader) นับเป็น "N/N" ผ่านการซ้อนเข้า id ปกติใน `siteView` ไม่ใช่ข้อมูลเสริม
 */
function retakeInfo(id: string): { readonly base: string; readonly slot: string | null } | null {
  const r = parseRefreshId(id);
  if (r !== null) return r;
  const round = parseRoundId(id);
  return round === null || round.round === '23' ? null : { base: round.base, slot: round.round }; // รอบ 23 = snapshot ของวัน ไม่ใช่ข้อมูลเสริม
}

function pictureLevel(v: PictureView, day: string, mode: Mode, now: Clock, rounds?: readonly RoundHour[]): Judged {
  if (v.failed.length === 0 && v.missing.length === 0) {
    if (v.refreshFailed.length > 0 && day === now.today) {
      const onlyExtra = v.refreshFailed.every((f) => retakeInfo(f.report)?.slot != null);
      return { level: 'info', note: onlyExtra ? 'an extra snapshot round failed — the earlier version is still in use, not a problem' : 'the evening re-take failed — the noon version is still in use, not a problem' };
    }
    return { level: 'ok', note: '' };
  }
  if (day < now.today) return { level: 'info', note: '' };
  if (mode === 'manual') {
    return v.failed.length > 0 ? { level: 'problem', note: "double-click again — today's snapshot reports can be taken until the end of the day" } : { level: 'info', note: '' };
  }
  // today's snapshot reports are taken in every round, so one failed or missing round is not a problem while rounds remain (ADR-0017)
  const rs = responsibleRounds(rounds);
  const settled = rs.filter((h) => now.minutes >= roundSettledMin(h));
  if (settled.length === 0) return { level: 'wait', note: `waiting for the ${rs[0]}:00 round` };
  if (now.minutes >= roundSettledMin(rs[rs.length - 1]!)) return { level: 'problem', note: `lost for good if not taken today — see Windmill at ${WINDMILL_RUNS}` };
  const streak = v.staleRounds ?? 0;
  return streak >= 2
    ? { level: 'problem', note: `${streak} rounds in a row did not take it — see Windmill at ${WINDMILL_RUNS}` }
    : { level: 'info', note: 'the next round takes it' };
}

/**
 * รอบที่ไม่มีผลเลย — ปัญหาเมื่อเป็นของเมื่อวาน/วันนี้ (ยังตามสาเหตุและแก้ได้ก่อนรอบถัดไปหาย) · เก่ากว่านั้นบอกเฉย ๆ ว่าเติมไม่ได้ (snapshot ย้อนถ่ายไม่ได้)
 * รอบที่ไม่ถูกสั่งรันเลยไม่ทิ้งร่องรอย (รอบออกทันทีโดยไม่เขียน `_run.json`) — จึงตรวจจากการ "ไม่มีผล" ของรอบที่ควรมี
 */
function missedRoundsLevel(day: string, now: Clock): Judged {
  // ชื่อรอบอยู่ในบรรทัดของวันแล้ว (picturePart) — note บอกแค่ความหมายและทางไปต่อ ไม่เบิ้ลรายชื่อ
  return day >= addDaysISO(now.today, -1)
    ? { level: 'problem', note: `a round that should have run left no result (it did not run, or died before recording) — see Windmill at ${WINDMILL_RUNS}` }
    : { level: 'info', note: 'a round that left no result cannot be taken again' };
}

function dayLevel(d: Omit<DayView, keyof Judged>, mode: Mode, now: Clock, rounds?: readonly RoundHour[]): Judged {
  if (d.state === 'unreadable') return { level: 'problem', note: '_run.json cannot be read (corrupt file) — send a screenshot of this screen to the administrator' };
  if (d.state === 'running') {
    if (d.day >= now.due) {
      return { level: 'wait', note: `running (started, not finished)${mode === 'manual' ? ' — if no window is running, double-click again' : ''}` };
    }
    return { level: 'problem', note: `the round did not finish (no result recorded) — ${mode === 'auto' ? `see Windmill at ${WINDMILL_RUNS}` : 'double-click again'}` };
  }
  const parts = [
    ...(d.perDay !== null ? [perDayLevel(d.perDay, d.day, mode, now)] : []),
    ...(d.pictures !== null ? [pictureLevel(d.pictures, d.day, mode, now, rounds)] : []),
  ];
  const missed = d.pictures?.roundsMissed ?? [];
  if (missed.length > 0 && mode === 'auto') parts.push(missedRoundsLevel(d.day, now));
  if (parts.length === 0) return { level: 'info', note: '' }; // มีแต่ประวัติของรอบรูปแบบเดิม
  const level = worst(parts.map((p) => p.level));
  return { level, note: parts.find((p) => p.level === level && p.note !== '')?.note ?? '' };
}

/**
 * snapshot ปิดงวด (เจ้าของเลือก 2026-10-14: แบบเดียวกับรายงานตามวัน) — ครบ = ok · Site ที่รันตามเวลา วันแรกของงวดถัดไป: ยังไม่มีรอบไหนลองก่อน 15:00 / ล้มก่อน
 * 18:30 = รอ หลังจากนั้นและวันต่อ ๆ ไป = ปัญหา (รอบรายวันยังลองซ้ำเองถึง `retryUntil`) · FoodStory ล้ม = ปัญหา (กดซ้ำ) ยังไม่มีใครกด = รวมในบรรทัด "กด" ·
 * พ้นช่วงลองซ้ำ = ปัญหา "หายถาวร" ให้คนเห็นว่าหายจริง (แสดงอยู่ในช่วงที่ดู)
 */
export function closeLevel(c: Omit<CloseView, keyof Judged>, mode: Mode, now: Clock, firstCloseRound?: RoundHour): Judged {
  if (c.failed.length === 0 && c.missing.length === 0) return { level: 'ok', note: '' };
  if (now.today > c.retryUntil) return { level: 'problem', note: `lost for good — the retry window (until ${c.retryUntil}) is over` };
  const untried = c.failed.length === 0 && c.ok === 0;
  if (mode === 'manual') {
    return untried ? { level: 'info', note: `the next press takes it (possible until ${c.retryUntil})`, waitsForPress: true } : { level: 'problem', note: `press again until ${c.retryUntil}; after that it is lost for good` };
  }
  if (firstCloseRound !== undefined) {
    // extraction rounds (ADR-0014): the first round after 04 is the first that plans a period-close · every later round retries it
    if (now.today === addDaysISO(c.periodEnd, 1) && untried && now.minutes < ROUND_WINDOW[firstCloseRound].to * 60) return { level: 'wait', note: `waiting for the ${firstCloseRound}:00 round` };
    return { level: 'problem', note: `the extraction rounds retry it by themselves (every round after the first one) until ${c.retryUntil}; after that it is lost for good — if it still fails, see that day's _summary.txt` };
  }
  return { level: 'problem', note: `the rounds retry it by themselves until ${c.retryUntil}; after that it is lost for good — if it still fails, see that day's _summary.txt` };
}

// ── มุมมองต่อ Site (ข้อมูลล้วน + ระดับ — ใช้ทั้งสรุปบนจอและ JSON ของใบ 08) ──

function siteView(
  site: SiteView['site'], mode: Mode, folders: readonly Folder[], catalog: readonly PlannedReport[], at: Date, now: Clock, windowDays: number,
  goLive: string | null, rounds?: readonly RoundHour[], dueHour?: number,
): SiteView {
  const activeRounds = rounds !== undefined && rounds.length > 0 ? [...rounds].sort() : undefined;
  const readable = folders.flatMap((f) => (typeof f.record === 'object' ? [{ day: f.day, record: f.record }] : []));
  const recordOf = new Map(readable.map((f) => [f.day, f.record]));
  const folderOf = new Map(folders.map((f) => [f.day, f]));
  // `rawState` = ตามที่ planner เห็นจริง (ใช้กับ planDailyRun/closesOf) · `state` = สำเนาที่ฉายผลรอบดึงเป็นมุมมองของ status เท่านั้น
  const rawState = storeStateFrom(readable, catalog);
  const state = new Map(rawState);
  const perDayIds = catalog.filter((r) => r.family === 'per-day').map((r) => r.id);
  const pictureIds = catalog.filter((r) => r.family === 'picture').map((r) => r.id);
  // รอบดึง (ADR-0014): snapshot ของวัน = ฉบับรอบ 23:00 (`@round-23`) — ซ้อนเข้า id ปกติเมื่อยังไม่มีผลของ id ปกติ ให้ "N/N" นับตามรอบที่ส่ง uploader (ล้มก็ล้ม = วันนั้นไม่มี snapshot
  // ของรายงานนั้น) · รอบอื่น (`@round-04..20`) เป็นข้อมูลเสริมเหมือน re-take ด้านล่าง · per-day: `@round-<HH>`/`@redo-<HH>` ไม่นับเป็น "สำเร็จ" ของวัน (id ปกติเท่านั้น)
  for (const { day } of readable) {
    for (const id of pictureIds) {
      const r23 = state.get(stateKey(roundId(id, '23'), day));
      if (r23 !== undefined) {
        state.set(stateKey(id, day), r23); // ฉบับ 23:00 คือฉบับที่ส่ง uploader — ชนะ id ปกติที่อาจเหลือจากตารางเดิมในวันสลับตาราง
      } else if (day === now.today && !state.has(stateKey(id, day))) {
        // วันนี้ก่อนรอบ 23:00: ฉบับล่าสุดของรอบก่อนหน้านับเป็น "ถ่ายแล้ว" (ไม่ขึ้นยังไม่ได้ถ่ายทั้งบ่าย) — วันที่ผ่านไปแล้วไม่มีรอบ 23:00 = ไม่ครบ (ย้อนไม่ได้)
        const latest = ROUND_HOURS.filter((h) => h !== '23').map((h) => state.get(stateKey(roundId(id, h), day))).filter((x) => x !== undefined).at(-1);
        if (latest !== undefined) state.set(stateKey(id, day), latest);
      }
    }
  }
  // snapshot ถ่ายซ้ำรอบเย็น (ADR-0011): ไม่นับใน "N/N" (นับต่อรายงาน) · ล้ม = บอกในสรุป ไม่ถือเป็นปัญหา (รอบเที่ยงยังใช้ได้)
  // Rounds that re-take snapshots: the 18:00 re-take (`@refresh`, ADR-0011) and the extra rounds (`@refresh-<HH>`, ADR-0013) — each judged on its own
  const retakeCatalog = catalog.filter((r) => r.family === 'picture' && r.refreshAtHour !== undefined);
  const refreshRounds: readonly (readonly string[])[] = [
    retakeCatalog.map((r) => refreshId(r.id)),
    ...SNAPSHOT_SLOTS.map((slot) => retakeCatalog.map((r) => slotRefreshId(r.id, slot))),
    ...ROUND_HOURS.filter((h) => h !== '23').map((h) => pictureIds.map((id) => roundId(id, h))),
  ];
  const firstWith = (ids: readonly string[]) => readable.map((f) => f.day).filter((d) => ids.some((id) => state.has(stateKey(id, d)))).sort()[0] ?? null;
  const perDayStart = goLive ?? firstWith(perDayIds);
  const pictureStart = goLive ?? firstWith(pictureIds);
  // วันแรกที่มีผลรอบดึง (`@round-HH`) — ก่อนหน้านั้นยังไม่ได้ใช้ตารางรอบ จึงไม่นับว่ารอบขาด
  const roundRan = (day: string, h: RoundHour) => pictureIds.some((id) => state.has(stateKey(roundId(id, h), day)));
  const roundsStart = rounds === undefined ? null : readable.map((f) => f.day).filter((d) => ROUND_HOURS.some((h) => roundRan(d, h))).sort()[0] ?? null;

  const split = (ids: readonly string[], day: string) => {
    const of = (s: DayStatus) => ids.filter((id) => state.get(stateKey(id, day)) === s);
    const failureOf = (id: string): { readonly error: string; readonly errorKind?: ErrorKind } => {
      const reports = recordOf.get(day)?.reports;
      const o = reports?.[id] ?? reports?.[roundId(id, '23')]; // snapshot ของวันในรอบดึงอยู่ใต้ `@round-23` (ADR-0014)
      if (o?.status !== 'failed') return { error: '' };
      return { error: o.error, errorKind: kindOfFailure(o) }; // recorded kind, or worked out from the text for files written before `errorKind` existed
    };
    return {
      data: of('data').length,
      empty: of('empty'),
      failed: of('failed').map((id) => ({ report: id, ...failureOf(id) })),
      notDone: ids.filter((id) => !state.has(stateKey(id, day))),
    };
  };

  const days: DayView[] = [];
  for (let k = windowDays - 1; k >= 0; k--) {
    const day = addDaysISO(now.today, -k);
    const f = folderOf.get(day);
    let view: Omit<DayView, keyof Judged> | null = null;
    if (f !== undefined && typeof f.record === 'string') {
      view = { day, state: f.record, legacy: false, perDay: null, pictures: null };
    } else {
      let perDay: PerDayView | null = null;
      if (perDayStart !== null && day >= perDayStart && day <= now.due) {
        const s = split(perDayIds, day);
        perDay = { total: perDayIds.length, data: s.data, empty: s.empty, failed: s.failed, notFetched: s.notDone };
      }
      let pictures: PictureView | null = null;
      if (pictureStart !== null && day >= pictureStart) {
        const s = split(pictureIds, day);
        // ล้มทั้งรอบ (ทุกใบที่ถ่ายซ้ำล้มหมด — login/รหัสผ่านเปลี่ยน/เบราว์เซอร์พัง) ไม่ลดระดับ: ต้องเห็นทันที ไม่รอรอบเที่ยงวันถัดไป · ล้มบางใบ = บอกในสรุป ไม่ใช่ปัญหา
        const wholeFailed: FailedReport[] = [];
        const partlyFailed: FailedReport[] = [];
        for (const ids of refreshRounds) {
          const failures = split(ids, day).failed;
          if (ids.length > 0 && failures.length === ids.length) wholeFailed.push(...failures);
          else partlyFailed.push(...failures);
        }
        let roundInfo: { roundsRan: RoundHour[]; roundsMissed: RoundHour[] } | null = null;
        if (rounds !== undefined && roundsStart !== null && day >= roundsStart) {
          const ran = ROUND_HOURS.filter((h) => roundRan(day, h));
          const windowClosed = (h: RoundHour) => day < now.today || (day === now.today && now.minutes >= ROUND_WINDOW[h].to * 60);
          // วันแรกที่ใช้ตารางรอบ: รอบที่เช้ากว่ารอบแรกที่มีผลคือก่อนเริ่มใช้ ไม่นับว่าขาด
          const firstRan = day === roundsStart ? ran[0] : undefined;
          const roundsMissed = rounds.filter((h) => windowClosed(h) && !ran.includes(h) && !(firstRan !== undefined && h < firstRan));
          roundInfo = { roundsRan: ran, roundsMissed };
        }
        const failedAll = [...s.failed, ...wholeFailed];
        const rePullableFailed = failedAll.map((f) => baseSnapshotId(f.report)).filter((id) => RE_PULLABLE_SNAPSHOTS.has(id));
        // today only: for each snapshot report that failed or is missing, how many settled rounds in a row (latest backwards) did not take it · the 04:00 trial round never counts
        let staleRounds = 0;
        if (mode === 'auto' && day === now.today) {
          const settled = responsibleRounds(activeRounds).filter((h) => now.minutes >= roundSettledMin(h));
          for (const id of new Set([...failedAll.map((f) => baseSnapshotId(f.report)), ...s.notDone])) {
            let n = 0;
            for (const h of [...settled].reverse()) {
              const st = rawState.get(stateKey(roundId(id, h), day));
              if (st !== undefined && st !== 'failed') break;
              n++;
            }
            staleRounds = Math.max(staleRounds, n);
          }
        }
        pictures = { total: pictureIds.length, taken: s.data + s.empty.length, empty: s.empty, failed: failedAll, missing: s.notDone, refreshFailed: partlyFailed, ...(rePullableFailed.length > 0 ? { rePullableFailed } : {}), ...(staleRounds > 0 ? { staleRounds } : {}), ...(roundInfo ?? {}) };
      }
      const record = recordOf.get(day);
      const legacy = perDay === null && day <= now.due && record !== undefined && Object.keys(record.reports).some((id) => perDayIds.includes(id));
      if (perDay !== null || pictures !== null || legacy) view = { day, legacy, perDay, pictures };
    }
    if (view !== null) days.push({ ...view, ...dayLevel(view, mode, now, activeRounds) });
  }

  const firstCloseRound = mode === 'auto' ? responsibleRounds(activeRounds).slice().sort()[0] : undefined;
  const plan = planDailyRun({ now: at, reports: catalog, state: rawState, goLive, ...(dueHour !== undefined ? { dueHour } : {}) });
  // an extra snapshot round (ADR-0013) records only `@refresh-<HH>` ids — it must not make a day look like "the noon round ran"
  const slotOnly = (r: { readonly reports: readonly string[] }) => r.reports.length > 0 && r.reports.every((id) => parseRefreshId(id)?.slot != null);
  const lastRunDay = readable.flatMap((f) => f.record.runs.filter((r) => !slotOnly(r)).map((r) => thaiDateOf(r.startedAt) ?? '')).sort().at(-1) || null;
  const closes = closesOf(readable, catalog, rawState, plan.periodCloses, now.today, windowDays).map((c) => ({ ...c, ...closeLevel(c, mode, now, firstCloseRound) }));
  // login ล้มทั้งรอบ (ใบ 02): ตัดสินระดับจากกติกาเวลาเดิมก่อน แล้วบรรทัด login บรรทัดเดียวเล่าแทน — วัน/งวดที่ล้มเพราะ login อย่างเดียวไม่นับซ้ำเป็นปัญหา
  const loginFailure = loginFailureOf(days, closes);
  const withoutLogin = (failed: readonly FailedReport[]) => failed.filter((f) => !isLoginFailureReason(f.error));
  return {
    site,
    mode,
    start: perDayStart,
    days: days.map((d) => (!hasLoginFailure([...(d.perDay?.failed ?? []), ...(d.pictures?.failed ?? [])]) ? d : {
      ...d,
      ...excusingLogin(dayLevel({
        ...d,
        perDay: d.perDay && { ...d.perDay, failed: withoutLogin(d.perDay.failed) },
        pictures: d.pictures && { ...d.pictures, failed: withoutLogin(d.pictures.failed) },
      }, mode, now, activeRounds)),
    })),
    closes: closes.map((c) => (!hasLoginFailure(c.failed) ? c : { ...c, ...excusingLogin(closeLevel({ ...c, failed: withoutLogin(c.failed) }, mode, now, firstCloseRound)) })),
    backlogDays: goLive === null ? 0 : plan.backlogDays,
    lastRunDay,
    daysSinceLastRun: lastRunDay === null ? null : daysBetween(lastRunDay, now.today),
    loginFailure,
    lookahead: lookaheadOf(readable),
  };
}

/** ผลล่าสุดของรายงานล่วงหน้าจากทุกโฟลเดอร์ที่อ่านได้ — เทียบด้วยเวลาที่รอบจบ (`finishedAt`) · ไม่ผ่านแคตตาล็อก/`storeStateFrom` จึงไม่เข้าสถานะวันหรือ N/N */
function lookaheadOf(folders: readonly { readonly day: string; readonly record: RunRecord }[]): LookaheadView | null {
  const found: { readonly ms: number; readonly result: LookaheadResult }[] = [];
  for (const { record } of folders) {
    for (const [id, o] of Object.entries(record.reports)) {
      const parsed = parseRoundId(id);
      if (parsed === null || parsed.base !== LOOKAHEAD_REPORT_ID) continue;
      const when = new Date(o.finishedAt);
      const at = `${formatISO(thaiToday(when))} ${pad2(thaiClock(when).hour)}:${pad2(thaiClock(when).minute)}`;
      found.push({
        ms: when.getTime(),
        result: o.status === 'ok'
          ? { state: 'ok', at, round: parsed.round, rows: o.rows, range: o.range }
          : { state: 'failed', at, round: parsed.round, error: reasonLine(o.error) },
      });
    }
  }
  if (found.length === 0) return null;
  const newestFirst = found.sort((a, b) => b.ms - a.ms).map((f) => f.result);
  const lastOk = newestFirst.find((r): r is Extract<LookaheadResult, { state: 'ok' }> => r.state === 'ok') ?? null;
  return { latest: newestFirst[0]!, lastOk };
}

/** บรรทัดแยกของรายงานล่วงหน้า — ระดับ info เสมอ: ไม่เปลี่ยน verdict/ปัญหา/สิ่งที่ต้องทำ (ADR-0015) */
function lookaheadLine(view: SiteView, out: SectionBuilder): void {
  const l = view.lookahead;
  if (l === null) return;
  const okText = (r: Extract<LookaheadResult, { state: 'ok' }>) =>
    `${r.rows === 0 ? 'empty (0 rows)' : `${r.rows} rows`} · range ${r.range.from} to ${r.range.to} · taken at ${r.at} (round ${r.round})`;
  if (l.latest.state === 'ok') {
    out.add('info', `look-ahead report ${LOOKAHEAD_REPORT_ID}  ${okText(l.latest)}`);
    return;
  }
  const last = l.lastOk === null ? 'never succeeded' : `last success: ${okText(l.lastOk)}`;
  out.add('info', `look-ahead report ${LOOKAHEAD_REPORT_ID}  failed at ${l.latest.at} (round ${l.latest.round}) — ${l.latest.error} · ${last} · the next round takes it again by itself; it does not make a day incomplete`);
}

const hasLoginFailure = (failed: readonly FailedReport[]) => failed.some((f) => isLoginFailureReason(f.error));
/** ระดับของวัน/งวดเมื่อไม่นับผลที่ล้มเพราะ login — ไม่เหลือเรื่องอื่น = info (ยังมีผลล้ม แต่บรรทัด login ด้านล่างเล่าแล้ว) */
function excusingLogin(rest: Judged): Judged {
  return rest.level === 'ok' ? { level: 'info', note: 'failed because of login — see the summary line below' } : rest;
}

/**
 * login ล้มทั้งรอบในช่วงที่ดู — รายละเอียดของวันล่าสุดที่เจอ (งวดเป็นทางสุดท้าย) + ระดับที่หนักที่สุดตามกติกาเวลาเดิมของวัน/งวดเหล่านั้น ·
 * ผลล้มแบบอื่นไม่นับ
 */
function loginFailureOf(days: readonly DayView[], closes: readonly CloseView[]): LoginFailure | null {
  const hits: { detail: string; level: StatusLevel }[] = [];
  const scan = (failed: readonly FailedReport[], level: StatusLevel) => {
    for (const f of failed) {
      const detail = loginFailureDetail(f.error);
      if (detail !== null) hits.push({ detail, level });
    }
  };
  for (const c of closes) scan(c.failed, c.level);
  for (const d of days) scan([...(d.perDay?.failed ?? []), ...(d.pictures?.failed ?? [])], d.level);
  const last = hits.at(-1);
  return last === undefined ? null : { detail: last.detail, level: worst(hits.map((h) => h.level)) };
}

/**
 * snapshot ปิดงวดของงวดที่ยังอยู่ในช่วงที่ดู (นับรวมช่วงที่ยังลองซ้ำได้) — จากผลในโฟลเดอร์ของวันสุดท้ายของงวด และงวดที่ตัววางแผนบอกว่าถึงกำหนดแต่ยังไม่มี
 * ผลเลย (เครื่องดับวันที่ 1) · สิ้นปีมีทั้งงวดเดือน ธ.ค. และงวดปี
 */
function closesOf(
  folders: readonly { readonly day: string; readonly record: RunRecord }[],
  catalog: readonly PlannedReport[],
  state: ReadonlyMap<string, DayStatus>,
  due: readonly PlannedItem[],
  today: string,
  windowDays: number,
): Omit<CloseView, keyof Judged>[] {
  const oldest = addDaysISO(today, -(windowDays - 1 + PERIOD_CLOSE_WINDOW_DAYS));
  const ends = new Set([
    ...folders.filter((f) => f.day >= oldest && Object.keys(f.record.reports).some((id) => id.endsWith(PERIOD_CLOSE_SUFFIX))).map((f) => f.day),
    ...due.map((i) => i.day),
  ]);
  const out: Omit<CloseView, keyof Judged>[] = [];
  for (const end of [...ends].sort()) {
    for (const period of ['month', 'year'] as const) {
      if (period === 'year' && !end.endsWith('-12-31')) continue;
      const ids = catalog.filter((r) => r.period === period).map((r) => r.id);
      const s = (id: string) => state.get(stateKey(`${id}${PERIOD_CLOSE_SUFFIX}`, end));
      const tried = ids.some((id) => s(id) !== undefined);
      const isDue = due.some((i) => i.day === end && ids.includes(i.report));
      if (ids.length === 0 || (!tried && !isDue)) continue;
      const record = folders.find((f) => f.day === end)?.record;
      out.push({
        periodEnd: end,
        period,
        total: ids.length,
        ok: ids.filter((id) => isDone(s(id))).length,
        failed: ids.filter((id) => s(id) === 'failed').map((id) => {
          const o = record?.reports[`${id}${PERIOD_CLOSE_SUFFIX}`];
          return { report: id, error: o?.status === 'failed' ? o.error : '' };
        }),
        missing: ids.filter((id) => s(id) === undefined),
        retryUntil: periodCloseRetryUntil(end),
      });
    }
  }
  return out;
}

// ── สรุปบนจอ ──

/** สะสมบรรทัดของหนึ่งหัวข้อ พร้อมรายการปัญหา/สิ่งที่ต้องทำรวมของทั้งรายงาน */
class SectionBuilder {
  readonly lines: StatusLine[] = [];
  readonly #problems: string[];
  readonly #actions: string[];
  readonly #notes: { readonly problems: string[]; readonly actions: string[] };
  constructor(problems: string[], actions: string[], notes: { readonly problems: string[]; readonly actions: string[] }) {
    this.#problems = problems;
    this.#actions = actions;
    this.#notes = notes;
  }
  /** `en` = คำอังกฤษของบรรทัดนี้สำหรับ Discord (ไม่ใส่ = ไม่ขึ้นในรายการ notes) */
  add(level: StatusLevel, text: string, en?: string): void {
    if (level === 'problem') this.#problems.push(text);
    if (level === 'action') this.#actions.push(text);
    if (en !== undefined && level === 'problem') this.#notes.problems.push(en);
    if (en !== undefined && level === 'action') this.#notes.actions.push(en);
    this.lines.push({ level, text });
  }
}

/** ผลล้มในบรรทัดของวัน — ที่ล้มเพราะ login ทั้งรอบนับรวมเป็นตัวเลขเดียว (สาเหตุอยู่ในบรรทัด login บรรทัดเดียว ไม่โชว์ตัวบอกภายใน) */
function failedParts(failed: readonly FailedReport[]): string {
  const notLoginWrapper = failed.filter((f) => !isLoginFailureReason(f.error));
  const login = failed.length - notLoginWrapper.length;
  // dns / network: one cause explains many failures → a count, without repeating the report names and the raw error text
  const dns = notLoginWrapper.filter((f) => kindOfFailure(f) === 'dns').length;
  const network = notLoginWrapper.filter((f) => kindOfFailure(f) === 'network').length;
  const other = notLoginWrapper.filter((f) => !isInfraKind(kindOfFailure(f)));
  return (other.length > 0 ? ` · failed ${other.length} (${failSummary(other)})` : '')
    + (dns > 0 ? ` · failed because of DNS ${dns}` : '')
    + (network > 0 ? ` · failed because of the network ${network}` : '')
    + (login > 0 ? ` · failed because of login ${login}` : '');
}

function perDayPart(v: PerDayView): string {
  return (
    `per-day ${v.total}: with data ${v.data}` +
    (v.empty.length > 0 ? ` · empty ${v.empty.length} (${names(v.empty)})` : '') +
    failedParts(v.failed) +
    (v.notFetched.length > 0 ? ` · not fetched ${v.notFetched.length} (${names(v.notFetched)})` : '')
  );
}
/**
 * Snapshots whose figures a later pull can still produce, so a failed one is not "lost for good" — ONLY ids proven by recon: trial-balance is a date-range query
 * (2026-12-08, .scratch/hoteltime-trial-balance-day2). Other month/year-to-date snapshots (statistics, manager reports) are "as the system saw it that day" — add an id
 * here only after checking that a later pull gives the same figures.
 */
export const RE_PULLABLE_SNAPSHOTS: ReadonlySet<string> = new Set(['trial-balance']);

/** Report id of a snapshot result without its round / re-take suffix (`trial-balance@round-12` → `trial-balance`) */
const baseSnapshotId = (id: string): string => baseOfRefresh(id).replace(/@.*$/, '');

/**
 * A failed snapshot of the moment is lost for good — unless every failed one is in {@link RE_PULLABLE_SNAPSHOTS}: then only the snapshot of that day is lost and its
 * figures can be pulled again from a later day. The file window ends at `to` capped at yesterday (half-open), so that pull needs `to` = the day after the day wanted.
 */
function lostNote(v: PictureView): string {
  const allRePullable = v.missing.length === 0 && v.failed.length > 0 && v.failed.every((f) => RE_PULLABLE_SNAPSHOTS.has(baseSnapshotId(f.report)));
  return allRePullable
    ? ' — the snapshot of that day is lost, but its figures can be pulled again from a later day (not automated yet)'
    : ' — lost for good, cannot be filled in';
}

function picturePart(v: PictureView, lost: boolean): string {
  const refresh = ['', ...SNAPSHOT_SLOTS, ...ROUND_HOURS.filter((h) => h !== '23')].map((slot) => {
    const failed = v.refreshFailed.filter((f) => (retakeInfo(f.report)?.slot ?? '') === slot);
    return failed.length > 0 ? ` · ${slot === '' ? 'evening re-take failed' : `${slot}:00 re-take failed`} ${failed.length} (${names(failed.map((f) => baseOfRefresh(f.report)))})` : '';
  }).join('');
  const missedRounds = v.roundsMissed ?? [];
  const ranText = (v.roundsRan ?? []).length > 0 ? ` · rounds with a result ${(v.roundsRan ?? []).map((h) => `${h}`).join(', ')}` : '';
  const missedText = missedRounds.length > 0 ? ` · rounds ${missedRounds.join(', ')} left no result` : '';
  if (v.failed.length === 0 && v.missing.length === 0) return `snapshot complete ${v.taken}/${v.total}${refresh}${missedText}`;
  // ทั้งชุดไม่มีเพราะรอบ 23:00 (ฉบับสิ้นวัน) ไม่รัน แต่รอบอื่นของวันมีผล — บอกให้ชัดแทนไล่ชื่อรายงาน 0/N ให้ดูเหมือนไม่มีข้อมูลเลย
  if (v.failed.length === 0 && v.taken === 0 && missedRounds.includes('23') && ranText !== '') {
    return `end-of-day snapshot (23:00 round) missing${ranText}${missedText.replace(' · rounds ', ' · ')}${lost ? ' — the end-of-day version is lost for good' : ''}`;
  }
  return (
    `snapshot got ${v.taken}/${v.total}` +
    failedParts(v.failed) +
    (v.missing.length > 0 ? ` · not taken yet ${v.missing.length} (${names(v.missing)})` : '') +
    refresh + missedText +
    (lost ? lostNote(v) : '')
  );
}

/** id รายงานเดิมจาก id ของผลถ่ายซ้ำ (`<รายงาน>@refresh`) — ข้อความที่คนอ่านไม่เปิดเผย id ภายใน */
export const isRefreshId = (id: string): boolean => retakeInfo(id) !== null;
export const baseOfRefresh = (id: string): string => retakeInfo(id)?.base ?? id;
/** Which re-take round a result id belongs to, for readers: `evening` (the 18:00 re-take) or the slot hour (`06`, `23`) · null = not a re-take id */
export const retakeRound = (id: string): string | null => {
  const r = retakeInfo(id);
  return r === null ? null : (r.slot ?? 'evening');
};

function dayLabel(day: string, now: Clock): string {
  if (day === now.today) return `today ${day}`;
  if (day === addDaysISO(now.today, -1)) return `yesterday ${day}`;
  return day;
}

function siteLines(view: SiteView, now: Clock, out: SectionBuilder): void {
  for (const d of view.days) {
    const parts = d.state !== undefined
      ? []
      : [
          ...(d.legacy ? ['per-day: old-format round (3-day overlap) — kept as history, not counted in the status'] : []),
          ...(d.perDay !== null ? [perDayPart(d.perDay)] : []),
          ...(d.pictures !== null ? [picturePart(d.pictures, d.day < now.today)] : []),
        ];
    out.add(d.level, `${dayLabel(d.day, now)}  ${[parts.join(' · '), d.note].filter((x) => x !== '').join(' — ')}`);
  }
  for (const c of view.closes) {
    const label = c.period === 'year' ? `period-close snapshot of year ${c.periodEnd.slice(0, 4)}` : `period-close snapshot of month ${c.periodEnd.slice(0, 7)}`;
    const bad = [...c.failed.filter((f) => !isLoginFailureReason(f.error)), ...c.missing.map((report) => ({ report, error: 'not taken yet' }))];
    const login = c.failed.length + c.missing.length - bad.length;
    const body = bad.length + login === 0 ? `complete ${c.ok}/${c.total}`
      : `got ${c.ok}/${c.total}${bad.length > 0 ? ` · missing ${bad.length} (${failSummary(bad)})` : ''}${login > 0 ? ` · failed because of login ${login}` : ''}`;
    out.add(c.level, `${label}  ${body}${c.note ? ` — ${c.note}` : ''}`);
  }
}

/** Site ที่รันเองตามเวลาบน Windmill — HotelTime เสมอ, FoodStory เมื่อมีคีย์ 2captcha (ไม่มีคำของ "พนักงานกด" เลย) */
function scheduledSiteSection(view: SiteView, now: Clock, out: SectionBuilder): void {
  const name = SITE_LABEL[view.site];
  if (view.lastRunDay === null && view.days.every((d) => d.state === undefined)) {
    out.add('problem', `no ${name} round has ever run — check that Windmill is running and set up (node windmill/setup.mjs), then see Windmill at ${WINDMILL_RUNS}`,
      `No ${name} run has ever been recorded — check that Windmill is running and set up (node windmill/setup.mjs)`);
    return;
  }
  siteLines(view, now, out);
  lookaheadLine(view, out);
  if (view.backlogDays > 0) {
    // FoodStory ไม่มี --date (ดึงวันเดียวแยก) — บอกทางเร่งเฉพาะ HotelTime
    out.add('action', `${name} is ${view.backlogDays} days of data behind, more than one round can fill in (${CATCH_UP_CAP_DAYS}) — the next Windmill rounds keep filling it in ` +
      `(${view.site === 'foodstory' ? FOODSTORY_ROUNDS.length : 'every'} rounds a day)${view.site === 'hoteltime' ? '; to go faster, run --date one day at a time' : ''}`,
      `${name} is ${view.backlogDays} days behind, more than one run can catch up (${CATCH_UP_CAP_DAYS}) — the next Windmill runs keep filling it`);
  }
}

/** บรรทัดเดียวว่า login ไม่สำเร็จเพราะอะไร + ทางไปต่อตามโหมด — แทนการให้คนไล่ชื่อรายงานที่ล้มด้วยเหตุผลเดียวกัน (ใบ 02) */
function loginFailureLine(view: SiteView, out: SectionBuilder): void {
  const f = view.loginFailure;
  if (f === null) return;
  const name = SITE_LABEL[view.site];
  const detail = f.detail.split('\n')[0] ?? '';
  // คำอังกฤษไป Discord — ไม่ใส่ลิงก์ localhost ของ Windmill (เปิดจากนอกเครื่องไม่ได้ เหมือนคำอังกฤษบรรทัดอื่น)
  const [local, discord] = view.mode === 'auto'
    ? [`the next round retries by itself — if it keeps failing, see Windmill at ${WINDMILL_RUNS} and the 2captcha balance`,
      'the next round retries by itself — if it keeps failing check Windmill and the 2captcha balance']
    : [RETRY_BY_HAND, 'double-click again — if it keeps failing tell the admin'];
  out.add(f.level, `${name} login failed — ${detail} — ${local}`, `${name} login failed — ${detail} — ${discord}`);
}

function foodstoryDailySection(view: SiteView, now: Clock, out: SectionBuilder): void {
  if (view.mode === 'auto') {
    scheduledSiteSection(view, now, out);
    loginFailureLine(view, out);
    return;
  }
  siteLines(view, now, out);
  loginFailureLine(view, out);
  const todayView = view.days.find((d) => d.day === now.today);
  const notFetched = view.days.some((d) => (d.perDay?.notFetched.length ?? 0) > 0);
  const todayPictures = todayView?.pictures ?? null;
  const noPictures = view.start !== null && (todayPictures === null || todayPictures.missing.length > 0);
  const closesWaiting = view.closes.some((c) => c.level === 'info' && c.waitsForPress === true);
  if (view.lastRunDay === null || notFetched || noPictures || closesWaiting) {
    const since = view.daysSinceLastRun;
    const whenEn = since === null ? 'FoodStory has never been run'
      : since >= 2 ? `FoodStory not run for ${since} days (last run ${view.lastRunDay})`
      : since === 1 ? 'FoodStory not run today yet'
      : notFetched ? 'FoodStory ran today but some days are still missing'
      : 'FoodStory ran today but snapshots / period-close snapshots are incomplete';
    out.add('action', `${whenEn} — double-click "Exporter - FoodStory Daily" on the Desktop and solve the captcha (one press fills up to ${CATCH_UP_CAP_DAYS} missing days ` +
      "+ today's snapshot reports)",
      `${whenEn} — double-click "Exporter - FoodStory Daily" on the Desktop and solve the captcha`);
  }
  if (view.backlogDays > 0) {
    out.add('action', `FoodStory is ${view.backlogDays} days of data behind, more than one press can fill in (${CATCH_UP_CAP_DAYS}) — press again, ${CATCH_UP_CAP_DAYS} days per press`,
      `FoodStory is ${view.backlogDays} days behind, more than one press can catch up (${CATCH_UP_CAP_DAYS}) — press again, ${CATCH_UP_CAP_DAYS} days per press`);
  }
}

/** `scheduled` = เครื่องมีคีย์ 2captcha — login แก้ captcha เอง จึงไม่ต้องบอกให้เปิด --headful แล้วกด */
function foodstoryMonthlySection(runs: readonly MonthRun[], now: Clock, out: SectionBuilder, scheduled: boolean): void {
  const lastOfPrev = utcDate(now.clock.year, now.clock.month, 0); // วันที่ 0 ของเดือนนี้ = วันสุดท้ายของเดือนที่แล้ว
  const period = `${lastOfPrev.getUTCFullYear()}-${pad2(lastOfPrev.getUTCMonth() + 1)}`;
  const run = runs.find((m) => m.period === period);
  const cli = 'node src/index.ts export --site foodstory --report all';
  // ไม่มีคีย์ = ข้อความเดิมทุกตัวอักษร (ต้องเปิด --headful ให้คนกด captcha)
  const [byHandLocal, byHandEn, rerunEn] = scheduled ? ['', '', ''] : [' --headful (captcha needs a person)', ' --headful (captcha needed)', ' with --headful'];
  const command = `in the exporter folder run: ${cli}${byHandLocal}`;
  if (!run) {
    if (now.clock.day > MONTHLY_DUE_DAY) out.add('action', `monthly reports of ${period} not pulled yet — ${command}`,
      `Monthly FoodStory reports for ${period} not pulled yet — run on the machine: ${cli}${byHandEn}`);
    else out.add('info', `monthly reports of ${period} not pulled yet — pull them by day ${MONTHLY_DUE_DAY}`);
  } else if (run.state === 'unreadable') {
    out.add('problem', `monthly _run.json of ${period} cannot be read (corrupt file) — send a screenshot of this screen to the administrator`,
      `Monthly _run.json for ${period} is unreadable (corrupt file)`);
  } else if (run.failed.length > 0) {
    out.add('problem', `${period}: ${run.failed.length} reports never pulled successfully: ${failSummary(run.failed)} — ${command}`,
      `Monthly ${period}: ${run.failed.length} reports never pulled successfully (${names(run.failed.map((f) => f.report))}) — rerun the monthly pull${rerunEn}`);
  } else {
    out.add('ok', `${period}  ${counted(run)} (last pulled ${run.pulledOn})`);
  }
}

function setupSection(setup: StatusSetup, now: Clock, out: SectionBuilder): void {
  if (setup.goLiveError !== undefined) out.add('action', `${setup.goLiveError} — fix it in exporter/.env`, `${GO_LIVE_ENV} in exporter/.env is invalid — fix it`);
  else if (setup.goLive === null) {
    out.add('action', `go-live date not set — missing days are not filled in (only yesterday is pulled) · set ${GO_LIVE_ENV}=YYYY-MM-DD in exporter/.env ` +
      'to the first day that must have complete data',
      `Go-live date not set — missing days are not back-filled (only yesterday is pulled). Set ${GO_LIVE_ENV}=YYYY-MM-DD in exporter/.env`);
  } else if (setup.goLive > now.today) {
    out.add('action', `go-live date ${setup.goLive} is after today — no per-day report is pulled until then; check that ${GO_LIVE_ENV} in exporter/.env is typed correctly`,
      `Go-live date ${setup.goLive} is in the future — no per-day reports are pulled until then; check ${GO_LIVE_ENV}`);
  } else out.add('ok', `go-live date ${setup.goLive}`);
  if (!setup.webhookExport) out.add('action', `the Discord webhook URL of the export side (${WEBHOOK_ENV_EXPORT} in exporter/.env) is not set — no daily summary or alerts on Discord`,
    `Discord webhook for the export side (${WEBHOOK_ENV_EXPORT}) is not set`);
  else out.add('ok', 'Discord webhook of the export side is set');
  if (!setup.webhookUpload) out.add('action', `the Discord webhook URL of the upload side (${WEBHOOK_ENV_UPLOAD} in exporter/.env) is not set — no upload alerts on Discord`,
    `Discord webhook for the upload side (${WEBHOOK_ENV_UPLOAD}) is not set`);
  else out.add('ok', 'Discord webhook of the upload side is set');
}

/**
 * ticket 06 ของ exporter-upload-to-uploader — แยกตัวเลขตามสถานะ ไม่ปนเป็นก้อนเดียว เพื่อให้รู้ว่าต้องทำอะไรต่อ:
 * รอส่ง/ว่าง = ปล่อยไว้เฉย ๆ (ไม่กระทบ verdict) · บล็อกเพราะ as_of ย้อนหลัง = ต้องคุยกับทีม uploader (action) ·
 * ค้างถาวร = ต้องดูสาเหตุ (problem — หนักสุดในสาม)
 *
 * ticket 13: `b.empty` ไม่ได้แปลว่า "ไม่ต้องส่ง" เสมอไปอีกแล้วตั้งแต่มีทางประกาศจริง (ticket 11) — อาจเป็นได้ทั้ง
 * flag ปิด/document_type ยัง resolve ไม่ได้ (จริง ๆ "ไม่ต้องส่ง" ตอนนี้) **หรือ** ลองส่งแล้วแต่ uploader ปฏิเสธ
 * ถาวร (400 — ลองแล้วแต่ไม่ผ่าน ไม่เหมือนกับ "ไม่ต้องส่ง" เสีย แต่ยังไม่มี state แยกให้บอกต่างจากกันได้ ณ จุดนี้ —
 * ช่องโหว่เดียวกับที่ไฟล์ rejected ก็ไม่มี state แยกเหมือนกัน) จึงใช้คำกลาง ๆ "ยังไม่ประกาศ" แทน
 */
function uploadBacklogSection(backlog: readonly UploadBacklogView[], out: SectionBuilder): void {
  for (const b of backlog) {
    const label = SITE_LABEL[b.site];
    if (b.pending === 0 && b.blocked === 0 && b.stuck === 0 && b.empty === 0) {
      out.add('ok', `${label}: no file waiting`);
      continue;
    }
    const parts: string[] = [];
    const levels: StatusLevel[] = [];
    const en: string[] = [];
    if (b.pending > 0) { parts.push(`waiting to be sent ${b.pending}`); levels.push('info'); }
    if (b.empty > 0) { parts.push(`empty, not announced ${b.empty}`); levels.push('info'); }
    if (b.blocked > 0) { parts.push(`blocked (as_of) ${b.blocked} — talk to the uploader team first if you really mean to send`); levels.push('action'); en.push(`${b.blocked} blocked (as_of in the past) — check with the uploader team first`); }
    if (b.stuck > 0) { parts.push(`stuck for good ${b.stuck} — see the cause in data/_upload/${b.site}.json`); levels.push('problem'); en.push(`${b.stuck} stuck for good — see data/_upload/${b.site}.json`); }
    const level = worst(levels);
    out.add(level, `${label}: ${parts.join(' · ')}`, level === 'action' || level === 'problem' ? `Upload ${label}: ${en.join(' · ')}` : undefined);
  }
}

export function buildStatus(
  snapshot: StoreSnapshot,
  at: Date,
  setup: StatusSetup,
  opts: { readonly windowDays?: number; readonly uploadBacklog?: readonly UploadBacklogView[]; /** ส่วนของ SARA (จาก `sites/sara/status.ts`) — ไม่ใส่ = ไม่มี: ข้อความ Discord ของ Site อื่นไม่รวม SARA */ readonly sara?: StatusSection } = {},
): StatusReport {
  const windowDays = opts.windowDays ?? 7;
  const clock = thaiClock(at);
  const now: Clock = { clock, today: formatISO(thaiToday(at)), due: lastDueDay(at), minutes: clock.hour * 60 + clock.minute };
  const { foodstoryScheduled } = setup;
  const hoteltime = siteView('hoteltime', 'auto', snapshot.hoteltime, setup.catalog.hoteltime, at, now, windowDays, setup.goLive, setup.rounds);
  // FoodStory that runs by itself uses the same rounds as HotelTime (ADR-0017) with its own day cut (midnight, so yesterday is due from 00:00) · a machine without the 2captcha key is pressed by hand: no rounds
  const foodstoryRounds = foodstoryScheduled ? FOODSTORY_ROUNDS : undefined;
  const foodstoryNow: Clock = foodstoryScheduled ? { ...now, due: lastDueDay(at, FOODSTORY_DUE_HOUR) } : now;
  const foodstory = siteView('foodstory', foodstoryScheduled ? 'auto' : 'manual', snapshot.foodstoryDaily, setup.catalog.foodstory, at, foodstoryNow, windowDays, setup.goLive, foodstoryRounds, foodstoryScheduled ? FOODSTORY_DUE_HOUR : undefined);
  const problems: string[] = [];
  const actions: string[] = [];
  const notes = { problems: [] as string[], actions: [] as string[] };
  const section = (title: string, fill: (out: SectionBuilder) => void): StatusSection => {
    const out = new SectionBuilder(problems, actions, notes);
    fill(out);
    return { title, lines: out.lines };
  };
  const sections = [
    section(`HotelTime ${hoteltimeTitle(setup.rounds ?? HOTELTIME_ROUNDS)} — per data day`, (out) => scheduledSiteSection(hoteltime, now, out)),
    section(`FoodStory daily ${foodstoryScheduled ? hoteltimeTitle(FOODSTORY_ROUNDS) : '(pressed by hand)'} — per data day`, (out) => foodstoryDailySection(foodstory, foodstoryNow, out)),
    section('FoodStory monthly', (out) => foodstoryMonthlySection(snapshot.foodstoryMonthly, now, out, foodstoryScheduled)),
    ...(opts.sara !== undefined ? [section(opts.sara.title, (out) => { for (const l of opts.sara!.lines) out.add(l.level, l.text); })] : []),
    section('Settings of this machine', (out) => setupSection(setup, now, out)),
    // ticket 06 ของ exporter-upload-to-uploader — ไม่ใส่ `opts.uploadBacklog` = ไม่มี section นี้เลย (เผื่อผู้เรียกเดิม
    // ที่ยังไม่พร้อมอ่านดิสก์ของขาอัปโหลด เช่นเทสต์เก่า)
    ...(opts.uploadBacklog !== undefined ? [section('Upload leg (uploader)', (out) => uploadBacklogSection(opts.uploadBacklog!, out))] : []),
  ];
  return {
    at: `${now.today} ${pad2(clock.hour)}:${pad2(clock.minute)}`,
    verdict: problems.length > 0 ? 'problem' : actions.length > 0 ? 'action' : 'ok',
    problems,
    actions,
    notes,
    sections,
    sites: [hoteltime, foodstory],
    setup: {
      goLive: setup.goLive, ...(setup.goLiveError !== undefined ? { goLiveError: setup.goLiveError } : {}),
      webhookExport: setup.webhookExport, webhookUpload: setup.webhookUpload, foodstoryScheduled,
    },
  };
}

const MARK: Readonly<Record<StatusLevel, string>> = { ok: '✔', info: '·', wait: '⏳', action: '⚠', problem: '✘' };

export function renderStatus(report: StatusReport): string {
  const out = [`exporter status — ${report.at} (Thai time)`];
  for (const s of report.sections) out.push('', s.title, ...s.lines.map((l) => `  ${MARK[l.level]} ${l.text}`));
  out.push('');
  // บรรทัดท้ายสุด = เรื่องที่หนักที่สุด (คนมักอ่านแค่บรรทัดสุดท้าย)
  if (report.verdict === 'ok') out.push('✅ All good — nothing to do');
  if (report.actions.length > 0) out.push(`⚠ ${report.actions.length} thing(s) to do (see ⚠ above)`);
  if (report.problems.length > 0) out.push(`✘ ${report.problems.length} problem(s) to look at — follow the messages above; if you cannot fix them yourself, send a screenshot of this screen to the administrator`);
  return `${out.join('\n')}\n`;
}

// ── อ่านคลังจริง ──

/** `exporter/data` — คำนวณจากที่อยู่ไฟล์นี้ ไม่ผ่าน config ของ Site (ไม่ต้องมี .env) */
export function defaultDataDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');
}

/**
 * ค่าตั้งที่ status ต้องรู้ — env ของ shell ชนะ `exporter/.env` (เหมือน dotenv ของ Site) · อ่านเฉพาะคีย์เหล่านี้ ไม่โหลดทั้งไฟล์เข้า env
 * (ไม่แตะรหัสผ่าน) · URL ของ webhook และคีย์ 2captcha คืนแค่ว่ามีหรือไม่ ไม่เคยคืนค่า
 */
export function readSetupValues(
  envFile: string, env: NodeJS.ProcessEnv = process.env,
): Pick<StatusSetup, 'goLive' | 'goLiveError' | 'webhookExport' | 'webhookUpload' | 'foodstoryScheduled' | 'rounds'> {
  const pick = envPicker(envFile, env);
  const goLive = parseGoLive(pick(GO_LIVE_ENV));
  const has = (key: string) => (pick(key) ?? '').trim() !== '';
  return {
    ...('error' in goLive ? { goLive: null, goLiveError: goLive.error } : { goLive: goLive.goLive }),
    webhookExport: has(WEBHOOK_ENV.export),
    webhookUpload: has(WEBHOOK_ENV.upload),
    foodstoryScheduled: has(TWOCAPTCHA_KEY_ENV),
    // รอบของ HotelTime ตายตัวในโค้ด (ADR-0017) — ไม่อ่านจาก .env แล้ว
    rounds: HOTELTIME_ROUNDS,
  };
}

/** URL ของ webhook สำหรับตัวส่ง (ใบ 08) ของ channel ที่ระบุ — ความลับ: ผู้เรียกห้ามพิมพ์/บันทึก ใช้ส่งอย่างเดียว · ไม่ได้ตั้ง = null */
export function readWebhookUrl(envFile: string, channel: WebhookChannel, env: NodeJS.ProcessEnv = process.env): string | null {
  const url = (envPicker(envFile, env)(WEBHOOK_ENV[channel]) ?? '').trim();
  return url === '' ? null : url;
}

/**
 * env ของ shell ชนะ `exporter/.env` (เหมือน dotenv ของ Site) — อ่านทีละคีย์ ไม่โหลดทั้งไฟล์เข้า env (เฉพาะทาง status/notify — รอบ export โหลดทั้งไฟล์
 * ผ่าน config ของ Site และกันความลับไม่ให้ถึงเบราว์เซอร์ด้วย `browserEnv`)
 */
function envPicker(envFile: string, env: NodeJS.ProcessEnv): (key: string) => string | undefined {
  const file = existsSync(envFile) ? parseDotenv(readFileSync(envFile)) : {};
  return (key) => (Object.prototype.hasOwnProperty.call(env, key) ? env[key] : file[key]);
}

const list = (dir: string) => readdir(dir).catch(() => [] as string[]);

/** `_run.json` ของโฟลเดอร์: ไม่มีไฟล์ = `running` · JSON เสีย/ไม่มี `reports` = `unreadable` (ไม่ให้ทั้งคำสั่งพังเพราะไฟล์เดียว) */
async function loadRecord(folder: string): Promise<RunRecord | RunState> {
  let text: string;
  try {
    text = await readFile(path.join(folder, '_run.json'), 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'running' : 'unreadable';
  }
  try {
    const record = JSON.parse(text) as RunRecord;
    return record && typeof record.reports === 'object' && record.reports !== null && Array.isArray(record.runs) ? record : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/** รวมสถานะรายใบจากหลายบันทึก (เรียงเก่า → ใหม่): ใบที่เคยผ่านที่ไหนก็ได้ = มีไฟล์แล้ว · ไม่เคยผ่านเลย = ล้ม (error ล่าสุด) */
function mergeCounts(records: readonly RunRecord[]): Counts {
  const everOk = new Set<string>();
  const latest = new Map<string, RunRecord['reports'][string]>();
  for (const r of records) {
    for (const [id, o] of Object.entries(r.reports)) {
      latest.set(id, o);
      if (o.status === 'ok' || (o.status === 'failed' && o.previousOk)) everOk.add(id);
    }
  }
  const failed: FailedReport[] = [];
  let fromEarlier = 0;
  for (const [id, o] of latest) {
    if (o.status === 'ok') continue;
    if (everOk.has(id)) fromEarlier++;
    else failed.push({ report: id, error: o.error });
  }
  return { passed: latest.size - failed.length, total: latest.size, failed, ...(fromEarlier ? { fromEarlier } : {}) };
}

export async function readDaily(dataDir: string, site: SiteId): Promise<Folder[]> {
  const root = path.join(dataDir, site, 'daily');
  const folders: Folder[] = [];
  for (const month of (await list(root)).filter((m) => /^\d{4}-\d{2}$/.test(m))) {
    for (const day of (await list(path.join(root, month))).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) {
      folders.push({ day, record: await loadRecord(path.join(root, month, day)) });
    }
  }
  return folders;
}

/** รายเดือน: หลายโฟลเดอร์ของเดือนเดียวกัน (ดึงซ้ำบางใบ/อีกวัน) รวมเป็นผลเดียว — ไม่ใช่โฟลเดอร์ล่าสุดโฟลเดอร์เดียว */
async function readMonthly(dataDir: string): Promise<MonthRun[]> {
  const root = path.join(dataDir, 'foodstory', 'monthly');
  const byPeriod = new Map<string, { records: { at: string; record: RunRecord }[]; unreadable: boolean }>();
  for (const name of (await list(root)).filter((n) => /^\d{4}-\d{2}(__\d{4}-\d{2}-\d{2})?$/.test(n))) {
    const record = await loadRecord(path.join(root, name));
    if (record === 'running') continue; // ยังดึงไม่จบ — ดูรอบถัดไป
    const entry = byPeriod.get(name.slice(0, 7)) ?? { records: [], unreadable: false };
    if (record === 'unreadable') entry.unreadable = true;
    else entry.records.push({ at: record.runs.at(-1)?.finishedAt ?? '', record });
    byPeriod.set(name.slice(0, 7), entry);
  }
  const runs: MonthRun[] = [];
  for (const [period, { records, unreadable }] of byPeriod) {
    const sorted = records.sort((a, b) => a.at.localeCompare(b.at));
    const lastAt = sorted.at(-1)?.at;
    const c = lastAt ? thaiClock(new Date(lastAt)) : null;
    const pulledOn = c ? formatISO(utcDate(c.year, c.month, c.day)) : '-';
    runs.push({ period, pulledOn, ...mergeCounts(sorted.map((s) => s.record)), ...(unreadable ? { state: 'unreadable' as const } : {}) });
  }
  return runs;
}

export async function readStoreSnapshot(dataDir: string): Promise<StoreSnapshot> {
  return {
    hoteltime: await readDaily(dataDir, 'hoteltime'),
    foodstoryDaily: await readDaily(dataDir, 'foodstory'),
    foodstoryMonthly: await readMonthly(dataDir),
  };
}
