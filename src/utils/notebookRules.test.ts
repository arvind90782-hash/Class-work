import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkTaskFinalisationEligibility,
  computeA4ImagePlacement,
  deriveEffectiveSlotStatus,
  normalizeRotation,
} from './notebookRules';

test('deriveEffectiveSlotStatus never auto-finalises uploaded photos without owner selection', () => {
  assert.equal(
    deriveEffectiveSlotStatus({
      selectedPageId: null,
      alternativesCount: 1,
      currentStatus: 'awaiting_review',
      includeInCompilation: true,
      taskFinalised: false,
    }),
    'awaiting_review'
  );

  assert.equal(
    deriveEffectiveSlotStatus({
      selectedPageId: null,
      alternativesCount: 3,
      currentStatus: 'awaiting_review',
      includeInCompilation: true,
      taskFinalised: false,
    }),
    'available_alternatives'
  );

  assert.equal(
    deriveEffectiveSlotStatus({
      selectedPageId: 'page-1',
      alternativesCount: 2,
      currentStatus: 'selected',
      includeInCompilation: true,
      taskFinalised: true,
    }),
    'finalised'
  );

  assert.equal(
    deriveEffectiveSlotStatus({
      selectedPageId: 'page-1',
      alternativesCount: 2,
      currentStatus: 'needs_replacement',
      includeInCompilation: true,
      taskFinalised: false,
    }),
    'needs_replacement'
  );
});

test('checkTaskFinalisationEligibility blocks empty or needs-replacement tasks', () => {
  const emptyCheck = checkTaskFinalisationEligibility([
    { slot_status: 'awaiting_review', selected_submission_page_id: null, include_in_compilation: true },
  ]);
  assert.equal(emptyCheck.canFinalise, false);

  const needsReplaceCheck = checkTaskFinalisationEligibility([
    { slot_status: 'selected', selected_submission_page_id: 'p1', include_in_compilation: true },
    { slot_status: 'needs_replacement', selected_submission_page_id: 'p2', include_in_compilation: true },
  ]);
  assert.equal(needsReplaceCheck.canFinalise, false);

  const readyCheck = checkTaskFinalisationEligibility([
    { slot_status: 'selected', selected_submission_page_id: 'p1', include_in_compilation: true },
    { slot_status: 'selected', selected_submission_page_id: 'p2', include_in_compilation: true },
  ]);
  assert.equal(readyCheck.canFinalise, true);
  assert.equal(readyCheck.selectedIncludedCount, 2);
});

test('computeA4ImagePlacement preserves aspect ratio for portrait and landscape images without overflow', () => {
  const portrait = computeA4ImagePlacement({
    naturalWidth: 1200,
    naturalHeight: 1600,
    rotationDegrees: 0,
  });
  assert.equal(portrait.orientation, 'portrait');
  assert.equal(portrait.pageWidthMm, 210);
  assert.equal(portrait.pageHeightMm, 297);
  assert.ok(Math.abs(portrait.drawWidth / portrait.drawHeight - 1200 / 1600) < 0.01);
  assert.ok(portrait.drawX >= 14 && portrait.drawX + portrait.drawWidth <= 210 - 13.9);
  assert.ok(portrait.drawY >= 26 && portrait.drawY + portrait.drawHeight <= 297 - 13.9);

  // Portrait image rotated 90 degrees becomes landscape A4
  const rotatedLandscape = computeA4ImagePlacement({
    naturalWidth: 1000,
    naturalHeight: 1800,
    rotationDegrees: 90,
  });
  assert.equal(rotatedLandscape.orientation, 'landscape');
  assert.equal(rotatedLandscape.pageWidthMm, 297);
  assert.equal(rotatedLandscape.pageHeightMm, 210);
  assert.ok(Math.abs(rotatedLandscape.drawWidth / rotatedLandscape.drawHeight - 1800 / 1000) < 0.01);
});

test('normalizeRotation wraps arbitrary angles cleanly to 0/90/180/270', () => {
  assert.equal(normalizeRotation(0), 0);
  assert.equal(normalizeRotation(90), 90);
  assert.equal(normalizeRotation(450), 90);
  assert.equal(normalizeRotation(-90), 270);
});
