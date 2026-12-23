import {
  blockedRequestMessages,
  DISCORD_COLOR,
  DiscordError,
  discordMessages,
  postDiscord,
  readNotifyLog,
  roundSummaryMessage,
  mainReportFailedAlert,
  shortenedRangeMessage,
  unconfirmedHeaderMessage,
  type ShortenedRange,
  wholeRoundFailedAlert,
  uploadDiscordMessages,
  webhookRedactor,
  writeNotifyLog,
  type DiscordMessage,
  type RoundResult,
} from './core/discord.ts';
import { buildStatus, roundSettledMin, defaultDataDir, readStoreSnapshot, readWebhookUrl, type Folder } from './core/status.ts';
import { formatISO } from './core/order.ts';
import { dailyFolder, type SiteId } from './core/placement.ts';
import { HOTELTIME_ROUNDS, FOODSTORY_ROUNDS, ROUND_WINDOW, isRoundHour, parseRoundId } from './core/run-planner.ts';
import { readRunRecord } from './core/run-record.ts';
import { thaiClock, thaiToday } from './core/thai-time.ts';
import { defaultEnvFile, statusSetup } from './status-setup.ts';
import type { UploadRunResult } from './core/uploader.ts';
import { LIST_OF_REQUESTS } from './sites/sara/reports/list-of-requests.ts';

/**
 * แจ้งผลผ่าน Discord (ใบ 08) — ประกอบ status (ใบ 07) + ข้อความ (core/discord.ts) + บันทึกว่าส่งอะไรไปแล้ว (`data/_notify/discord.json`)
 *
 * เรียกหลังจบ `export --daily` ทุกรอบ (ทั้งสอง Site) และจาก `exporter notify` · **ไม่โยน error และไม่เปลี่ยน exit code ของรอบ export**: ไม่มี URL = ข้าม ·
 * ส่งไม่ได้ (Discord ล่ม/rate limit หลังลองซ้ำแล้ว) = บันทึกว่าส่งไม่ได้แล้วจบ (เรื่องที่ยังไม่ได้ส่ง ส่งในครั้งถัดไปเอง) · URL ไม่ถูกพิมพ์หรือบันทึกที่ไหน
 *
 * จังหวะ: **ทุกรอบรายวัน** ส่งสรุปหนึ่งข้อความ (2026-10-21 — เดิมวันละครั้งตอน 18:00) · รอบรายวันของ Site ที่รันตามเวลา (HotelTime เสมอ, FoodStory
 * เมื่อมีคีย์ 2captcha) ที่จบตั้งแต่ 18:00 คือรอบเก็บตกสุดท้ายของวัน → ประเมิน status เหมือนเป็น 18:30 (หลังรอบเก็บตก — ล้ม = ปัญหา ไม่ใช่ "รอ") ·
 * `exporter notify --summary` สั่งส่งสรุปเองได้
 *
 * `notifyUpload` (ticket 05 ของ `exporter-upload-to-uploader`) ใช้ log/ตัวส่งไฟล์เดียวกันนี้ (`sendAndLog`) แต่คนละ Discord
 * channel กับขา export — เจ้าของระบบขอ 2026-10-18 ให้แยก channel กัน: `DISCORD_WEBHOOK_URL_EXPORT` (ขา export, ฟังก์ชันนี้)
 * vs `DISCORD_WEBHOOK_URL_UPLOAD` (ขา upload, `notifyUpload`)
 */

export type NotifyTrigger = 'hoteltime-daily' | 'hoteltime-round' | 'foodstory-daily' | 'foodstory-round' | 'manual';
export type NotifyResult =
  | { readonly status: 'skipped'; readonly reason: string }
  | { readonly status: 'dry-run'; readonly messages: readonly DiscordMessage[] }
  | { readonly status: 'sent'; readonly messages: number }
  | { readonly status: 'failed'; readonly sent: number; readonly error: string };

const TRIGGER_LABEL: Readonly<Record<NotifyTrigger, string>> = { 'hoteltime-daily': 'HotelTime daily run', 'hoteltime-round': 'HotelTime round', 'foodstory-daily': 'FoodStory run', 'foodstory-round': 'FoodStory round', manual: 'manual' };

/**
 * รอบดึง (ADR-0014/0017) ที่เพิ่งจบ: ประเมิน status เหมือนรอบนั้น "จบสนิท" แล้ว (เวลาเริ่มรอบ + 50 นาที = รอบ + รอบลองซ้ำ :30) — ถ้าประเมินที่เวลาจริง
 * (เช่น 16:08) ผลของรอบ 16 ที่เพิ่งล้มจะยังไม่ถูกนับว่าเลยกำหนด · ไม่ถอยเวลาถ้าเลยจุดนั้นแล้ว · การสั่งมือ (`notify`, `--daily`) ใช้เวลาจริง
 */
function evaluationTime(now: Date, trigger: NotifyTrigger): Date {
  const rounds = trigger === 'hoteltime-round' ? HOTELTIME_ROUNDS : trigger === 'foodstory-round' ? FOODSTORY_ROUNDS : null;
  if (rounds === null) return now;
  const c = thaiClock(now);
  const minutes = c.hour * 60 + c.minute;
  const started = rounds.filter((h) => ROUND_WINDOW[h].from * 60 <= minutes && minutes < ROUND_WINDOW[h].to * 60).at(-1);
  if (started === undefined || minutes >= roundSettledMin(started)) return now;
  return new Date(now.getTime() + (roundSettledMin(started) - minutes) * 60_000 - c.second * 1000);
}

/**
 * ส่งข้อความที่คำนวณไว้แล้วทั้งหมด หยุดที่ข้อความแรกที่ส่งไม่ได้ (ลองซ้ำในตัวส่งแล้ว — ข้อความถัดไปก็คงไม่ผ่าน) แล้ว
 * บันทึกผลทันที — ใช้ร่วมกันระหว่าง `notifyDiscord` (export) และ `notifyUpload` (upload) เพราะเป็นส่วนเดียวที่ไม่ขึ้นกับ
 * ว่าข้อความมาจากไหน
 */
async function sendAndLog(dataDir: string, url: string, messages: readonly DiscordMessage[], now: Date): Promise<NotifyResult> {
  const sent: Record<string, string> = {};
  let failure: { at: string; keys: readonly string[]; error: string } | undefined;
  for (const m of messages) {
    try {
      await postDiscord(url, m);
    } catch (err) {
      failure = { at: now.toISOString(), keys: m.keys, error: err instanceof DiscordError ? err.message : 'could not send to Discord (unknown cause)' };
      break;
    }
    for (const k of m.keys) sent[k] = now.toISOString();
  }
  await writeNotifyLog(dataDir, { sent, ...(failure ? { failure } : {}) }, now);
  const done = messages.filter((m) => m.keys.every((k) => k in sent)).length;
  return failure ? { status: 'failed', sent: done, error: failure.error } : { status: 'sent', messages: done };
}

/** ชื่อไฟล์ที่รอบนี้เขียนลงดิสก์ (รายงานที่ `finishedAt` อยู่ในช่วงของรอบ) — ไม่รู้ระยะเวลารอบ (`since` ว่าง) = ไม่โชว์ชื่อไฟล์ */
function filesOfRun(folders: readonly Folder[], since: number): string[] {
  const out: string[] = [];
  for (const f of folders) {
    if (typeof f.record === 'string') continue;
    for (const o of Object.values(f.record.reports)) {
      if (o.status !== 'ok' || Date.parse(o.finishedAt) < since) continue;
      for (const file of o.files) out.push(file.file);
    }
  }
  return out.sort();
}

export async function notifyDiscord(opts: {
  readonly trigger: NotifyTrigger;
  readonly now?: Date;
  readonly dataDir?: string;
  readonly envFile?: string;
  /** สั่งส่งสรุปของวันนี้ (ถ้ายังไม่ได้ส่ง) — ไม่ใส่ = ตามจังหวะของ trigger */
  readonly summary?: boolean;
  /** คืนข้อความโดยไม่ส่งและไม่บันทึก */
  readonly dryRun?: boolean;
  /** ระยะเวลาของรอบ export (ms) สำหรับ subtext ของสรุป */
  readonly durationMs?: number;
  /** แทนชื่อของ trigger ในสรุป (เช่น `HotelTime round 12:00`) */
  readonly label?: string;
}): Promise<NotifyResult> {
  const now = opts.now ?? new Date();
  const dataDir = opts.dataDir ?? defaultDataDir();
  const envFile = opts.envFile ?? defaultEnvFile();
  let redact = (s: string) => s;
  try {
    const url = readWebhookUrl(envFile, 'export');
    if (url !== null) redact = webhookRedactor(url);
    if (url === null && !opts.dryRun) return { status: 'skipped', reason: 'DISCORD_WEBHOOK_URL_EXPORT is not set in exporter/.env — skipping Discord' };
    const log = await readNotifyLog(dataDir);
    // สรุปทุกรอบรายวัน (2026-10-21) · `exporter notify` เปล่า ๆ ไม่ส่งสรุป ต้องสั่ง --summary
    const summary = opts.summary ?? opts.trigger !== 'manual';
    const snapshot = await readStoreSnapshot(dataDir);
    const setup = statusSetup(envFile);
    const report = buildStatus(snapshot, evaluationTime(now, opts.trigger), setup);
    // เผื่อ 60 วินาทีก่อนเริ่มรอบ (นาฬิกา/เวลาเริ่มโปรเซส) — เส้นแบ่งว่าไฟล์ไหนเป็นของรอบนี้
    const since = opts.durationMs !== undefined ? now.getTime() - opts.durationMs - 60_000 : undefined;
    const c = thaiClock(now);
    const p = (n: number) => String(n).padStart(2, '0');
    const run = {
      at: `${formatISO(thaiToday(now))} ${p(c.hour)}:${p(c.minute)}`,
      label: opts.label ?? TRIGGER_LABEL[opts.trigger],
      ...(opts.durationMs !== undefined ? { durationMs: opts.durationMs } : {}),
      ...(since !== undefined ? { files: { hoteltime: filesOfRun(snapshot.hoteltime, since), foodstory: filesOfRun(snapshot.foodstoryDaily, since) } } : {}),
    };
    const messages = discordMessages(report, { summary, alreadySent: new Set(Object.keys(log.sent)), run });
    if (opts.dryRun) return { status: 'dry-run', messages };
    if (url === null || messages.length === 0) return { status: 'sent', messages: 0 };
    return await sendAndLog(dataDir, url, messages, now);
  } catch (err) {
    // ห้ามทำให้รอบ export ล้ม · redact เผื่อไว้ (ตัวส่งเป็นจุดเดียวที่ถือ URL และ redact เองแล้ว)
    return { status: 'failed', sent: 0, error: redact(`Discord notification failed — ${err instanceof Error ? err.message : String(err)}`) };
  }
}

/**
 * Alert after an extraction round: **no summary and no status evaluation** — it only reads today's `_run.json` of the Site and posts one alert when every report of this round failed
 * (login/browser trouble); a partly failed round is not an alert. Never throws and never changes the round's exit code, like `notifyDiscord`.
 */
async function notifyWholeRoundFailed(opts: RoundNotifyOptions & {
  /** which Site's `_run.json` to read (extraction rounds, ADR-0017) — default HotelTime */
  readonly site?: SiteId;
  readonly round: string;
}): Promise<NotifyResult> {
  return postToExportChannel(opts, async ({ now, at, dataDir, alreadySent }) => {
    const results = (await roundResultsOfToday(dataDir, opts.site ?? 'hoteltime', now)).filter((r) => r.round === opts.round);
    return wholeRoundFailedIfNew({ site: opts.site ?? 'hoteltime', round: opts.round, at, results, alreadySent });
  });
}

type RoundNotifyOptions = { readonly now?: Date; readonly dataDir?: string; readonly envFile?: string; readonly dryRun?: boolean };

/** ผลรายรอบ (`@round-HH`) ใน `_run.json` ของวันนี้ */
async function roundResultsOfToday(dataDir: string, site: SiteId, now: Date): Promise<RoundResult[]> {
  const record = await readRunRecord(dailyFolder(dataDir, site, { from: thaiToday(now), to: thaiToday(now) }));
  return Object.entries(record?.reports ?? {}).flatMap(([id, o]) => {
    const parsed = parseRoundId(id);
    return parsed === null ? [] : [{ round: parsed.round, report: parsed.base, ...(o.status === 'failed' ? { error: o.error } : { rows: o.rows }) }];
  });
}

function wholeRoundFailedIfNew(o: { readonly site: SiteId; readonly round: string; readonly at: string; readonly results: readonly RoundResult[]; readonly alreadySent: ReadonlySet<string> }): DiscordMessage[] {
  const failed = o.results.flatMap((r) => (r.error !== undefined ? [{ report: r.report, error: r.error }] : []));
  const alert = wholeRoundFailedAlert({ round: o.round, day: o.at.slice(0, 10), at: o.at, total: o.results.length, failed, site: o.site });
  return alert === null || alert.keys.every((k) => o.alreadySent.has(k)) ? [] : [alert];
}

/** โครงของข้อความหลังรอบ: ไม่มี URL = ข้าม · `build` คืนเฉพาะข้อความที่ยังไม่ส่ง · ไม่โยน ไม่เปลี่ยน exit code ของรอบ */
async function postToExportChannel(
  opts: RoundNotifyOptions,
  build: (ctx: { readonly now: Date; readonly at: string; readonly dataDir: string; readonly alreadySent: ReadonlySet<string> }) => Promise<DiscordMessage[]>,
): Promise<NotifyResult> {
  const now = opts.now ?? new Date();
  const dataDir = opts.dataDir ?? defaultDataDir();
  let redact = (s: string) => s;
  try {
    const url = readWebhookUrl(opts.envFile ?? defaultEnvFile(), 'export');
    if (url !== null) redact = webhookRedactor(url);
    if (url === null && !opts.dryRun) return { status: 'skipped', reason: 'DISCORD_WEBHOOK_URL_EXPORT is not set in exporter/.env — Discord skipped' };
    const c = thaiClock(now);
    const p = (n: number) => String(n).padStart(2, '0');
    const alreadySent = new Set(Object.keys((await readNotifyLog(dataDir)).sent));
    const messages = await build({ now, at: `${formatISO(thaiToday(now))} ${p(c.hour)}:${p(c.minute)}`, dataDir, alreadySent });
    if (messages.length === 0) return { status: 'sent', messages: 0 };
    if (opts.dryRun || url === null) return { status: 'dry-run', messages };
    return await sendAndLog(dataDir, url, messages, now);
  } catch (err) {
    return { status: 'failed', sent: 0, error: redact(`Discord notification failed — ${err instanceof Error ? err.message : String(err)}`) };
  }
}

const SARA_SUMMARY_ROUND = '23';

const unsent = (messages: readonly DiscordMessage[], alreadySent: ReadonlySet<string>): DiscordMessage[] => messages.filter((m) => !m.keys.every((k) => alreadySent.has(k)));

/**
 * แจ้งผลหลังการรันของ SARA (exporter-sara ใบ 06): ล้มทุกใบ หรือ List of Requests (รายงานหลัก) ล้ม = เตือนหนึ่งครั้งต่อรอบต่อวัน · คำขอที่ถูกบล็อก = หนึ่งครั้งต่อวันต่อ path (รวมการสั่งระบุช่วงเอง) ·
 * สรุปที่รอบ 23 เท่านั้น · ตัดสินจากผลใน `_run.json` ไม่ใช่จากว่าการรันนี้มีงานไหม — ข้อความที่ส่งไม่สำเร็จครั้งก่อนจึงได้ส่งในการรันซ้ำ
 */
export const notifySara = async (opts: Omit<RoundNotifyOptions, 'now'> & {
  /** ไม่มี = สั่งระบุช่วงเอง */
  readonly round?: string | undefined;
  readonly blockedRequests: readonly string[];
  /** เว็บให้งานเริ่มช้ากว่าที่ขอ (ใบ 09) — แจ้งครั้งเดียวต่อปี เฉพาะเมื่อไม่ได้งานของปีก่อนเลย (สั่งย้อนไกลกว่าที่เว็บมีไม่นับ) */
  readonly shortened?: ShortenedRange | null;
  /** id ของรายงานที่ได้ไฟล์แต่ยังไม่ยืนยันหัวตาราง (ใบ 08) — แจ้งครั้งเดียวต่อรายงาน */
  readonly unconfirmedHeaders?: readonly string[];
  /** เวลาเริ่มรัน — ใช้หาวันของรอบ (รอบ 23 อาจจบหลังเที่ยงคืน) */
  readonly startedAt: Date;
  readonly durationMs?: number;
}): Promise<NotifyResult> =>
  postToExportChannel({ ...opts, now: opts.startedAt }, async ({ now, at, dataDir, alreadySent }) => {
    const { round, durationMs } = opts;
    const notices = [
      ...blockedRequestMessages({ site: 'sara', at, requests: opts.blockedRequests, alreadySent }),
      ...(opts.shortened == null || opts.shortened.from < `${at.slice(0, 4)}-01-01` ? [] : unsent([shortenedRangeMessage({ site: 'sara', at, ...opts.shortened })], alreadySent)),
      ...unsent((opts.unconfirmedHeaders ?? []).map((report) => unconfirmedHeaderMessage({ site: 'sara', at, report })), alreadySent),
    ];
    if (round === undefined || !isRoundHour(round)) return notices; // ชั่วโมงผิดถูกปฏิเสธใน export แล้ว
    const results = await roundResultsOfToday(dataDir, 'sara', now);
    const mine = results.filter((r) => r.round === round);
    const summary = round === SARA_SUMMARY_ROUND && mine.some((r) => r.error === undefined)
      ? unsent([roundSummaryMessage({ site: 'sara', round, at, results, ...(durationMs !== undefined ? { durationMs } : {}) })], alreadySent)
      : [];
    // รอบ 23 ที่มีใบผ่าน สรุปบอกใบที่ล้มอยู่แล้ว
    const main = round === SARA_SUMMARY_ROUND || mine.every((r) => r.error !== undefined) ? undefined : mine.find((r) => r.report === LIST_OF_REQUESTS.id);
    const mainFailed = main?.error === undefined ? [] : unsent([mainReportFailedAlert({ site: 'sara', round, at, report: main.report, error: main.error })], alreadySent);
    return [...wholeRoundFailedIfNew({ site: 'sara', round, at, results: mine, alreadySent }), ...mainFailed, ...notices, ...summary];
  });

/**
 * Alert after an extraction round (ADR-0014, `export --round HH`): one alert when every report of this round failed (login/browser trouble), once per round per day;
 * a partly failed round is not an alert. Reads only today's `_run.json` (`@round-HH` ids) — no status evaluation, never throws, never changes the exit code.
 */
export const notifyRound = async (opts: Parameters<typeof notifyWholeRoundFailed>[0]): Promise<NotifyResult> =>
  !isRoundHour(opts.round)
    ? { status: 'skipped', reason: `unknown round ${JSON.stringify(opts.round)} — no Discord alert` } // the export itself already refused it (exit 1); never a silent "nothing to report"
    : notifyWholeRoundFailed(opts);

/**
 * แจ้งผลของ `exporter upload` หนึ่งรอบ (ticket 05 ของ `exporter-upload-to-uploader`) — เรียกทุกครั้งหลัง
 * `uploadFolder` จบ ไม่ว่าจะมีปัญหาหรือไม่ (ฟังก์ชันข้อความเองตัดสินว่าควรส่งอะไร รวมถึงไม่ส่งเลยถ้าไม่มีอะไรเกิดขึ้น
 * จริง) ใช้ log/ตัวส่งไฟล์เดียวกับ `notifyDiscord` แต่ส่งเข้า `DISCORD_WEBHOOK_URL_UPLOAD` คนละ channel (เจ้าของระบบขอ 2026-10-18)
 */
export async function notifyUpload(opts: {
  readonly result: UploadRunResult;
  readonly now?: Date;
  readonly dataDir?: string;
  readonly envFile?: string;
  readonly dryRun?: boolean;
  /** ระยะเวลาของรอบ upload (ms) สำหรับ subtext ของสรุป */
  readonly durationMs?: number;
  /** เครื่องนี้ประกาศรายงานว่างจริงไหม (UPLOADER_SEND_EMPTY) — false = ไม่แสดง "empty not announced" ในสรุป · ไม่ใส่ = แสดงเหมือนเดิม */
  readonly sendEmpty?: boolean;
}): Promise<NotifyResult> {
  const now = opts.now ?? new Date();
  const dataDir = opts.dataDir ?? defaultDataDir();
  const envFile = opts.envFile ?? defaultEnvFile();
  let redact = (s: string) => s;
  try {
    const url = readWebhookUrl(envFile, 'upload');
    if (url !== null) redact = webhookRedactor(url);
    if (url === null && !opts.dryRun) return { status: 'skipped', reason: 'DISCORD_WEBHOOK_URL_UPLOAD is not set in exporter/.env — skipping Discord' };
    const log = await readNotifyLog(dataDir);
    const messages = uploadDiscordMessages(opts.result, {
      at: now.toISOString(),
      alreadySent: new Set(Object.keys(log.sent)),
      run: { ...(opts.durationMs !== undefined ? { durationMs: opts.durationMs } : {}) },
      ...(opts.sendEmpty !== undefined ? { sendEmpty: opts.sendEmpty } : {}),
    });
    if (opts.dryRun) return { status: 'dry-run', messages };
    if (url === null || messages.length === 0) return { status: 'sent', messages: 0 };
    return await sendAndLog(dataDir, url, messages, now);
  } catch (err) {
    return { status: 'failed', sent: 0, error: redact(`Discord notification failed — ${err instanceof Error ? err.message : String(err)}`) };
  }
}

/** เตือนเมื่อยอดเงิน 2captcha ต่ำกว่านี้ (USD) — ที่ราว $0.003 ต่อวัน ($1 ≈ 300 วัน) เตือนไว้ก่อนนานเกินพอ */
export const LOW_BALANCE_USD = 1;

/** ข้อความเตือนยอดต่ำ — null เมื่อยอดพอ · คีย์ต่อวัน (เวลาไทย) จึงเตือนวันละครั้งตราบที่ยังต่ำ */
export function lowBalanceMessage(balance: number, today: string, threshold: number = LOW_BALANCE_USD): DiscordMessage | null {
  if (!(balance < threshold)) return null;
  return {
    keys: [`captcha-balance@${today}`],
    content: `### 2captcha balance low\n**$${balance.toFixed(2)}** left — FoodStory auto-login stops when it runs out. Top up at 2captcha.com.`,
    accentColor: DISCORD_COLOR.action,
  };
}

/**
 * เช็คยอดเงิน 2captcha หลังรอบ FoodStory ที่รันเอง แล้วเตือนเข้า channel export ถ้าต่ำกว่าเกณฑ์ (ADR-0010) · `getBalance` ไม่มี
 * (= ไม่มีคีย์) หรือดึงไม่ได้ = ข้ามเงียบ ๆ ไม่โยน ไม่เปลี่ยน exit code ของรอบ export · คีย์ API ไม่ถูกอ่านที่นี่ ไม่อยู่ในข้อความ/บันทึก
 */
export async function notifyCaptchaBalance(opts: {
  readonly getBalance: (() => Promise<number>) | undefined;
  readonly now?: Date;
  readonly dataDir?: string;
  readonly envFile?: string;
  readonly threshold?: number;
}): Promise<NotifyResult> {
  const now = opts.now ?? new Date();
  const dataDir = opts.dataDir ?? defaultDataDir();
  const envFile = opts.envFile ?? defaultEnvFile();
  if (opts.getBalance === undefined) return { status: 'skipped', reason: 'no 2captcha key — not checking the balance' };
  let redact = (s: string) => s;
  try {
    const url = readWebhookUrl(envFile, 'export');
    if (url !== null) redact = webhookRedactor(url);
    if (url === null) return { status: 'skipped', reason: 'DISCORD_WEBHOOK_URL_EXPORT is not set in exporter/.env — skipping the 2captcha balance alert' };
    let balance: number;
    try {
      balance = await opts.getBalance();
    } catch {
      return { status: 'skipped', reason: 'could not read the 2captcha balance — skipping this round' };
    }
    const message = lowBalanceMessage(balance, formatISO(thaiToday(now)), opts.threshold);
    if (message === null) return { status: 'sent', messages: 0 };
    const log = await readNotifyLog(dataDir);
    if (message.keys.every((k) => k in log.sent)) return { status: 'sent', messages: 0 }; // เตือนวันนี้ไปแล้ว
    return await sendAndLog(dataDir, url, [message], now);
  } catch (err) {
    return { status: 'failed', sent: 0, error: redact(`Discord notification failed — ${err instanceof Error ? err.message : String(err)}`) };
  }
}

/** บรรทัดเดียวสำหรับท้ายรอบ export / คำสั่ง notify */
export function describeNotify(r: NotifyResult): string {
  if (r.status === 'skipped') return `Discord: ${r.reason}`;
  if (r.status === 'dry-run') return `Discord (dry run): would send ${r.messages.length} message(s) — nothing sent or recorded`;
  if (r.status === 'failed') {
    return `⚠ Discord: could not send (${r.sent} message(s) sent) — ${r.error} · recorded in data/_notify/discord.json; the next run sends the rest by itself`;
  }
  return r.messages === 0 ? 'Discord: nothing new to report' : `Discord: sent ${r.messages} message(s)`;
}
