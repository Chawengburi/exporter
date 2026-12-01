import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NO_REASON_TEXT, createRedactor, errorText, reasonLine, redactError } from '../src/core/redact.ts';

test('กรองรหัสผ่านออกจากข้อความ', () => {
  const redact = createRedactor(['hunter2secret']);
  assert.equal(redact('login failed for hunter2secret'), 'login failed for «redacted»');
});

test('กรองทุกครั้งที่เจอ ไม่ใช่ครั้งแรกครั้งเดียว', () => {
  const redact = createRedactor(['s3cr3tpw']);
  assert.equal(redact('s3cr3tpw and s3cr3tpw'), '«redacted» and «redacted»');
});

test('กรองรูปแบบ url-encoded ด้วย เพราะ WebForms echo ค่าที่ post กลับมา', () => {
  const redact = createRedactor(['p@ss word']);
  assert.equal(redact('body=p%40ss%20word'), 'body=«redacted»');
});

test('ความลับที่สั้นเกินไปไม่กรอง — จะทำลายข้อความจนอ่านไม่ออก', () => {
  const redact = createRedactor(['abc']);
  assert.equal(redact('abcdef'), 'abcdef');
});

test('ความลับที่ยาวกว่าถูกกรองก่อน ไม่ให้ตัวสั้นกัดตัวยาวขาดครึ่ง', () => {
  const redact = createRedactor(['pass', 'password123']);
  assert.equal(redact('my password123 here'), 'my «redacted» here');
});

test('อักขระพิเศษใน regex ไม่ทำให้พัง', () => {
  const redact = createRedactor(['a.*b[c]$']);
  assert.equal(redact('x a.*b[c]$ y'), 'x «redacted» y');
  assert.equal(redact('x aXXbc y'), 'x aXXbc y');
});

test('ไม่มีความลับให้กรอง ก็คืนข้อความเดิม', () => {
  const redact = createRedactor([undefined, null, '']);
  assert.equal(redact('nothing to hide'), 'nothing to hide');
});

test('redactError กรองความลับที่ติดมากับ stack ของ error', () => {
  const redact = createRedactor(['topsecretvalue']);
  const err = new Error('failed to fill topsecretvalue');
  assert.ok(!redactError(err, redact).includes('topsecretvalue'));
});

test('redactError รับค่าที่ไม่ใช่ Error ได้', () => {
  const redact = createRedactor(['topsecretvalue']);
  assert.equal(redactError('boom topsecretvalue', redact), 'boom «redacted»');
});

// An error with an empty message used to leave "failed — " with no reason in status, _summary.txt and Discord
test('errorText: an error with no message says what it is instead of leaving the reason empty', () => {
  assert.match(errorText(new Error()).split('\n')[0]!, /^Error with no message/);
  const named = new Error('');
  named.name = 'TimeoutError';
  assert.match(errorText(named).split('\n')[0]!, /^TimeoutError with no message/);
});

test('errorText: uses the code, the cause and the first sub-error when there is no message', () => {
  const withCode = Object.assign(new Error(), { code: 'ECONNRESET' });
  assert.match(errorText(withCode).split('\n')[0]!, /code ECONNRESET/);
  const withCause = new Error('', { cause: new Error('getaddrinfo ENOTFOUND host') });
  assert.match(errorText(withCause).split('\n')[0]!, /caused by: getaddrinfo ENOTFOUND host/);
  const agg = new AggregateError([new Error(''), new Error('connect ETIMEDOUT 1.2.3.4:443')], '');
  assert.match(errorText(agg).split('\n')[0]!, /caused by: connect ETIMEDOUT/);
});

test('errorText: a normal error keeps its stack; a non-Error is its text; an empty thrown value is named', () => {
  const e = new Error('boom');
  assert.equal(errorText(e), e.stack);
  assert.equal(errorText('plain'), 'plain');
  assert.equal(errorText(''), NO_REASON_TEXT);
});

test('reasonLine: first line that says something; a record that already holds an empty reason still reads fine', () => {
  assert.equal(reasonLine('\n  \n  TimeoutError: x\n at y'), 'TimeoutError: x');
  assert.equal(reasonLine(''), NO_REASON_TEXT);
  assert.equal(reasonLine('\n'), NO_REASON_TEXT);
});
