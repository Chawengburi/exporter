/**
 * ตัวกรองความลับออกจากข้อความก่อนพิมพ์ / ก่อนโยน error
 *
 * ทำไมต้องมี: ข้อความ error ของ Playwright ชอบแนบ HTML ของหน้าหรือค่าที่กรอกลงฟอร์มมาด้วย
 * และหน้า HotelTime เป็น WebForms ที่ echo ค่าใน __VIEWSTATE — รหัสผ่านจึงหลุดลง log
 * ได้ง่ายกว่าที่คิด ทุกอย่างที่จะพิมพ์ออกจอหรือลงไฟล์ต้องผ่านตัวนี้ก่อนเสมอ
 */

export type Redactor = (input: string) => string;

const MASK = '«redacted»';

/**
 * ความลับที่สั้นกว่านี้ไม่กรอง — เพราะถ้ารหัสคือ "123" การแทนที่ทุก "123"
 * จะทำลายข้อความจนอ่านไม่ออก และ mask เองก็ไม่ได้ช่วยอะไรเพราะเดาได้อยู่ดี
 */
const MIN_SECRET_LENGTH = 4;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function createRedactor(secrets: readonly (string | undefined | null)[]): Redactor {
  const patterns = secrets
    .filter((s): s is string => typeof s === 'string' && s.length >= MIN_SECRET_LENGTH)
    // ยาวก่อน เผื่อความลับตัวหนึ่งเป็นส่วนหนึ่งของอีกตัว จะได้ไม่กรองครึ่ง ๆ กลาง ๆ
    .sort((a, b) => b.length - a.length)
    .flatMap((secret) => {
      const variants = new Set<string>([secret, encodeURIComponent(secret)]);
      return [...variants].map((v) => new RegExp(escapeRegExp(v), 'g'));
    });

  if (patterns.length === 0) return (input) => input;

  return (input) => patterns.reduce((acc, re) => acc.replace(re, MASK), input);
}

/**
 * Mask the value of an API-key parameter by SHAPE, so it works without knowing the key and also on records written before the key was masked (stored `_run.json`
 * failures are re-read by status / Discord): `key` / `apikey` / `api_key` / `clientKey` in a query string (`=` or percent-encoded `%3D`) and in a JSON body.
 * Origin: the 2captcha SDK puts the key in the request URL and fetch errors repeat the URL (seen 2026-12-08).
 */
const KEY_NAME = '(?:api[_-]?key|client[_-]?key|key)';
const KEY_IN_QUERY = new RegExp(`((?:^|[?&;\\s"'(])${KEY_NAME}(?:=|%3D))[^&\\s"')]+`, 'gi');
const KEY_IN_JSON = new RegExp(`("${KEY_NAME}"\\s*:\\s*")[^"]*`, 'gi');
export function maskApiKeyParams(text: string): string {
  return text.replace(KEY_IN_QUERY, '$1«redacted»').replace(KEY_IN_JSON, '$1«redacted»');
}

/** ดึงข้อความจาก error อะไรก็ได้ให้เป็น string แล้วกรองความลับออก */
export function redactError(err: unknown, redact: Redactor): string {
  return maskApiKeyParams(redact(errorText(err)));
}

export const NO_REASON_TEXT = 'failed with no error text';

/**
 * The text of an error for the record. An error can have an EMPTY message (a bare `new Error()`, an AggregateError, a thrown empty string):
 * its stack then starts with just the name or with nothing, and the reader sees "failed — " with no reason. So the first line is made to say something:
 * name, the code, the cause or the first sub-error, whichever exists.
 */
export function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err).trim() === '' ? NO_REASON_TEXT : String(err);
  const stack = err.stack ?? '';
  const head = (stack.split('\n')[0] ?? '').trim();
  const hasMessage = err.message.trim() !== '' && head !== '';
  if (hasMessage) return stack;
  const code = (err as { code?: unknown }).code;
  const inner =
    err instanceof AggregateError ? err.errors.find((e) => e instanceof Error && e.message !== '') : err.cause instanceof Error ? err.cause : undefined;
  const parts = [
    `${err.name || 'Error'} with no message`,
    typeof code === 'string' && code !== '' ? `code ${code}` : '',
    inner instanceof Error && inner.message !== '' ? `caused by: ${inner.message}` : '',
  ].filter((p) => p !== '');
  const frames = stack.split('\n').filter((l) => l.trim().startsWith('at ')).join('\n');
  return frames === '' ? parts.join(' · ') : `${parts.join(' · ')}\n${frames}`;
}

/** The first line that says something — for one-line summaries; never empty (a record written before this fix can still hold an empty reason) */
export function reasonLine(text: string): string {
  const line = text.split('\n').map((l) => l.trim()).find((l) => l !== '');
  return line === undefined ? NO_REASON_TEXT : maskApiKeyParams(line);
}
