import assert from 'node:assert/strict';
import test from 'node:test';
import { toPdfArchiveInsertRow, toReportInsertRow } from './databaseWritePayloads.ts';

test('report writes populate both required live legacy aliases from real input', () => {
  const row = toReportInsertRow({
    taskId: 'task-1',
    submissionId: 'submission-1',
    submissionPageId: null,
    reportedBy: 'student-1',
    reasonCategory: 'unclear_photo',
    details: '  The photo is unclear.  ',
  });

  assert.equal(row.reporter_id, 'student-1');
  assert.equal(row.reported_by, 'student-1');
  assert.equal(row.reason, 'The photo is unclear.');
  assert.equal(row.details, 'The photo is unclear.');
});

test('report write rejects empty descriptions instead of inventing required text', () => {
  assert.throws(() => toReportInsertRow({
    taskId: 'task-1', submissionId: 'submission-1', reportedBy: 'student-1',
    reasonCategory: 'other', details: '  ',
  }), /description is required/);
});

test('PDF writes populate required legacy and canonical aliases from generated-file metadata', () => {
  const row = toPdfArchiveInsertRow({
    classId: 'class-1', pdfType: 'daily_combined', title: '  Daily archive  ',
    version: 3, status: 'published', storageBucket: 'pdf-archives',
    storagePath: 'class/date/archive.pdf', fileSizeBytes: 4096,
    pageCount: 2, taskCount: 4, missingPagesCount: 0,
    generationWarnings: [], actorId: 'owner-1',
  });

  assert.equal(row.version, 3);
  assert.equal(row.version_number, 3);
  assert.equal(row.published_by, 'owner-1');
  assert.equal(row.generated_by, 'owner-1');
  assert.equal(row.file_size_bytes, 4096);
  assert.equal(row.title, 'Daily archive');
});

test('PDF writes reject missing measured bytes rather than using a placeholder', () => {
  assert.throws(() => toPdfArchiveInsertRow({
    classId: 'class-1', pdfType: 'daily_combined', title: 'Archive',
    version: 1, status: 'published', storageBucket: 'pdf-archives',
    storagePath: 'class/date/archive.pdf', fileSizeBytes: 0,
    pageCount: 1, taskCount: 1, missingPagesCount: 0,
    generationWarnings: [], actorId: 'owner-1',
  }), /size must come from the generated file/);
});
