import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DISMISS_BUTTON_PATTERN, FILTER_APPLY_PATTERN, PICKER_APPLY_PATTERN } from '../src/sites/foodstory/interactions.ts';

// getByRole matches substrings: an unanchored pattern would also hit "Apply All" and break Playwright's strict mode
test('the apply/confirm button patterns match the exact labels in both languages and nothing longer', () => {
  for (const label of ['ตกลง', 'Apply']) assert.match(label, FILTER_APPLY_PATTERN);
  for (const label of ['เลือก', 'Apply']) assert.match(label, PICKER_APPLY_PATTERN);
  for (const label of ['เข้าใจแล้ว', 'Got it']) assert.match(label, DISMISS_BUTTON_PATTERN);
  for (const other of ['Apply All', 'Re-Apply', 'ตกลงทั้งหมด']) assert.doesNotMatch(other, FILTER_APPLY_PATTERN);
});
