import type { SimilarTaskSuggestion, TaskRecord } from '../types/classwork';

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'class',
  'work',
  'classwork',
  'homework',
  'notebook',
  'page',
  'pages',
  'chapter',
  'exercise',
  'lesson',
  'unit',
  'of',
  'in',
  'to',
  'on',
  'a',
  'an',
]);

export function normalizeAcademicTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function daysBetween(dateA: string, dateB: string): number {
  const msA = Date.parse(`${dateA}T00:00:00Z`);
  const msB = Date.parse(`${dateB}T00:00:00Z`);
  if (Number.isNaN(msA) || Number.isNaN(msB)) return 999;
  return Math.abs(Math.round((msA - msB) / (1000 * 60 * 60 * 24)));
}

/**
 * Computes candidate duplicate-task suggestions for a draft upload without ever auto-merging.
 * Helps students attach alternative photos to an existing task cleanly.
 */
export function findSimilarTasks(
  draft: {
    subjectId: string;
    academicDate: string;
    title: string;
    chapter?: string;
    exercise?: string;
  },
  existingTasks: TaskRecord[]
): SimilarTaskSuggestion[] {
  const draftTokens = new Set(
    normalizeAcademicTokens(`${draft.title} ${draft.chapter || ''} ${draft.exercise || ''}`)
  );
  if (draftTokens.size === 0 && !draft.chapter?.trim() && !draft.exercise?.trim()) {
    return [];
  }

  const results: SimilarTaskSuggestion[] = [];
  for (const task of existingTasks) {
    if (task.subject_id !== draft.subjectId) continue;

    const gap = daysBetween(draft.academicDate, task.academic_date);
    if (gap > 4) continue;

    const reasons: string[] = [];
    let score = 0;

    if (gap === 0) {
      score += 0.25;
      reasons.push('Same academic date');
    } else if (gap <= 2) {
      score += 0.12;
      reasons.push(`Within ${gap} day${gap === 1 ? '' : 's'}`);
    }

    const candTokens = new Set(
      normalizeAcademicTokens(`${task.title} ${task.chapter || ''} ${task.exercise || ''}`)
    );
    let overlap = 0;
    for (const tok of draftTokens) {
      if (candTokens.has(tok)) overlap += 1;
    }
    const unionSize = new Set([...draftTokens, ...candTokens]).size;
    const jaccard = unionSize > 0 ? overlap / unionSize : 0;

    if (jaccard > 0) {
      score += jaccard * 0.55;
      if (overlap >= 2 || jaccard >= 0.4) {
        reasons.push('Similar title / topic');
      }
    }

    const draftEx = draft.exercise?.trim().toLowerCase();
    const taskEx = task.exercise?.trim().toLowerCase();
    if (draftEx && taskEx && (draftEx === taskEx || draftEx.includes(taskEx) || taskEx.includes(draftEx))) {
      score += 0.25;
      reasons.push(`Same exercise (${task.exercise})`);
    }

    const draftCh = draft.chapter?.trim().toLowerCase();
    const taskCh = task.chapter?.trim().toLowerCase();
    if (draftCh && taskCh && (draftCh === taskCh || draftCh.includes(taskCh) || taskCh.includes(draftCh))) {
      score += 0.15;
      reasons.push(`Same chapter (${task.chapter})`);
    }

    if (score >= 0.35 && (overlap > 0 || (draftEx && taskEx === draftEx))) {
      results.push({
        task,
        score: Number(Math.min(1, score).toFixed(2)),
        matchReasons: reasons,
      });
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, 4);
}
