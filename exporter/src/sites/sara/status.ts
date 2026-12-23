import { addDaysISO, formatISO } from '../../core/order.ts';
import { reasonLine } from '../../core/redact.ts';
import { parseRoundId, SARA_ROUNDS, TRIAL_ROUNDS, type RoundHour } from '../../core/run-planner.ts';
import { isLoginFailureReason, loginFailureDetail, type RecordedOutcome } from '../../core/run-record.ts';
import { roundSettledMin, type Folder, type StatusLevel, type StatusLine, type StatusSection } from '../../core/status.ts';
import { thaiClock, thaiToday } from '../../core/thai-time.ts';

/**
 * ส่วน SARA ของ `exporter status` (exporter-sara ใบ 06) — ผลล่าสุดของแต่ละรายงาน + รอบที่ขาดของเมื่อวาน/วันนี้ (เฉพาะเมื่อเปิดรอบอัตโนมัติ)
 *
 * ไม่ใช้ `siteView` ของ Site อื่น: รอบถัดไปของ SARA ดึงช่วงที่ทับรอบก่อนเสมอ ผลที่ขาดจึงไม่เคย "หายถาวร" และไม่มีรายงานตามวัน snapshot ปิดงวด หรือ captcha
 */

type Now = { readonly today: string; readonly minutes: number };
type Result = { readonly day: string; readonly round: RoundHour; readonly outcome: RecordedOutcome };

/** รอบที่ต้องมีผล — รอบทดลองไม่นับ */
const COUNTED_ROUNDS = SARA_ROUNDS.filter((h) => !TRIAL_ROUNDS.includes(h));
const RECENT_DAYS = 7;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function when(r: Result): string {
  const c = thaiClock(new Date(r.outcome.finishedAt));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${r.day} ${p(c.hour)}:${p(c.minute)}`;
}

/** ผลของรอบทั้งหมดในคลัง เก่า → ใหม่ */
function resultsOf(folders: readonly Folder[]): { readonly report: string; readonly result: Result }[] {
  return folders
    .flatMap(({ day, record }) => (typeof record === 'string' ? [] : Object.entries(record.reports).flatMap(([id, outcome]) => {
      const parsed = parseRoundId(id);
      return parsed === null ? [] : [{ report: parsed.base, result: { day, round: parsed.round, outcome } }];
    })))
    .sort((a, b) => a.result.outcome.finishedAt.localeCompare(b.result.outcome.finishedAt));
}

/** รอบนั้นจบแล้วรวมการรันซ้ำที่ :30 (กติกาเดียวกับ Site อื่น) */
const settled = (day: string, round: RoundHour, now: Now): boolean => day < now.today || (day === now.today && now.minutes >= roundSettledMin(round));

/** ล้มรอบเดียว หรือยังเหลือการรันซ้ำที่ :30 = รอดู · สองรอบติดกัน หรือรอบ 23 (รอบเดียวที่ดึงย้อนยาว) = ปัญหา · รอบทดลองไม่นับ */
function failureLevel(history: readonly Result[], scheduled: boolean, now: Now): { readonly level: StatusLevel; readonly note: string } {
  if (!scheduled) return { level: 'action', note: 'run the round again by hand' };
  const counted = history.filter((r) => !TRIAL_ROUNDS.includes(r.round) && (r.outcome.status === 'ok' || settled(r.day, r.round, now)));
  const failures = counted.length - 1 - counted.findLastIndex((r) => r.outcome.status === 'ok');
  const lastFailed = counted.at(-1)?.outcome.status === 'failed';
  const next = history.every((r) => r.round === '23') ? 'the next round 23' : 'the next round';
  return lastFailed && (failures >= 2 || counted.at(-1)!.round === '23')
    ? { level: 'problem', note: `${next} tries again by itself; if it keeps failing, tell the administrator` }
    : { level: 'info', note: `${next} tries again by itself` };
}

function latestLines(all: ReturnType<typeof resultsOf>, scheduled: boolean, now: Now): StatusLine[] {
  // รายงานที่ต้องมี = ที่บันทึกไว้ใน 7 วันก่อนผลล่าสุด (บางใบดึงแค่รอบ 23 และตอนรันด้วยมืออาจเว้นวัน) — ไม่ต้องรู้จักแคตตาล็อกของ Site
  const since = addDaysISO(all.at(-1)!.result.day, -RECENT_DAYS);
  const lastSuccess = all.findLast((r) => r.result.outcome.status === 'ok')?.result.outcome.finishedAt ?? '';
  const reports = [...new Set(all.filter((r) => r.result.day >= since).map((r) => r.report))].sort();
  const views = reports.map((report) => {
    const history = all.filter((r) => r.report === report).map((r) => r.result);
    return { report, history, last: history.at(-1)!, lastOk: history.findLast((r) => r.outcome.status === 'ok') };
  });
  const success = (r: Result | undefined) => (r === undefined ? 'never succeeded yet' : `last success ${when(r)}`);
  const lines: StatusLine[] = [];
  const loginLines: StatusLine[] = [];
  const missedByLogin: { readonly report: string; readonly last: Result }[] = [];
  for (const { report, history, last, lastOk } of views) {
    const at = `${when(last)} (round ${last.round})`;
    if (last.outcome.status === 'ok') {
      const { rows, range, requestedRange } = last.outcome;
      lines.push({ level: 'ok', text: `${report}  ${at} · ${rows === 0 ? 'empty' : plural(rows, 'row')} · created ${range.from} to ${range.to}${requestedRange === undefined ? '' : ` (asked from ${requestedRange.from}, the site gives no older ones)`}` });
      continue;
    }
    const { level, note } = failureLevel(history, scheduled, now);
    const login = isLoginFailureReason(last.outcome.error);
    if (login && last.outcome.finishedAt < lastSuccess) { missedByLogin.push({ report, last }); continue; }
    (login ? loginLines : lines).push({
      level,
      text: login
        ? `SARA login failed — ${reasonLine(loginFailureDetail(last.outcome.error) ?? '')} — ${at}, no report was taken — ${success(lastOk)} — ${note}`
        : `${report}  failed ${at} — ${reasonLine(last.outcome.error)} — ${success(lastOk)} — ${note}`,
    });
  }
  // login ล้ม = เรื่องเดียวของทุกใบ — บอกบรรทัดเดียวด้วยระดับที่หนักที่สุด
  const loginLine = loginLines.find((l) => l.level === 'problem') ?? loginLines[0];
  // ใบที่ดึงแค่รอบ 23 พลาดเพราะ login ล้มครั้งนั้น แต่รอบหลังเข้าได้แล้ว — ไม่ใช่ปัญหา login ที่ยังอยู่
  if (missedByLogin.length > 0) {
    lines.push({
      level: scheduled ? 'info' : 'action',
      text: `${missedByLogin.map((m) => m.report).join(', ')}  not taken ${when(missedByLogin[0]!.last)} because the login failed then; it works again — ${scheduled ? 'the next round 23 takes them' : 'run round 23 again by hand'}`,
    });
  }
  return loginLine === undefined ? lines : [loginLine, ...lines];
}

/** รอบที่จบไปแล้วแต่ไม่มีผลเลย ของเมื่อวานและวันนี้ — นับตั้งแต่วันเปิดสวิตช์ · วันที่เปิดนับเฉพาะรอบหลังผลแรกของวันนั้น */
function missedRoundLines(all: ReturnType<typeof resultsOf>, from: string, now: Now): StatusLine[] {
  const { today } = now;
  const firstOnStartDay = all.find((r) => r.result.day === from)?.result.round;
  return [addDaysISO(today, -1), today].flatMap((day) => {
    const missed = COUNTED_ROUNDS.filter((h) => settled(day, h, now)
      && (day > from || (day === from && firstOnStartDay !== undefined && h > firstOnStartDay))
      && !all.some((r) => r.result.day === day && r.result.round === h));
    return missed.length === 0 ? [] : [{
      level: 'problem' as const,
      text: `${day === today ? 'today' : 'yesterday'} ${day}  rounds ${missed.join(', ')} left no result (did not run, or died before recording) — check Windmill`,
    }];
  });
}

/** `scheduledFrom` = สวิตช์รอบอัตโนมัติ (`SARA_SCHEDULED_FROM`) */
export function saraSection(folders: readonly Folder[], at: Date, scheduledFrom: string | null): StatusSection {
  const today = formatISO(thaiToday(at));
  const clock = thaiClock(at);
  const now: Now = { today, minutes: clock.hour * 60 + clock.minute };
  const scheduled = scheduledFrom !== null && scheduledFrom <= today;
  const title = scheduled ? `SARA (runs by itself in rounds ${SARA_ROUNDS.join(' · ')})` : 'SARA (automatic rounds are off — a round that did not run is not a problem)';
  const broken = folders.filter((f) => f.record === 'unreadable' && f.day > addDaysISO(today, -RECENT_DAYS))
    .map((f): StatusLine => ({ level: 'problem', text: `${f.day}  _run.json cannot be read (corrupt file) — send a screenshot of this screen to the administrator` }));
  const all = resultsOf(folders);
  if (all.length === 0) {
    const none: StatusLine = scheduled ? { level: 'problem', text: 'no SARA round has ever run — check that Windmill is running and set up' } : { level: 'info', text: 'no round has run yet' };
    return { title, lines: [...broken, none] };
  }
  return { title, lines: [...broken, ...latestLines(all, scheduled, now), ...(scheduled ? missedRoundLines(all, scheduledFrom, now) : [])] };
}
