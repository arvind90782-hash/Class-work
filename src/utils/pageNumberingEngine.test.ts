import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allocateSubjectPageNumber,
  chapterTitleKey,
  computeNonDestructiveShift,
  computeSequentialRenumbering,
  detectPageNumberAnomalies,
  findExactFileDuplicates,
  normalizeChapterTitle,
  reconcileSubjectPageOrder,
  reorderDisplayPositions,
  validateLifecycleTransition,
} from './pageNumberingEngine';

test('detectPageNumberAnomalies finds duplicate, missing, and unnumbered active pages', () => {
  const report = detectPageNumberAnomalies([
    { id: 'p1', display_position: 1, notebook_page_number: 1 },
    { id: 'p2', display_position: 2, notebook_page_number: 1 },
    { id: 'p3', display_position: 3, notebook_page_number: 4 },
    { id: 'p4', display_position: 4, notebook_page_number: null },
    { id: 'p5', display_position: 5, notebook_page_number: 99, is_excluded: true },
  ]);

  assert.equal(report.hasAnomalies, true);
  assert.deepEqual(report.duplicates, [{ pageNumber: 1, pageIds: ['p1', 'p2'] }]);
  assert.deepEqual(report.missing, [2, 3]);
  assert.deepEqual(report.unnumberedIds, ['p4']);
});

test('reorderDisplayPositions updates display_position without mutating notebook_page_number', () => {
  const input = [
    { id: 'a', display_position: 1, notebook_page_number: 10 },
    { id: 'b', display_position: 2, notebook_page_number: 11 },
    { id: 'c', display_position: 3, notebook_page_number: 12 },
  ];
  const reordered = reorderDisplayPositions(input, ['c', 'a', 'b']);
  assert.deepEqual(
    reordered.map((p) => ({ id: p.id, pos: p.display_position, num: p.notebook_page_number })),
    [
      { id: 'c', pos: 1, num: 12 },
      { id: 'a', pos: 2, num: 10 },
      { id: 'b', pos: 3, num: 11 },
    ]
  );
});

test('computeSequentialRenumbering assigns contiguous numbers starting at startAt', () => {
  const updates = computeSequentialRenumbering(
    [
      { id: 'b', display_position: 2, notebook_page_number: null },
      { id: 'a', display_position: 1, notebook_page_number: 9 },
      { id: 'x', display_position: 3, notebook_page_number: 5, is_excluded: true },
    ],
    5
  );
  assert.deepEqual(updates, [
    { id: 'a', notebook_page_number: 5 },
    { id: 'b', notebook_page_number: 6 },
  ]);
});

test('validateLifecycleTransition enforces state machine and role boundaries', () => {
  assert.equal(validateLifecycleTransition('draft', 'submitted', 'student').ok, true);
  assert.equal(validateLifecycleTransition('submitted', 'approved', 'student').ok, false);
  assert.equal(validateLifecycleTransition('submitted', 'approved', 'owner').ok, true);
  assert.equal(validateLifecycleTransition('finalized', 'under_review', 'student').ok, false);
  assert.equal(validateLifecycleTransition('finalized', 'under_review', 'owner').ok, true);
  assert.equal(validateLifecycleTransition('draft', 'finalized', 'student').ok, false);
});

test('computeNonDestructiveShift shifts colliding and subsequent pages forward without deleting any', () => {
  const shifts = computeNonDestructiveShift(
    [
      { id: 's1', notebook_page_number: 1 },
      { id: 's2', notebook_page_number: 2 },
      { id: 's3', notebook_page_number: 3 },
      { id: 's4', notebook_page_number: null },
    ],
    [1]
  );
  assert.deepEqual(shifts, [
    { id: 's1', notebook_page_number: 2 },
    { id: 's2', notebook_page_number: 3 },
    { id: 's3', notebook_page_number: 4 },
  ]);

  // No collision -> no shifts
  assert.deepEqual(
    computeNonDestructiveShift([{ id: 's1', notebook_page_number: 1 }], [5]),
    []
  );
});

test('reconcileSubjectPageOrder preserves existing 1-14 order and appends newly approved 15-17 at end', () => {
  const reconciled = reconcileSubjectPageOrder(
    ['s1', 's2', 'deleted-id'],
    [
      { id: 's1', notebook_page_number: 1, slot_number: 1 },
      { id: 's2', notebook_page_number: 2, slot_number: 2 },
      { id: 's15', notebook_page_number: 15, slot_number: 1 },
      { id: 's16', notebook_page_number: 16, slot_number: 2 },
    ]
  );
  assert.deepEqual(reconciled, ['s1', 's2', 's15', 's16']);
});

test('normalizeChapterTitle and chapterTitleKey prevent duplicate chapter names', () => {
  assert.equal(normalizeChapterTitle('  Chapter 4:   Fractions '), 'Chapter 4: Fractions');
  assert.equal(
    chapterTitleKey('Chapter 4:   Fractions'),
    chapterTitleKey('chapter 4: fractions')
  );
});

test('allocateSubjectPageNumber continues across chapters, never reuses archived numbers, and fulfills reservations', () => {
  // Continuous auto-allocation across active, archived, and reserved numbers
  const autoNext = allocateSubjectPageNumber({
    activeNumbers: [1, 2, 3],
    archivedNumbers: [4],
    reservedNumbers: [5],
    requestedNumber: null,
  });
  assert.equal(autoNext.assignedNumber, 6);
  assert.equal(autoNext.conflict, false);

  // Fulfilling a reserved page number
  const fulfillRes = allocateSubjectPageNumber({
    activeNumbers: [1, 2, 3],
    archivedNumbers: [4],
    reservedNumbers: [5],
    requestedNumber: 5,
  });
  assert.equal(fulfillRes.assignedNumber, 5);
  assert.equal(fulfillRes.fulfillsReservation, true);
  assert.equal(fulfillRes.conflict, false);

  // Guarding against reusing archived numbers
  const archivedHit = allocateSubjectPageNumber({
    activeNumbers: [1, 2, 3],
    archivedNumbers: [4],
    reservedNumbers: [],
    requestedNumber: 4,
  });
  assert.equal(archivedHit.archivedConflict, true);

  // Guarding against active collisions
  const activeHit = allocateSubjectPageNumber({
    activeNumbers: [1, 2, 3],
    archivedNumbers: [],
    reservedNumbers: [],
    requestedNumber: 2,
  });
  assert.equal(activeHit.conflict, true);
});

test('findExactFileDuplicates detects identical SHA-256 hashes non-destructively', () => {
  const hits = findExactFileDuplicates(
    [
      { id: 'np-1', original_filename: 'cam1.jpg', file_hash: 'abc123' },
      { id: 'np-2', original_filename: 'cam2.jpg', file_hash: 'def456' },
    ],
    [
      { id: 'old-1', submission_id: 'sub-old', file_hash: 'ABC123', contributor_name: 'Aarav' },
    ]
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].pageId, 'np-1');
  assert.equal(hits[0].matchingContributorName, 'Aarav');
});
