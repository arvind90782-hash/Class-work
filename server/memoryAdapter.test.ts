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
  const ownerUser = await repo.authenticateUser('owner@example.invalid', 'MemoryTestOwnerPass1!');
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

  const ownProfile = await repo.updateOwnStudentProfile(student.id, {
    display_name: 'Aarav P.',
    contact: '+919876543211',
    profile_photo_path: `${student.id}/avatar.webp`,
  });
  assert.equal(ownProfile.display_name, 'Aarav P.');
  assert.equal(ownProfile.contact, '+919876543211');
  assert.equal(ownProfile.profile_photo_path, `${student.id}/avatar.webp`);

  const anonymized = await repo.removeStudentByOwner(ownerUser.id, student.id, 'test removal');
  assert.equal(anonymized.status, 'suspended');
  assert.equal(anonymized.email, null);
  assert.equal(anonymized.contact, null);
  assert.equal(anonymized.display_name, 'Former student');
  assert.equal(await repo.authenticateUser('5E-01', 'studentPassword123'), null);
  assert.equal((await repo.getStudentById(ownerUser.id))?.role, 'owner');
  await assert.rejects(() => repo.removeStudentByOwner(ownerUser.id, ownerUser.id), /owner account is protected/i);
  assert.ok((await repo.listAuditLogs(20)).some((log) => log.action === 'student_account_removed'));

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


test('owner can permanently delete a task and keeps an audit record', async () => {
  const previousOwnerPassword = process.env.OWNER_INITIAL_PASSWORD;
  process.env.OWNER_INITIAL_PASSWORD = 'MemoryTestOwnerPass2!';
  const repo = new InMemoryClassworkRepository(new LocalPrivateStorageService(), []);
  const cls = await repo.getClassRecord();
  const owner = await repo.authenticateUser('owner@example.invalid', 'MemoryTestOwnerPass2!');
  assert.ok(owner);
  const subject = (await repo.listSubjects())[0];
  const task = await repo.createTask({
    classId: cls.id,
    subjectId: subject.id,
    academicDate: '2026-03-02',
    title: 'Task to remove',
    expectedPageCount: 1,
    createdBy: owner.id,
  });

  await repo.permanentlyDeleteTaskByOwner(owner.id, task.id, 'test deletion');
  assert.equal((await repo.listTasks({ includeMerged: true }, true)).length, 0);
  assert.ok((await repo.listAuditLogs(20)).some((log) => log.action === 'task_permanently_deleted' && log.entity_id === task.id));
  await assert.rejects(() => repo.permanentlyDeleteTaskByOwner(owner.id, task.id), /task not found/i);

  if (previousOwnerPassword === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
  else process.env.OWNER_INITIAL_PASSWORD = previousOwnerPassword;
});


test('owner can permanently bulk-delete selected tasks and audit each deletion', async () => {
  const previousOwnerPassword = process.env.OWNER_INITIAL_PASSWORD;
  process.env.OWNER_INITIAL_PASSWORD = 'MemoryTestOwnerPass3!';
  const repo = new InMemoryClassworkRepository(new LocalPrivateStorageService(), []);
  const cls = await repo.getClassRecord();
  const owner = await repo.authenticateUser('owner@example.invalid', 'MemoryTestOwnerPass3!');
  assert.ok(owner);
  const subject = (await repo.listSubjects())[0];
  const taskIds: string[] = [];
  for (const title of ['Bulk delete task one', 'Bulk delete task two']) {
    const task = await repo.createTask({
      classId: cls.id,
      subjectId: subject.id,
      academicDate: '2026-03-03',
      title,
      expectedPageCount: 1,
      createdBy: owner.id,
    });
    taskIds.push(task.id);
  }

  const deletedCount = await repo.permanentlyDeleteTasksByOwner(owner.id, taskIds, 'bulk test');
  assert.equal(deletedCount, 2);
  assert.equal((await repo.listTasks({ includeMerged: true }, true)).length, 0);
  const logs = await repo.listAuditLogs(20);
  assert.equal(logs.filter((log) => log.action === 'task_permanently_deleted' && taskIds.includes(log.entity_id || '')).length, 2);

  if (previousOwnerPassword === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
  else process.env.OWNER_INITIAL_PASSWORD = previousOwnerPassword;
});


test('owner approval selects submitted pages into the live notebook and finalises complete work', async () => {
  const previousOwnerPassword = process.env.OWNER_INITIAL_PASSWORD;
  process.env.OWNER_INITIAL_PASSWORD = 'MemoryTestOwnerPass4!';
  const storage = new LocalPrivateStorageService();
  const repo = new InMemoryClassworkRepository(storage, []);
  const cls = await repo.getClassRecord();
  const owner = await repo.authenticateUser('owner@example.invalid', 'MemoryTestOwnerPass4!');
  assert.ok(owner);
  const evs = (await repo.listSubjects()).find((subject) => subject.code === 'EVS');
  assert.ok(evs);
  const task = await repo.createTask({
    classId: cls.id,
    subjectId: evs.id,
    academicDate: '2026-03-04',
    title: 'TWAU task to approve',
    expectedPageCount: 1,
    createdBy: owner.id,
  });
  const storagePath = `${task.id}/approval-page.jpg`;
  await storage.uploadObject('notebook-pages', storagePath, Buffer.from('test image'));
  const submission = await repo.createSubmission({
    taskId: task.id,
    contributorId: owner.id,
    academicDate: task.academic_date,
    confirmationChecked: true,
    pages: [{
      pageNumber: 1,
      storageBucket: 'notebook-pages',
      storagePath,
      originalFilename: 'page.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 10,
      width: 1200,
      height: 1600,
      rotation: 0,
    }],
  });

  const result = await repo.approveSubmissionByOwner(owner.id, submission.id);
  assert.equal(result.taskId, task.id);
  assert.equal(result.finalised, true);
  const detail = await repo.getTaskDetail(task.id, true);
  assert.equal(detail?.status, 'finalised');
  assert.equal(detail?.selections?.[0]?.selected_submission_page_id, submission.pages[0].id);

  if (previousOwnerPassword === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
  else process.env.OWNER_INITIAL_PASSWORD = previousOwnerPassword;
});


test('submission lifecycle, append, replace, reorder, and independent notebook numbering work end-to-end', async () => {
  const previousOwnerPassword = process.env.OWNER_INITIAL_PASSWORD;
  process.env.OWNER_INITIAL_PASSWORD = 'MemoryTestOwnerPass5!';
  const storage = new LocalPrivateStorageService();
  const repo = new InMemoryClassworkRepository(storage, []);
  const cls = await repo.getClassRecord();
  const owner = await repo.authenticateUser('owner@example.invalid', 'MemoryTestOwnerPass5!');
  assert.ok(owner);
  const math = (await repo.listSubjects()).find((subject) => subject.code === 'MTH') ?? (await repo.listSubjects())[0];
  const task = await repo.createTask({
    classId: cls.id,
    subjectId: math.id,
    academicDate: '2026-03-05',
    title: 'Fractions Worksheet',
    expectedPageCount: 2,
    createdBy: owner.id,
  });

  // Create draft submission with 2 pages and explicit physical notebook page numbers
  const draft = await repo.createSubmission({
    taskId: task.id,
    contributorId: owner.id,
    academicDate: task.academic_date,
    confirmationChecked: true,
    status: 'draft',
    pages: [
      {
        pageNumber: 1,
        displayPosition: 1,
        notebookPageNumber: 14,
        storageBucket: 'notebook-pages',
        storagePath: `${task.id}/p1.jpg`,
        originalFilename: 'p1.jpg',
        mimeType: 'image/jpeg',
        fileSizeBytes: 100,
        width: 1000,
        height: 1400,
        rotation: 0,
      },
      {
        pageNumber: 2,
        displayPosition: 2,
        notebookPageNumber: 15,
        storageBucket: 'notebook-pages',
        storagePath: `${task.id}/p2.jpg`,
        originalFilename: 'p2.jpg',
        mimeType: 'image/jpeg',
        fileSizeBytes: 100,
        width: 1000,
        height: 1400,
        rotation: 0,
      },
    ],
  });
  assert.equal(draft.status, 'draft');
  assert.equal(draft.pages.length, 2);

  // Append a 3rd page (e.g. PDF)
  const appended = await repo.appendSubmissionPages(owner.id, 'owner', draft.id, [{
    pageNumber: 3,
    displayPosition: 3,
    notebookPageNumber: 16,
    storageBucket: 'notebook-pages',
    storagePath: `${task.id}/p3.pdf`,
    originalFilename: 'extra.pdf',
    mimeType: 'application/pdf',
    fileSizeBytes: 250,
    width: 1000,
    height: 1400,
    rotation: 0,
  }]);
  assert.equal(appended.pages.length, 3);
  assert.equal(appended.version, 2);

  // Reorder display positions: [p3, p1, p2] and verify notebook_page_number is preserved
  const reorderedIds = [appended.pages[2].id, appended.pages[0].id, appended.pages[1].id];
  const reordered = await repo.reorderSubmissionPages(owner.id, 'owner', draft.id, reorderedIds, appended.version);
  assert.deepEqual(reordered.pages.map((p) => p.id), reorderedIds);
  assert.deepEqual(reordered.pages.map((p) => p.notebook_page_number), [16, 14, 15]);
  assert.equal(reordered.version, 3);

  // Stale expectedVersion must be rejected
  await assert.rejects(
    () => repo.reorderSubmissionPages(owner.id, 'owner', draft.id, reorderedIds, 1),
    /Version conflict/i
  );

  // Transition lifecycle: draft -> submitted -> under_review -> changes_requested -> submitted -> approved -> finalized
  const submitted = await repo.updateSubmissionLifecycle(owner.id, 'owner', draft.id, { status: 'submitted' });
  assert.equal(submitted.status, 'submitted');
  const underReview = await repo.updateSubmissionLifecycle(owner.id, 'owner', draft.id, { status: 'under_review' });
  assert.equal(underReview.status, 'under_review');
  const changesReq = await repo.updateSubmissionLifecycle(owner.id, 'owner', draft.id, {
    status: 'changes_requested',
    review_note: 'Please retake page 14 in brighter light',
  });
  assert.equal(changesReq.status, 'changes_requested');
  assert.equal(changesReq.review_note, 'Please retake page 14 in brighter light');
  const resubmitted = await repo.updateSubmissionLifecycle(owner.id, 'owner', draft.id, { status: 'submitted' });
  assert.equal(resubmitted.status, 'submitted');
  const approved = await repo.updateSubmissionLifecycle(owner.id, 'owner', draft.id, { status: 'approved' });
  assert.equal(approved.status, 'approved');
  const finalized = await repo.updateSubmissionLifecycle(owner.id, 'owner', draft.id, { status: 'finalized' });
  assert.equal(finalized.status, 'finalized');

  // Student cannot edit finalized submission
  await assert.rejects(
    () => repo.updateSubmissionLifecycle(owner.id, 'student', draft.id, { status: 'draft' }),
    /Cannot transition submission/i
  );

  if (previousOwnerPassword === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
  else process.env.OWNER_INITIAL_PASSWORD = previousOwnerPassword;
});



test('re-engineered hierarchy: chapter deduplication, continuous numbering, reservations, duplicates, move, and archive non-reuse', async () => {
  const previousOwnerPassword = process.env.OWNER_INITIAL_PASSWORD;
  process.env.OWNER_INITIAL_PASSWORD = 'MemoryTestOwnerPass6!';
  const storage = new LocalPrivateStorageService();
  const repo = new InMemoryClassworkRepository(storage, []);
  const cls = await repo.getClassRecord();
  const owner = await repo.authenticateUser('owner@example.invalid', 'MemoryTestOwnerPass6!');
  assert.ok(owner);
  const evs = (await repo.listSubjects()).find((s) => s.code === 'EVS')!;

  const ch1a = await repo.ensureChapter(owner.id, evs.id, '  Chapter 1:   Plants  ');
  const ch1b = await repo.ensureChapter(owner.id, evs.id, 'chapter 1: plants');
  assert.equal(ch1a.id, ch1b.id);
  const ch2 = await repo.ensureChapter(owner.id, evs.id, 'Chapter 2: Water');
  assert.notEqual(ch1a.id, ch2.id);

  const t1 = await repo.createTask({
    classId: cls.id,
    subjectId: evs.id,
    chapterId: ch1a.id,
    academicDate: '2026-04-01',
    title: 'Plants Notes',
    expectedPageCount: 3,
    createdBy: owner.id,
  });
  const detailBeforeApproval = await repo.getTaskDetail(t1.id, true);
  assert.equal(detailBeforeApproval?.selections?.length, 0);

  const hashA = 'a'.repeat(64);
  const sub1 = await repo.createSubmission({
    taskId: t1.id,
    chapterId: ch1a.id,
    contributorId: owner.id,
    academicDate: t1.academic_date,
    confirmationChecked: true,
    pages: [
      {
        pageNumber: 1,
        storageBucket: 'notebook-pages',
        storagePath: t1.id + '/p1.jpg',
        originalFilename: 'p1.jpg',
        mimeType: 'image/jpeg',
        fileSizeBytes: 120,
        fileHash: hashA,
        width: 1000,
        height: 1400,
        rotation: 0,
      },
      {
        pageNumber: 2,
        storageBucket: 'notebook-pages',
        storagePath: t1.id + '/p2.jpg',
        originalFilename: 'p2.jpg',
        mimeType: 'image/jpeg',
        fileSizeBytes: 140,
        width: 1000,
        height: 1400,
        rotation: 0,
      },
    ],
  });

  const ap1 = await repo.approveSubmissionByOwner(owner.id, sub1.id);
  assert.equal(ap1.publishedSelectionIds?.length, 2);

  const res3 = await repo.reserveNotebookPageNumber(owner.id, {
    subjectId: evs.id,
    chapterId: ch1a.id,
    notebookPageNumber: 3,
    label: 'Leaf diagram',
  });
  assert.equal(res3.status, 'reserved');

  const t2 = await repo.createTask({
    classId: cls.id,
    subjectId: evs.id,
    chapterId: ch2.id,
    academicDate: '2026-04-02',
    title: 'Water Cycle',
    expectedPageCount: 1,
    createdBy: owner.id,
  });
  const sub2 = await repo.createSubmission({
    taskId: t2.id,
    chapterId: ch2.id,
    contributorId: owner.id,
    academicDate: t2.academic_date,
    confirmationChecked: true,
    pages: [{
      pageNumber: 1,
      storageBucket: 'notebook-pages',
      storagePath: t2.id + '/p1.jpg',
      originalFilename: 'p1.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 150,
      fileHash: hashA,
      width: 1000,
      height: 1400,
      rotation: 0,
    }],
  });

  const dupRep = await repo.getSubmissionDuplicateReport(sub2.id);
  assert.equal(dupRep.exactFileMatches.length, 1);

  await repo.approveSubmissionByOwner(owner.id, sub2.id);
  let tree = await repo.getSubjectNotebookTree(evs.id, true);
  const ch2Page = tree.pages.find((p) => p.task_id === t2.id);
  assert.equal(ch2Page?.notebook_page_number, 4);

  const sub3 = await repo.createSubmission({
    taskId: t1.id,
    chapterId: ch1a.id,
    contributorId: owner.id,
    academicDate: t1.academic_date,
    confirmationChecked: true,
    pages: [{
      pageNumber: 1,
      notebookPageNumber: 3,
      storageBucket: 'notebook-pages',
      storagePath: t1.id + '/leaf.jpg',
      originalFilename: 'leaf.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 160,
      width: 1000,
      height: 1400,
      rotation: 0,
    }],
  });
  const ap3 = await repo.approveSubmissionByOwner(owner.id, sub3.id);
  assert.equal(ap3.fulfilledReservations, 1);
  assert.equal((await repo.listReservedPages(evs.id)).length, 0);

  tree = await repo.getSubjectNotebookTree(evs.id, true);
  const page4Id = tree.pages.find((p) => p.notebook_page_number === 4)!.selection_id;
  await repo.reorderSubjectPages(owner.id, evs.id, [page4Id, ...tree.pages.filter((p) => p.selection_id !== page4Id).map((p) => p.selection_id)]);
  await repo.moveNotebookPageToChapter(owner.id, page4Id, ch1a.id);
  tree = await repo.getSubjectNotebookTree(evs.id, true);
  const movedPage4 = tree.pages.find((p) => p.selection_id === page4Id);
  assert.equal(movedPage4?.chapter_id, ch1a.id);
  assert.equal(movedPage4?.notebook_page_number, 4);

  await repo.archiveNotebookPage(owner.id, page4Id, true, 'Archive test');
  await assert.rejects(
    () => repo.reserveNotebookPageNumber(owner.id, { subjectId: evs.id, notebookPageNumber: 4 }),
    /archived\/deleted and cannot be reused/i
  );

  if (previousOwnerPassword === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
  else process.env.OWNER_INITIAL_PASSWORD = previousOwnerPassword;
});

test('scoreboard privacy, dashboard submission isolation, and chapter deletion work cleanly', async () => {
  const prevPass = process.env.OWNER_INITIAL_PASSWORD;
  process.env.OWNER_INITIAL_PASSWORD = 'MemoryTestScorePass1!';
  const repo = new InMemoryClassworkRepository(new LocalPrivateStorageService(), []);
  const cls = await repo.getClassRecord();
  const owner = await repo.authenticateUser('owner@example.invalid', 'MemoryTestScorePass1!');
  assert.ok(owner);
  const subjects = await repo.listSubjects();
  const eng = subjects[0];

  const s1 = await repo.registerStudent({
    displayName: 'Aarav Sharma',
    rollNumber: '01',
    contact: '+919999900001',
    password: 'StudentPass1!',
    inviteCode: cls.invite_code,
  });
  const s2 = await repo.registerStudent({
    displayName: 'Riya Verma',
    rollNumber: '02',
    contact: '+919999900002',
    password: 'StudentPass2!',
    inviteCode: cls.invite_code,
  });
  await repo.updateStudentByOwner(owner.id, s1.id, { status: 'approved' });
  await repo.updateStudentByOwner(owner.id, s2.id, { status: 'approved' });

  const ch = await repo.ensureChapter(owner.id, eng.id, 'Unit 1 Poem');
  const t = await repo.createTask({
    classId: cls.id,
    subjectId: eng.id,
    academicDate: '2026-06-01',
    title: 'Unit 1 Poem',
    chapter: ch.title,
    chapterId: ch.id,
    expectedPageCount: 1,
    createdBy: s1.id,
  });

  const sub1 = await repo.createSubmission({
    taskId: t.id,
    chapterId: ch.id,
    contributorId: s1.id,
    academicDate: t.academic_date,
    confirmationChecked: true,
    pages: [{
      pageNumber: 1,
      notebookPageNumber: 1,
      storageBucket: 'notebook-pages',
      storagePath: `${t.id}/s1.jpg`,
      originalFilename: 's1.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 256,
      width: 1000,
      height: 1400,
      rotation: 0,
    }],
  });
  await repo.approveSubmissionByOwner(owner.id, sub1.id, { chapterId: ch.id });

  // Student 2 dashboard must NEVER leak Student 1's recent upload
  const dashS2 = await repo.getDashboardSummary('2026-06-01', false, s2.id);
  assert.equal(dashS2.latestSubmissions.length, 0);
  const dashS1 = await repo.getDashboardSummary('2026-06-01', false, s1.id);
  assert.equal(dashS1.latestSubmissions.length, 1);
  assert.equal(dashS1.latestSubmissions[0].contributor_id, s1.id);

  // Admin edits scoreboard points and alias without leaking PII
  await repo.updateStudentScoreByOwner(owner.id, s1.id, {
    display_alias: 'Aarav Star',
    score_points: 95,
    badge_title: 'Top Neatness',
    admin_note: 'Private teacher note',
  });
  const board = await repo.listScoreboard();
  const s1Row = board.find((b) => b.student_id === s1.id) as unknown as Record<string, unknown>;
  assert.ok(s1Row);
  assert.equal(s1Row.public_name, 'Aarav Star');
  assert.equal(s1Row.score_points, 95);
  assert.equal(s1Row.badge_title, 'Top Neatness');
  assert.equal('email' in s1Row, false);
  assert.equal('contact' in s1Row, false);
  assert.equal('roll_number' in s1Row, false);
  assert.equal('admin_note' in s1Row, false);

  // Delete chapter cleanly while detaching pages
  const delRes = await repo.deleteChapterByOwner(owner.id, ch.id, 'Cleaning unused chapter');
  assert.equal(delRes.deletedChapterId, ch.id);
  assert.equal(delRes.detachedPages, 1);
  const remainingChapters = await repo.listChapters(eng.id);
  assert.equal(remainingChapters.length, 0);

  if (prevPass === undefined) delete process.env.OWNER_INITIAL_PASSWORD;
  else process.env.OWNER_INITIAL_PASSWORD = prevPass;
});
