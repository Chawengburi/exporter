import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyFailure, isLoginFailureReason, loginFailureDetail, loginFailureReason, type ErrorKind } from '../src/core/failure-kind.ts';

// The kind is decided by the CAUSE, not by the step that failed: a login that fails because
// DNS is down is `dns`, not `login`.
const CASES: readonly (readonly [string, string, ErrorKind])[] = [
  ['dns: Chromium name not resolved at the login URL', 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://th07.hoteltime.com/pms/login/login.aspx?ReturnUrl=%2fpms%2fWelcomepage.aspx', 'dns'],
  ['dns: node ENOTFOUND', 'Error: getaddrinfo ENOTFOUND owner.foodstory.co', 'dns'],
  ['dns: node EAI_AGAIN', 'Error: getaddrinfo EAI_AGAIN th07.hoteltime.com', 'dns'],
  ['network: connection timed out', 'page.goto: net::ERR_CONNECTION_TIMED_OUT at https://th07.hoteltime.com/pms/', 'network'],
  ['network: internet disconnected', 'page.goto: net::ERR_INTERNET_DISCONNECTED at https://owner.foodstory.co/', 'network'],
  ['network: connection reset', 'Error: read ECONNRESET', 'network'],
  ['network: other net::ERR_', 'page.goto: net::ERR_CERT_COMMON_NAME_INVALID at https://th07.hoteltime.com/', 'network'],
  ['network: navigation timeout', 'page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to "https://th07.hoteltime.com/"', 'network'],
  ['other: a click timeout is not a network error', 'locator.click: Timeout 60000ms exceeded.', 'other'],
  ['form: the site rejected the date', 'WebFormsError: the form was rejected: * invalid date\n    at assertFormAccepted', 'form'],
  ['form: control not found (page layout changed)', 'WebFormsError: expected exactly one button ctl00$pc$btnFind but found 0', 'form'],
  ['other: page content that merely quotes the site rejection text is not a form error', 'Error: unexpected page content: * invalid date', 'other'],
  ['form: an "Error: " prefix before the class name', 'Error: WebFormsError: the form was rejected: * invalid date', 'form'],
  ['login: an "Error: " prefix before the class name', 'Error: LoginError: still on the login page after Submit', 'login'],
  ['network: a goto timeout inside the login wrapper is a network cause', loginFailureReason('page.goto: Timeout 30000ms exceeded.'), 'network'],
  ['dns inside the legacy Thai login wrapper', 'login ล้มทั้งรอบ: page.goto: net::ERR_NAME_NOT_RESOLVED at https://th07.hoteltime.com/ [exporter:login-failed]', 'dns'],
  ['other: a bare ENOTFOUND word in unrelated text is not DNS', 'could not open report ENOTFOUND.xlsx', 'other'],
  ['other: a local pipe error is not a network error', 'Error: write EPIPE', 'other'],
  ['login: wrong credentials', 'LoginError: still on the login page after Submit (https://th07.hoteltime.com/pms/login/login.aspx)', 'login'],
  ['login: Thai message of the existing LoginError', 'LoginError: ล็อกอินไม่สำเร็จ — ยังอยู่ที่หน้า login หลังกด Submit', 'login'],
  ['login: session lost mid-run', 'SessionLostError: redirected back to the login page', 'login'],
  ['login: captcha could not be solved', 'CaptchaError: 2captcha returned no token', 'login'],
  ['login wrapper with a plain cause', loginFailureReason('LoginError: wrong password'), 'login'],
  ['dns wins over the login wrapper (HotelTime)', loginFailureReason('page.goto: net::ERR_NAME_NOT_RESOLVED at https://th07.hoteltime.com/'), 'dns'],
  ['dns wins over the login wrapper (FoodStory)', loginFailureReason('page.goto: net::ERR_NAME_NOT_RESOLVED at https://owner.foodstory.co/'), 'dns'],
  ['network wins over the login wrapper', loginFailureReason('page.goto: net::ERR_CONNECTION_REFUSED at https://owner.foodstory.co/'), 'network'],
  ['legacy Thai login wrapper written by older runs', 'login ล้มทั้งรอบ: bad password [exporter:login-failed]', 'login'],
  ['login: FoodStory prefixes the status to the note ("failed: ...")', 'failed: LoginError: still on the login page after Submit', 'login'],
  ['dns: FoodStory "failed: ..." with a Chromium DNS error', 'failed: page.goto: net::ERR_NAME_NOT_RESOLVED at https://owner.foodstory.co/', 'dns'],
  ['form: a HotelTime class name after the FoodStory status prefix', 'failed: WebFormsError: * invalid date', 'form'],
  ['form: the download that never arrived (own class, same cause as before)', 'NoDownloadError: export clicked but no file arrived', 'form'],
  ['other: FoodStory truncated', 'truncated: row cap reached and the range cannot be split further', 'other'],
  ['other: unknown text', 'something unexpected happened', 'other'],
  ['other: empty text', '', 'other'],
];

for (const [name, error, kind] of CASES) {
  test(`classifyFailure — ${name}`, () => {
    assert.equal(classifyFailure(error), kind);
  });
}

test('classifyFailure ignores a lookalike login wrapper that lacks the internal suffix', () => {
  // the suffix is an internal tag; web text can never end with it, so a bare prefix is not a login failure
  assert.equal(classifyFailure('login ล้มทั้งรอบ: from a page'), 'other');
});

// The wrapper is recognised by its internal tag, not by its (Thai) wording — so the wording can change without breaking readers or old files.
test('a login wrapper with a different prefix is still recognised by its tag; the legacy Thai wording still yields its detail', () => {
  const english = 'login failed for the whole round: bad password [exporter:login-failed]';
  assert.equal(isLoginFailureReason(english), true);
  assert.equal(loginFailureDetail(english), 'bad password');
  assert.equal(classifyFailure(english), 'login');
  const legacy = 'login ล้มทั้งรอบ: bad password [exporter:login-failed]';
  assert.equal(isLoginFailureReason(legacy), true);
  assert.equal(loginFailureDetail(legacy), 'bad password');
  assert.equal(loginFailureDetail('some other prefix: x [exporter:login-failed]'), 'some other prefix: x');
});

test('without the tag it is not a login wrapper, whatever the wording', () => {
  assert.equal(isLoginFailureReason('login failed for the whole round: bad password'), false);
  assert.equal(isLoginFailureReason('login ล้มทั้งรอบ: bad password'), false);
  assert.equal(loginFailureDetail('login ล้มทั้งรอบ: bad password'), null);
});
