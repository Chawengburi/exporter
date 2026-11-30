import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setDateResponseProblem } from '../src/sites/foodstory/interactions.ts';
import { watchLoginRateLimit } from '../src/sites/foodstory/session.ts';

/** A page that only knows on/off for 'response' — enough for the watcher. */
function fakePage() {
  const emitter = new EventEmitter();
  return { page: { on: (e: string, f: () => void) => emitter.on(e, f), off: (e: string, f: () => void) => emitter.off(e, f) } as never, emitter };
}
const response = (status: number, url: string, body: string) => ({ status: () => status, url: () => url, text: async () => body });
const tick = () => new Promise((r) => setImmediate(r));

test('login rate limit: a 429 on doLogin is seen at once, then refined with the site message', async () => {
  const { page, emitter } = fakePage();
  const w = watchLoginRateLimit(page);
  assert.equal(w.current(), null);
  emitter.emit('response', response(429, 'https://x/api/doLogin', JSON.stringify({ show_text: 'Try again in 5 minutes' })));
  assert.equal(w.current(), 'Too many attempts'); // synchronous, before the body is read
  await tick();
  assert.equal(w.current(), 'Try again in 5 minutes');
});

test('login rate limit: other statuses and other urls are ignored', () => {
  const { page, emitter } = fakePage();
  const w = watchLoginRateLimit(page);
  emitter.emit('response', response(200, 'https://x/api/doLogin', ''));
  emitter.emit('response', response(429, 'https://x/api/other', ''));
  assert.equal(w.current(), null);
});

test('login rate limit: after dispose a later 429 on the same page is not seen (no stale state, no leaked listener)', () => {
  const { page, emitter } = fakePage();
  const w = watchLoginRateLimit(page);
  w.dispose();
  assert.equal(emitter.listenerCount('response'), 0);
  emitter.emit('response', response(429, 'https://x/api/doLogin', ''));
  assert.equal(w.current(), null);
});

test('setDate answer: 200 with a plain body is fine; failures are described', () => {
  assert.equal(setDateResponseProblem(200, '{"status":true}'), null);
  assert.equal(setDateResponseProblem(200, 'ok'), null);
  assert.match(setDateResponseProblem(200, '{"status":false,"message":"bad"}') ?? '', /says it failed/);
  assert.match(setDateResponseProblem(200, '{"success":false}') ?? '', /says it failed/);
  assert.equal(setDateResponseProblem(419, ''), 'HTTP 419');
  assert.equal(setDateResponseProblem(-1, ''), 'no csrf-token found on the page');
});
