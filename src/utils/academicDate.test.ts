import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatAcademicDate,
  formatIstTimestamp,
  getTodayIstDate,
  isValidAcademicDate,
  shiftAcademicDate,
} from './academicDate';

test('getTodayIstDate formats UTC date accurately in Asia/Kolkata (UTC+5:30)', () => {
  // 2026-11-20 20:00:00 UTC is 2026-11-21 01:30:00 IST
  const lateUtc = new Date('2026-11-20T20:00:00.000Z');
  assert.equal(getTodayIstDate(lateUtc), '2026-11-21');

  // 2026-11-20 12:00:00 UTC is 2026-11-20 17:30:00 IST
  const noonUtc = new Date('2026-11-20T12:00:00.000Z');
  assert.equal(getTodayIstDate(noonUtc), '2026-11-20');
});

test('isValidAcademicDate accepts valid calendar dates and rejects invalid ones', () => {
  assert.equal(isValidAcademicDate('2026-11-21'), true);
  assert.equal(isValidAcademicDate('2024-02-29'), true);
  assert.equal(isValidAcademicDate('2026-02-29'), false);
  assert.equal(isValidAcademicDate('2026-13-01'), false);
  assert.equal(isValidAcademicDate('21-11-2026'), false);
});

test('shiftAcademicDate navigates cleanly across month and year boundaries', () => {
  assert.equal(shiftAcademicDate('2026-11-30', 1), '2026-12-01');
  assert.equal(shiftAcademicDate('2026-01-01', -1), '2025-12-31');
  assert.equal(shiftAcademicDate('2026-03-01', -1), '2026-02-28');
});

test('formatAcademicDate and formatIstTimestamp produce consistent readable output', () => {
  assert.equal(formatAcademicDate('2026-11-21'), '21 Nov 2026');
  assert.equal(formatAcademicDate('2026-11-21', { includeWeekday: true }), 'Sat, 21 Nov 2026');
  const ts = formatIstTimestamp('2026-11-20T20:00:00.000Z');
  assert.ok(ts.includes('21') && ts.includes('2026') && ts.endsWith('IST'), `Unexpected IST timestamp: ${ts}`);
});
