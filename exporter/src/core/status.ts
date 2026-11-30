import { existsSync, readFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseDotenv } from 'dotenv';
import { addDaysISO, formatISO, utcDate } from './order.ts';
import { SITE_LABEL } from './placement.ts';
import {
  CATCH_UP_CAP_DAYS, GO_LIVE_ENV, LOOKAHEAD_REPORT_ID, PERIOD_CLOSE_SUFFIX, PERIOD_CLOSE_WINDOW_DAYS, isDone, lastDueDay, parseGoLive, parseRefreshId, parseRoundId, parseRounds, ROUND_HOURS, ROUND_WINDOW, roundId, type RoundHour, SNAPSHOT_SLOTS, periodCloseRetryUntil, planDailyRun, refreshId, slotRefreshId,
  stateKey, storeStateFrom, type DayStatus, type PlannedItem, type PlannedReport,
} from './run-planner.ts';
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
 * - Site ที่รันเองตามเวลา (Windmill 12:00 + เก็บตก 15:00/18:00 — HotelTime เสมอ, FoodStory เมื่อเครื่องมีคีย์ 2captcha): เมื่อวานยังไม่ได้ดึงหลัง
 *   15:00 / ล้มหลัง 18:30 = ปัญหา (ก่อนนั้น = รอ) · วันก่อนหน้าที่ขาด/ล้ม = ปัญหา (รอบไหนก็เติมเองได้ — ยังขาดแปลว่ารอบไม่ได้รันหรือล้มซ้ำ) ·
 *   รายงาน snapshot ของวันนี้เหมือนเมื่อวาน
 * - FoodStory คนกด (เครื่องที่ไม่มีคีย์ 2captcha): ยังไม่ได้ดึง / รายงาน snapshot ของวันนี้ยังไม่ได้ถ่าย = สิ่งที่ต้องทำบรรทัดเดียว "กด" (บอกว่าไม่ได้กด
 *   มากี่วัน) · ล้ม = ปัญหา
 * - รายงาน snapshot ของวันที่ผ่านไปแล้วที่หาย = บอกว่าหายถาวร เติมไม่ได้ (ไม่ใช่ปัญหา — ไม่มีอะไรให้ทำ · user story 30)
 * - วันก่อน **วันเริ่มใช้งาน** (หรือก่อนวันแรกที่มีผลแบบใหม่ ถ้ายังไม่ได้ตั้ง) ไม่นับว่าขาด · โฟลเดอร์ของรอบรูปแบบเดิมแสดงเป็นประวัติ
 * - วันขาดเกินที่รอบเดียวเติมได้ / ยังไม่ตั้ง (หรือตั้งผิด) วันเริ่มใช้งาน / ยังไม่ตั้ง URL ของ webhook = สิ่งที่ต้องทำ · `_run.json` อ่านไม่ได้ = ปัญหาเสมอ
 * - snapshot ปิดงวด: แบบเดียวกับรายงานตามวัน (HotelTime รอถึง 18:30 ของวันแรกของงวดถัดไป) · พ้นช่วงลองซ้ำ = ปัญหา "หายถาวร" (เจ้าของเลือก 2026-10-14)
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
export const ROUNDS_ENV = 'HOTELTIME_ROUNDS';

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
  /** รอบดึงของ HotelTime ที่เปิดอยู่ (`HOTELTIME_ROUNDS`) — ไม่ใส่ = ไม่ตรวจว่ารอบไหนไม่มีผล */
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
  readonly site: 'hoteltime' | 'foodstory';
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
// เวลาของ Site ที่รันเองตามเวลา (HotelTime เสมอ, FoodStory เมื่อมีคีย์ — schedule เดียวกันใน windmill/setup.mjs)
const SCHEDULED_NOON_DEADLINE_MIN = 15 * 60; // รอบเที่ยงใช้ไม่ถึง 15 นาที (เพดาน 3 วัน) — 15:00 แล้วยังไม่มี = รอบเที่ยงไม่ได้รัน
/** รอบเก็บตกสุดท้าย 18:00 — หลัง 18:30 ยังล้ม = ปัญหา · การแจ้ง Discord ของรอบที่จบหลัง 18:00 ประเมินที่เวลานี้ (notify.ts) */
export const SCHEDULED_CATCHUP_DONE_MIN = 18 * 60 + 30;
const SCHEDULE = '12:00 · เก็บตก 15:00/18:00';
const SCHEDULED_TITLE = `(รันเองทุกวัน ${SCHEDULE})`;
const RETRY_BY_HAND = 'ดับเบิลคลิกใหม่ ถ้ายังล้มแจ้งผู้ดูแลระบบ';
const MONTHLY_DUE_DAY = 5;
const NAMES_SHOWN = 6;

const pad2 = (n: number) => String(n).padStart(2, '0');
const SEVERITY: readonly StatusLevel[] = ['ok', 'info', 'wait', 'action', 'problem'];
const worst = (levels: readonly StatusLevel[]): StatusLevel =>
  levels.reduce((a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a), 'ok' as StatusLevel);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

function names(ids: readonly string[]): string {
  const more = ids.length > NAMES_SHOWN ? ` และอีก ${ids.length - NAMES_SHOWN}` : '';
  return `${ids.slice(0, NAMES_SHOWN).join(', ')}${more}`;
}
function failSummary(failed: readonly FailedReport[]): string {
  return `${names(failed.map((f) => f.report))} — ${failed[0]?.error.split('\n')[0] ?? ''}`;
}
const counted = (r: Counts) => `${r.passed}/${r.total}${r.fromEarlier ? ` (ใช้ไฟล์รอบก่อน ${r.fromEarlier} ใบ)` : ''}`;

type Clock = { readonly clock: ThaiClock; readonly today: string; readonly due: string; readonly minutes: number };
/** รันเองตามเวลา (HotelTime เสมอ · FoodStory เมื่อมีคีย์ 2captcha) · รอคนกด (FoodStory ที่ไม่มีคีย์) */
export type Mode = 'auto' | 'manual';

// ── ระดับของแต่ละเรื่อง (กติกาที่หัวไฟล์) ──

function perDayLevel(v: PerDayView, day: string, mode: Mode, now: Clock): Judged {
  if (v.failed.length === 0 && v.notFetched.length === 0) return { level: 'ok', note: '' };
  if (mode === 'manual') {
    return v.failed.length > 0
      ? { level: 'problem', note: RETRY_BY_HAND }
      : { level: 'info', note: 'กดครั้งถัดไปเติมให้' };
  }
  if (day === now.due) {
    if (v.notFetched.length > 0) {
      return now.minutes < SCHEDULED_NOON_DEADLINE_MIN
        ? { level: 'wait', note: 'รอรอบเที่ยง (12:00)' }
        : { level: 'problem', note: `รอบเที่ยงไม่ได้ดึง — ดู Windmill ที่ ${WINDMILL_RUNS}` };
    }
    return now.minutes < SCHEDULED_CATCHUP_DONE_MIN
      ? { level: 'wait', note: 'รอรอบเก็บตก 15:00/18:00' }
      : { level: 'problem', note: 'ยังล้มหลังรอบเก็บตก — ดู _summary.txt ของวันนั้น' };
  }
  return v.notFetched.length > 0
    ? { level: 'problem', note: `รอบถัดไปเติมเอง (ไม่เกิน ${CATCH_UP_CAP_DAYS} วันต่อรอบ) — ถ้ายังขาดดู Windmill ที่ ${WINDMILL_RUNS}` }
    : { level: 'problem', note: 'รอบถัดไปลองซ้ำเอง — ถ้ายังล้มดู _summary.txt ของวันนั้น' };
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

function pictureLevel(v: PictureView, day: string, mode: Mode, now: Clock): Judged {
  if (v.failed.length === 0 && v.missing.length === 0) {
    if (v.refreshFailed.length > 0 && day === now.today) {
      const onlyExtra = v.refreshFailed.every((f) => retakeInfo(f.report)?.slot != null);
      return { level: 'info', note: onlyExtra ? 'ถ่ายซ้ำรอบเสริมล้ม — ใช้ฉบับก่อนหน้าอยู่ ไม่ถือเป็นปัญหา' : 'ถ่ายซ้ำรอบเย็นล้ม — ใช้ฉบับรอบเที่ยงอยู่ ไม่ถือเป็นปัญหา' };
    }
    return { level: 'ok', note: '' };
  }
  if (day < now.today) return { level: 'info', note: '' };
  if (mode === 'manual') {
    return v.failed.length > 0 ? { level: 'problem', note: 'ดับเบิลคลิกใหม่ — รายงาน snapshot ของวันนี้ถ่ายได้ถึงสิ้นวัน' } : { level: 'info', note: '' };
  }
  if (v.missing.length > 0 && now.minutes < SCHEDULED_NOON_DEADLINE_MIN) return { level: 'wait', note: 'รอรอบเที่ยง (12:00)' };
  if (v.missing.length === 0 && now.minutes < SCHEDULED_CATCHUP_DONE_MIN) return { level: 'wait', note: 'รอรอบเก็บตก 15:00/18:00' };
  return { level: 'problem', note: `ถ้าไม่ได้ภายในวันนี้จะหายถาวร — ดู Windmill ที่ ${WINDMILL_RUNS}` };
}

/**
 * รอบที่ไม่มีผลเลย — ปัญหาเมื่อเป็นของเมื่อวาน/วันนี้ (ยังตามสาเหตุและแก้ได้ก่อนรอบถัดไปหาย) · เก่ากว่านั้นบอกเฉย ๆ ว่าเติมไม่ได้ (snapshot ย้อนถ่ายไม่ได้)
 * รอบที่ไม่ถูกสั่งรันเลยไม่ทิ้งร่องรอย (รอบออกทันทีโดยไม่เขียน `_run.json`) — จึงตรวจจากการ "ไม่มีผล" ของรอบที่ควรมี
 */
function missedRoundsLevel(day: string, now: Clock): Judged {
  // ชื่อรอบอยู่ในบรรทัดของวันแล้ว (picturePart) — note บอกแค่ความหมายและทางไปต่อ ไม่เบิ้ลรายชื่อ
  return day >= addDaysISO(now.today, -1)
    ? { level: 'problem', note: `รอบที่ควรรันไม่มีผล (ไม่ได้รัน หรือตายก่อนบันทึก) — ดู Windmill ที่ ${WINDMILL_RUNS} และ HOTELTIME_ROUNDS` }
    : { level: 'info', note: 'รอบที่ไม่มีผลย้อนถ่ายไม่ได้' };
}

function dayLevel(d: Omit<DayView, keyof Judged>, mode: Mode, now: Clock): Judged {
  if (d.state === 'unreadable') return { level: 'problem', note: '_run.json อ่านไม่ได้ (ไฟล์เสีย) — ถ่ายรูปหน้าจอนี้ส่งผู้ดูแลระบบ' };
  if (d.state === 'running') {
    if (d.day >= now.due) {
      return { level: 'wait', note: `กำลังรัน (เริ่มแล้ว ยังไม่จบ)${mode === 'manual' ? ' — ถ้าไม่มีหน้าต่างไหนรันอยู่ ให้ดับเบิลคลิกใหม่' : ''}` };
    }
    return { level: 'problem', note: `รอบไม่จบ (ไม่มีบันทึกผล) — ${mode === 'auto' ? `ดู Windmill ที่ ${WINDMILL_RUNS}` : 'ดับเบิลคลิกใหม่'}` };
  }
  const parts = [
    ...(d.perDay !== null ? [perDayLevel(d.perDay, d.day, mode, now)] : []),
    ...(d.pictures !== null ? [pictureLevel(d.pictures, d.day, mode, now)] : []),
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
export function closeLevel(c: Omit<CloseView, keyof Judged>, mode: Mode, now: Clock): Judged {
  if (c.failed.length === 0 && c.missing.length === 0) return { level: 'ok', note: '' };
  if (now.today > c.retryUntil) return { level: 'problem', note: `หายถาวร — พ้นช่วงลองซ้ำ (ถึง ${c.retryUntil}) แล้ว` };
  const untried = c.failed.length === 0 && c.ok === 0;
  if (mode === 'manual') {
    return untried ? { level: 'info', note: `กดครั้งถัดไปถ่ายให้ (ได้ถึง ${c.retryUntil})`, waitsForPress: true } : { level: 'problem', note: `กดซ้ำได้ถึง ${c.retryUntil} พ้นแล้วหายถาวร` };
  }
  if (now.today === addDaysISO(c.periodEnd, 1)) {
    if (untried && now.minutes < SCHEDULED_NOON_DEADLINE_MIN) return { level: 'wait', note: 'รอรอบเที่ยง (12:00)' };
    if (now.minutes < SCHEDULED_CATCHUP_DONE_MIN) return { level: 'wait', note: 'รอรอบเก็บตก 15:00/18:00' };
  }
  return { level: 'problem', note: `รอบรายวันลองซ้ำเองถึง ${c.retryUntil} พ้นแล้วหายถาวร — ถ้ายังล้มดู _summary.txt ของวันนั้น` };
}

// ── มุมมองต่อ Site (ข้อมูลล้วน + ระดับ — ใช้ทั้งสรุปบนจอและ JSON ของใบ 08) ──

function siteView(
  site: SiteView['site'], mode: Mode, folders: readonly Folder[], catalog: readonly PlannedReport[], at: Date, now: Clock, windowDays: number,
  goLive: string | null, rounds?: readonly RoundHour[],
): SiteView {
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
        pictures = { total: pictureIds.length, taken: s.data + s.empty.length, empty: s.empty, failed: [...s.failed, ...wholeFailed], missing: s.notDone, refreshFailed: partlyFailed, ...(roundInfo ?? {}) };
      }
      const record = recordOf.get(day);
      const legacy = perDay === null && day <= now.due && record !== undefined && Object.keys(record.reports).some((id) => perDayIds.includes(id));
      if (perDay !== null || pictures !== null || legacy) view = { day, legacy, perDay, pictures };
    }
    if (view !== null) days.push({ ...view, ...dayLevel(view, mode, now) });
  }

  const plan = planDailyRun({ now: at, reports: catalog, state: rawState, goLive });
  // an extra snapshot round (ADR-0013) records only `@refresh-<HH>` ids — it must not make a day look like "the noon round ran"
  const slotOnly = (r: { readonly reports: readonly string[] }) => r.reports.length > 0 && r.reports.every((id) => parseRefreshId(id)?.slot != null);
  const lastRunDay = readable.flatMap((f) => f.record.runs.filter((r) => !slotOnly(r)).map((r) => thaiDateOf(r.startedAt) ?? '')).sort().at(-1) || null;
  const closes = closesOf(readable, catalog, rawState, plan.periodCloses, now.today, windowDays).map((c) => ({ ...c, ...closeLevel(c, mode, now) }));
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
      }, mode, now)),
    })),
    closes: closes.map((c) => (!hasLoginFailure(c.failed) ? c : { ...c, ...excusingLogin(closeLevel({ ...c, failed: withoutLogin(c.failed) }, mode, now)) })),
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
          : { state: 'failed', at, round: parsed.round, error: o.error.split('\n')[0] ?? '' },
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
    `${r.rows === 0 ? 'ว่าง (0 แถว)' : `${r.rows} แถว`} · ช่วง ${r.range.from} ถึง ${r.range.to} · ได้เมื่อ ${r.at} (รอบ ${r.round})`;
  if (l.latest.state === 'ok') {
    out.add('info', `รายงานล่วงหน้า ${LOOKAHEAD_REPORT_ID}  ${okText(l.latest)}`);
    return;
  }
  const last = l.lastOk === null ? 'ยังไม่เคยสำเร็จ' : `ครั้งล่าสุดที่สำเร็จ: ${okText(l.lastOk)}`;
  out.add('info', `รายงานล่วงหน้า ${LOOKAHEAD_REPORT_ID}  ล้มเมื่อ ${l.latest.at} (รอบ ${l.latest.round}) — ${l.latest.error} · ${last} · รอบถัดไปถ่ายใหม่เอง ไม่นับเป็นวันที่ไม่ครบ`);
}

const hasLoginFailure = (failed: readonly FailedReport[]) => failed.some((f) => isLoginFailureReason(f.error));
/** ระดับของวัน/งวดเมื่อไม่นับผลที่ล้มเพราะ login — ไม่เหลือเรื่องอื่น = info (ยังมีผลล้ม แต่บรรทัด login ด้านล่างเล่าแล้ว) */
function excusingLogin(rest: Judged): Judged {
  return rest.level === 'ok' ? { level: 'info', note: 'ล้มเพราะ login — ดูบรรทัดสรุปด้านล่าง' } : rest;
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
  return (other.length > 0 ? ` · ล้ม ${other.length} (${failSummary(other)})` : '')
    + (dns > 0 ? ` · ล้มเพราะ DNS ${dns}` : '')
    + (network > 0 ? ` · ล้มเพราะเครือข่าย ${network}` : '')
    + (login > 0 ? ` · ล้มเพราะ login ${login}` : '');
}

function perDayPart(v: PerDayView): string {
  return (
    `ตามวัน ${v.total}: มีข้อมูล ${v.data}` +
    (v.empty.length > 0 ? ` · ว่าง ${v.empty.length} (${names(v.empty)})` : '') +
    failedParts(v.failed) +
    (v.notFetched.length > 0 ? ` · ยังไม่ได้ดึง ${v.notFetched.length} (${names(v.notFetched)})` : '')
  );
}
function picturePart(v: PictureView, lost: boolean): string {
  const refresh = ['', ...SNAPSHOT_SLOTS, ...ROUND_HOURS.filter((h) => h !== '23')].map((slot) => {
    const failed = v.refreshFailed.filter((f) => (retakeInfo(f.report)?.slot ?? '') === slot);
    return failed.length > 0 ? ` · ${slot === '' ? 'ถ่ายซ้ำรอบเย็นล้ม' : `ถ่ายซ้ำรอบ ${slot}:00 ล้ม`} ${failed.length} (${names(failed.map((f) => baseOfRefresh(f.report)))})` : '';
  }).join('');
  const missedRounds = v.roundsMissed ?? [];
  const ranText = (v.roundsRan ?? []).length > 0 ? ` · มีผลรอบ ${(v.roundsRan ?? []).map((h) => `${h}`).join(', ')}` : '';
  const missedText = missedRounds.length > 0 ? ` · รอบ ${missedRounds.join(', ')} ไม่มีผล` : '';
  if (v.failed.length === 0 && v.missing.length === 0) return `snapshot ครบ ${v.taken}/${v.total}${refresh}${missedText}`;
  // ทั้งชุดไม่มีเพราะรอบ 23:00 (ฉบับสิ้นวัน) ไม่รัน แต่รอบอื่นของวันมีผล — บอกให้ชัดแทนไล่ชื่อรายงาน 0/N ให้ดูเหมือนไม่มีข้อมูลเลย
  if (v.failed.length === 0 && v.taken === 0 && missedRounds.includes('23') && ranText !== '') {
    return `snapshot ฉบับสิ้นวัน (รอบ 23:00) ไม่มี${ranText}${missedText.replace(' · รอบ', ' ·')}${lost ? ' — ฉบับสิ้นวันหายถาวร' : ''}`;
  }
  return (
    `snapshot ได้ ${v.taken}/${v.total}` +
    failedParts(v.failed) +
    (v.missing.length > 0 ? ` · ยังไม่ได้ถ่าย ${v.missing.length} (${names(v.missing)})` : '') +
    refresh + missedText +
    (lost ? ' — หายถาวร เติมไม่ได้' : '')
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
  if (day === now.today) return `วันนี้ ${day}`;
  if (day === addDaysISO(now.today, -1)) return `เมื่อวาน ${day}`;
  return day;
}

function siteLines(view: SiteView, now: Clock, out: SectionBuilder): void {
  for (const d of view.days) {
    const parts = d.state !== undefined
      ? []
      : [
          ...(d.legacy ? ['ตามวัน: รอบรูปแบบเดิม (ช่วงเหลื่อม 3 วัน) — เก็บไว้เป็นประวัติ ไม่นับสถานะ'] : []),
          ...(d.perDay !== null ? [perDayPart(d.perDay)] : []),
          ...(d.pictures !== null ? [picturePart(d.pictures, d.day < now.today)] : []),
        ];
    out.add(d.level, `${dayLabel(d.day, now)}  ${[parts.join(' · '), d.note].filter((x) => x !== '').join(' — ')}`);
  }
  for (const c of view.closes) {
    const label = c.period === 'year' ? `snapshot ปิดงวดปี ${c.periodEnd.slice(0, 4)}` : `snapshot ปิดงวดเดือน ${c.periodEnd.slice(0, 7)}`;
    const bad = [...c.failed.filter((f) => !isLoginFailureReason(f.error)), ...c.missing.map((report) => ({ report, error: 'ยังไม่ได้ถ่าย' }))];
    const login = c.failed.length + c.missing.length - bad.length;
    const body = bad.length + login === 0 ? `ครบ ${c.ok}/${c.total}`
      : `ได้ ${c.ok}/${c.total}${bad.length > 0 ? ` · ไม่ได้ ${bad.length} (${failSummary(bad)})` : ''}${login > 0 ? ` · ล้มเพราะ login ${login}` : ''}`;
    out.add(c.level, `${label}  ${body}${c.note ? ` — ${c.note}` : ''}`);
  }
}

/** Site ที่รันเองตามเวลาบน Windmill — HotelTime เสมอ, FoodStory เมื่อมีคีย์ 2captcha (ไม่มีคำของ "พนักงานกด" เลย) */
function scheduledSiteSection(view: SiteView, now: Clock, out: SectionBuilder): void {
  const name = SITE_LABEL[view.site];
  if (view.lastRunDay === null && view.days.every((d) => d.state === undefined)) {
    out.add('problem', `ยังไม่เคยมีรอบ ${name} เลย — เช็คว่าเปิด Windmill และตั้งค่าแล้ว (node windmill/setup.mjs) แล้วดู Windmill ที่ ${WINDMILL_RUNS}`,
      `No ${name} run has ever been recorded — check that Windmill is running and set up (node windmill/setup.mjs)`);
    return;
  }
  siteLines(view, now, out);
  lookaheadLine(view, out);
  if (view.backlogDays > 0) {
    // FoodStory ไม่มี --date (ดึงวันเดียวแยก) — บอกทางเร่งเฉพาะ HotelTime
    out.add('action', `${name} ขาดอีก ${view.backlogDays} วันของข้อมูล เกินที่รอบเดียวเติมได้ (${CATCH_UP_CAP_DAYS}) — รอบ Windmill ถัดไปเติมต่อเอง ` +
      `(วันละ 3 รอบ)${view.site === 'hoteltime' ? ' ถ้าต้องการเร็วกว่านั้นสั่ง --date ทีละวัน' : ''}`,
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
  const [th, en] = view.mode === 'auto'
    ? [`รอบถัดไป (${SCHEDULE}) ลองใหม่เอง — ถ้ายังล้มดู Windmill ที่ ${WINDMILL_RUNS} และยอดเงิน 2captcha`,
      'the next run (12:00 · catch-up 15:00/18:00) retries by itself — if it keeps failing check Windmill and the 2captcha balance']
    : [RETRY_BY_HAND, 'double-click again — if it keeps failing tell the admin'];
  out.add(f.level, `${name} login ไม่สำเร็จ — ${detail} — ${th}`, `${name} login failed — ${detail} — ${en}`);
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
    const when = since === null ? 'ยังไม่เคยกด FoodStory เลย'
      : since >= 2 ? `FoodStory ไม่ได้กดมา ${since} วัน (ครั้งล่าสุด ${view.lastRunDay})`
      : since === 1 ? 'FoodStory ยังไม่ได้กดวันนี้'
      : notFetched ? 'FoodStory กดวันนี้แล้วแต่ยังมีวันที่ขาด'
      : 'FoodStory กดวันนี้แล้วแต่รายงาน snapshot/snapshot ปิดงวดยังไม่ครบ';
    out.add('action', `${when} — ดับเบิลคลิก "Exporter - FoodStory Daily" บน Desktop แล้วกด captcha (กดครั้งเดียวได้วันที่ขาดไม่เกิน ${CATCH_UP_CAP_DAYS} วัน ` +
      '+ รายงาน snapshot ของวันนี้)',
      `${whenEn} — double-click "Exporter - FoodStory Daily" on the Desktop and solve the captcha`);
  }
  if (view.backlogDays > 0) {
    out.add('action', `FoodStory ขาดอีก ${view.backlogDays} วันของข้อมูล เกินที่กดครั้งเดียวเติมได้ (${CATCH_UP_CAP_DAYS}) — กดซ้ำได้เลย ครั้งละ ${CATCH_UP_CAP_DAYS} วัน`,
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
  const [byHandTh, byHandEn, rerunEn] = scheduled ? ['', '', ''] : [' --headful (ต้องกด captcha)', ' --headful (captcha needed)', ' with --headful'];
  const command = `ในโฟลเดอร์ exporter รัน: ${cli}${byHandTh}`;
  if (!run) {
    if (now.clock.day > MONTHLY_DUE_DAY) out.add('action', `ยังไม่ได้ดึงรายเดือนของ ${period} — ${command}`,
      `Monthly FoodStory reports for ${period} not pulled yet — run on the machine: ${cli}${byHandEn}`);
    else out.add('info', `ยังไม่ได้ดึงรายเดือนของ ${period} — ควรดึงภายในวันที่ ${MONTHLY_DUE_DAY}`);
  } else if (run.state === 'unreadable') {
    out.add('problem', `_run.json ของรายเดือน ${period} อ่านไม่ได้ (ไฟล์เสีย) — ถ่ายรูปหน้าจอนี้ส่งผู้ดูแลระบบ`,
      `Monthly _run.json for ${period} is unreadable (corrupt file)`);
  } else if (run.failed.length > 0) {
    out.add('problem', `${period} มี ${run.failed.length} ใบที่ยังไม่เคยดึงสำเร็จ: ${failSummary(run.failed)} — ${command}`,
      `Monthly ${period}: ${run.failed.length} reports never pulled successfully (${names(run.failed.map((f) => f.report))}) — rerun the monthly pull${rerunEn}`);
  } else {
    out.add('ok', `${period}  ${counted(run)} (ดึงล่าสุด ${run.pulledOn})`);
  }
}

function setupSection(setup: StatusSetup, now: Clock, out: SectionBuilder): void {
  if (setup.goLiveError !== undefined) out.add('action', `${setup.goLiveError} — แก้ใน exporter/.env`, `${GO_LIVE_ENV} in exporter/.env is invalid — fix it`);
  else if (setup.goLive === null) {
    out.add('action', `ยังไม่ได้ตั้งวันเริ่มใช้งาน — ระบบไม่เติมวันที่ขาด (ดึงแค่เมื่อวาน) · ตั้ง ${GO_LIVE_ENV}=YYYY-MM-DD ใน exporter/.env ` +
      'เป็นวันแรกที่ต้องมีข้อมูลครบ',
      `Go-live date not set — missing days are not back-filled (only yesterday is pulled). Set ${GO_LIVE_ENV}=YYYY-MM-DD in exporter/.env`);
  } else if (setup.goLive > now.today) {
    out.add('action', `วันเริ่มใช้งาน ${setup.goLive} อยู่หลังวันนี้ — ยังไม่ดึงรายงานตามวันเลยจนถึงวันนั้น ตรวจ ${GO_LIVE_ENV} ใน exporter/.env ว่าพิมพ์ถูก`,
      `Go-live date ${setup.goLive} is in the future — no per-day reports are pulled until then; check ${GO_LIVE_ENV}`);
  } else out.add('ok', `วันเริ่มใช้งาน ${setup.goLive}`);
  if (!setup.webhookExport) out.add('action', `ยังไม่ได้ตั้ง URL ของ Discord webhook ขา export (${WEBHOOK_ENV_EXPORT} ใน exporter/.env) — ไม่มีสรุปรายวัน/แจ้งเตือนทาง Discord`,
    `Discord webhook for the export side (${WEBHOOK_ENV_EXPORT}) is not set`);
  else out.add('ok', 'ตั้ง Discord webhook ขา export แล้ว');
  if (!setup.webhookUpload) out.add('action', `ยังไม่ได้ตั้ง URL ของ Discord webhook ขา upload (${WEBHOOK_ENV_UPLOAD} ใน exporter/.env) — ไม่มีแจ้งเตือนขาอัปโหลดทาง Discord`,
    `Discord webhook for the upload side (${WEBHOOK_ENV_UPLOAD}) is not set`);
  else out.add('ok', 'ตั้ง Discord webhook ขา upload แล้ว');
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
      out.add('ok', `${label}: ไม่มีไฟล์ค้าง`);
      continue;
    }
    const parts: string[] = [];
    const levels: StatusLevel[] = [];
    const en: string[] = [];
    if (b.pending > 0) { parts.push(`รอส่ง ${b.pending}`); levels.push('info'); }
    if (b.empty > 0) { parts.push(`ว่าง-ยังไม่ประกาศ ${b.empty}`); levels.push('info'); }
    if (b.blocked > 0) { parts.push(`บล็อก(as_of) ${b.blocked} — คุยกับทีม uploader ก่อนถ้าตั้งใจส่งจริง`); levels.push('action'); en.push(`${b.blocked} blocked (as_of in the past) — check with the uploader team first`); }
    if (b.stuck > 0) { parts.push(`ค้างถาวร ${b.stuck} — ดูสาเหตุที่ data/_upload/${b.site}.json`); levels.push('problem'); en.push(`${b.stuck} stuck for good — see data/_upload/${b.site}.json`); }
    const level = worst(levels);
    out.add(level, `${label}: ${parts.join(' · ')}`, level === 'action' || level === 'problem' ? `Upload ${label}: ${en.join(' · ')}` : undefined);
  }
}

export function buildStatus(
  snapshot: StoreSnapshot,
  at: Date,
  setup: StatusSetup,
  opts: { readonly windowDays?: number; readonly uploadBacklog?: readonly UploadBacklogView[] } = {},
): StatusReport {
  const windowDays = opts.windowDays ?? 7;
  const clock = thaiClock(at);
  const now: Clock = { clock, today: formatISO(thaiToday(at)), due: lastDueDay(at), minutes: clock.hour * 60 + clock.minute };
  const { foodstoryScheduled } = setup;
  const hoteltime = siteView('hoteltime', 'auto', snapshot.hoteltime, setup.catalog.hoteltime, at, now, windowDays, setup.goLive, setup.rounds);
  const foodstory = siteView('foodstory', foodstoryScheduled ? 'auto' : 'manual', snapshot.foodstoryDaily, setup.catalog.foodstory, at, now, windowDays, setup.goLive);
  const problems: string[] = [];
  const actions: string[] = [];
  const notes = { problems: [] as string[], actions: [] as string[] };
  const section = (title: string, fill: (out: SectionBuilder) => void): StatusSection => {
    const out = new SectionBuilder(problems, actions, notes);
    fill(out);
    return { title, lines: out.lines };
  };
  const sections = [
    section(`HotelTime ${SCHEDULED_TITLE} — ต่อวันของข้อมูล`, (out) => scheduledSiteSection(hoteltime, now, out)),
    section(`FoodStory รายวัน ${foodstoryScheduled ? SCHEDULED_TITLE : '(พนักงานกด)'} — ต่อวันของข้อมูล`, (out) => foodstoryDailySection(foodstory, now, out)),
    section('FoodStory รายเดือน', (out) => foodstoryMonthlySection(snapshot.foodstoryMonthly, now, out, foodstoryScheduled)),
    section('ค่าตั้งของเครื่องนี้', (out) => setupSection(setup, now, out)),
    // ticket 06 ของ exporter-upload-to-uploader — ไม่ใส่ `opts.uploadBacklog` = ไม่มี section นี้เลย (เผื่อผู้เรียกเดิม
    // ที่ยังไม่พร้อมอ่านดิสก์ของขาอัปโหลด เช่นเทสต์เก่า)
    ...(opts.uploadBacklog !== undefined ? [section('ขาอัปโหลด (uploader)', (out) => uploadBacklogSection(opts.uploadBacklog!, out))] : []),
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
  const out = [`exporter status — ${report.at} (เวลาไทย)`];
  for (const s of report.sections) out.push('', s.title, ...s.lines.map((l) => `  ${MARK[l.level]} ${l.text}`));
  out.push('');
  // บรรทัดท้ายสุด = เรื่องที่หนักที่สุด (คนมักอ่านแค่บรรทัดสุดท้าย)
  if (report.verdict === 'ok') out.push('✅ ปกติ — ไม่ต้องทำอะไร');
  if (report.actions.length > 0) out.push(`⚠ มีสิ่งที่ต้องทำ ${report.actions.length} อย่าง (ดู ⚠ ด้านบน)`);
  if (report.problems.length > 0) out.push(`✘ ต้องดู ${report.problems.length} เรื่อง — ทำตามข้อความด้านบน ถ้าแก้เองไม่ได้ถ่ายรูปหน้าจอนี้ส่งผู้ดูแลระบบ`);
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
    // ค่าผิดรูปแบบ = ไม่ตรวจ (รอบ export เองจะโวยเรื่องนี้อยู่แล้ว) · ไม่ตั้ง = ค่าเริ่ม 08,12,16,20,23
    ...(() => { const r = parseRounds(pick(ROUNDS_ENV)); return 'rounds' in r ? { rounds: r.rounds } : {}; })(),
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

async function readDaily(dataDir: string, site: 'hoteltime' | 'foodstory'): Promise<Folder[]> {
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
