import assert from 'node:assert/strict';
import { test } from 'node:test';
import { utcDate } from '../src/core/order.ts';
import * as reportsModule from '../src/sites/hoteltime/reports/index.ts';
import { findReport } from '../src/sites/hoteltime/reports/index.ts';
import { BlankFileError, blankFileAccepted, verifyChunk } from '../src/sites/hoteltime/verify.ts';
import { makeWorkbook, sheetXml } from './_xlsx-fixture.ts';

/**
 * Trial balance is a month-to-date report with no result grid on the page, so the runner cannot see "nothing posted yet" before the export.
 * On the 1st of a month (nothing posted until the night audit) HotelTime sends a sheet with no rows at all — recon 2026-12-01 (page showed only 0.00 totals,
 * export = 0 rows). That is an empty day, not a failed round — and only on day 1 and 2 of the month: the window is half-open [from, to) and the site caps `to` at yesterday (recon 2026-12-09), so on both days it is zero-length
 * and blank (the 2nd of Nov and Dec failed in every round before this); from day 3 a blank file stays a failure.
 */
const tb = findReport('trial-balance')!;
const nb = findReport('nationality-revenue')!;
const DAY = (d: number) => ({ from: utcDate(2026, 12, 1), to: utcDate(2026, 12, d) });

test('a sheet with no rows at all raises BlankFileError (a VerifyError, so every existing handler still treats it as a failure)', () => {
  const p = makeWorkbook('tb-blank.xlsx', [{ name: 'export', file: 'sheet1.xml', xml: '<worksheet><sheetData></sheetData></worksheet>' }]);
  assert.throws(() => verifyChunk(tb, DAY(1), p, null), (e: Error) => e instanceof BlankFileError);
});

test('a header with zero data rows is also a blank file', () => {
  const p = makeWorkbook('tb-header-only.xlsx', [{ name: 'export', file: 'sheet1.xml', xml: sheetXml([[...tb.expectedColumns]]) }]);
  assert.throws(() => verifyChunk(tb, DAY(1), p, null), BlankFileError);
});

test('blankFileAccepted: trial-balance accepts a blank file only on day 1 and day 2 of the month (site caps `to` at yesterday, window [from,to))', () => {
  for (const d of [1, 2]) assert.equal(blankFileAccepted(tb, DAY(d)), true, `day ${d}`);
  for (const d of [3, 4, 15, 31]) assert.equal(blankFileAccepted(tb, DAY(d)), false, `day ${d}`);
});

test('only trial-balance opts in (the flag is explicit per report, not inferred)', () => {
  const { REPORTS } = reportsModule;
  assert.deepEqual(REPORTS.filter((r) => r.blankFileIsEmptyEarlyInMonth === true).map((r) => r.id), ['trial-balance']);
});

test('blankFileAccepted: reports that did not opt in never accept a blank file', () => {
  assert.equal(blankFileAccepted(nb, DAY(1)), false);
  assert.equal(blankFileAccepted(findReport('arrivals')!, DAY(1)), false);
});
