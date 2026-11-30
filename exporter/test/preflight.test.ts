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
