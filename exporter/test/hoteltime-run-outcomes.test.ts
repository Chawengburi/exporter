import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { recordRun, type ReportOutcome } from '../src/core/run-record.ts';
import { outcomesOf, type ExportPayload } from '../src/sites/hoteltime/export.ts';

// What reaches `_run.json` for a report that was fetched in several chunks: how many chunks, how many had data,
// how many were empty, and which date ranges were empty. Dates only — never cell values or guest data.

const day = (n: number) => `2026-01-${String(n).padStart(2, '0')}`;
const payload = (over: Partial<ExportPayload> = {}): ExportPayload => ({
  report: 'reservations-cancelled-by-stay',
  runKind: 'manual',
  range: { from: '2026-01-01', to: '2026-01-31' },
  chunks: { total: 3, withData: 2, empty: 1 },
  emptyRanges: [{ from: '2026-01-11', to: '2026-01-20' }],
  totalRows: 12,
  actualRange: { from: '2026-01-01', to: '2026-01-31' },
  files: [],
  ...over,
});
const firstOk = (outcomes: ReportOutcome[]) => {
  const o = outcomes[0];
  assert.equal(o?.status, 'ok');
  return o as Extract<ReportOutcome, { status: 'ok' }>;
};
const resultOf = (done: ExportPayload[]) => ({ done, failed: [], attempts: new Map<string, number>() });

test('an ok report carries chunks and the empty ranges into the outcome', () => {
  const o = firstOk(outcomesOf(resultOf([payload()])));
  assert.deepEqual(o.chunks, { total: 3, withData: 2, empty: 1 });
  assert.deepEqual(o.emptyRanges, [{ from: '2026-01-11', to: '2026-01-20' }]);
});

test('a report with no empty chunk has no emptyRanges key; an unchunked report is total 1', () => {
  const o = firstOk(outcomesOf(resultOf([payload({ chunks: { total: 1, withData: 1, empty: 0 }, emptyRanges: [] })])));
  assert.deepEqual(o.chunks, { total: 1, withData: 1, empty: 0 });
  assert.equal('emptyRanges' in o, false);
});

test('daily chunking over a long range: the list of empty ranges is capped at 50 but chunks.empty stays complete', () => {
  const many = Array.from({ length: 400 }, (_, i) => ({ from: `2027-01-${String((i % 28) + 1).padStart(2, '0')}`, to: `2027-01-${String((i % 28) + 1).padStart(2, '0')}` }));
  const o = firstOk(outcomesOf(resultOf([payload({ chunks: { total: 410, withData: 10, empty: 400 }, emptyRanges: many })])));
  assert.equal(o.chunks?.empty, 400);
  assert.equal(o.emptyRanges?.length, 50);
  assert.deepEqual(o.emptyRanges?.[0], many[0]);
});

test('the keys survive recordRun into _run.json, which holds dates and counts only', async () => {
  const folder = path.join(await mkdtemp(path.join(tmpdir(), 'ht-outcomes-')), 'backfill', 'x');
  await recordRun(folder, {
    site: 'hoteltime', kind: 'manual', dataThrough: day(31),
    startedAt: new Date('2026-02-01T05:00:00Z'), finishedAt: new Date('2026-02-01T05:03:00Z'),
    outcomes: outcomesOf(resultOf([payload()])),
  });
  const r = JSON.parse(await readFile(path.join(folder, '_run.json'), 'utf8')) as { reports: Record<string, Record<string, unknown>> };
  const entry = r.reports['reservations-cancelled-by-stay']!;
  assert.deepEqual(entry['chunks'], { total: 3, withData: 2, empty: 1 });
  assert.deepEqual(entry['emptyRanges'], [{ from: '2026-01-11', to: '2026-01-20' }]);
  assert.equal(JSON.stringify(entry).includes('Reservation'), false);
});
