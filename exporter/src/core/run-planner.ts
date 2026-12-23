import { addDaysISO, formatISO, parseISODate } from './order.ts';
import { classifyFailure, isLoginFailureReason } from './failure-kind.ts';
import type { ReportFamily } from './raw-manifest.ts';
import type { RunRecord, SkippedReport } from './run-record.ts';
import { thaiClock, thaiDateOf, thaiToday } from './thai-time.ts';
import { SITE_IDS, SITE_LABEL, type SiteId } from './placement.ts';
import ROUNDS_FILE from './rounds.json' with { type: 'json' };

/**
 * ตัววางแผนรอบรายวัน (ADR-0008) — ตอบว่า "รอบนี้ต้องทำอะไร" จากภาพรวมของที่เก็บข้อมูลอย่างเดียว ไม่แตะเบราว์เซอร์และไม่แตะดิสก์
 *
 * กติกาทั้งหมดของรอบรายวัน รอบเก็บตก และ (ใบ 04) การเติมวันที่ขาด อยู่ที่นี่ที่เดียว · รู้จักรายงานแค่ id กับตระกูล ไม่ผูก Site —
 * ตอนนี้ HotelTime ใช้ FoodStory ย้ายมาใช้ในใบ 06 (ADR-0009)
 * · วันทุกวันเป็นวันตามปฏิทินไทย (ISO `YYYY-MM-DD`)
 */

/** งวดของ **รายงาน snapshot** สำหรับ **snapshot ปิดงวด** (ใบ 05) — `none` = snapshot ณ ขณะนั้น พยากรณ์ หรือช่วงเลื่อน ไม่มีงวดให้ปิด */
export type ReportPeriod = 'month' | 'year' | 'none';

export type PlannedReport = {
  readonly id: string;
  readonly family: ReportFamily;
  /** ไม่ใส่ = ไม่มี snapshot ปิดงวด (รายงานตามวัน) */
  readonly period?: ReportPeriod;
  /**
   * ถ่าย snapshot ซ้ำอีกครั้งตั้งแต่ชั่วโมงนี้ (เวลาไทย) ของวัน แม้ snapshot ของวันนี้สำเร็จไปแล้ว (ADR-0011) — Site เป็นฝ่ายตั้ง (HotelTime ตั้งให้ทุก snapshot ใน
   * `toPlanned`) · ใช้ได้กับรายงาน snapshot เท่านั้น · ไม่ใส่ = ถ่ายวันละครั้งตามเดิม (รายงานตามวัน, FoodStory)
   */
  readonly refreshAtHour?: number;
  /**
   * **รายงานล่วงหน้า** (ADR-0015) — snapshot เสริมที่ทำงานเมื่อเปิดด้วย `HOTELTIME_LOOKAHEAD_DAYS` เท่านั้น · ผู้วางแผนรอบรับรายการที่ผ่าน {@link withLookahead} แล้ว ·
   * ผู้วางแผนอื่น (รอบรายวันเดิม, snapshot slot, baseline, `exporter status` ในส่วน snapshot N/N) ไม่รับรายงานนี้
   */
  readonly lookahead?: true;
  /** รอบดึงที่ทำรายงานนี้ (ผู้วางแผนรอบเท่านั้น) — ไม่ใส่ = ทุกรอบ */
  readonly rounds?: readonly RoundHour[];
};

export const LOOKAHEAD_DAYS_ENV = 'HOTELTIME_LOOKAHEAD_DAYS';
/** id ของรายงานล่วงหน้า — ที่เดียว ใช้ทั้งนิยามรายงานและ `exporter status` (กัน id สองที่เพี้ยนจากกัน) */
export const LOOKAHEAD_REPORT_ID = 'arrival-ahead';
export const LOOKAHEAD_DAYS_MAX = 60;

/**
 * Parse `HOTELTIME_LOOKAHEAD_DAYS` — ไม่ตั้ง/ว่าง = ปิด (`days: null`) · จำนวนเต็ม 1–{@link LOOKAHEAD_DAYS_MAX} = N · อย่างอื่นรวมนอกช่วง = error (พิมพ์ผิดต้องไม่ปิด/เปิดเงียบ ๆ)
 */
export function parseLookaheadDays(raw: string | undefined): { readonly days: number | null } | { readonly error: string } {
  if (raw === undefined || raw.trim() === '') return { days: null };
  const t = raw.trim();
  const n = /^\d+$/.test(t) ? Number(t) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > LOOKAHEAD_DAYS_MAX) {
    return { error: `${LOOKAHEAD_DAYS_ENV} must be a whole number from 1 to ${LOOKAHEAD_DAYS_MAX} (or empty to switch the look-ahead report off) — got ${JSON.stringify(raw)}` };
  }
  return { days: n };
}

/** ตัดรายงานล่วงหน้าออก — สำหรับผู้วางแผนที่ไม่ใช่รอบดึง (รอบรายวันเดิม, snapshot slot, baseline) และ `exporter status` ส่วน "snapshot N/N" */
export function withoutLookahead(reports: readonly PlannedReport[]): readonly PlannedReport[] {
  return reports.filter((r) => r.lookahead !== true);
}

/** รายการรายงานสำหรับผู้วางแผนรอบ: รายงานล่วงหน้าอยู่เมื่อเปิด (`days` ไม่ใช่ null) เท่านั้น — ปิดอยู่ = ตัดออกทั้งหมด */
export function withLookahead(reports: readonly PlannedReport[], days: number | null): readonly PlannedReport[] {
  return days === null ? withoutLookahead(reports) : reports;
}

/**
 * id ที่ใช้บันทึกผลของ **snapshot ปิดงวด** ใน `_run.json` — แยกจาก snapshot ปกติของรายงานเดียวกัน เพราะ snapshot ปิดงวดอยู่ในโฟลเดอร์ของวันสุดท้ายของงวด
 * ซึ่งมี snapshot ปกติของวันนั้นอยู่แล้ว (`_run.json` เก็บได้หนึ่งสถานะต่อ id ต่อโฟลเดอร์)
 */
export const PERIOD_CLOSE_SUFFIX = '@period-close';

export function periodCloseId(report: string): string {
  return `${report}${PERIOD_CLOSE_SUFFIX}`;
}

/**
 * id ที่ใช้บันทึกผลของ **snapshot ถ่ายซ้ำ** ใน `_run.json` — แยกจาก snapshot ปกติของรายงานเดียวกัน (เหตุผลเดียวกับ `PERIOD_CLOSE_SUFFIX`: `_run.json` เก็บได้หนึ่ง
 * สถานะและหนึ่งชุดไฟล์ต่อ id ต่อโฟลเดอร์ ถ้าใช้ id เดียวกัน ไฟล์รอบเที่ยงจะหลุดจาก `_run.json` และขาอัปโหลดหา `as_of` ของมันไม่เจอ)
 */
export const REFRESH_SUFFIX = '@refresh';

/** ชั่วโมง (เวลาไทย) ของรอบเย็นที่ snapshot ของ HotelTime ถ่ายซ้ำ — ตรงกับ `CATCHUP_CRON` รอบ 18:00 ใน `windmill/setup.mjs` และอยู่ก่อน pipeline 19:00 ของ consumer (ADR-0011) */
export const EVENING_REFRESH_HOUR = 18;

export function refreshId(report: string): string {
  return `${report}${REFRESH_SUFFIX}`;
}

/**
 * RETIRED (ADR-0017): the extra snapshot rounds of ADR-0013 no longer run — nothing writes `<report>@refresh-<HH>` any more. The slots stay only so
 * status and the readers still understand those ids in folders written before (`@refresh` = the old 18:00 re-take, `@refresh-<HH>` = an old slot).
 */
export const SNAPSHOT_SLOTS = ['06', '23'] as const;
export type SnapshotSlot = (typeof SNAPSHOT_SLOTS)[number];

/** ผลของรอบเสริมเดิม (ADR-0013, เลิกแล้ว — ADR-0017) ยังอยู่ในข้อมูลเก่า (`@refresh-<HH>`): ตัวอ่าน/status ยังรู้จัก แต่ไม่มีคำสั่งที่เขียนผลแบบนี้อีก */
export function slotRefreshId(report: string, slot: SnapshotSlot): string {
  return `${report}${REFRESH_SUFFIX}-${slot}`;
}

/** `<report>@refresh` (the 18:00 re-take, slot = null) or `<report>@refresh-<HH>` (an extra round); anything else = null */
export function parseRefreshId(id: string): { readonly base: string; readonly slot: string | null } | null {
  const m = /^(.+)@refresh(?:-(\d{2}))?$/.exec(id);
  return m === null ? null : { base: m[1]!, slot: m[2] ?? null };
}

/** ชั่วโมงรอบที่ใช้ได้ทั้งหมด (ชนิดของ id `@round-HH` และ `--round`) — ค่าจริงอยู่ที่ `rounds.json` ที่เดียว ({@link ROUND_WINDOW} ต้องมีครบทุกชั่วโมง ตรวจตอนโหลด) */
export type RoundHour = '04' | '08' | '12' | '16' | '20' | '23';
/**
 * **รอบดึง** (ADR-0014, ADR-0017) — ตารางเวลาของแต่ละ Site อยู่ใน `rounds.json` ไฟล์เดียว (ตายตัวในโค้ด ไม่มีสวิตช์ `.env`) · `windmill/plan.mjs` กับสคริปต์ Windmill อ่านไฟล์เดียวกัน
 * · แต่ละรอบมี id ผลของตัวเอง `<report>@round-<HH>` ใน `_run.json` (แยกจาก `@refresh*` เดิมที่ยังอ่านได้ในโฟลเดอร์ย้อนหลัง · `parseRefreshId` ไม่เห็น id นี้)
 */
export const HOTELTIME_ROUNDS: readonly RoundHour[] = ROUNDS_FILE.hoteltime as RoundHour[];
/** รอบของ FoodStory (ADR-0017) — 04:00 เปิดเป็นรอบทดลองตั้งแต่ 2026-12-18 (เจ้าของสั่งเปิดทั้งสอง Site; ตั๋ว 11 ของ 4h-rounds ยังค้าง) ถ้าไม่ต้องการ ปิด schedule 04:00 ที่ Windmill UI */
export const FOODSTORY_ROUNDS: readonly RoundHour[] = ROUNDS_FILE.foodstory as RoundHour[];
/** รอบของ SARA — ชั่วโมงเดียวกับ Site อื่น (exporter-sara) · งานบน Windmill ลงทะเบียนเมื่อเปิดสวิตช์ข้างล่าง */
export const SARA_ROUNDS: readonly RoundHour[] = ROUNDS_FILE.sara as RoundHour[];
/** สวิตช์เดียวของรอบอัตโนมัติของ SARA (`saraScheduledFrom` ใน rounds.json) — null = ปิด · วันที่ = เปิดตั้งแต่วันนั้น (ผลที่สั่งด้วยมือก่อนวันนั้นไม่ทำให้รอบระหว่างนั้นนับว่าขาด) */
export const SARA_SCHEDULED_FROM: string | null = ROUNDS_FILE.saraScheduledFrom;
/** รอบทดลอง (`trial` ใน rounds.json) — รันจริงแต่ `exporter status` ยังไม่นับเป็นรอบที่ต้องมีผล (รอบทดลองล้ม ≠ ปัญหา) · ทดลองจบ = เอาออกจากรายการ */
export const TRIAL_ROUNDS: readonly RoundHour[] = ROUNDS_FILE.trial as RoundHour[];
/** ทุกชั่วโมงที่เป็นรอบได้ = ของ HotelTime (ชุดใหญ่สุด; Site อื่นเป็นส่วนย่อย — ตรวจตอนโหลด) */
export const ROUND_HOURS: readonly RoundHour[] = HOTELTIME_ROUNDS;

/** ชั่วโมงเวลาไทย [from, to) ที่รอบรันได้ — เผื่อ retry +30 นาที · รอบ 23 ต้องจบก่อนเที่ยงคืน (ไม่ข้ามไปโฟลเดอร์วันถัดไป) · หน้าต่างไม่ทับกัน */
export const ROUND_WINDOW: Readonly<Record<RoundHour, { readonly from: number; readonly to: number }>> = {
  '04': { from: 4, to: 6 },
  '08': { from: 8, to: 10 },
  '12': { from: 12, to: 14 },
  '16': { from: 16, to: 18 },
  '20': { from: 20, to: 22 },
  '23': { from: 23, to: 24 },
};
/**
 * rounds.json is plain data: every hour in it must be a real round with a window, listed once, and every other Site's rounds must be a subset of HotelTime's — a typo fails at load (here), not at 03:00 in production.
 * Exported so a test can feed it a broken file.
 */
export function assertRoundsFile(file: Readonly<Record<SiteId, readonly unknown[]>> & { readonly trial?: readonly unknown[]; readonly saraScheduledFrom?: unknown }): void {
  for (const site of SITE_IDS) {
    const hours: unknown = file[site];
    if (!Array.isArray(hours)) throw new Error(`rounds.json: ${site} has no list of round hours`);
    for (const h of hours) {
      if (typeof h !== 'string' || !/^(0\d|1\d|2[0-3])$/.test(h) || !(h in ROUND_WINDOW)) throw new Error(`rounds.json: ${site} has ${JSON.stringify(h)}, which is not a known round hour`);
    }
    if (new Set(hours).size !== hours.length) throw new Error(`rounds.json: ${site} lists an hour twice`);
    for (const h of hours) if (!file.hoteltime.includes(h)) throw new Error(`rounds.json: ${SITE_LABEL[site]} round ${String(h)} is not a HotelTime round`);
  }
  for (const h of file.trial ?? []) if (!SITE_IDS.some((site) => file[site].includes(h))) throw new Error(`rounds.json: trial round ${String(h)} is not a round of any Site`);
  const from = file.saraScheduledFrom ?? null;
  if (from !== null && (typeof from !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(from) || parseISODate(from) === null)) throw new Error('rounds.json: saraScheduledFrom must be null or a date YYYY-MM-DD');
}
assertRoundsFile(ROUNDS_FILE);

/**
 * รอบที่ส่ง**สรุป Discord รายวัน** (ADR-0014) — 12:00: เมื่อวานครบแล้ว (per-day ฉบับยืนยัน + snapshot 23:00 ของเมื่อวาน, ขั้นอัปโหลดตามหลัง) · 23:00: snapshot ของวันนี้ครบ (ฉบับสิ้นวัน)
 * ไม่ส่งทุกรอบ (6 ข้อความต่อวันเกินจำเป็น — ช่องนี้เคยได้ 3 ข้อความ) · รอบล้มทั้งชุดมีแจ้งเตือนของตัวเองทุกรอบ (`notifyRound`)
 */
export const SUMMARY_ROUNDS: readonly RoundHour[] = ['12', '23'];

/**
 * ส่งสรุปรายวันหลังรอบนี้ไหม — เฉพาะรอบใน {@link SUMMARY_ROUNDS} · ครั้งแรกของรอบ หรือ retry ที่ซ่อมจนไม่เหลือรายงานที่ล้ม (retry ที่ยังล้มอยู่ไม่ส่งซ้ำ) ·
 * ไม่ส่งเมื่อล้มทุกรายงาน (มีแจ้งเตือน "รอบล้มทั้งชุด" แล้ว สรุปจะซ้ำเรื่องเดียวกัน) · ไม่มีงานจริง = ไม่ส่ง
 */
export function shouldSendRoundSummary(r: { readonly round: string; readonly firstRun: boolean; readonly total: number; readonly failed: number }): boolean {
  if (!(SUMMARY_ROUNDS as readonly string[]).includes(r.round) || r.total === 0 || r.failed === r.total) return false;
  return r.firstRun || r.failed === 0;
}

export const isRoundHour = (v: string): v is RoundHour => (ROUND_HOURS as readonly string[]).includes(v);

export function roundId(report: string, round: RoundHour): string {
  return `${report}@round-${round}`;
}

/** `<report>@round-<HH>` → ส่วนประกอบ · อย่างอื่น (รวม `@refresh*`) = null */
export function parseRoundId(id: string): { readonly base: string; readonly round: RoundHour } | null {
  const m = /^(.+)@round-(\d{2})$/.exec(id);
  return m === null || !isRoundHour(m[2]!) ? null : { base: m[1]!, round: m[2] };
}

/**
 * id ผลของ**ดึงซ้ำเมื่อวาน**ที่รอบ 08/12 — แยกจาก `roundId` เพราะโฟลเดอร์ของเมื่อวานมี `@round-08/12` ของวันนั้นเองอยู่แล้ว (ตอนเมื่อวานยังเป็น "วันนี้")
 * ถ้าใช้ id เดียวกัน รอบดึงซ้ำจะเห็นว่าเสร็จแล้วและไม่ถูกดึง
 */
export function redoId(report: string, round: RoundHour): string {
  return `${report}@redo-${round}`;
}

/** `<report>@redo-<HH>` → ส่วนประกอบ · อย่างอื่น = null */
export function parseRedoId(id: string): { readonly base: string; readonly round: RoundHour } | null {
  const m = /^(.+)@redo-(\d{2})$/.exec(id);
  return m === null || !isRoundHour(m[2]!) ? null : { base: m[1]!, round: m[2] };
}

/** ด่านแรกของรอบ: ไม่อยู่ในรายการที่เปิด หรือนอกหน้าต่างเวลาไทย → ไม่รัน (ผู้เรียกออกทันทีโดยไม่ login) */
export function gateRound(input: {
  readonly now: Date;
  readonly round: RoundHour;
  readonly enabled: readonly RoundHour[];
}): { readonly run: boolean; readonly reason: 'disabled' | 'outside_window' | null } {
  if (!input.enabled.includes(input.round)) return { run: false, reason: 'disabled' };
  const hour = thaiClock(input.now).hour;
  const w = ROUND_WINDOW[input.round];
  return hour >= w.from && hour < w.to ? { run: true, reason: null } : { run: false, reason: 'outside_window' };
}

/**
 * ทางเข้าของ `export --round HH` ที่ทั้งสอง Site ใช้ร่วมกัน (ที่เดียว ข้อความเดียว): ชั่วโมงที่ไม่ใช่รอบ → `invalid` (ผู้เรียกปฏิเสธ exit 1) · ไม่ใช่รอบของ Site นี้หรือนอกหน้าต่างเวลา → `idle`
 * (ออก 0 ทันทีโดยไม่ login พร้อมรหัสที่ระบบตั้งเวลา/สคริปต์ Windmill อ่าน `round_disabled` / `round_window_passed`) · `skipGate` = สั่งมือรายงานเดียว ตรวจแค่ว่าเป็นชั่วโมงรอบ
 */
export type RoundAdmission =
  | { readonly admitted: true; readonly round: RoundHour }
  | { readonly admitted: false; readonly kind: 'invalid'; readonly text: string }
  | { readonly admitted: false; readonly kind: 'idle'; readonly code: 'round_disabled' | 'round_window_passed'; readonly text: string };
export function admitRound(input: { readonly now: Date; readonly round: string; readonly enabled: readonly RoundHour[]; readonly site: string; readonly skipGate?: boolean }): RoundAdmission {
  const { round, enabled, site } = input;
  if (!isRoundHour(round)) return { admitted: false, kind: 'invalid', text: `--round must be one of ${enabled.join(', ')} — got ${JSON.stringify(round)}` };
  if (input.skipGate === true) return { admitted: true, round };
  const gate = gateRound({ now: input.now, round, enabled });
  if (gate.reason === 'disabled') return { admitted: false, kind: 'idle', code: 'round_disabled', text: `round ${round} is not a ${site} round (${enabled.join(', ')}) — nothing done` };
  if (gate.reason === 'outside_window') {
    const w = ROUND_WINDOW[round];
    return { admitted: false, kind: 'idle', code: 'round_window_passed', text: `round ${round} only runs between ${String(w.from).padStart(2, '0')}:00 and ${String(w.to).padStart(2, '0')}:00 Thai time — nothing done` };
  }
  return { admitted: true, round };
}

/** รอบนี้เคยเริ่มในวันนี้แล้วไหม — มีผล `@round-<HH>` ของรอบนี้ใน `_run.json` ของโฟลเดอร์วันนี้ (retry :30 ไม่ใช่ครั้งแรก ใช้ตัดสินว่าจะส่งสรุป Discord ซ้ำไหม) */
export const roundAlreadyStarted = (todayReports: RunRecord['reports'] | undefined, round: RoundHour): boolean =>
  Object.keys(todayReports ?? {}).some((id) => parseRoundId(id)?.round === round);

/** สถานะล่าสุดของรายงานหนึ่งในวันหนึ่ง (CONTEXT.md: มีข้อมูล / ว่าง / ล้ม) · ไม่มีในภาพรวม = ยังไม่ได้ดึง */
export type DayStatus = 'data' | 'empty' | 'failed';

/**
 * ภาพรวมของที่เก็บข้อมูล: (รายงาน, วัน) → สถานะล่าสุด · วัน = วันของข้อมูลสำหรับรายงานตามวัน วันที่ดึงสำหรับรายงาน snapshot และวันสุดท้ายของงวด
 * สำหรับ snapshot ปิดงวด (id `<รายงาน>@period-close`) — ตรงกับโฟลเดอร์รายวันของวันนั้นพอดี (ADR-0005/0008) · key จาก `stateKey`
 */
export type StoreState = ReadonlyMap<string, DayStatus>;

export function stateKey(report: string, day: string): string {
  return `${report}@${day}`;
}

export type PlannedItem = { readonly report: string; readonly day: string };

/** งานของรอบหนึ่ง */
export type WorkPlan = {
  /** รายงานตามวัน × วันของข้อมูลที่ต้องดึง */
  readonly perDay: readonly PlannedItem[];
  /** รายงาน snapshot ที่ต้องถ่าย (day = วันนี้) */
  readonly pictures: readonly PlannedItem[];
  /** snapshot ที่ถ่ายซ้ำรอบเย็น (day = วันนี้ · `report` = id ของรายงาน ไม่ใช่ `refreshId`) — ถ่ายเฉพาะเมื่อ snapshot ปกติของวันนี้สำเร็จแล้ว */
  readonly refreshes: readonly PlannedItem[];
  /** snapshot ปิดงวดที่ต้องถ่าย (day = วันสุดท้ายของงวด — ถ่ายด้วยการค้นวันนั้น ซึ่งได้ทั้งงวดของรายงานยอดสะสม) */
  readonly periodCloses: readonly PlannedItem[];
};

/** งานของรอบรายวัน พร้อมสิ่งที่คนต้องรู้ */
export type DailyPlan = WorkPlan & {
  /** จำนวนวันของข้อมูลที่ยังขาดแต่เกินจำนวนวันสูงสุดต่อรอบ — รอรอบถัดไป (ต้องแจ้งเตือน) */
  readonly backlogDays: number;
  /** ยังไม่ได้ตั้งวันเริ่มใช้งาน — เติมวันที่ขาดไม่ได้ ดึงแค่เมื่อวาน (ต้องบอกวิธีตั้ง ไม่เดาวัน) */
  readonly goLiveMissing: boolean;
  /** วันเริ่มใช้งานอยู่หลังวันนี้ — ยังไม่ดึงรายงานตามวันเลย (ต้องบอก เผื่อพิมพ์ผิด ไม่ให้หยุดเก็บข้อมูลเงียบ ๆ) */
  readonly goLiveInFuture: boolean;
  /** snapshot ปิดงวดที่รอบก่อนล้มและยังอยู่ในช่วงที่ถ่ายได้ (`<รายงาน>@<วันสุดท้ายของงวด>`) — ต้องบอก เพราะพ้นช่วงแล้วจะหายถาวร */
  readonly failingCloses: readonly string[];
};

/**
 * snapshot ปิดงวดถ่ายได้ในกี่วันแรกของงวดถัดไป — "รอบแรกหลังงวดจบ" (ADR-0008) เผื่อวันที่ 1 พลาดหรือล้ม · พ้นแล้วไม่ถ่าย: snapshot ที่ถ่ายช้ากว่านี้คือ snapshot
 * ณ วันที่ถ่าย ไม่ใช่ snapshot ปิดงวด (และไม่ให้เครื่องที่เพิ่งติดตั้งย้อนถ่ายปีที่แล้ว — ใบ 05 code review) · วันละ 3 รอบ = ลองได้ราว 21 ครั้ง
 */
export const PERIOD_CLOSE_WINDOW_DAYS = 7;

/**
 * จำนวนวันของข้อมูลสูงสุดที่รอบเก็บตกเติมในรอบเดียว (ADR-0009) — วัดจริง 2026-10-14: รายงานตามวันหนึ่งวัน ≈ 142 วินาที (22 รายงาน × 6.4 วินาที) ·
 * รายงาน snapshot ≈ 177 วินาที · timeout ค่าเริ่มต้นของ job บน Windmill คือ 15 นาที — snapshot + 3 วัน ≈ 10 นาที เหลือที่ให้การลองใหม่
 * (spec เดิมตั้ง 14 วัน ≈ 33 นาที โดน Windmill ตัดกลางรอบ) · วันละ 3 รอบจึงเติมได้ 9 วันของข้อมูลต่อวัน · รอบ 18:00 ของ HotelTime มี snapshot ถ่ายซ้ำด้วย (ADR-0011) แต่แทนที่ snapshot ที่ถ่ายรอบแรกทีละใบ ไม่ใช่เพิ่มจากกรณีหนักสุดของรอบเที่ยง · ถ้าขยาย timeout ของ Windmill ค่อยเพิ่ม
 */
export const CATCH_UP_CAP_DAYS = 3;

/**
 * snapshot ปิดงวดสูงสุดต่อรอบ — แต่ละใบ ≈ 177 วินาที (ADR-0009) และ timeout ของ job บน Windmill คือ 15 นาที · ปิดงวดสิ้นปีมีหลายใบ (เดือน 6 + ปี) ถ้าใส่ทั้งหมดรอบเดียว
 * รอบอาจถูกตัดก่อนบันทึกผล แล้วทุกรอบถัดไปก็ถูกตัดเหมือนเดิม · ปิดงวดแทนที่ไม่ได้ (ต่างจาก snapshot ของวันนี้ที่รอบถัดไปถ่ายใหม่) จึงถ่ายก่อนและจำกัดจำนวน ·
 * 2 ใบ × วันละ 5 รอบ × 7 วัน เกินพอสำหรับทุกใบ
 */
export const PERIOD_CLOSE_CAP_PER_ROUND = 2;

/**
 * เวลาไทยที่วันของข้อมูล "เมื่อวาน" จบครบทุกรายงาน — รายงานยกเลิกของ HotelTime ตัดวันตาม UTC (spec 02 §6) วันของเมื่อวานจึงจบตอน 07:00 ไทย
 * ก่อนเวลานี้รายงานตามวันยังไม่ถึงกำหนด ไม่งั้นรอบที่รันตอนเช้ามืดจะบันทึกว่าวันนั้นเสร็จทั้งที่ยังขาดรายการช่วง 00:00–06:59
 */
export const PER_DAY_DUE_HOUR = 7;

/** FoodStory ตัดวันที่เที่ยงคืนไทย (วัดจากเวลาบิล 15 วัน 2026-12-17) — วันของเมื่อวานครบตั้งแต่ 00:00 ไม่ต้องรอ 07:00 แบบ HotelTime (ADR-0017) */
export const FOODSTORY_DUE_HOUR = 0;

/** สำเร็จแล้ว ไม่ต้องทำซ้ำ — ว่าง (ตรวจแล้วว่าไม่มีรายการ) นับเป็นสำเร็จ */
export const isDone = (s: DayStatus | undefined): boolean => s === 'data' || s === 'empty';

/** วันของข้อมูลล่าสุดที่ถึงกำหนดแล้ว ณ `now` — เมื่อวาน ตั้งแต่ 07:00 เวลาไทย ก่อนหน้านั้นวันก่อนเมื่อวาน (`exporter status` ใช้กติกาเดียวกัน) */
export function lastDueDay(now: Date, dueHour: number = PER_DAY_DUE_HOUR): string {
  const today = formatISO(thaiToday(now));
  return addDaysISO(today, thaiClock(now).hour >= dueHour ? -1 : -2);
}

/**
 * แผนของรอบรายวัน: รายงานตามวันของทุกวันของข้อมูลที่ถึงกำหนดแล้วแต่ยังไม่สำเร็จ ตั้งแต่ **วันเริ่มใช้งาน** (ADR-0009 — รอบไหนก็ซ่อมวันที่
 * เครื่องดับไปได้เอง) ไม่เกิน `cap` วันต่อรอบ (ค่าเริ่มต้น `CATCH_UP_CAP_DAYS`) เอาวันใหม่ที่สุดก่อน (เมื่อวานได้เสมอ) ที่เหลือนับเป็น `backlogDays` · ไม่ได้ตั้งวันเริ่มใช้งาน
 * = ดูแค่เมื่อวาน · รายงาน snapshot: ของวันนี้ที่ยังไม่สำเร็จ (snapshot ของวันที่ผ่านไปแล้วเติมไม่ได้)
 */
export function planDailyRun(input: {
  readonly now: Date;
  readonly reports: readonly PlannedReport[];
  readonly state: StoreState;
  /** วันเริ่มใช้งาน (ISO) · ไม่ใส่/null = ยังไม่ได้ตั้ง */
  readonly goLive?: string | null;
  /** จำนวนวันของข้อมูลสูงสุดที่เติมในรอบเดียว — ไม่ใส่ = `CATCH_UP_CAP_DAYS` */
  readonly cap?: number;
  /** ชั่วโมงไทยที่วันของเมื่อวานครบ — ไม่ใส่ = {@link PER_DAY_DUE_HOUR} · `exporter status` ของ FoodStory ส่ง {@link FOODSTORY_DUE_HOUR} */
  readonly dueHour?: number;
}): DailyPlan {
  const today = formatISO(thaiToday(input.now));
  const due = (family: ReportFamily, day: string) =>
    input.reports
      .filter((r) => r.family === family && !isDone(input.state.get(stateKey(r.id, day))))
      .map((r) => ({ report: r.id, day }));

  const last = lastDueDay(input.now, input.dueHour);
  const goLive = input.goLive ?? null;
  const first = goLive ?? addDaysISO(today, -1); // ไม่มีวันเริ่มใช้งาน = ดูแค่เมื่อวาน (ก่อน 07:00 ยังไม่ถึงกำหนด ลูปจึงว่าง)
  const missing: string[] = []; // ใหม่ไปเก่า
  for (let day = last; day >= first; day = addDaysISO(day, -1)) {
    if (due('per-day', day).length > 0) missing.push(day);
  }
  const taken = missing.slice(0, input.cap ?? CATCH_UP_CAP_DAYS);
  // snapshot ปิดงวดของงวดที่จบล่าสุดที่ยังไม่มี — ภายใน PERIOD_CLOSE_WINDOW_DAYS วันแรกของงวดถัดไป (วันที่ 1 พลาดหรือล้มก็ลองรอบถัดไป) ·
  // ไม่ย้อนไปงวดที่จบก่อนวันเริ่มใช้งาน
  const { periodCloses, failingCloses } = planPeriodCloses(input.reports, input.state, today, goLive);
  // ถ่ายซ้ำ: ถึงชั่วโมงที่ขอ + snapshot ปกติของวันนี้สำเร็จแล้ว (ยังไม่สำเร็จ = รอบนี้ถ่ายใหม่อยู่แล้ว ไม่ถ่ายสองใบ) + ผลถ่ายซ้ำของวันนี้ยังไม่สำเร็จ
  const hour = thaiClock(input.now).hour;
  const refreshes = input.reports
    .filter(
      (r) =>
        r.family === 'picture' && r.refreshAtHour !== undefined && hour >= r.refreshAtHour &&
        isDone(input.state.get(stateKey(r.id, today))) && !isDone(input.state.get(stateKey(refreshId(r.id), today))),
    )
    .map((r) => ({ report: r.id, day: today }));
  return {
    perDay: [...taken].sort().flatMap((day) => due('per-day', day)),
    pictures: due('picture', today),
    refreshes,
    periodCloses,
    backlogDays: missing.length - taken.length,
    goLiveMissing: goLive === null,
    goLiveInFuture: goLive !== null && goLive > today,
    failingCloses,
  };
}

/**
 * snapshot ปิดงวดที่ยังต้องถ่าย ณ `today` — ใช้ร่วมกันทั้ง `planDailyRun` (รอบรายวันเดิม) และ `planRound` (รอบดึงทุก 4 ชั่วโมง) · ไม่ย้อนไปงวดที่จบก่อนวันเริ่มใช้งาน ·
 * `failingCloses` = ที่ลองแล้วล้ม (ต้องบอก เพราะพ้นช่วงแล้วหายถาวร)
 */
export function planPeriodCloses(
  reports: readonly PlannedReport[], state: StoreState, today: string, goLive: string | null,
): { readonly periodCloses: readonly PlannedItem[]; readonly failingCloses: readonly string[] } {
  const periodCloses: PlannedItem[] = [];
  const failingCloses: string[] = [];
  for (const r of reports) {
    if (r.family !== 'picture' || r.period === undefined || r.period === 'none') continue;
    const end = lastClosedPeriodEnd(today, r.period);
    if (!closeStillDue(end, today) || (goLive !== null && end < goLive)) continue;
    const status = state.get(stateKey(periodCloseId(r.id), end));
    if (isDone(status)) continue;
    periodCloses.push({ report: r.id, day: end });
    if (status === 'failed') failingCloses.push(`${r.id}@${end}`);
  }
  return { periodCloses, failingCloses };
}

/** วันสุดท้ายที่รอบรายวันยังถ่าย/ลองถ่าย snapshot ปิดงวดของงวดที่จบวันที่ `end` — พ้นแล้วหายถาวร (`exporter status` ใช้กติกาเดียวกัน) */
export function periodCloseRetryUntil(end: string): string {
  return addDaysISO(end, PERIOD_CLOSE_WINDOW_DAYS);
}

/** ยังอยู่ในช่วงที่ถ่าย snapshot ปิดงวดของงวดที่จบวันที่ `end` ได้ไหม */
function closeStillDue(end: string, today: string): boolean {
  return today <= periodCloseRetryUntil(end);
}

/**
 * วันของโฟลเดอร์ที่ตัววางแผนต้องอ่าน `_run.json` — ตั้งแต่วันเริ่มใช้งาน (ถ้าก่อนเมื่อวาน) หรือเมื่อวาน ถึงวันนี้ · ผู้เรียกอ่านตามนี้แล้วส่ง
 * ภาพรวมกลับมา กติกาช่วงวันจึงอยู่ที่ตัววางแผนที่เดียว
 */
export function daysToRead(input: { readonly now: Date; readonly goLive: string | null }): string[] {
  const today = formatISO(thaiToday(input.now));
  const yesterday = addDaysISO(today, -1);
  // วันสุดท้ายของงวดที่จบล่าสุดที่ยังถ่าย snapshot ปิดงวดได้ — ที่อยู่ของ snapshot ปิดงวด (ใบ 05)
  const out = [lastClosedPeriodEnd(today, 'year'), lastClosedPeriodEnd(today, 'month')].filter((end) => closeStillDue(end, today));
  for (let day = input.goLive !== null && input.goLive < yesterday ? input.goLive : yesterday; day <= today; day = addDaysISO(day, 1)) {
    out.push(day);
  }
  return [...new Set(out)].sort();
}

/** วันสุดท้ายของงวด (เดือน/ปี) ที่จบล่าสุดก่อน `today` — เดือนที่แล้ว หรือปีที่แล้ว */
function lastClosedPeriodEnd(today: string, period: Exclude<ReportPeriod, 'none'>): string {
  return period === 'month' ? addDaysISO(`${today.slice(0, 7)}-01`, -1) : `${Number(today.slice(0, 4)) - 1}-12-31`;
}

/** คำสั่งที่ทำตามไม่ได้ (เช่น `--date` ที่ยังไม่ถึงกำหนด) — ข้อความบอกเหตุผลและวิธีแก้ */
export class PlanError extends Error {
  override readonly name = 'PlanError';
}

/**
 * `--date`: คนสั่งดึงวันของข้อมูลวันเดียวใหม่ ไม่สนสถานะเดิม (ฉบับเก่าไม่หาย — ย้ายไป `_superseded/` ถ้าชื่อชน ADR-0005) · ไม่ถ่ายรายงาน snapshot
 * เพราะ snapshot ของวันที่ผ่านไปแล้วดึงไม่ได้ · ปฏิเสธวันที่ยังไม่ถึงกำหนด (วันนี้ อนาคต เมื่อวานก่อน 07:00) — ดึงตอนนั้นได้ข้อมูลไม่ครบวัน
 */
export function planDateRun(input: { readonly now: Date; readonly reports: readonly PlannedReport[]; readonly day: string }): WorkPlan {
  const { day } = input;
  if (parseISODate(day) === null) {
    throw new PlanError(`--date must be a real date as YYYY-MM-DD (e.g. 2026-10-12) — got ${JSON.stringify(day)}`);
  }
  const last = lastDueDay(input.now);
  if (day > last) {
    throw new PlanError(
      `--date ${day} is not due yet — the latest data day that is complete is ${last} ` +
        '(yesterday is due from 07:00 Thai time, because the cancellation report cuts the day by UTC)',
    );
  }
  const perDay = input.reports.filter((r) => r.family === 'per-day').map((r) => ({ report: r.id, day }));
  if (perDay.length === 0) {
    throw new PlanError('--date works with per-day reports only — a snapshot report is a snapshot of the time it is taken and cannot be taken again as a snapshot of a past day');
  }
  return { perDay, pictures: [], refreshes: [], periodCloses: [] };
}

/**
 * แผนของ **baseline** (ใบ 09, ADR-0008) — ดึงวันของข้อมูลในช่วงใหม่หมดทีละวัน (ไฟล์ละวัน ชื่อ/key เดียวกับรอบรายวัน ฉบับใหม่แทนฉบับเก่าได้ในขาอัปโหลด)
 * ไม่สนสถานะในที่เก็บข้อมูล · เรียงตามวัน (เก่าไปใหม่) แล้วตามแคตตาล็อก · **รายงาน snapshot**ไม่มี baseline — snapshot ณ เวลาที่ถ่าย ดึงย้อนหลังไม่ได้ (ADR-0003/0008)
 */
export function planBaselineRun(input: { readonly reports: readonly PlannedReport[]; readonly from: string; readonly to: string }): {
  readonly items: readonly PlannedItem[];
  readonly skipped: readonly SkippedReport[];
} {
  const perDay = input.reports.filter((r) => r.family === 'per-day');
  const items: PlannedItem[] = [];
  for (let day = input.from; day <= input.to; day = addDaysISO(day, 1)) {
    for (const r of perDay) items.push({ report: r.id, day });
  }
  const skipped = input.reports
    .filter((r) => r.family === 'picture')
    .map((r) => ({ report: r.id, reason: 'a snapshot report has no baseline — it is a snapshot of the time it is taken and cannot be taken again later (ADR-0003/0008)' }));
  return { items, skipped };
}

/**
 * ภาพรวมของที่เก็บข้อมูลจาก `_run.json` ของโฟลเดอร์รายวัน (`day` = วันของโฟลเดอร์) · มีแถว = มีข้อมูล · 0 แถว = ว่าง · ล้ม = ล้ม
 * (**ว่าง** บันทึกเป็นผล `ok` ที่ 0 แถวและไม่มีไฟล์ — ได้มาจากการตรวจหน้าผลลัพธ์ก่อนกด export เท่านั้น การล้มทุกแบบบันทึกเป็น `failed` เสมอ)
 *
 * 🔴 รายงานตามวันนับเฉพาะผลที่ขอ**วันนั้นวันเดียว** — รอบรูปแบบเดิม (ช่วงเหลื่อม 3 วัน ถึงวันที่ดึง) ไม่มีครึ่งหลังของวันสุดท้าย และ
 * `manager-day-detail` แบบเดิมเก็บของเมื่อวานไว้ในโฟลเดอร์ของวันที่ดึง — นับไม่ได้ว่าวันนั้นเสร็จ · รายงานที่ไม่อยู่ในแคตตาล็อกไม่นับ
 * · รายงานตามวันที่รอบของมันเริ่ม**ในวันนั้นเอง**หรือก่อน (เวลาไทย) ไม่นับทั้งผ่านและล้ม — โมเดลใหม่ดึงวัน D ตั้งแต่ D+1 เสมอ ผลที่ดึงในวัน D คือรอบ
 *   รูปแบบเดิมที่ได้ครึ่งวัน (ใบ 07) · ไม่มีรายการรอบที่บอกได้ (บันทึกเก่าบางรูป) = ใช้กติกาช่วงวันอย่างเดียว
 */
export function storeStateFrom(
  folders: readonly { readonly day: string; readonly record: RunRecord }[],
  reports: readonly PlannedReport[],
): Map<string, DayStatus> {
  const family = new Map(reports.map((r) => [r.id, r.family]));
  const state = new Map<string, DayStatus>();
  for (const { day, record } of folders) {
    for (const [id, o] of Object.entries(record.reports)) {
      // snapshot ปิดงวดนับเป็น snapshot (ไม่มีกติกาช่วงวันเดียวของรายงานตามวัน) — แต่รายงานต้นทางต้องอยู่ในแคตตาล็อก
      // snapshot ถ่ายซ้ำก็เป็นแบบเดียวกัน (ADR-0011)
      const isClose = id.endsWith(PERIOD_CLOSE_SUFFIX);
      const retake = parseRefreshId(id); // `@refresh` and the extra rounds `@refresh-<HH>` (ADR-0013)
      const round = parseRoundId(id) ?? parseRedoId(id); // `@round-<HH>` / `@redo-<HH>` (ADR-0014): ผลต่อรอบ — family ตามรายงานต้นทาง
      const baseId = isClose ? id.slice(0, -PERIOD_CLOSE_SUFFIX.length) : retake !== null ? retake.base : null;
      const f = round !== null ? family.get(round.base) : baseId !== null ? (family.has(baseId) ? 'picture' : undefined) : family.get(id);
      if (f === undefined) continue;
      // ผลต่อรอบของ per-day ดึงวันของข้อมูลเมื่อไรก็ได้ (วันนี้ทุกรอบ) — กติกา "เริ่มในวันนั้นหรือก่อน" ใช้กับ id ปกติเท่านั้น
      if (f === 'per-day' && !isClose && round === null && fetchedOnOrBefore(record, id, day)) continue;
      if (o.status === 'failed') {
        state.set(stateKey(id, day), 'failed');
        continue;
      }
      if (f === 'per-day' && (o.range.from !== day || o.range.to !== day)) continue;
      state.set(stateKey(id, day), o.rows > 0 ? 'data' : 'empty');
    }
  }
  return state;
}

/** รอบล่าสุดที่มีรายงานนี้เริ่มในวัน `day` หรือก่อน (เวลาไทย) · ไม่มีรอบที่บอกได้ = false */
function fetchedOnOrBefore(record: RunRecord, id: string, day: string): boolean {
  const run = record.runs.findLast((r) => r.reports.includes(id));
  if (run === undefined) return false;
  const started = thaiDateOf(run.startedAt);
  return started !== null && started <= day;
}

/**
 * ค่า **วันเริ่มใช้งาน** จาก `.env` (`EXPORTER_GO_LIVE` — ค่าเดียวใช้ทั้งสอง Site) · ว่าง/ไม่ตั้ง = null (ไม่เดาวัน) · ไม่ใช่วันที่จริงแบบ YYYY-MM-DD =
 * คืนข้อความผิดให้ config ของแต่ละ Site โยนเป็น error ของตัวเอง
 */
export const GO_LIVE_ENV = 'EXPORTER_GO_LIVE';

export function parseGoLive(raw: string | undefined): { readonly goLive: string | null } | { readonly error: string } {
  if (raw === undefined || raw.trim() === '') return { goLive: null };
  const v = raw.trim();
  if (parseISODate(v) === null) {
    return { error: `${GO_LIVE_ENV} must be a real date as YYYY-MM-DD (e.g. 2026-10-20) — got ${JSON.stringify(raw)}` };
  }
  return { goLive: v };
}

/** คำเตือนของ snapshot ปิดงวดที่ล้ม (`<รายงาน>@<วันสุดท้ายของงวด>`) — ใช้ทั้งรอบรายวันและรอบดึง */
export function failingCloseWarning(close: string): string {
  return `period-close snapshot ${close} is not done — retried every round within the first ${PERIOD_CLOSE_WINDOW_DAYS} days of the next period; after that there will be no period-close snapshot for it`;
}

/** คำเตือนของแผนรอบรายวัน — ภาษาคนอ่าน ใช้ทั้งบนจอ ใน JSON และใน `_run.json` / `_summary.txt` */
export function planWarnings(plan: DailyPlan, goLive: string | null, site: { readonly dateOption: boolean }): string[] {
  const out: string[] = [];
  if (plan.backlogDays > 0) {
    // แนะนำ --date เฉพาะ Site ที่สั่งได้ — FoodStory ไม่มี --date (กด captcha ต่อรอบ · ADR-0006)
    out.push(
      `${plan.backlogDays} more days of data are missing, more than the most one round takes (${CATCH_UP_CAP_DAYS}) — the next rounds keep filling them in` +
        (site.dateOption ? ' (or run --date one day at a time to go faster)' : ''),
    );
  }
  if (plan.goLiveMissing) {
    out.push(
      'go-live date not set — only yesterday is pulled, missing days are not filled in · set it in exporter/.env to the first day that must have complete data ' +
        'e.g. EXPORTER_GO_LIVE=2026-10-20',
    );
  }
  for (const c of plan.failingCloses) out.push(failingCloseWarning(c));
  if (plan.goLiveInFuture) {
    out.push(`go-live date (EXPORTER_GO_LIVE=${goLive}) has not arrived — no per-day report is pulled yet · if it is a typo, fix it in exporter/.env`);
  }
  return out;
}

const capCloses = (c: ReturnType<typeof planPeriodCloses>) => ({ periodCloses: c.periodCloses.slice(0, PERIOD_CLOSE_CAP_PER_ROUND), failingCloses: c.failingCloses });

/** แผนของรอบดึงหนึ่งรอบ (ADR-0014) — `run:false` = ไม่รัน ไม่ login */
export type RoundPlan = {
  readonly run: boolean;
  readonly reason: 'disabled' | 'outside_window' | null;
  /** per-day ของวันนี้ (ฉบับยังไม่ครบ) — ทุกรอบ ดึงซ้ำทุกรอบแม้รอบก่อนสำเร็จ · ผลเก็บใต้ `roundId` ของรอบนี้ */
  readonly today: readonly PlannedItem[];
  /** snapshot ครบชุดของวันนี้ */
  readonly pictures: readonly PlannedItem[];
  /** ดึงซ้ำ per-day ของเมื่อวาน (เฉพาะรอบ 08/12 · แม้สถานะสำเร็จแล้ว) */
  readonly redoYesterday: readonly PlannedItem[];
  /** เก็บตกวันที่ per-day ยังขาด (สถานะ id ปกติ · cap · เก่า→ใหม่) */
  readonly catchUp: readonly PlannedItem[];
  /** snapshot ปิดงวดที่ยังไม่สำเร็จ (สถานะ id `<รายงาน>@period-close` ที่วันสุดท้ายของงวด) — ตั้งแต่รอบ 08 ของวันที่ 1 ถึงวันที่ 7 ของงวดถัดไป · รอบ 04 ไม่มี (วันสุดท้ายของงวดยังไม่ถึง 07:00) */
  readonly periodCloses: readonly PlannedItem[];
  readonly failingCloses: readonly string[];
  readonly backlogDays: number;
};

/** รอบที่ดึงซ้ำ per-day ของเมื่อวาน — 08:00 (ฉบับครบแรกหลังพ้น 07:00) และ 12:00 (ฉบับยืนยันที่ส่ง uploader) · หลังนั้นไม่ดึง D อีกจนกว่า baseline */
export const REDO_YESTERDAY_ROUNDS: readonly RoundHour[] = ['08', '12'];

/**
 * แผนของ **รอบดึง** (ADR-0014): snapshot ครบชุด + per-day ของวันนี้ทุกรอบ + เก็บตกวัน per-day ที่ขาด (cap) · รอบ 08/12 เพิ่มดึงซ้ำของเมื่อวาน ·
 * รอบ 04 ไม่มีเมื่อวาน (ยังไม่ถึง `PER_DAY_DUE_HOUR` · `lastDueDay` กติกาเดียวกับ `exporter status`) · ผลต่อรอบอยู่ใต้ `roundId` จึงรอบเดียวกันที่สำเร็จแล้ว
 * ไม่ทำซ้ำ (cron สำรอง +30 นาที) แต่รอบถัดไปดึงของวันนี้ใหม่ · รวม snapshot ปิดงวดที่ยังไม่สำเร็จตั้งแต่รอบ 08 (`planPeriodCloses` · ช่วงลองซ้ำเดียวกับ `planDailyRun`) — ก่อนหน้านี้ตกหล่นเพราะรอบไม่วางแผนให้เลย
 */
export function planRound(input: {
  readonly now: Date;
  readonly round: RoundHour;
  readonly enabled: readonly RoundHour[];
  readonly reports: readonly PlannedReport[];
  readonly state: StoreState;
  readonly goLive?: string | null;
  readonly cap?: number;
  /** ชั่วโมงไทยที่วันของข้อมูลเมื่อวานครบ — ไม่ใส่ = {@link PER_DAY_DUE_HOUR} (HotelTime) · FoodStory ส่ง {@link FOODSTORY_DUE_HOUR} */
  readonly dueHour?: number;
}): RoundPlan {
  const gate = gateRound(input);
  if (!gate.run) return { run: false, reason: gate.reason, today: [], pictures: [], redoYesterday: [], catchUp: [], periodCloses: [], failingCloses: [], backlogDays: 0 };
  const today = formatISO(thaiToday(input.now));
  const yesterday = addDaysISO(today, -1);
  const ownPending = (r: PlannedReport, day: string) => !isDone(input.state.get(stateKey(roundId(r.id, input.round), day)));
  const reports = input.reports.filter((r) => r.rounds === undefined || r.rounds.includes(input.round));
  const perDay = reports.filter((r) => r.family === 'per-day');

  const last = lastDueDay(input.now, input.dueHour);
  const first = input.goLive ?? yesterday;
  const missing: string[] = []; // ใหม่ไปเก่า
  for (let day = last; day >= first; day = addDaysISO(day, -1)) {
    if (perDay.some((r) => !isDone(input.state.get(stateKey(r.id, day))))) missing.push(day);
  }
  const taken = missing.slice(0, input.cap ?? CATCH_UP_CAP_DAYS);
  const catchUp = [...taken].sort().flatMap((day) => perDay.filter((r) => !isDone(input.state.get(stateKey(r.id, day)))).map((r) => ({ report: r.id, day })));

  const redo =
    REDO_YESTERDAY_ROUNDS.includes(input.round) && last === yesterday
      ? perDay
          .filter((r) => !isDone(input.state.get(stateKey(redoId(r.id, input.round), yesterday))) && !catchUp.some((c) => c.report === r.id && c.day === yesterday))
          .map((r) => ({ report: r.id, day: yesterday }))
      : [];
  return {
    run: true,
    reason: null,
    today: perDay.filter((r) => ownPending(r, today)).map((r) => ({ report: r.id, day: today })),
    pictures: reports.filter((r) => r.family === 'picture' && ownPending(r, today)).map((r) => ({ report: r.id, day: today })),
    redoYesterday: redo,
    catchUp,
    ...(input.round === '04' ? { periodCloses: [], failingCloses: [] } : capCloses(planPeriodCloses(reports, input.state, today, input.goLive ?? null))),
    backlogDays: missing.length - taken.length,
  };
}

/**
 * The jobs of one extraction round, in the order they run (period-close first: it cannot be redone later, today's snapshots are taken again by the next round) — each with the id its result is recorded under. A period-close item records under
 * `<report>@period-close` and carries the `periodClose` flag (the job then asks for the last day of the closed period and the file is named for it).
 */
export function roundItems(plan: RoundPlan, round: RoundHour): { report: string; day: string; recordId: string; periodClose?: true }[] {
  return [
    ...plan.periodCloses.map((i) => ({ ...i, recordId: periodCloseId(i.report), periodClose: true as const })),
    ...plan.catchUp.map((i) => ({ ...i, recordId: i.report })),
    ...plan.redoYesterday.map((i) => ({ ...i, recordId: redoId(i.report, round) })),
    ...plan.today.map((i) => ({ ...i, recordId: roundId(i.report, round) })),
    ...plan.pictures.map((i) => ({ ...i, recordId: roundId(i.report, round) })),
  ];
}

/**
 * FoodStory: login already failed in THIS round for a reason a second login cannot fix (captcha, account, the 429 login limit) → the :30 retry must not log in again
 * (each login costs a 2captcha solve and the limit grows with every try — ADR-0017; the next round is the retry). A network cause (`dns`/`network`) is retried at :30.
 * `reports` = today's `_run.json` `reports` of the day folder.
 */
export function roundLoginRetryBlocked(reports: RunRecord['reports'], round: RoundHour): boolean {
  return Object.entries(reports).some(([id, o]) => parseRoundId(id)?.round === round && o.status === 'failed' && isLoginFailureReason(o.error) && classifyFailure(o.error) === 'login');
}
