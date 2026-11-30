import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { probePage } from '../src/sites/hoteltime/sweep.ts';

// The sweep decides to log in again from a FLAG on the probe result, not from the wording of its message (the wording is Thai and may change).

const fakePage = (over: { url: string; gotoError?: Error }): Page =>
  ({
    goto: async () => {
      if (over.gotoError) throw over.gotoError;
      return null;
    },
    waitForLoadState: async () => undefined,
    url: () => over.url,
  }) as unknown as Page;

test('a page that bounced back to the login page is flagged as a lost session', async () => {
  const r = await probePage(fakePage({ url: 'https://th07.hoteltime.com/pms/login/login.aspx?ReturnUrl=%2fpms%2fx.aspx' }), 'x.aspx', 'https://th07.hoteltime.com', 1000);
  assert.equal(r.reachable, false);
  assert.equal(r.sessionLost, true);
});

test('an ordinary navigation failure is unreachable but NOT a lost session — even if its text mentions a session', async () => {
  const r = await probePage(fakePage({ url: 'https://th07.hoteltime.com/pms/x.aspx', gotoError: new Error('page.goto: net::ERR_CONNECTION_RESET (session หลุด?)') }), 'x.aspx', 'https://th07.hoteltime.com', 1000);
  assert.equal(r.reachable, false);
  assert.equal('sessionLost' in r, false);
});
