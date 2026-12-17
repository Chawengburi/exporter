import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clickLinkEvenIfCovered, endDayPanel, monthDiff, SIDEBAR_LINK_SELECTOR, startDayPanel, triggerReservationExcelDownloadAndCapture } from '../src/sites/foodstory/reservation-report.ts';

test('เดือน/ปีเดียวกัน = 0', () => {
  assert.equal(monthDiff({ year: 2026, month: 9 }, { year: 2026, month: 9 }), 0);
});

test('เดือนถัดไปในปีเดียวกัน = 1', () => {
  assert.equal(monthDiff({ year: 2026, month: 8 }, { year: 2026, month: 9 }), 1);
});

test('🔴 ข้ามปี — บั๊กจริงที่เคยเจอ (เข้าใจผิดว่า panel ขวา = ซ้าย+1 เดือนเสมอ)', () => {
  assert.equal(monthDiff({ year: 2025, month: 12 }, { year: 2026, month: 1 }), 1);
});

test('ย้อนหลังหลายเดือนข้ามปี', () => {
  assert.equal(monthDiff({ year: 2026, month: 3 }, { year: 2025, month: 9 }), -6);
});

// 🔴 พังจริง 2026-09-28 (batch ส.ค. ครั้งแรกที่ต่อเข้า CLI): ช่วงเดือนเดียว (01/08–31/08) — เลื่อน
// panel ขวามาเดือนเดียวกับ panel ซ้ายไม่ได้ (ปุ่มเลื่อนย้อนของ panel ขวา disabled เมื่อชิดกับซ้าย)
// ticket 11 ทดสอบแค่ช่วงข้ามเดือน (01/08–26/09) เลยไม่เคยเจอ ทั้งที่รอบรายเดือนปกติคือเดือนเดียวเสมอ
test('endDayPanel: วันสิ้นสุดเดือนเดียวกับวันเริ่ม → คลิกใน panel ซ้าย', () => {
  assert.equal(endDayPanel({ year: 2026, month: 8 }, { year: 2026, month: 8 }), 'left');
});

test('endDayPanel: คนละเดือน (รวมข้ามปี) → panel ขวา', () => {
  assert.equal(endDayPanel({ year: 2026, month: 8 }, { year: 2026, month: 9 }), 'right');
  assert.equal(endDayPanel({ year: 2025, month: 12 }, { year: 2026, month: 1 }), 'right');
});

test('endDayPanel: วันสิ้นสุดก่อนวันเริ่ม → โยน', () => {
  assert.throws(() => endDayPanel({ year: 2026, month: 9 }, { year: 2026, month: 8 }));
});

// 🔴 พังจริง 2026-11-02: วันเริ่มอยู่เดือนปัจจุบัน = เดือนของ panel ขวา, panel ซ้ายเลื่อนไปข้างหน้าไม่ได้
test('startDayPanel: วันเริ่มตรงกับ panel ขวา (เดือนปัจจุบัน) → คลิก panel ขวา', () => {
  assert.equal(startDayPanel({ year: 2026, month: 10 }, { year: 2026, month: 11 }, { year: 2026, month: 11 }), 'right');
});

test('startDayPanel: เดือนอื่น (ย้อนหลัง) → panel ซ้ายแล้วเลื่อนเอง', () => {
  assert.equal(startDayPanel({ year: 2026, month: 10 }, { year: 2026, month: 11 }, { year: 2026, month: 8 }), 'left');
  assert.equal(startDayPanel({ year: 2026, month: 10 }, { year: 2026, month: 11 }, { year: 2026, month: 10 }), 'left');
});

// 2026-12-09: the sidebar link was found and stable but covered by a dashboard block ("intercepts pointer events") — a normal click retried until the 60 s timeout, every round
test('🔴 clickLinkEvenIfCovered: a normal click that cannot land falls back to the link\'s own DOM click', async () => {
  const calls: string[] = [];
  const link = {
    click: async (o?: { timeout?: number }) => { calls.push(`click:${o?.timeout}`); throw new Error('locator.click: Timeout — subtree intercepts pointer events'); },
    evaluate: async (fn: (el: HTMLElement) => void) => { calls.push('evaluate'); fn({ click: () => calls.push('dom-click') } as unknown as HTMLElement); },
  };
  await clickLinkEvenIfCovered(link as never);
  assert.deepEqual(calls, ['click:10000', 'evaluate', 'dom-click']);
});

test('clickLinkEvenIfCovered: a normal click that works is the only thing done', async () => {
  const calls: string[] = [];
  const link = { click: async () => { calls.push('click'); }, evaluate: async () => { calls.push('evaluate'); } };
  await clickLinkEvenIfCovered(link as never);
  assert.deepEqual(calls, ['click']);
});

// 2026-12-11: the sidebar got a promo item whose long text contains 'จองโต๊ะ' — the selector must pick the real link and nothing else (real markup of both items, 2026-12-11)
test('🔴 SIDEBAR_LINK_SELECTOR picks the report link, not the promo item that mentions table reservations', async (t) => {
  const { chromium } = await import('playwright');
  let browser;
  try { browser = await chromium.launch(); } catch { t.skip('no Chromium to launch here'); return; }
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <a href="javascript:void(0)" onclick="openSidenav(229110)" class="list-group-item list_229110 ">หยุดจดการจอง ... กดจองโต๊ะได้ตลอด 24 ชม. ผ่านปุ่ม “จองโต๊ะ” ... Wongnai Reservations 07/12/2026 15:00</a>
      <a href="javascript:void(0)" onclick="hrefMasterData('reservation-report')">การจองโต๊ะ</a>`);
    const found = page.locator(SIDEBAR_LINK_SELECTOR);
    assert.equal(await found.count(), 1);
    assert.equal((await found.first().textContent())?.trim(), 'การจองโต๊ะ');
  } finally { await browser.close(); }
});

// 2026-12-17: an empty reservation report showed the "nothing to export" toast TWICE; the toast locator matched two elements and waitFor threw a strict-mode violation (the report failed instead of reading as empty)
function fakePageWithToasts(toastCount: number) {
  const click = async () => {};
  const toast = {
    count: toastCount,
    first() { return { waitFor: async () => {} }; },
    waitFor: async () => { if (toastCount > 1) throw new Error("locator.waitFor: Error: strict mode violation: locator('.el-message') resolved to 2 elements"); },
  };
  const item = { filter: () => ({ first: () => ({ click }) }) };
  const page = {
    locator: (sel: string) => (sel.startsWith('.el-message') ? toast : sel.includes('download-btn') ? { click } : item),
    waitForTimeout: async () => {},
    waitForEvent: () => new Promise(() => {}), // no download ever comes when there is no data
  };
  return page;
}

test('🔴 empty report with the toast shown twice reads as empty, not as a failure', async () => {
  const r = await triggerReservationExcelDownloadAndCapture(fakePageWithToasts(2) as never, '/tmp', 'x.xlsx');
  assert.deepEqual(r, { status: 'empty' });
});

test('empty report with a single toast still reads as empty', async () => {
  const r = await triggerReservationExcelDownloadAndCapture(fakePageWithToasts(1) as never, '/tmp', 'x.xlsx');
  assert.deepEqual(r, { status: 'empty' });
});
