import assert from 'node:assert/strict';
import { test } from 'node:test';
import { utcDate } from '../src/core/order.ts';
import { verifyListOfRequests } from '../src/sites/sara/verify.ts';
import { FAKE_STAFF, SARA_HEADER } from './_sara-site.ts';

const row = (id: string, created: string) => ['Engineering', 'Dept', created, 'Room', 'T', 'D', ' ', '5m', ' ', FAKE_STAFF, FAKE_STAFF, 'Closed', id, ' '].join(',');
const csv = (...rows: string[]) => `\uFEFF${[SARA_HEADER.join(','), ...rows].join('\n')}`;
const range = { from: utcDate(2026, 12, 13), to: utcDate(2026, 12, 15) };
const A = row('10000001', '13-Dec-26 12:25 AM');
const B = row('10000002', '15-Dec-26 11:30 PM');

test('ไฟล์ที่ถูกต้อง: จำนวนแถวและช่วงที่พบจริง · รวมวันต้นและวันปลาย', () => {
  assert.deepEqual(verifyListOfRequests(csv(A, B), { range, pageTotal: 2 }), { rows: 2, actualRange: { from: '2026-12-13', to: '2026-12-15' } });
});

test('ปฏิเสธไฟล์ที่ผิด · ข้อความไม่มีชื่อพนักงาน', () => {
  for (const [text, pageTotal, message] of [
    [csv(A, B).replace('Owner Name', 'Owner'), 2, /column 11 is "Owner", expected "Owner Name"/],
    [csv(A, B).replace(',Request ID', ''), 2, /header/],
    [csv(A), 2, /1 rows, the page shows 2/],
    [csv(A, A), 2, /Request ID 10000001 appears more than once/],
    [csv(A, row('10000003', '16-Dec-26 12:00 AM')), 2, /created on 2026-12-16, outside 2026-12-13 to 2026-12-15/],
    [csv(A, row('10000003', '31-Feb-26 12:00 AM')), 2, /line 2: "Created On" cannot be read/],
    [csv(A, row(FAKE_STAFF, '13-Dec-26 12:00 AM')), 2, /line 2: "Request ID" is not a number/],
    [csv(A, `${B},extra`), 2, /line 2 has 15 columns/],
    ['', 0, /header/],
  ] as const) {
    assert.throws(() => verifyListOfRequests(text, { range, pageTotal }), (err: Error) => {
      assert.match(err.message, message);
      assert.ok(!err.message.includes(FAKE_STAFF));
      return true;
    });
  }
});
