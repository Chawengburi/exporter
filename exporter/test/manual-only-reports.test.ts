import assert from 'node:assert/strict';
import test from 'node:test';
import { MANUAL_ONLY_REPORTS, REPORTS, findReport, isManualOnlyReport, plannedOutsideRounds, reportIds } from '../src/sites/hoteltime/reports/index.ts';
import { documentTypeFor } from '../src/core/uploader.ts';

test('manual-only report is reachable by id but absent from every planner list', () => {
  const id = 'reservations-cancelled-by-stay';
  assert.equal(isManualOnlyReport(id), true);
  assert.ok(findReport(id), 'findReport must resolve it so --report <id> works');
  assert.ok(reportIds().includes(id), 'listed in --report help');
  assert.ok(!REPORTS.some((r) => r.id === id), 'not in REPORTS (all / daily / baseline / status read REPORTS)');
  assert.ok(!plannedOutsideRounds().some((r) => r.id === id), 'not planned by daily/status');
});

test('manual-only reports keep the safety contract of a per-day, non-daily, date-check-skipping report', () => {
  for (const r of MANUAL_ONLY_REPORTS) {
    assert.equal(r.dailyOnly, false);
    assert.equal(r.family, 'per-day');
    assert.ok(r.allowedControls.includes(r.searchButton));
    assert.equal(r.chunk.kind, 'monthly');
  }
});

test('by-stay cancelled report shares the uploader document type of the cancelled report', () => {
  assert.equal(documentTypeFor('hoteltime', 'reservations-cancelled-by-stay'), documentTypeFor('hoteltime', 'reservations-cancelled'));
});

import { formatISO, parseISODate, planChunks } from '../src/core/order.ts';
const D = (s: string): Date => { const d = parseISODate(s); if (d === null) throw new Error(s); return d; };
const iso = (xs: readonly { from: Date; to: Date }[]) => xs.map((c) => `${formatISO(c.from)}..${formatISO(c.to)}`);

test('planChunks: monthly strategy unchanged; whole is one chunk', () => {
  const r = { from: D('2025-01-15'), to: D('2025-03-10') };
  assert.deepEqual(iso(planChunks({ kind: 'monthly' }, r, D('2026-11-30'))), ['2025-01-15..2025-01-31', '2025-02-01..2025-02-28', '2025-03-01..2025-03-10']);
  assert.deepEqual(iso(planChunks({ kind: 'whole' }, r, D('2026-11-30'))), ['2025-01-15..2025-03-10']);
});

test('planChunks dailyFromToday: past part monthly, from today daily, contiguous without gaps or overlap', () => {
  const r = { from: D('2026-10-15'), to: D('2026-12-02') };
  const got = iso(planChunks({ kind: 'monthly', dailyFromToday: true }, r, D('2026-11-30')));
  assert.deepEqual(got, ['2026-10-15..2026-10-31', '2026-11-01..2026-11-29', '2026-11-30..2026-11-30', '2026-12-01..2026-12-01', '2026-12-02..2026-12-02']);
});

test('planChunks dailyFromToday: all-past range is monthly, all-future range is daily', () => {
  const past = planChunks({ kind: 'monthly', dailyFromToday: true }, { from: D('2025-01-01'), to: D('2025-02-28') }, D('2026-11-30'));
  assert.equal(past.length, 2);
  const future = planChunks({ kind: 'monthly', dailyFromToday: true }, { from: D('2027-02-01'), to: D('2027-02-28') }, D('2026-11-30'));
  assert.equal(future.length, 28);
  assert.ok(future.every((c) => c.from.getTime() === c.to.getTime()));
});
