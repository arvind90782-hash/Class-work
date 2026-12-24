import type { SubmissionLifecycleStatus, UserRole } from '../types/classwork';

export interface NumberedPageLike {
  id: string;
  display_position: number;
  notebook_page_number: number | null;
  is_excluded?: boolean;
}

export interface PageNumberAnomalyReport {
  duplicates: Array<{ pageNumber: number; pageIds: string[] }>;
  missing: number[];
  unnumberedIds: string[];
  hasAnomalies: boolean;
}

/**
 * Analyzes physical notebook page numbers across a set of active (non-excluded)
 * pages without modifying display positions.
 */
export function detectPageNumberAnomalies(pages: NumberedPageLike[]): PageNumberAnomalyReport {
  const active = pages.filter((p) => !p.is_excluded);
  const byNumber = new Map<number, string[]>();
  const unnumberedIds: string[] = [];

  for (const p of active) {
    if (p.notebook_page_number === null || p.notebook_page_number === undefined || p.notebook_page_number < 1) {
      unnumberedIds.push(p.id);
      continue;
    }
    const list = byNumber.get(p.notebook_page_number) ?? [];
    list.push(p.id);
    byNumber.set(p.notebook_page_number, list);
  }

  const duplicates: Array<{ pageNumber: number; pageIds: string[] }> = [];
  let maxNum = 0;
  for (const [num, ids] of byNumber.entries()) {
    if (num > maxNum) maxNum = num;
    if (ids.length > 1) {
      duplicates.push({ pageNumber: num, pageIds: ids });
    }
  }
  duplicates.sort((a, b) => a.pageNumber - b.pageNumber);

  const missing: number[] = [];
  if (maxNum > 0) {
    const start = Math.min(...byNumber.keys());
    for (let n = start; n <= maxNum; n++) {
      if (!byNumber.has(n)) missing.push(n);
    }
  }

  return {
    duplicates,
    missing,
    unnumberedIds,
    hasAnomalies: duplicates.length > 0 || missing.length > 0 || unnumberedIds.length > 0,
  };
}

/**
 * Computes an optional sequential renumbering (startAt, startAt + 1, ...)
 * ordered by display_position, preserving excluded pages untouched.
 */
export function computeSequentialRenumbering<T extends NumberedPageLike>(
  pages: T[],
  startAt: number = 1
): Array<{ id: string; notebook_page_number: number }> {
  const safeStart = Math.max(1, Math.trunc(startAt));
  const sorted = [...pages]
    .filter((p) => !p.is_excluded)
    .sort((a, b) => a.display_position - b.display_position);

  return sorted.map((p, idx) => ({
    id: p.id,
    notebook_page_number: safeStart + idx,
  }));
}

/**
 * Reorders pages by moving one page ID to targetDisplayPosition (1-based),
 * updating display_position cleanly while strictly preserving each page's
 * physical notebook_page_number.
 */
export function reorderDisplayPositions<T extends NumberedPageLike>(
  pages: T[],
  orderedIds: string[]
): T[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const result: T[] = [];
  const seen = new Set<string>();

  for (const id of orderedIds) {
    const found = byId.get(id);
    if (found && !seen.has(id)) {
      seen.add(id);
      result.push({ ...found, display_position: result.length + 1 });
    }
  }
  for (const p of pages) {
    if (!seen.has(p.id)) {
      result.push({ ...p, display_position: result.length + 1 });
    }
  }
  return result;
}

const VALID_TRANSITIONS: Record<SubmissionLifecycleStatus, SubmissionLifecycleStatus[]> = {
  draft: ['uploading', 'submitted'],
  uploading: ['draft', 'submitted'],
  submitted: ['under_review', 'approved', 'changes_requested', 'finalized'],
  under_review: ['changes_requested', 'approved', 'finalized'],
  changes_requested: ['draft', 'uploading', 'submitted', 'under_review'],
  approved: ['under_review', 'changes_requested', 'finalized'],
  finalized: ['under_review', 'approved'],
};

const OWNER_ONLY_TARGETS = new Set<SubmissionLifecycleStatus>([
  'under_review',
  'changes_requested',
  'approved',
  'finalized',
]);

export function validateLifecycleTransition(
  current: SubmissionLifecycleStatus,
  next: SubmissionLifecycleStatus,
  actorRole: UserRole
): { ok: boolean; reason?: string } {
  if (current === next) return { ok: true };
  const allowed = VALID_TRANSITIONS[current] ?? [];
  if (!allowed.includes(next)) {
    return {
      ok: false,
      reason: `Cannot transition submission from "${current}" to "${next}".`,
    };
  }
  if (OWNER_ONLY_TARGETS.has(next) && actorRole !== 'owner') {
    return {
      ok: false,
      reason: `Only the archive owner can transition a submission to "${next}".`,
    };
  }
  if (current === 'finalized' && actorRole !== 'owner') {
    return {
      ok: false,
      reason: 'Finalized submissions can only be reopened by the archive owner.',
    };
  }
  return { ok: true };
}

/**
 * Computes non-destructive forward shifts for existing notebook pages when new
 * pages are inserted at already-reserved notebook page numbers.
 * Never deletes any existing page; only returns items whose number changed.
 */
export function computeNonDestructiveShift(
  existingPages: Array<{ id: string; notebook_page_number: number | null }>,
  incomingNumbers: number[]
): Array<{ id: string; notebook_page_number: number }> {
  const working = existingPages.map((p) => ({
    id: p.id,
    original: p.notebook_page_number,
    current: p.notebook_page_number,
  }));

  const sortedIncoming = [...incomingNumbers]
    .filter((n) => Number.isInteger(n) && n >= 1)
    .sort((a, b) => a - b);

  for (const target of sortedIncoming) {
    const hasCollision = working.some((w) => w.current === target);
    if (!hasCollision) continue;
    for (const w of working) {
      if (w.current !== null && w.current >= target) {
        w.current += 1;
      }
    }
  }

  return working
    .filter((w): w is { id: string; original: number | null; current: number } =>
      w.current !== null && w.current !== w.original
    )
    .map((w) => ({ id: w.id, notebook_page_number: w.current }));
}

/**
 * Self-healing order reconciliation: preserves existing saved order for known
 * selection IDs, removes stale/deleted IDs, and appends newly approved/added
 * selections sorted by their notebook_page_number so existing pages (e.g. 1-14)
 * are never displaced or reset when new pages (e.g. 15-24) are approved.
 */
export function reconcileSubjectPageOrder(
  existingOrder: string[],
  currentSelections: Array<{ id: string; notebook_page_number: number | null; slot_number: number }>
): string[] {
  const byId = new Map(currentSelections.map((s) => [s.id, s]));
  const kept: string[] = [];
  const seen = new Set<string>();

  for (const id of existingOrder) {
    if (byId.has(id) && !seen.has(id)) {
      kept.push(id);
      seen.add(id);
    }
  }

  const newlyAdded = currentSelections
    .filter((s) => !seen.has(s.id))
    .sort((a, b) => {
      const na = a.notebook_page_number ?? Number.MAX_SAFE_INTEGER;
      const nb = b.notebook_page_number ?? Number.MAX_SAFE_INTEGER;
      if (na !== nb) return na - nb;
      return a.slot_number - b.slot_number;
    })
    .map((s) => s.id);

  return [...kept, ...newlyAdded];
}

/**
 * Normalizes a chapter title for display and duplicate comparison so
 * "Chapter 1:  Fractions " and "chapter 1: fractions" map to one chapter entity.
 */
export function normalizeChapterTitle(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function chapterTitleKey(raw: string): string {
  return normalizeChapterTitle(raw).toLowerCase();
}

export interface SubjectPageAllocationResult {
  assignedNumber: number;
  conflict: boolean;
  archivedConflict: boolean;
  fulfillsReservation: boolean;
}

/**
 * Allocates a subject-wide permanent notebook_page_number.
 * - Never restarts per chapter.
 * - Never reuses archived/deleted numbers.
 * - Fulfills matching reserved numbers instead of creating extra pages.
 */
export function allocateSubjectPageNumber(params: {
  activeNumbers: number[];
  archivedNumbers: number[];
  reservedNumbers: number[];
  requestedNumber: number | null | undefined;
}): SubjectPageAllocationResult {
  const activeSet = new Set(params.activeNumbers.filter((n) => Number.isInteger(n) && n >= 1));
  const archivedSet = new Set(params.archivedNumbers.filter((n) => Number.isInteger(n) && n >= 1));
  const reservedSet = new Set(params.reservedNumbers.filter((n) => Number.isInteger(n) && n >= 1));

  const maxEver = Math.max(
    0,
    ...activeSet,
    ...archivedSet,
    ...reservedSet
  );

  if (params.requestedNumber === null || params.requestedNumber === undefined) {
    return {
      assignedNumber: maxEver + 1,
      conflict: false,
      archivedConflict: false,
      fulfillsReservation: false,
    };
  }

  const req = Math.trunc(params.requestedNumber);
  if (req < 1) {
    return {
      assignedNumber: maxEver + 1,
      conflict: false,
      archivedConflict: false,
      fulfillsReservation: false,
    };
  }

  return {
    assignedNumber: req,
    conflict: activeSet.has(req),
    archivedConflict: archivedSet.has(req),
    fulfillsReservation: !activeSet.has(req) && !archivedSet.has(req) && reservedSet.has(req),
  };
}

/**
 * Lightweight exact SHA-256 file-hash duplicate detector. Never deletes files;
 * returns pairs for non-destructive warning banners.
 */
export function findExactFileDuplicates<
  T extends { id: string; original_filename: string; file_hash?: string | null },
  U extends { id: string; submission_id: string; file_hash?: string | null; contributor_name?: string }
>(
  candidatePages: T[],
  existingPages: U[]
): Array<{
  pageId: string;
  originalFilename: string;
  fileHash: string;
  matchingPageId: string;
  matchingSubmissionId: string;
  matchingContributorName: string;
}> {
  const byHash = new Map<string, U>();
  for (const ex of existingPages) {
    const h = ex.file_hash?.trim().toLowerCase();
    if (h && !byHash.has(h)) {
      byHash.set(h, ex);
    }
  }
  const matches: Array<{
    pageId: string;
    originalFilename: string;
    fileHash: string;
    matchingPageId: string;
    matchingSubmissionId: string;
    matchingContributorName: string;
  }> = [];

  for (const cand of candidatePages) {
    const h = cand.file_hash?.trim().toLowerCase();
    if (!h) continue;
    const hit = byHash.get(h);
    if (hit && hit.id !== cand.id) {
      matches.push({
        pageId: cand.id,
        originalFilename: cand.original_filename,
        fileHash: h,
        matchingPageId: hit.id,
        matchingSubmissionId: hit.submission_id,
        matchingContributorName: hit.contributor_name || 'Student',
      });
    }
  }
  return matches;
}
