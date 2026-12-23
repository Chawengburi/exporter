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

/** ล้มรอบเดียว = รอบถัดไปดึงใหม่เอง · สองรอบติดกัน หรือรอบ 23 (รอบเดียวที่ดึงย้อนยาว) = ปัญหา · รอบทดลองไม่นับ */
function failureLevel(history: readonly Result[], scheduled: boolean): { readonly level: StatusLevel; readonly note: string } {
  if (!scheduled) return { level: 'action', note: 'run the round again by hand' };
  const counted = history.filter((r) => !TRIAL_ROUNDS.includes(r.round));
  const failures = counted.length - 1 - counted.findLastIndex((r) => r.outcome.status === 'ok');
  const lastFailed = counted.at(-1)?.outcome.status === 'failed';
  return lastFailed && (failures >= 2 || counted.at(-1)!.round === '23')
    ? { level: 'problem', note: 'the next round tries again by itself; if it keeps failing, tell the administrator' }
    : { level: 'info', note: 'the next round tries again by itself' };
}

function latestLines(all: ReturnType<typeof resultsOf>, scheduled: boolean): StatusLine[] {
  // รายงานที่ต้องมี = ที่รอบล่าสุดบันทึกไว้ (ทุกรอบลองทุกใบ) — ไม่ต้องรู้จักแคตตาล็อกของ Site
  const lastDay = all.at(-1)!.result.day;
  const reports = [...new Set(all.filter((r) => r.result.day === lastDay).map((r) => r.report))].sort();
  const views = reports.map((report) => {
    const history = all.filter((r) => r.report === report).map((r) => r.result);
    return { report, history, last: history.at(-1)!, lastOk: history.findLast((r) => r.outcome.status === 'ok') };
  });
  const success = (r: Result | undefined) => (r === undefined ? 'never succeeded yet' : `last success ${when(r)}`);
  const lines: StatusLine[] = [];
  let loginTold = false;
  for (const { report, history, last, lastOk } of views) {
    const at = `${when(last)} (round ${last.round})`;
    if (last.outcome.status === 'ok') {
      const { rows, range } = last.outcome;
      lines.push({ level: 'ok', text: `${report}  ${at} · ${rows === 0 ? 'empty' : plural(rows, 'row')} · created ${range.from} to ${range.to}` });
      continue;
    }
    const { level, note } = failureLevel(history, scheduled);
    const login = isLoginFailureReason(last.outcome.error);
    if (login && loginTold) continue; // login ล้ม = เรื่องเดียวของทุกใบ
    loginTold ||= login;
    lines.push({
      level,
      text: login
        ? `SARA login failed — ${reasonLine(loginFailureDetail(last.outcome.error) ?? '')} — ${at}, no report was taken — ${success(lastOk)} — ${note}`
        : `${report}  failed ${at} — ${reasonLine(last.outcome.error)} — ${success(lastOk)} — ${note}`,
    });
  }
  return lines;
}

/** รอบที่จบไปแล้วแต่ไม่มีผลเลย ของเมื่อวานและวันนี้ — ไม่นับรอบก่อนผลแรกในคลัง */
function missedRoundLines(all: ReturnType<typeof resultsOf>, today: string, minutes: number): StatusLine[] {
  const first = all[0]!.result;
  return [addDaysISO(today, -1), today].flatMap((day) => {
    const missed = COUNTED_ROUNDS.filter((h) => (day < today || minutes >= roundSettledMin(h))
      && (day > first.day || (day === first.day && h > first.round))
      && !all.some((r) => r.result.day === day && r.result.round === h));
    return missed.length === 0 ? [] : [{
      level: 'problem' as const,
      text: `${day === today ? 'today' : 'yesterday'} ${day}  rounds ${missed.join(', ')} left no result (did not run, or died before recording) — check Windmill`,
    }];
  });
}

export function saraSection(folders: readonly Folder[], at: Date, scheduled: boolean): StatusSection {
  const today = formatISO(thaiToday(at));
  const clock = thaiClock(at);
  const title = scheduled ? `SARA (runs by itself in rounds ${SARA_ROUNDS.join(' · ')})` : 'SARA (automatic rounds are off — a round that did not run is not a problem)';
  const broken = folders.filter((f) => f.record === 'unreadable' && f.day > addDaysISO(today, -RECENT_DAYS))
    .map((f): StatusLine => ({ level: 'problem', text: `${f.day}  _run.json cannot be read (corrupt file) — send a screenshot of this screen to the administrator` }));
  const all = resultsOf(folders);
  if (all.length === 0) {
    const none: StatusLine = scheduled ? { level: 'problem', text: 'no SARA round has ever run — check that Windmill is running and set up' } : { level: 'info', text: 'no round has run yet' };
    return { title, lines: [...broken, none] };
  }
  return { title, lines: [...broken, ...latestLines(all, scheduled), ...(scheduled ? missedRoundLines(all, today, clock.hour * 60 + clock.minute) : [])] };
}
