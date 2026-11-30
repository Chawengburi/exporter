import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isUnresolvedDocumentTypeReason, unresolvedDocumentTypeReason } from '../src/core/uploader.ts';

// "This report has no document_type yet" is recognised by an internal tag, not by its (Thai) wording,
// so the wording can change; reasons written before the tag existed are still recognised.

test('the reason the uploader leg writes is recognised', () => {
  assert.equal(isUnresolvedDocumentTypeReason(unresolvedDocumentTypeReason('foodstory', 'crm')), true);
});

test('a reason with different wording but the tag is recognised', () => {
  assert.equal(isUnresolvedDocumentTypeReason('no document_type yet for site "foodstory" report "crm" [exporter:unresolved-document-type]'), true);
});

test('a reason written before the tag existed (legacy Thai wording) is still recognised', () => {
  assert.equal(isUnresolvedDocumentTypeReason('ยังไม่มี document_type ของ site "foodstory" รายงาน "crm" (ticket 08 ถ้าเป็น FoodStory)'), true);
});

test('a server message that merely starts like the legacy wording, or lacks the tag, is not recognised', () => {
  assert.equal(isUnresolvedDocumentTypeReason('ยังไม่มี document_type ของ site "foodstory" จากเซิร์ฟเวอร์'), false);
  assert.equal(isUnresolvedDocumentTypeReason('no document_type yet for site "foodstory"'), false);
});
