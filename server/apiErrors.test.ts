import assert from 'node:assert/strict';
import test from 'node:test';
import { safeApiError } from './apiErrors.ts';

test('safeApiError returns fallback instead of database details', () => {
  const oldError = console.error;
  console.error = () => undefined;
  try {
    assert.equal(
      safeApiError(new Error('null value in column file_size violates not-null constraint for user@example.invalid'), 'Upload failed.'),
      'Upload failed.'
    );
    assert.equal(safeApiError(new Error('PGRST202 table not found'), 'Request failed.'), 'Request failed.');
  } finally {
    console.error = oldError;
  }
});

test('safeApiError preserves user-facing validation messages', () => {
  const oldError = console.error;
  console.error = () => undefined;
  try {
    assert.equal(safeApiError(new Error('Select a valid class task.'), 'Request failed.'), 'Select a valid class task.');
    assert.equal(safeApiError('unknown failure', 'Request failed.'), 'Request failed.');
  } finally {
    console.error = oldError;
  }
});
