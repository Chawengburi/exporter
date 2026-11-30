/**
 * Why a report failed, as a small closed set that readers can group by — instead of every reader guessing from the free-text error.
 *
 * The kind is decided by the CAUSE, not by the step that failed: a login that fails because DNS is down is `dns`, not `login`.
 * Classified once, at the single point where results are recorded (`recordRun` in run-record.ts), for every Site.
 * The input is the already redacted error text (an Error stack starts with `<ClassName>: <message>`).
 */

/**
 * ตัวบอกว่าผลล้มมาจาก **login ล้มทั้งรอบ** (exporter-foodstory-scheduled-daily ใบ 02) — รอบที่ login ไม่ผ่านบันทึกทุกรายงานในแผนเป็นล้มด้วยเหตุผล
 * `<prefix><รายละเอียด><suffix>` ให้ status/Discord รวมเป็นบรรทัดเดียว แทนการไล่ชื่อรายงานที่ล้มด้วยเหตุผลเดียวกัน · ที่เดียวทั้งฝั่งเขียน (Site) และฝั่งอ่าน
 * (status/Discord) — แบบเดียวกับตัวบอก "ยังไม่มี document_type" ใน uploader.ts: เช็คทั้ง prefix และ suffix (code review ใบ 02) เพราะข้อความ error จาก
 * เว็บ/Playwright ขึ้นต้นด้วยอะไรก็ได้ แต่ไม่มีทางลงท้ายด้วยแท็กภายในของเราเอง — เช็คแค่ prefix เสี่ยงกลืนความล้มจริงแบบเงียบ ๆ
 */
const LOGIN_FAILED_PREFIX = 'login ล้มทั้งรอบ: ';
const LOGIN_FAILED_SUFFIX = ' [exporter:login-failed]';
export const loginFailureReason = (detail: string): string => `${LOGIN_FAILED_PREFIX}${detail}${LOGIN_FAILED_SUFFIX}`;
export const isLoginFailureReason = (error: string): boolean => error.startsWith(LOGIN_FAILED_PREFIX) && error.endsWith(LOGIN_FAILED_SUFFIX);
/** รายละเอียดของ login ที่ล้ม (ไม่มีตัวบอก) · ผลล้มแบบอื่น = null */
export const loginFailureDetail = (error: string): string | null =>
  isLoginFailureReason(error) ? error.slice(LOGIN_FAILED_PREFIX.length, -LOGIN_FAILED_SUFFIX.length) : null;

export type ErrorKind = 'login' | 'dns' | 'network' | 'form' | 'other';

export const ERROR_KINDS: readonly ErrorKind[] = ['login', 'dns', 'network', 'form', 'other'];

const DNS = /ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|getaddrinfo/;
const NETWORK = /net::ERR_|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EPIPE|page\.goto: Timeout/;
// class names of our own errors (an Error stack starts with the class name)
const LOGIN_CLASS = /^(LoginError|SessionLostError|CaptchaError)\b/;
const FORM_CLASS = /^WebFormsError\b|\* invalid date|\* mandatory item/; // the site's own rejection texts count even when the class name is missing

export function classifyFailure(error: string): ErrorKind {
  // the wrapper written for "login failed for the whole round" carries the real cause inside — look inside it
  const wrapped = isLoginFailureReason(error);
  const text = wrapped ? (loginFailureDetail(error) ?? error) : error;
  if (DNS.test(text)) return 'dns';
  if (NETWORK.test(text)) return 'network';
  if (wrapped || LOGIN_CLASS.test(text)) return 'login';
  if (FORM_CLASS.test(text)) return 'form';
  return 'other';
}
