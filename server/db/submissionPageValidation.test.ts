import assert from 'node:assert/strict';
import test from 'node:test';
import { toSubmissionPageInsertRow, validateSubmissionPages, validateUploadPageMetadata } from './submissionPageValidation.ts';

const validPage = {
  pageNumber: 1,
  storageBucket: 'notebook-pages' as const,
  storagePath: 'class5/2026-12-06/task/page.jpg',
  originalFilename: 'page.jpg',
  mimeType: 'image/jpeg' as const,
  fileSizeBytes: 1024,
  width: 1200,
  height: 1600,
  rotation: 0,
};

test('submission page validation preserves exact positive file size and normalizes rotation', () => {
  const [page] = validateSubmissionPages([{ ...validPage, rotation: 450 }]);
  assert.equal(page.fileSizeBytes, 1024);
  assert.equal(page.rotation, 90);
});

test('database mapping always supplies matching legacy and canonical size columns', () => {
  const [page] = validateSubmissionPages([validPage]);
  const row = toSubmissionPageInsertRow('submission-id', page);
  assert.equal(row.file_size, 1024);
  assert.equal(row.file_size_bytes, 1024);
  assert.equal(row.submission_id, 'submission-id');
});

test('submission page validation rejects missing, zero, fractional, or oversized file sizes', () => {
  for (const fileSizeBytes of [undefined, null, 0, -1, 1.5, 12 * 1024 * 1024 + 1]) {
    assert.throws(() => validateSubmissionPages([{ ...validPage, fileSizeBytes }]));
  }
});

test('submission page validation rejects missing dimensions and duplicate page numbers', () => {
  assert.throws(() => validateSubmissionPages([{ ...validPage, width: undefined }]));
  assert.throws(() => validateSubmissionPages([validPage, validPage]), /Duplicate submission page number/);
});

test('upload metadata count must match files and dimensions are never defaulted', () => {
  assert.throws(() => validateUploadPageMetadata([], 1));
  assert.throws(() => validateUploadPageMetadata([{ width: 0, height: 1600, rotation: 0 }], 1));
  assert.deepEqual(validateUploadPageMetadata([{ width: 1200, height: 1600, rotation: 180 }], 1), [
    { width: 1200, height: 1600, rotation: 180 },
  ]);
});
