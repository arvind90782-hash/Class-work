import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRecord } from '../types/classwork';
import { findSimilarTasks, normalizeAcademicTokens } from './taskIntelligence';

const BASE_TASK: TaskRecord = {
  id: 'task-1',
  class_id: 'cls-5e',
  subject_id: 'subj-mat',
  subject_name: 'Mathematics',
  subject_short_name: 'Mathematics',
  subject_code: 'MAT',
  academic_date: '2026-11-30',
  title: 'Fractions Exercise 4.2 Word Problems',
  chapter: 'Ch 4 Fractions',
  exercise: 'Ex 4.2',
  page_numbers: '54',
  question_numbers: 'Q1-Q5',
  instructions: null,
  status: 'awaiting_review',
  expected_page_count: 2,
  created_by: 'u1',
  created_by_name: 'Aarav',
  finalised_by: null,
  finalised_at: null,
  merged_into_task_id: null,
  created_at: '2026-11-30T05:00:00Z',
  updated_at: '2026-11-30T05:00:00Z',
  submission_count: 1,
  total_pages_uploaded: 2,
  selected_pages_count: 0,
  missing_pages_count: 2,
};

test('normalizeAcademicTokens strips stop words and keeps meaningful terms including Hindi', () => {
  const tokens = normalizeAcademicTokens('Class 5 Fractions Exercise 4.2 — पाठ 4');
  assert.ok(tokens.includes('fractions'));
  assert.ok(tokens.includes('पाठ'));
  assert.equal(tokens.includes('class'), false);
});

test('findSimilarTasks suggests likely duplicate task on same subject & nearby date', () => {
  const matches = findSimilarTasks(
    {
      subjectId: 'subj-mat',
      academicDate: '2026-11-30',
      title: 'Fractions Ex 4.2 Questions',
      exercise: 'Ex 4.2',
    },
    [BASE_TASK]
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].task.id, 'task-1');
  assert.ok(matches[0].score >= 0.5);
});

test('findSimilarTasks ignores tasks in other subjects or distant dates', () => {
  const wrongSubj = findSimilarTasks(
    {
      subjectId: 'subj-hin',
      academicDate: '2026-11-30',
      title: 'Fractions Exercise 4.2 Word Problems',
    },
    [BASE_TASK]
  );
  assert.equal(wrongSubj.length, 0);

  const distantDate = findSimilarTasks(
    {
      subjectId: 'subj-mat',
      academicDate: '2026-11-15',
      title: 'Fractions Exercise 4.2 Word Problems',
    },
    [BASE_TASK]
  );
  assert.equal(distantDate.length, 0);
});
