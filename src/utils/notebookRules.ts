import type { PageSlotStatus, TaskStatus } from '../types/classwork';

export const MANDATORY_UPLOAD_WARNING =
  '⚠️ IMPORTANT: Please upload clear, complete and correctly labelled notebook pages. Verify the subject, date, task title, question numbers and page order before submitting. Incorrect or misleading work can confuse other students and create problems with their schoolwork. Please double-check everything before submission. Galti hui toh teacher se daant bhi pad sakti hai! 😂';

export const MANDATORY_UPLOAD_CHECKBOX_LABEL =
  'I have checked my submission and confirm that the information is accurate to the best of my knowledge.';

export const SLOT_STATUS_LABELS: Record<PageSlotStatus, string> = {
  awaiting_review: 'Awaiting review',
  available_alternatives: 'Other Uploaded Photos',
  selected: 'Published',
  needs_replacement: 'Needs replacement',
  missing: 'Page Not Uploaded',
  finalised: 'Finalised',
};

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  awaiting_review: 'Awaiting review',
  in_progress: 'In progress',
  needs_attention: 'Needs pages',
  finalised: 'Finalised',
};

export interface SlotEvaluationInput {
  selectedPageId: string | null;
  alternativesCount: number;
  currentStatus: PageSlotStatus;
  includeInCompilation: boolean;
  taskFinalised: boolean;
}

/**
 * Computes the effective display status of a Digital Notebook page slot.
 * Never automatically marks a task/page finalised merely because a photo was uploaded.
 */
export function deriveEffectiveSlotStatus(input: SlotEvaluationInput): PageSlotStatus {
  if (input.currentStatus === 'missing') {
    return 'missing';
  }
  if (input.currentStatus === 'needs_replacement') {
    return 'needs_replacement';
  }
  if (input.taskFinalised && input.selectedPageId && input.includeInCompilation) {
    return 'finalised';
  }
  if (input.selectedPageId && input.includeInCompilation) {
    return input.currentStatus === 'finalised' ? 'finalised' : 'selected';
  }
  if (input.alternativesCount > 1) {
    return 'available_alternatives';
  }
  if (input.alternativesCount === 1) {
    return 'awaiting_review';
  }
  return 'missing';
}

export interface TaskFinalisationCheck {
  canFinalise: boolean;
  reason: string | null;
  selectedIncludedCount: number;
  missingCount: number;
  needsReplacementCount: number;
}

/**
 * Validates whether a task is ready to be marked Finalised by the owner.
 */
export function checkTaskFinalisationEligibility(
  slots: Array<{
    slot_status: PageSlotStatus;
    selected_submission_page_id: string | null;
    include_in_compilation: boolean;
  }>
): TaskFinalisationCheck {
  const included = slots.filter((s) => s.include_in_compilation);
  const selectedIncluded = included.filter((s) => Boolean(s.selected_submission_page_id));
  const missingCount = included.filter((s) => s.slot_status === 'missing' || !s.selected_submission_page_id).length;
  const needsReplacementCount = included.filter((s) => s.slot_status === 'needs_replacement').length;

  if (selectedIncluded.length === 0) {
    return {
      canFinalise: false,
      reason: 'Select at least one clear notebook page before finalising this task.',
      selectedIncludedCount: 0,
      missingCount,
      needsReplacementCount,
    };
  }

  if (needsReplacementCount > 0) {
    return {
      canFinalise: false,
      reason: `${needsReplacementCount} page slot(s) are marked "Needs replacement". Replace or remove them from compilation first.`,
      selectedIncludedCount: selectedIncluded.length,
      missingCount,
      needsReplacementCount,
    };
  }

  return {
    canFinalise: true,
    reason: null,
    selectedIncludedCount: selectedIncluded.length,
    missingCount,
    needsReplacementCount,
  };
}

export interface A4ImageBox {
  orientation: 'portrait' | 'landscape';
  pageWidthMm: number;
  pageHeightMm: number;
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
}

/**
 * Computes exact A4 placement geometry for a notebook image without stretching,
 * cropping, or splitting across pages. Automatically chooses landscape A4 when
 * a rotated image's effective width exceeds its height by >12%.
 */
export function computeA4ImagePlacement(params: {
  naturalWidth: number;
  naturalHeight: number;
  rotationDegrees: number;
  marginMm?: number;
  headerReserveMm?: number;
  footerReserveMm?: number;
}): A4ImageBox {
  const margin = params.marginMm ?? 14;
  const headerReserve = params.headerReserveMm ?? 26;
  const footerReserve = params.footerReserveMm ?? 14;

  const normalizedRot = ((params.rotationDegrees % 360) + 360) % 360;
  const swapped = normalizedRot === 90 || normalizedRot === 270;

  const safeW = Math.max(1, params.naturalWidth || 1200);
  const safeH = Math.max(1, params.naturalHeight || 1600);
  const effW = swapped ? safeH : safeW;
  const effH = swapped ? safeW : safeH;

  const isLandscape = effW > effH * 1.12;
  const pageWidthMm = isLandscape ? 297 : 210;
  const pageHeightMm = isLandscape ? 210 : 297;

  const maxW = pageWidthMm - margin * 2;
  const maxH = pageHeightMm - headerReserve - footerReserve;

  const imageAspect = effW / effH;
  const boxAspect = maxW / maxH;

  let drawWidth: number;
  let drawHeight: number;
  if (imageAspect > boxAspect) {
    drawWidth = maxW;
    drawHeight = maxW / imageAspect;
  } else {
    drawHeight = maxH;
    drawWidth = maxH * imageAspect;
  }

  const drawX = margin + (maxW - drawWidth) / 2;
  const drawY = headerReserve + (maxH - drawHeight) / 2;

  return {
    orientation: isLandscape ? 'landscape' : 'portrait',
    pageWidthMm,
    pageHeightMm,
    drawX: Number(drawX.toFixed(2)),
    drawY: Number(drawY.toFixed(2)),
    drawWidth: Number(drawWidth.toFixed(2)),
    drawHeight: Number(drawHeight.toFixed(2)),
  };
}

export function normalizeRotation(deg: number): 0 | 90 | 180 | 270 {
  const normalized = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
