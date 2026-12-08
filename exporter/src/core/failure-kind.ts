/**
 * Why a report failed, as a small closed set that readers can group by — instead of every reader guessing from the free-text error.
 *
 * The kind is decided by the CAUSE, not by the step that failed: a login that fails because DNS is down is `dns`, not `login`.
 * Classified once, at the single point where results are recorded (`recordRun` in run-record.ts), for every Site.
 * The input is the already redacted error text (an Error stack starts with `<ClassName>: <message>`).
 */
import { maskApiKeyParams } from './redact.ts';

// ── Failure kind ───────────────────────────────────────────────────────────────────────────────────────────

export type ErrorKind = 'login' | 'dns' | 'network' | 'form' | 'other';

// A DNS error needs its own marker: the Chromium code, or node's getaddrinfo ENOTFOUND / EAI_AGAIN. A bare "ENOTFOUND" word in other text is not DNS.
const DNS = /ERR_NAME_NOT_RESOLVED|getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)/;
// Includes a `page.goto` timeout: a navigation that never completes is a connectivity cause (a click timeout on a loaded page is not).
// `[exporter:preflight]` is our own tag on a failed reachability probe: whatever the probe could not complete is a connectivity cause, never a login problem.
export const PREFLIGHT_TAG = '[exporter:preflight]';
const NETWORK = /net::ERR_|\[exporter:preflight\]|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|page\.goto: Timeout/;
// Our own error classes. An Error stack starts with the class name, optionally after "Error: " prefixes or the status word FoodStory puts in front of a note ("failed: ", "truncated: ").
// Anchored on purpose: page content that merely quotes "* invalid date" must not count as a form error.
const PREFIX = '(?:(?:Error|failed|truncated): )*';
const LOGIN_CLASS = new RegExp(`^${PREFIX}(?:LoginError|SessionLostError|CaptchaError)\\b`);
const FORM_CLASS = new RegExp(`^${PREFIX}(?:WebFormsError|NoDownloadError)\\b`);

/** A failed report as readers see it: the recorded kind when there is one, otherwise worked out from the text (files written before `errorKind` existed). */
export type KindedFailure = { readonly error: string; readonly errorKind?: ErrorKind };
export const kindOfFailure = (f: KindedFailure): ErrorKind => f.errorKind ?? classifyFailure(f.error);

/**
 * `dns` and `network` have one cause that explains many failures at once (the machine or the line is down), so readers show them as ONE count per cause
 * instead of one line per report. Other kinds keep their own wording because each needs its own look.
 */
export const isInfraKind = (kind: ErrorKind): kind is 'dns' | 'network' => kind === 'dns' || kind === 'network';

// When kinds are tied in a run, the infrastructure causes win: they explain many failures at once and are what an operator must fix first.
const KIND_PRIORITY: readonly ErrorKind[] = ['dns', 'network', 'login', 'form', 'other'];

/** The most common kind of a run's failures; ties go to the earlier kind in {@link KIND_PRIORITY}. */
export function dominantKind(byKind: Readonly<Partial<Record<ErrorKind, number>>>): ErrorKind {
  let best: ErrorKind = 'other';
  let bestCount = 0;
  for (const kind of KIND_PRIORITY) {
    const n = byKind[kind] ?? 0;
    if (n > bestCount) { best = kind; bestCount = n; }
  }
  return best;
}

/**
 * Order matters: a network cause wins over the login wrapper and over class names (a login that fails because DNS is down is `dns`).
 * Error classes of ours that are not listed (ScrapeError, RowCapError, GateError, VerifyError, XlsxError, ...) fall to `other` on purpose.
 */
export function classifyFailure(error: string): ErrorKind {
  const wrapped = isLoginFailureReason(error);
  const text = wrapped ? (loginFailureDetail(error) ?? error) : error; // the wrapper carries the real cause inside — look inside it
  if (DNS.test(text)) return 'dns';
  if (NETWORK.test(text)) return 'network';
  if (wrapped || LOGIN_CLASS.test(text)) return 'login';
  if (FORM_CLASS.test(text)) return 'form';
  return 'other';
}

// ── "Login failed for the whole round" wrapper ─────────────────────────────────────────────────────────────
// The writer (the Sites) and the readers (status / Discord / classifyFailure) share this one definition. It lives here, not in run-record.ts,
// so that classification and the wrapper cannot form an import cycle; run-record.ts re-exports the three helpers for existing callers.

/**
 * ตัวบอกว่าผลล้มมาจาก **login ล้มทั้งรอบ** (exporter-foodstory-scheduled-daily ใบ 02) — รอบที่ login ไม่ผ่านบันทึกทุกรายงานในแผนเป็นล้มด้วยเหตุผล
 * `<prefix><รายละเอียด><suffix>` ให้ status/Discord รวมเป็นบรรทัดเดียว แทนการไล่ชื่อรายงานที่ล้มด้วยเหตุผลเดียวกัน · ที่เดียวทั้งฝั่งเขียน (Site) และฝั่งอ่าน
 * (status/Discord) — แบบเดียวกับตัวบอก "ยังไม่มี document_type" ใน uploader.ts: เช็คทั้ง prefix และ suffix (code review ใบ 02) เพราะข้อความ error จาก
 * เว็บ/Playwright ขึ้นต้นด้วยอะไรก็ได้ แต่ไม่มีทางลงท้ายด้วยแท็กภายในของเราเอง — เช็คแค่ prefix เสี่ยงกลืนความล้มจริงแบบเงียบ ๆ
 */
const LOGIN_FAILED_SUFFIX = ' [exporter:login-failed]';
// Only the TAG says "this is our wrapper" (web text can never end with our internal tag); the wording in front of the detail is cosmetic and may change.
// Known wordings, used to cut the detail out: the one written today (Thai — a later ticket makes it English) and the English one it will become.
const LOGIN_FAILED_PREFIXES = ['login failed for the whole round: ', 'login ล้มทั้งรอบ: '] as const; // legacy-text: the Thai wording older runs wrote into _run.json; still recognised
export const loginFailureReason = (detail: string): string => `${LOGIN_FAILED_PREFIXES[0]}${detail}${LOGIN_FAILED_SUFFIX}`;
export const isLoginFailureReason = (error: string): boolean => error.endsWith(LOGIN_FAILED_SUFFIX);
/** รายละเอียดของ login ที่ล้ม (ไม่มีตัวบอก) · ผลล้มแบบอื่น = null */
export const loginFailureDetail = (error: string): string | null => {
  if (!isLoginFailureReason(error)) return null;
  const body = error.slice(0, -LOGIN_FAILED_SUFFIX.length);
  const prefix = LOGIN_FAILED_PREFIXES.find((p) => body.startsWith(p));
  return maskApiKeyParams(prefix === undefined ? body : body.slice(prefix.length));
};
