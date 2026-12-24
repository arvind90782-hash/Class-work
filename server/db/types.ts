import type {
  AccountStatus,
  AuditLogRecord,
  ChapterRecord,
  ClassRecord,
  DashboardSummary,
  FeedbackCategory,
  FeedbackRecord,
  FeedbackStatus,
  InfrastructureStatus,
  NotebookPageSelectionRecord,
  PageSlotStatus,
  PdfArchiveRecord,
  PdfArchiveStatus,
  PdfArchiveType,
  PdfCompilationPayload,
  ReportCategory,
  ReportRecord,
  ReportStatus,
  ReservedPageRecord,
  ScoreboardEntry,
  AdminScoreboardEntry,
  StudentProfile,
  SubjectNotebookData,
  SubjectRecord,
  SubmissionDuplicateReport,
  SubmissionLifecycleStatus,
  SubmissionRecord,
  TaskRecord,
  TaskStatus,
} from '../../src/types/classwork';

export interface StoredAuthUser extends StudentProfile {
  password_hash?: string | null;
}

export interface CreateTaskInput {
  classId: string;
  subjectId: string;
  chapterId?: string | null;
  academicDate: string;
  title: string;
  chapter?: string | null;
  exercise?: string | null;
  pageNumbers?: string | null;
  questionNumbers?: string | null;
  instructions?: string | null;
  expectedPageCount: number;
  createdBy: string;
}

export interface CreateSubmissionPageInput {
  pageNumber: number;
  storageBucket: 'notebook-pages';
  storagePath: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  width: number;
  height: number;
  rotation: number;
  displayPosition?: number;
  notebookPageNumber?: number | null;
  fileHash?: string | null;
}

export interface CreateSubmissionInput {
  taskId: string;
  chapterId?: string | null;
  contributorId: string;
  academicDate: string;
  notes?: string | null;
  confirmationChecked: boolean;
  status?: SubmissionLifecycleStatus;
  pages: CreateSubmissionPageInput[];
}

export interface TaskFilterOptions {
  subjectId?: string;
  academicDate?: string;
  dateFrom?: string;
  dateTo?: string;
  status?: TaskStatus;
  search?: string;
  contributorId?: string;
  includeMerged?: boolean;
}

export interface SubmissionFilterOptions {
  taskId?: string;
  subjectId?: string;
  academicDate?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  contributorId?: string;
  includeHidden?: boolean;
  status?: SubmissionLifecycleStatus;
}

export interface ClassworkRepository {
  getInfrastructureStatus(): Promise<InfrastructureStatus>;
  getClassRecord(): Promise<ClassRecord>;
  updateClassSettings(
    actorId: string,
    updates: { name?: string; description?: string | null; academic_year?: string; invite_code?: string }
  ): Promise<ClassRecord>;

  // Auth & Students
  hasOwnerAccount(): Promise<boolean>;
  bootstrapOwner(input: {
    displayName: string;
    email: string;
    password: string;
    inviteCode: string;
  }): Promise<StudentProfile>;
  registerStudent(input: {
    inviteCode: string;
    displayName: string;
    rollNumber: string;
    contact: string;
    password: string;
  }): Promise<StudentProfile>;
  authenticateUser(identifier: string, password: string): Promise<StudentProfile | null>;
  changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void>;
  findOrLinkFirebaseUser(input: {
    firebaseUid: string;
    email: string | null;
    name: string | null;
  }): Promise<StudentProfile | null>;
  registerFirebaseStudent(input: {
    firebaseUid: string;
    email: string | null;
    contact: string;
    inviteCode: string;
    displayName: string;
    rollNumber: string;
  }): Promise<StudentProfile>;
  getStudentById(id: string): Promise<StudentProfile | null>;
  listStudents(): Promise<StudentProfile[]>;
  updateStudentByOwner(
    actorId: string,
    studentId: string,
    updates: { display_name?: string; roll_number?: string; email?: string; contact?: string | null; status?: AccountStatus }
  ): Promise<StudentProfile>;
  updateOwnStudentProfile(
    studentId: string,
    updates: { display_name?: string; contact?: string | null; profile_photo_path?: string | null }
  ): Promise<StudentProfile>;
  removeStudentByOwner(actorId: string, studentId: string, reason?: string): Promise<StudentProfile>;

  // Subjects
  listSubjects(): Promise<SubjectRecord[]>;
  updateSubjectByOwner(
    actorId: string,
    subjectId: string,
    updates: { name?: string; short_name?: string; is_active?: boolean }
  ): Promise<SubjectRecord>;
  createSubjectByOwner(
    actorId: string,
    input: { name: string; short_name: string; code?: string }
  ): Promise<SubjectRecord>;

  // Dashboard
  getDashboardSummary(selectedDate: string, isOwner: boolean, requesterId?: string): Promise<DashboardSummary>;

  // Tasks & Submissions
  listTasks(filters: TaskFilterOptions, isOwner: boolean): Promise<TaskRecord[]>;
  getTaskDetail(taskId: string, isOwner: boolean): Promise<TaskRecord | null>;
  createTask(input: CreateTaskInput): Promise<TaskRecord>;
  updateTaskByOwner(
    actorId: string,
    taskId: string,
    updates: {
      academic_date?: string;
      title?: string;
      chapter?: string | null;
      exercise?: string | null;
      page_numbers?: string | null;
      question_numbers?: string | null;
      instructions?: string | null;
      subject_id?: string;
      date_change_reason?: string;
    }
  ): Promise<TaskRecord>;
  mergeTasksByOwner(actorId: string, sourceTaskId: string, targetTaskId: string, reason?: string): Promise<TaskRecord>;
  reorderSubjectTasksByOwner(actorId: string, subjectId: string, orderedTaskIds: string[]): Promise<TaskRecord[]>;
  finaliseTaskByOwner(actorId: string, taskId: string, finalised: boolean): Promise<TaskRecord>;
  permanentlyDeleteTaskByOwner(actorId: string, taskId: string, reason?: string): Promise<void>;
  permanentlyDeleteTasksByOwner(actorId: string, taskIds: string[], reason?: string): Promise<number>;

  createSubmission(input: CreateSubmissionInput): Promise<SubmissionRecord>;
  listSubmissions(filters: SubmissionFilterOptions, isOwner: boolean): Promise<SubmissionRecord[]>;
  moderateSubmissionByOwner(
    actorId: string,
    submissionId: string,
    updates: { is_hidden: boolean; hidden_reason?: string | null }
  ): Promise<SubmissionRecord>;
  approveSubmissionByOwner(
    actorId: string,
    submissionId: string,
    options?: {
      chapterId?: string | null;
      conflictStrategy?: 'fail' | 'replace' | 'shift';
      pageNumbers?: Record<string, number | null>;
    }
  ): Promise<{ taskId: string; finalised: boolean; publishedSelectionIds?: string[]; fulfilledReservations?: number }>;
  bulkApproveSubmissionsByOwner?(
    actorId: string,
    submissionIds: string[],
    options?: { conflictStrategy?: 'fail' | 'replace' | 'shift' }
  ): Promise<{ approvedCount: number; results: Array<{ submissionId: string; ok: boolean; error?: string }> }>;
  getSubmissionDuplicateReport?(submissionId: string): Promise<SubmissionDuplicateReport>;

  // Chapters, Subject Notebook Tree & Reserved Page Numbers
  listChapters?(subjectId?: string): Promise<ChapterRecord[]>;
  ensureChapter?(actorId: string, subjectId: string, title: string): Promise<ChapterRecord>;
  updateChapterByOwner?(
    actorId: string,
    chapterId: string,
    updates: { title?: string; display_order?: number; is_archived?: boolean }
  ): Promise<ChapterRecord>;
  deleteChapterByOwner?(
    actorId: string,
    chapterId: string,
    reason?: string
  ): Promise<{ deletedChapterId: string; detachedPages: number }>;
  reorderSubjectChaptersByOwner?(actorId: string, subjectId: string, orderedChapterIds: string[]): Promise<ChapterRecord[]>;
  getSubjectNotebookTree?(subjectId: string, isOwner: boolean): Promise<SubjectNotebookData>;
  moveNotebookPageToChapter?(actorId: string, selectionId: string, targetChapterId: string): Promise<NotebookPageSelectionRecord>;
  archiveNotebookPage?(actorId: string, selectionId: string, archived: boolean, reason?: string): Promise<void>;
  listReservedPages?(subjectId?: string): Promise<ReservedPageRecord[]>;
  reserveNotebookPageNumber?(
    actorId: string,
    input: { subjectId: string; chapterId?: string | null; notebookPageNumber: number; label?: string | null }
  ): Promise<ReservedPageRecord>;
  cancelReservedPageNumber?(actorId: string, reservationId: string): Promise<void>;
  deleteSubmissionByOwner(actorId: string, submissionId: string, reason?: string): Promise<void>;
  permanentlyDeleteSubmissionsByOwner(actorId: string, submissionIds: string[], reason?: string): Promise<number>;
  appendSubmissionPages(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    pages: CreateSubmissionPageInput[]
  ): Promise<SubmissionRecord>;
  replaceSubmissionPage(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    pageId: string,
    newPage: CreateSubmissionPageInput
  ): Promise<SubmissionRecord>;
  reorderSubmissionPages(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    orderedPageIds: string[],
    expectedVersion?: number
  ): Promise<SubmissionRecord>;
  updateSubmissionPageMetadata(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    updates: Array<{
      pageId: string;
      notebook_page_number?: number | null;
      is_excluded?: boolean;
      rotation?: number;
    }>
  ): Promise<SubmissionRecord>;
  updateSubmissionLifecycle(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    updates: {
      status: SubmissionLifecycleStatus;
      review_note?: string | null;
      expectedVersion?: number;
    }
  ): Promise<SubmissionRecord>;
  updateNotebookSlotNumber(
    actorId: string,
    taskId: string,
    selectionId: string,
    notebookPageNumber: number | null
  ): Promise<NotebookPageSelectionRecord>;

  // Digital Notebook Curation
  selectNotebookPage(
    actorId: string,
    actorRole: 'owner' | 'student',
    taskId: string,
    slotNumber: number,
    input: {
      submissionPageId: string | null;
      rotationOverride?: number;
      slotStatus?: PageSlotStatus;
      includeInCompilation?: boolean;
      note?: string | null;
      reason?: string | null;
      actionType?:
        | 'select'
        | 'replace'
        | 'restore'
        | 'rotate'
        | 'remove_from_compilation'
        | 'mark_missing'
        | 'mark_needs_replacement'
        | 'student_suggestion';
    }
  ): Promise<NotebookPageSelectionRecord>;
  addNotebookSlot(actorId: string, taskId: string, note?: string | null): Promise<NotebookPageSelectionRecord>;
  reorderNotebookSlots(actorId: string, taskId: string, orderedSelectionIds: string[]): Promise<NotebookPageSelectionRecord[]>;
  reorderSubjectPages(actorId: string, subjectId: string, orderedSelectionIds: string[]): Promise<string[]>;
  moveNotebookSlotToTask(actorId: string, selectionId: string, targetTaskId: string): Promise<NotebookPageSelectionRecord>;
  deleteNotebookSlots(actorId: string, selectionIds: string[]): Promise<number>;
  restorePageVersion(actorId: string, versionHistoryId: string, reason?: string | null): Promise<NotebookPageSelectionRecord>;

  // Reports
  createReport(input: {
    taskId: string;
    submissionId: string;
    submissionPageId?: string | null;
    reportedBy: string;
    reasonCategory: ReportCategory;
    details: string;
  }): Promise<ReportRecord>;
  listReports(requesterId: string, isOwner: boolean): Promise<ReportRecord[]>;
  reviewReportByOwner(
    actorId: string,
    reportId: string,
    updates: { status: ReportStatus; owner_note?: string | null }
  ): Promise<ReportRecord>;

  // PDF Archives
  buildPdfCompilationPayload(params: {
    pdfType: PdfArchiveType;
    academicDate?: string | null;
    subjectId?: string | null;
  }): Promise<PdfCompilationPayload>;
  savePublishedPdfArchive(input: {
    actorId: string;
    pdfType: PdfArchiveType;
    subjectId?: string | null;
    academicDate?: string | null;
    title: string;
    pdfBuffer: Buffer;
    pageCount: number;
    taskCount: number;
    missingPagesCount: number;
    generationWarnings: string[];
  }): Promise<PdfArchiveRecord>;
  listPdfArchives(isOwner: boolean): Promise<PdfArchiveRecord[]>;
  updatePdfArchiveStatus(actorId: string, archiveId: string, status: PdfArchiveStatus): Promise<PdfArchiveRecord>;

  // Student Feedback
  createFeedback(input: {
    studentId: string;
    category: FeedbackCategory;
    subjectId?: string | null;
    rating: number;
    message: string;
  }): Promise<FeedbackRecord>;
  listFeedback(requesterId: string, isOwner: boolean): Promise<FeedbackRecord[]>;
  reviewFeedbackByOwner(
    actorId: string,
    feedbackId: string,
    updates: { status: FeedbackStatus; owner_reply?: string | null }
  ): Promise<FeedbackRecord>;

  // Student Scoreboard
  listScoreboard?(): Promise<ScoreboardEntry[]>;
  listAdminScoreboard?(): Promise<AdminScoreboardEntry[]>;
  updateStudentScoreByOwner?(
    actorId: string,
    studentId: string,
    updates: {
      display_alias?: string | null;
      score_points?: number;
      badge_title?: string | null;
      admin_note?: string | null;
    }
  ): Promise<AdminScoreboardEntry>;

  // Audit Logs
  listAuditLogs(limit?: number, offset?: number): Promise<AuditLogRecord[]>;

  // Live App Config (Remote CMS)
  getLiveAppConfig?(): Promise<Record<string, unknown> | null>;
  saveLiveAppConfig?(actorId: string, config: Record<string, unknown>): Promise<Record<string, unknown>>;
}
