import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyFailure, loginFailureReason } from '../src/core/failure-kind.ts';
import { checkReachable, preflightEnabled, type PreflightDeps } from '../src/core/preflight.ts';

// A scheduled round first asks "can we reach the site at all?" (DNS + the front page, never the login page).
// All network access is injected, so these tests never touch the network.

const TARGET = { name: 'HotelTime', url: 'https://th07.hoteltime.com/' };
const never = () => new Promise<never>(() => undefined);
const deps = (over: Partial<PreflightDeps> = {}): PreflightDeps => ({
  lookup: async () => undefined,
  get: async () => undefined,
  ...over,
});
const FAST = { dnsMs: 20, httpMs: 20 };
// what the Sites record as the reason: the same wrapper as "login failed for the whole round"
const kindOf = (detail: string) => classifyFailure(loginFailureReason(detail));

test('reachable when DNS resolves and the front page answers', async () => {
  assert.deepEqual(await checkReachable(TARGET, deps(), FAST), { ok: true });
});

test('DNS failure is reported as dns, with the host in the text', async () => {
  const r = await checkReachable(TARGET, deps({ lookup: async () => { throw new Error('getaddrinfo ENOTFOUND th07.hoteltime.com'); } }), FAST);
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.detail.includes('HotelTime') && r.detail.includes('getaddrinfo ENOTFOUND th07.hoteltime.com'));
  assert.equal(!r.ok && kindOf(r.detail), 'dns');
});

test('a DNS lookup that never answers times out inside the budget and counts as dns', async () => {
  const started = Date.now();
  const r = await checkReachable(TARGET, deps({ lookup: never }), FAST);
  assert.ok(Date.now() - started < 1000);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && kindOf(r.detail), 'dns');
});

test('connection refused is network', async () => {
  const r = await checkReachable(TARGET, deps({ get: async () => { throw new Error('connect ECONNREFUSED 10.0.0.1:443'); } }), FAST);
  assert.equal(!r.ok && kindOf(r.detail), 'network');
});

test('a front page that never answers times out inside the budget and counts as network', async () => {
  const r = await checkReachable(TARGET, deps({ get: never }), FAST);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && kindOf(r.detail), 'network');
});

test('an unrecognised failure of the probe still counts as network (the probe could not complete), never as a login problem', async () => {
  const r = await checkReachable(TARGET, deps({ get: async () => { throw new Error('something odd'); } }), FAST);
  assert.equal(!r.ok && kindOf(r.detail), 'network');
});

test('the DNS step runs first: with a failing DNS the front page is not requested', async () => {
  let asked = false;
  await checkReachable(TARGET, deps({ lookup: async () => { throw new Error('getaddrinfo ENOTFOUND x'); }, get: async () => { asked = true; } }), FAST);
  assert.equal(asked, false);
});

test('only the front page URL is requested — never a login page', async () => {
  const urls: string[] = [];
  await checkReachable({ name: 'FoodStory', url: 'https://owner.foodstory.co/' }, deps({ get: async (u) => { urls.push(u); } }), FAST);
  assert.deepEqual(urls, ['https://owner.foodstory.co/']);
});

test('preflightEnabled: on by default, off with EXPORTER_PREFLIGHT=off', () => {
  assert.equal(preflightEnabled({}), true);
  assert.equal(preflightEnabled({ EXPORTER_PREFLIGHT: 'on' }), true);
  assert.equal(preflightEnabled({ EXPORTER_PREFLIGHT: 'off' }), false);
  assert.equal(preflightEnabled({ EXPORTER_PREFLIGHT: ' OFF ' }), false);
});

test('a fetch failure whose cause is an AggregateError with an empty message (dual-stack refused) still gives a readable reason', async () => {
  const cause = Object.assign(new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:443'), new Error('connect ECONNREFUSED ::1:443')], ''), { code: 'ECONNREFUSED' });
  const r = await checkReachable(TARGET, deps({ get: async () => { throw new TypeError('fetch failed', { cause }); } }), FAST);
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.detail.includes('connect ECONNREFUSED 127.0.0.1:443'), !r.ok ? r.detail : '');
  assert.equal(!r.ok && kindOf(r.detail), 'network');
});

test('a cause with no message but a code reads as the code; with nothing at all it reads as the error name, never as an empty reason', async () => {
  const withCode = await checkReachable(TARGET, deps({ get: async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error(''), { code: 'EHOSTUNREACH' }) }); } }), FAST);
  assert.ok(!withCode.ok && withCode.detail.includes('EHOSTUNREACH'));
  const bare = await checkReachable(TARGET, deps({ get: async () => { throw new TypeError('fetch failed', { cause: new Error('') }); } }), FAST);
  assert.ok(!bare.ok && !bare.detail.includes('—  ['), !bare.ok ? bare.detail : '');
});
