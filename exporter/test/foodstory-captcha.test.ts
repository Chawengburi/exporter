import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginFailureReason, loginFailureDetail } from '../src/core/failure-kind.ts';
import { reasonLine, redactError, createRedactor } from '../src/core/redact.ts';
import {
  CaptchaError,
  detectCaptcha,
  DEFAULT_SOLVE_ATTEMPTS,
  extractSitekey,
  maskCaptchaKey,
  maskedError,
  selectLoginMode,
  solveWithRetry,
} from '../src/sites/foodstory/captcha.ts';

/**
 * Seam ของ ticket 01: ตรรกะการตัดสินใจ login ของ FoodStory ที่เทสต์ได้โดยไม่เปิดเบราว์เซอร์จริง
 * และไม่จ่ายเครดิต 2captcha — port `CaptchaSolver` ถูก fake ทั้งหมด
 */

test('selectLoginMode: มี solver → auto-solve (headless หรือไม่ก็ได้) · ไม่มี + headful → human-wait', () => {
  assert.equal(selectLoginMode({ hasSolver: true, headless: true }), 'auto-solve');
  assert.equal(selectLoginMode({ hasSolver: true, headless: false }), 'auto-solve');
  assert.equal(selectLoginMode({ hasSolver: false, headless: false }), 'human-wait');
});

// exporter-foodstory-scheduled-daily ใบ 03 — ไม่มีคีย์ + headless = ไม่มีใครเห็นหน้าจอให้แก้ captcha: ล้มทันที แทนการรอคน 5 นาทีแล้วค่อยล้ม
test('🔴 selectLoginMode: ไม่มี solver + headless → cannot-solve (login ล้มทันที ไม่รอคนที่มองไม่เห็นหน้าจอ)', () => {
  assert.equal(selectLoginMode({ hasSolver: false, headless: true }), 'cannot-solve');
});

// --- extractSitekey: data-sitekey attribute ชนะ, ไม่งั้นอ่าน k จาก src ของ anchor iframe ---

test('extractSitekey: มี data-sitekey attribute → ใช้ค่านั้นเลย (ชนะ anchor)', () => {
  const key = extractSitekey({
    dataSitekeyAttr: '6LdATTR_key',
    anchorSrc: 'https://www.google.com/recaptcha/api2/anchor?ar=1&k=6LdANCHOR_key&co=xyz',
  });
  assert.equal(key, '6LdATTR_key');
});

test('extractSitekey: ไม่มี attribute → อ่าน k จาก src ของ anchor iframe', () => {
  const key = extractSitekey({
    dataSitekeyAttr: null,
    anchorSrc: 'https://www.google.com/recaptcha/api2/anchor?ar=1&k=6LdANCHOR_key&co=xyz&hl=th',
  });
  assert.equal(key, '6LdANCHOR_key');
});

test('extractSitekey: ไม่มีทั้ง attribute และ anchor → error ชัด', () => {
  assert.throws(() => extractSitekey({ dataSitekeyAttr: null, anchorSrc: null }), /sitekey/i);
});

test('extractSitekey: anchor src ไม่มี k → error ชัด', () => {
  assert.throws(
    () => extractSitekey({ dataSitekeyAttr: null, anchorSrc: 'https://www.google.com/recaptcha/api2/anchor?ar=1&co=xyz' }),
    /sitekey/i,
  );
});

// --- solveWithRetry: ลองซ้ำตามเพดาน, token ว่าง = ใช้ไม่ได้ ---

/** fake solver นับจำนวนครั้งที่ถูกเรียก ตามสคริปต์ผลลัพธ์ที่กำหนด */
function fakeSolve(results: Array<string | Error>): { solve: () => Promise<string>; calls: () => number } {
  let i = 0;
  return {
    calls: () => i,
    solve: async () => {
      const r = results[Math.min(i, results.length - 1)]!;
      i += 1;
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

test('solveWithRetry: สำเร็จครั้งแรก → คืน token เรียก solve ครั้งเดียว', async () => {
  const f = fakeSolve(['tok-123']);
  assert.equal(await solveWithRetry(f.solve, { attempts: 3 }), 'tok-123');
  assert.equal(f.calls(), 1);
});

test('solveWithRetry: โยนสองครั้งแล้วค่อยสำเร็จ → คืน token หยุดเรียก', async () => {
  const f = fakeSolve([new Error('503'), new Error('503'), 'tok-ok']);
  assert.equal(await solveWithRetry(f.solve, { attempts: 3 }), 'tok-ok');
  assert.equal(f.calls(), 3);
});

test('solveWithRetry: token ว่าง = ใช้ไม่ได้ ลองต่อ', async () => {
  const f = fakeSolve(['', '  ', 'tok-ok']);
  assert.equal(await solveWithRetry(f.solve, { attempts: 3 }), 'tok-ok');
  assert.equal(f.calls(), 3);
});

test('solveWithRetry: ล้มครบทุกครั้ง → โยน CaptchaError เรียกครบตามเพดาน', async () => {
  const f = fakeSolve([new Error('boom')]);
  await assert.rejects(() => solveWithRetry(f.solve, { attempts: 3 }), CaptchaError);
  assert.equal(f.calls(), 3);
});

test('DEFAULT_SOLVE_ATTEMPTS อยู่ในช่วง 2–3 ตามที่ตกลงไว้', () => {
  assert.ok(DEFAULT_SOLVE_ATTEMPTS >= 2 && DEFAULT_SOLVE_ATTEMPTS <= 3);
});

// --- detectCaptcha: Turnstile ชนะ (key 0x4… ส่งเป็น googlekey ไม่ได้ — บั๊ก 2026-11-13) ---

test('🔴 detectCaptcha: มี .cf-turnstile → turnstile + sitekey ของมัน (ไม่ใช่ reCAPTCHA)', () => {
  assert.deepEqual(
    detectCaptcha({ turnstileSitekey: '0x4AAAAAAF0YWe9CFMjehTac', dataSitekeyAttr: null, anchorSrc: null }),
    { kind: 'turnstile', sitekey: '0x4AAAAAAF0YWe9CFMjehTac' },
  );
});

test('detectCaptcha: ไม่มี Turnstile → ตกไป reCAPTCHA เดิม (anchor k)', () => {
  assert.deepEqual(
    detectCaptcha({
      turnstileSitekey: null,
      dataSitekeyAttr: null,
      anchorSrc: 'https://www.google.com/recaptcha/api2/anchor?ar=1&k=6LdABC',
    }),
    { kind: 'recaptcha', sitekey: '6LdABC' },
  );
});

test('detectCaptcha: ไม่มีทั้งสองชนิด → CaptchaError', () => {
  assert.throws(() => detectCaptcha({ turnstileSitekey: null, dataSitekeyAttr: null, anchorSrc: null }), CaptchaError);
});

// 2026-12-08: a DNS failure put the live 2captcha key (in the request URL) into status / Discord / _run.json — FAKE_KEY below is a made-up value
const FAKE_KEY = 'FAKEKEY0123456789abcdef0123456789';
const LEAKY = `request to https://2captcha.com/in.php?key=${FAKE_KEY}&json=1&header_acao=1&soft_id=4587&pageurl=https%3A%2F%2Fowner.foodstory.co%2F&method=turnstile failed, reason: getaddrinfo ENOTFOUND 2captcha.com`;

test('🔴 maskCaptchaKey: the key= query value is masked, the rest of the message stays readable', () => {
  const out = maskCaptchaKey(LEAKY);
  assert.ok(!out.includes(FAKE_KEY), out);
  assert.match(out, /in\.php\?key=«redacted»&json=1/);
  assert.match(out, /ENOTFOUND 2captcha\.com/);
});

test('🔴 solveWithRetry: the CaptchaError of a failing solver never carries the API key', async () => {
  await assert.rejects(
    solveWithRetry(async () => { throw new Error(LEAKY); }, { attempts: 2 }),
    (err: unknown) => err instanceof CaptchaError && !err.message.includes(FAKE_KEY) && err.message.includes('ENOTFOUND'),
  );
});

test('🔴 maskCaptchaKey: apikey= / api_key= / clientKey= / percent-encoded = / JSON body are masked too, ordinary text is untouched', () => {
  for (const text of [
    `GET /res.php?action=getbalance&apikey=${FAKE_KEY}&json=1`,
    `https://x/in.php?api_key=${FAKE_KEY}`,
    `{"clientKey":"${FAKE_KEY}","task":{}}`,
    `url=https%3A%2F%2F2captcha.com%2Fin.php%3Fkey%3D${FAKE_KEY}%26json%3D1`.replace('%3Fkey%3D', '?key%3D'),
  ]) assert.ok(!maskCaptchaKey(text).includes(FAKE_KEY), maskCaptchaKey(text));
  assert.equal(maskCaptchaKey('monkey=banana and hotkey=ctrl'), 'monkey=banana and hotkey=ctrl');
});

test('maskedError: a new Error with the masked text and no cause', () => {
  const e = maskedError(new Error(LEAKY));
  assert.ok(!e.message.includes(FAKE_KEY) && e.cause === undefined);
  assert.equal(maskedError('plain').message, 'plain');
});

// records written BEFORE the fix still hold the key in _run.json — status / Discord must not print it when they read them back
test('🔴 a stored failure that already holds the key is masked when read back (reasonLine, loginFailureDetail) and when written (redactError)', () => {
  const stored = loginFailureReason(`automatic captcha solving failed: could not solve the captcha after 3 attempts — last cause: ${LEAKY}`);
  assert.ok(!reasonLine(stored).includes(FAKE_KEY), reasonLine(stored));
  assert.ok(!(loginFailureDetail(stored) ?? '').includes(FAKE_KEY));
  assert.ok(!redactError(new Error(LEAKY), createRedactor([])).includes(FAKE_KEY));
});
