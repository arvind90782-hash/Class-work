import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryClassworkRepository } from './db/memoryAdapter';
import { LocalPrivateStorageService } from './storage';

test('InMemoryClassworkRepository initializes, authenticates owner, registers student, and lists tasks', async () => {
  const previousOwnerPassword = process.env.OWNER_INITIAL_PASSWORD;
  process.env.OWNER_INITIAL_PASSWORD = 'MemoryTestOwnerPass1!';
  const storage = new LocalPrivateStorageService();
  const repo = new InMemoryClassworkRepository(storage, []);

  // Check class record
  const cls = await repo.getClassRecord();
  assert.equal(cls.name, 'Class 5E');
  assert.equal(cls.invite_code, 'KVS5E-NX26');

  // Check owner is automatically bootstrapped
  const hasOwner = await repo.hasOwnerAccount();
  assert.equal(hasOwner, true);

  // Authenticate owner
  const ownerUser = await repo.authenticateUser('classwork.admin@gmail.com', 'MemoryTestOwnerPass1!');
  assert.ok(ownerUser);
  assert.equal(ownerUser.role, 'owner');
  assert.equal(ownerUser.display_name, 'Nishant singh');

  // Register student with valid invite code
  const student = await repo.registerStudent({
    inviteCode: 'KVS5E-NX26',
    displayName: 'Aarav Patel',
    rollNumber: '5E-01',
    contact: '+919876543210',
    password: 'studentPassword123',
  });
  assert.equal(student.roll_number, '5E-01');
  assert.equal(student.role, 'student');
  assert.equal(student.status, 'pending');
  assert.equal(student.contact, '+919876543210');

  // Authenticate student
  const authenticatedStudent = await repo.authenticateUser('5E-01', 'studentPassword123');
  assert.ok(authenticatedStudent);
  assert.equal(authenticatedStudent.id, student.id);

  // List subjects
  const subjects = await repo.listSubjects();
  assert.equal(subjects.length, 6);

  // Create a task
  const task = await repo.createTask({
    classId: cls.id,
    subjectId: subjects[0].id,
    academicDate: '2026-03-01',
    title: 'Chapter 1: The Magic Garden Questions',
    chapter: 'Chapter 1',
    exercise: '1.1',
    expectedPageCount: 2,
    createdBy: ownerUser.id,
  });
  assert.equal(task.title, 'Chapter 1: The Magic Garden Questions');

  // List tasks
  const tasks = await repo.listTasks({}, true);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, task.id);

  // Dashboard summary
  const summary = await repo.getDashboardSummary('2026-03-01', true);
  assert.equal(summary.todayTaskCount, 1);
  assert.equal(summary.subjects.length, 6);

  if (previousOwnerPassword === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
  else process.env.OWNER_INITIAL_PASSWORD = previousOwnerPassword;
});
