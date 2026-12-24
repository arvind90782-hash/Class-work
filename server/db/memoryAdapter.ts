import crypto from 'node:crypto';
import type {
  AccountStatus,
  AdminScoreboardEntry,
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
  PageVersionHistoryRecord,
  PdfArchiveRecord,
  PdfArchiveStatus,
  PdfArchiveType,
  PdfCompilationPayload,
  ReportCategory,
  ReportRecord,
  ReportStatus,
  ReservedPageRecord,
  ScoreboardEntry,
  StudentProfile,
  SubjectNotebookData,
  SubjectNotebookPageItem,
  SubjectRecord,
  SubmissionDuplicateReport,
  SubmissionLifecycleStatus,
  SubmissionPageRecord,
  SubmissionRecord,
  TaskRecord,
  TaskStatus,
  UserRole,
} from '../../src/types/classwork';
import { formatIstTimestamp, getTodayIstDate } from '../../src/utils/academicDate.ts';
import { getConfiguredFirebaseProjectId } from '../firebaseAuth.ts';
import { hashPassword, verifyPassword } from '../security.ts';
import type { PrivateStorageService } from '../storage.ts';
import {
  allocateSubjectPageNumber,
  chapterTitleKey,
  computeNonDestructiveShift,
  findExactFileDuplicates,
  normalizeChapterTitle,
  reorderDisplayPositions,
  validateLifecycleTransition,
} from '../../src/utils/pageNumberingEngine.ts';
import type {
  ClassworkRepository,
  CreateSubmissionInput,
  CreateSubmissionPageInput,
  CreateTaskInput,
  SubmissionFilterOptions,
  TaskFilterOptions,
} from './types.ts';
import { validateSubmissionPages } from './submissionPageValidation.ts';

const DEFAULT_SUBJECTS = [
  { name: 'English', short_name: 'English', code: 'ENG', sort_order: 1 },
  {
    name: 'EVS / TWAU — The World Around Us',
    short_name: 'EVS / TWAU',
    code: 'EVS',
    sort_order: 2,
  },
  { name: 'Hindi', short_name: 'Hindi', code: 'HIN', sort_order: 3 },
  { name: 'Mathematics', short_name: 'Mathematics', code: 'MAT', sort_order: 4 },
  { name: 'Computer', short_name: 'Computer', code: 'CMP', sort_order: 5 },
  { name: 'Music', short_name: 'Music', code: 'MUS', sort_order: 6 },
] as const;

interface StoredStudent extends StudentProfile {
  password_hash: string;
  firebase_uid?: string | null;
}

interface StoredSubmissionPage extends SubmissionPageRecord {
  submission_id: string;
}

export class InMemoryClassworkRepository implements ClassworkRepository {
  private readonly storage: PrivateStorageService;
  private readonly missingEnvVars: string[];
  private readonly supabaseSchemaPending: boolean;
  private readonly supabaseSchemaMessage: string | null;

  private classRecord: ClassRecord;
  private students = new Map<string, StoredStudent>();
  private subjects = new Map<string, SubjectRecord>();
  private tasks = new Map<string, TaskRecord>();
  private submissions = new Map<string, SubmissionRecord>();
  private submissionPages = new Map<string, StoredSubmissionPage>();
  private notebookSelections = new Map<string, NotebookPageSelectionRecord>();
  private versionHistory: PageVersionHistoryRecord[] = [];
  private reports = new Map<string, ReportRecord>();
  private feedbacks = new Map<string, FeedbackRecord>();
  private taskOrderBySubject = new Map<string, string[]>();
  private pageOrderBySubject = new Map<string, string[]>();
  private chapters = new Map<string, ChapterRecord>();
  private reservedPages = new Map<string, ReservedPageRecord>();
  private studentScores = new Map<
    string,
    {
      display_alias: string | null;
      score_points: number;
      badge_title: string | null;
      admin_note: string | null;
      updated_by: string | null;
      updated_at: string;
    }
  >();
  private pdfArchives = new Map<string, PdfArchiveRecord>();
  private auditLogs: AuditLogRecord[] = [];

  constructor(
    storage: PrivateStorageService,
    missingEnvVars: string[],
    options?: { supabaseSchemaPending?: boolean; supabaseSchemaMessage?: string | null }
  ) {
    this.storage = storage;
    this.missingEnvVars = missingEnvVars;
    this.supabaseSchemaPending = Boolean(options?.supabaseSchemaPending);
    this.supabaseSchemaMessage = options?.supabaseSchemaMessage ?? null;

    const now = new Date().toISOString();
    const classId = 'class-5e-root';
    const inviteCode = process.env.CLASS_INVITE_CODE?.trim() || 'KVS5E-NX26';

    this.classRecord = {
      id: classId,
      name: 'Class 5E',
      description:
        'KV New Cantt, Prayagraj (1st Shift) — Student-Made Class 5E Digital Notebook Archive (Not an official KVS portal)',
      invite_code: inviteCode,
      academic_year: '2026-27',
      timezone: 'Asia/Kolkata',
      created_at: now,
      updated_at: now,
    };

    // Seed default subjects
    for (const s of DEFAULT_SUBJECTS) {
      const subjectId = `subj-${s.code.toLowerCase()}`;
      this.subjects.set(subjectId, {
        id: subjectId,
        class_id: classId,
        name: s.name,
        short_name: s.short_name,
        code: s.code,
        sort_order: s.sort_order,
        is_active: true,
      });
    }

    // Seed owner if configured
    this.syncEnvOwnerIfConfigured();
  }

  private syncEnvOwnerIfConfigured(): void {
    const ownerPassword = process.env.OWNER_INITIAL_PASSWORD?.trim();
    if (!ownerPassword) return;

    const ownerEmail = (process.env.OWNER_EMAIL?.trim() || 'owner@example.invalid').toLowerCase();
    const displayName = process.env.OWNER_DISPLAY_NAME?.trim() || 'Nishant singh';
    const now = new Date().toISOString();

    const existingOwner = Array.from(this.students.values()).find((s) => s.role === 'owner');
    if (!existingOwner) {
      const ownerId = 'owner-nishant-singh';
      this.students.set(ownerId, {
        id: ownerId,
        class_id: this.classRecord.id,
        display_name: displayName,
        roll_number: 'OWNER',
        email: ownerEmail,
        contact: null,
        password_hash: hashPassword(ownerPassword),
        role: 'owner',
        status: 'approved',
        created_at: now,
        updated_at: now,
      });
    } else {
      existingOwner.display_name = displayName;
      existingOwner.email = ownerEmail;
      existingOwner.password_hash = hashPassword(ownerPassword);
      existingOwner.updated_at = now;
    }
  }

  private logAudit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string | null,
    previousValue: Record<string, unknown> | null,
    newValue: Record<string, unknown> | null,
    note?: string | null
  ): void {
    const actor = this.students.get(actorId);
    this.auditLogs.unshift({
      id: crypto.randomUUID(),
      actor_id: actorId,
      actor_name: actor?.display_name || 'System',
      actor_role: (actor?.role as UserRole) || 'student',
      action,
      entity_type: entityType,
      entity_id: entityId,
      previous_value: previousValue,
      new_value: newValue,
      note: note ?? null,
      created_at: new Date().toISOString(),
    });
    if (this.auditLogs.length > 500) {
      this.auditLogs.length = 500;
    }
  }

  async getInfrastructureStatus(): Promise<InfrastructureStatus> {
    const firebaseProjectId = getConfiguredFirebaseProjectId();
    return {
      mode: 'local_sqlite',
      supabaseConfigured: false,
      supabaseSchemaPending: this.supabaseSchemaPending,
      supabaseSchemaMessage: this.supabaseSchemaMessage,
      firebaseConfigured: Boolean(firebaseProjectId),
      firebaseProjectId,
      missingEnvVars: this.missingEnvVars,
      ownerBootstrapped: await this.hasOwnerAccount(),
      timezone: 'Asia/Kolkata',
    };
  }

  async getClassRecord(): Promise<ClassRecord> {
    return { ...this.classRecord };
  }

  async updateClassSettings(
    actorId: string,
    updates: { name?: string; description?: string | null; academic_year?: string; invite_code?: string }
  ): Promise<ClassRecord> {
    const prev = { ...this.classRecord };
    const now = new Date().toISOString();

    if (updates.name?.trim()) this.classRecord.name = updates.name.trim();
    if (updates.description !== undefined) this.classRecord.description = updates.description;
    if (updates.academic_year?.trim()) this.classRecord.academic_year = updates.academic_year.trim();
    if (updates.invite_code?.trim()) this.classRecord.invite_code = updates.invite_code.trim();
    this.classRecord.updated_at = now;

    this.logAudit(
      actorId,
      'class_settings_updated',
      'classes',
      prev.id,
      { description: prev.description, academic_year: prev.academic_year },
      { description: this.classRecord.description, academic_year: this.classRecord.academic_year }
    );
    return { ...this.classRecord };
  }

  async hasOwnerAccount(): Promise<boolean> {
    return Array.from(this.students.values()).some((s) => s.role === 'owner');
  }

  async bootstrapOwner(input: {
    displayName: string;
    email: string;
    password: string;
    inviteCode: string;
  }): Promise<StudentProfile> {
    if (await this.hasOwnerAccount()) {
      throw new Error('Platform owner account is already configured. Please sign in with your owner email and password.');
    }
    const now = new Date().toISOString();
    const ownerId = crypto.randomUUID();
    const normalizedEmail = input.email.trim().toLowerCase();

    if (input.inviteCode.trim()) {
      this.classRecord.invite_code = input.inviteCode.trim();
    }

    const owner: StoredStudent = {
      id: ownerId,
      class_id: this.classRecord.id,
      display_name: input.displayName.trim() || 'Nishant singh',
      roll_number: 'OWNER',
      email: normalizedEmail,
      contact: null,
      password_hash: hashPassword(input.password),
      role: 'owner',
      status: 'approved',
      created_at: now,
      updated_at: now,
    };
    this.students.set(ownerId, owner);

    const { password_hash: _, firebase_uid: __, ...safe } = owner;
    return safe;
  }

  async registerStudent(input: {
    inviteCode: string;
    displayName: string;
    rollNumber: string;
    contact: string;
    password: string;
  }): Promise<StudentProfile> {
    if (this.classRecord.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error('Invalid class invite code. Ask the Class 5 archive owner for the current code.');
    }

    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === 'OWNER') {
      throw new Error('Roll number "OWNER" is reserved.');
    }

    const existingRoll = Array.from(this.students.values()).find(
      (s) => s.roll_number.toUpperCase() === normalizedRoll
    );
    if (existingRoll) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5.`);
    }

    const now = new Date().toISOString();
    const studentId = crypto.randomUUID();
    const student: StoredStudent = {
      id: studentId,
      class_id: this.classRecord.id,
      display_name: input.displayName.trim(),
      roll_number: normalizedRoll,
      email: null,
      contact: input.contact,
      password_hash: hashPassword(input.password),
      role: 'student',
      status: 'pending',
      created_at: now,
      updated_at: now,
    };
    this.students.set(studentId, student);

    const { password_hash: _, firebase_uid: __, ...safe } = student;
    return safe;
  }

  async authenticateUser(identifier: string, password: string): Promise<StudentProfile | null> {
    const trimmed = identifier.trim();
    const lower = trimmed.toLowerCase();
    const upper = trimmed.toUpperCase();

    const student = Array.from(this.students.values()).find(
      (s) => (s.email && s.email.toLowerCase() === lower) || s.roll_number.toUpperCase() === upper
    );

    if (!student) return null;
    if (!verifyPassword(password, student.password_hash)) return null;

    this.logAudit(student.id, 'student_login_succeeded', 'students', student.id, null, { role: student.role });
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    return safe;
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const student = this.students.get(userId);
    if (!student) throw new Error('Account not found.');
    if (!verifyPassword(currentPassword, student.password_hash)) {
      throw new Error('Current password is incorrect.');
    }

    const minLength = student.role === 'owner' ? 8 : 6;
    if (newPassword.length < minLength) {
      throw new Error(`New password must be at least ${minLength} characters long.`);
    }

    student.password_hash = hashPassword(newPassword);
    student.updated_at = new Date().toISOString();
    this.logAudit(userId, 'password_changed', 'students', userId, null, { role: student.role });
  }

  async findOrLinkFirebaseUser(input: {
    firebaseUid: string;
    email: string | null;
    name: string | null;
  }): Promise<StudentProfile | null> {
    const byUid = Array.from(this.students.values()).find((s) => s.firebase_uid === input.firebaseUid);
    if (byUid) {
      const { password_hash: _, firebase_uid: __, ...safe } = byUid;
      return safe;
    }

    const normalizedEmail = input.email?.trim().toLowerCase();
    if (normalizedEmail) {
      const byEmail = Array.from(this.students.values()).find(
        (s) => s.email && s.email.toLowerCase() === normalizedEmail
      );
      if (byEmail) {
        byEmail.firebase_uid = input.firebaseUid;
        byEmail.updated_at = new Date().toISOString();
        const { password_hash: _, firebase_uid: __, ...safe } = byEmail;
        return safe;
      }
    }
    return null;
  }

  async registerFirebaseStudent(input: {
    firebaseUid: string;
    email: string | null;
    contact: string;
    inviteCode: string;
    displayName: string;
    rollNumber: string;
  }): Promise<StudentProfile> {
    if (this.classRecord.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error('Invalid Class 5E invite code. Ask the Sangrah owner for the current code.');
    }

    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === 'OWNER') throw new Error('Roll number "OWNER" is reserved.');

    const existingRoll = Array.from(this.students.values()).find(
      (s) => s.roll_number.toUpperCase() === normalizedRoll
    );
    if (existingRoll) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5E.`);
    }

    const now = new Date().toISOString();
    const studentId = crypto.randomUUID();
    const student: StoredStudent = {
      id: studentId,
      firebase_uid: input.firebaseUid,
      class_id: this.classRecord.id,
      display_name: input.displayName.trim(),
      roll_number: normalizedRoll,
      email: input.email?.trim().toLowerCase() || null,
      contact: input.contact,
      password_hash: hashPassword(crypto.randomBytes(24).toString('hex')),
      role: 'student',
      status: 'pending',
      created_at: now,
      updated_at: now,
    };
    this.students.set(studentId, student);

    const { password_hash: _, firebase_uid: __, ...safe } = student;
    return safe;
  }

  async getStudentById(id: string): Promise<StudentProfile | null> {
    const student = this.students.get(id);
    if (!student) return null;
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    return safe;
  }

  async listStudents(): Promise<StudentProfile[]> {
    return Array.from(this.students.values())
      .sort((a, b) => {
        if (a.role === 'owner') return -1;
        if (b.role === 'owner') return 1;
        return a.roll_number.localeCompare(b.roll_number);
      })
      .map(({ password_hash: _, firebase_uid: __, ...safe }) => safe);
  }

  async updateStudentByOwner(
    actorId: string,
    studentId: string,
    updates: { display_name?: string; roll_number?: string; email?: string; contact?: string | null; status?: AccountStatus }
  ): Promise<StudentProfile> {
    const student = this.students.get(studentId);
    if (!student) throw new Error('Student not found');
    if (student.roll_number.startsWith('REMOVED-')) throw new Error('This student account was already removed.');
    if (student.role === 'owner' && updates.status && updates.status !== 'approved') {
      throw new Error('The sole owner account cannot be suspended.');
    }

    if (updates.display_name?.trim()) student.display_name = updates.display_name.trim();
    if (updates.roll_number?.trim()) student.roll_number = updates.roll_number.trim().toUpperCase();
    if (updates.email?.trim()) student.email = updates.email.trim().toLowerCase();
    if (updates.contact !== undefined) student.contact = updates.contact;
    if (updates.status && student.role !== 'owner') student.status = updates.status;
    student.updated_at = new Date().toISOString();

    const { password_hash: _, firebase_uid: __, ...safe } = student;
    this.logAudit(actorId, `student_${student.status}`, 'students', studentId, null, safe as unknown as Record<string, unknown>);
    return safe;
  }

  async updateOwnStudentProfile(
    studentId: string,
    updates: { display_name?: string; contact?: string | null; profile_photo_path?: string | null }
  ): Promise<StudentProfile> {
    const student = this.students.get(studentId);
    if (!student) throw new Error('Student profile not found');
    const previous = { display_name: student.display_name, contact: student.contact };
    if (updates.display_name?.trim()) student.display_name = updates.display_name.trim();
    if (updates.contact !== undefined) student.contact = updates.contact;
    if (updates.profile_photo_path !== undefined) student.profile_photo_path = updates.profile_photo_path;
    student.updated_at = new Date().toISOString();
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    this.logAudit(studentId, 'student_profile_updated', 'students', studentId, previous, {
      display_name: safe.display_name,
      contact: safe.contact,
    });
    return safe;
  }

  async removeStudentByOwner(actorId: string, studentId: string, reason?: string): Promise<StudentProfile> {
    const student = this.students.get(studentId);
    if (!student) throw new Error('Student not found');
    if (student.role === 'owner') throw new Error('The owner account is protected and cannot be removed.');
    if (student.roll_number.startsWith('REMOVED-')) throw new Error('This student account was already removed.');
    const ownerEmail = process.env.OWNER_EMAIL?.trim().toLowerCase();
    if (ownerEmail && student.email?.toLowerCase() === ownerEmail) {
      throw new Error('The configured owner account is protected and cannot be removed.');
    }
    if (student.profile_photo_path) {
      await this.storage.deleteObject('student-avatars', student.profile_photo_path).catch(() => undefined);
    }
    student.firebase_uid = null;
    student.email = null;
    student.contact = null;
    student.profile_photo_path = null;
    student.display_name = 'Former student';
    student.roll_number = `REMOVED-${studentId.replace(/-/g, '').slice(0, 16)}`;
    student.password_hash = hashPassword(crypto.randomUUID());
    student.status = 'suspended';
    student.updated_at = new Date().toISOString();
    const { password_hash: _, firebase_uid: __, ...safe } = student;
    this.logAudit(
      actorId,
      'student_account_removed',
      'students',
      studentId,
      { status: 'active' },
      { status: 'suspended', personal_data: 'anonymized' },
      reason ?? 'Sign-in revoked and profile anonymized; academic history retained.'
    );
    return safe;
  }

  async listSubjects(): Promise<SubjectRecord[]> {
    return Array.from(this.subjects.values()).sort((a, b) => a.sort_order - b.sort_order);
  }

  async updateSubjectByOwner(
    actorId: string,
    subjectId: string,
    updates: { name?: string; short_name?: string; is_active?: boolean }
  ): Promise<SubjectRecord> {
    const subj = this.subjects.get(subjectId);
    if (!subj) throw new Error('Subject not found');

    if (updates.name?.trim()) subj.name = updates.name.trim();
    if (updates.short_name?.trim()) subj.short_name = updates.short_name.trim();
    if (updates.is_active !== undefined) subj.is_active = updates.is_active;

    this.logAudit(actorId, 'subject_updated', 'subjects', subjectId, null, { ...subj });
    return { ...subj };
  }

  async createSubjectByOwner(
    actorId: string,
    input: { name: string; short_name: string; code?: string }
  ): Promise<SubjectRecord> {
    const name = input.name.trim();
    const shortName = input.short_name.trim() || name.slice(0, 12);
    if (name.length < 2) throw new Error('Subject name must be at least 2 characters.');
    const baseCode = (input.code?.trim() || shortName).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'SUBJ';
    const existing = [...this.subjects.values()];
    if (existing.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Subject "${name}" already exists.`);
    }
    const maxOrder = existing.reduce((m, s) => Math.max(m, s.sort_order), 0);
    const subj: SubjectRecord = {
      id: crypto.randomUUID(),
      class_id: this.classRecord.id,
      name,
      short_name: shortName,
      code: `${baseCode}${existing.length + 1}`.slice(0, 12),
      sort_order: maxOrder + 1,
      is_active: true,
    };
    this.subjects.set(subj.id, subj);
    this.logAudit(actorId, 'subject_created', 'subjects', subj.id, null, { ...subj });
    return { ...subj };
  }

  async getDashboardSummary(selectedDate: string, isOwner: boolean, requesterId?: string): Promise<DashboardSummary> {
    const todayIst = getTodayIstDate();
    const subjects = await this.listSubjects();
    const allTasks = Array.from(this.tasks.values()).filter((t) => !t.merged_into_task_id);

    const subjectStats = subjects.map((s) => {
      const subjTasks = allTasks.filter((t) => t.subject_id === s.id);
      const dateTaskCount = subjTasks.filter((t) => t.academic_date === selectedDate).length;
      const totalTaskCount = subjTasks.length;
      const finalisedTaskCount = subjTasks.filter((t) => t.status === 'finalised').length;
      return {
        ...s,
        dateTaskCount,
        totalTaskCount,
        finalisedTaskCount,
        missingPagesCount: 0,
      };
    });

    const todayTasks = allTasks.filter((t) => t.academic_date === selectedDate).length;
    const pendingReview = allTasks.filter((t) => t.status !== 'finalised').length;
    const openReports = Array.from(this.reports.values()).filter((r) => r.status === 'open').length;
    const pendingStudents = Array.from(this.students.values()).filter((s) => s.status === 'pending').length;

    const allVisibleSubmissions = await this.listSubmissions({ includeHidden: isOwner }, isOwner);
    const latestSubmissions = (
      isOwner
        ? allVisibleSubmissions
        : requesterId
          ? allVisibleSubmissions.filter((s) => s.contributor_id === requesterId)
          : []
    ).slice(0, 6);
    const recentPdfs = (await this.listPdfArchives(isOwner)).slice(0, 5);

    return {
      selectedDate,
      todayIst,
      subjects: subjectStats,
      todayTaskCount: todayTasks,
      pendingReviewCount: pendingReview,
      missingNotebookPagesCount: 0,
      openReportsCount: openReports,
      pendingStudentsCount: pendingStudents,
      latestSubmissions,
      recentPdfs,
      recentDates: [],
    };
  }

  async listTasks(filters: TaskFilterOptions, isOwner: boolean): Promise<TaskRecord[]> {
    let list = Array.from(this.tasks.values());
    if (!filters.includeMerged) {
      list = list.filter((t) => !t.merged_into_task_id);
    }
    if (filters.subjectId) {
      list = list.filter((t) => t.subject_id === filters.subjectId);
    }
    if (filters.academicDate) {
      list = list.filter((t) => t.academic_date === filters.academicDate);
    }
    if (filters.dateFrom) {
      list = list.filter((t) => t.academic_date >= filters.dateFrom!);
    }
    if (filters.dateTo) {
      list = list.filter((t) => t.academic_date <= filters.dateTo!);
    }
    if (filters.status) {
      list = list.filter((t) => t.status === filters.status);
    }
    if (filters.search && filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          (t.chapter && t.chapter.toLowerCase().includes(q)) ||
          (t.exercise && t.exercise.toLowerCase().includes(q))
      );
    }
    return list.sort((a, b) => b.academic_date.localeCompare(a.academic_date));
  }

  async getTaskDetail(taskId: string, isOwner: boolean): Promise<TaskRecord | null> {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    const selections = Array.from(this.notebookSelections.values()).filter((s) => s.task_id === taskId);
    const submissions = Array.from(this.submissions.values()).filter((s) => s.task_id === taskId);
    return {
      ...task,
      selections,
      submissions,
    };
  }

  async listChapters(subjectId?: string): Promise<ChapterRecord[]> {
    const pages = Array.from(this.notebookSelections.values()).filter(
      (s) => !s.is_archived && s.selected_submission_page_id
    );
    return Array.from(this.chapters.values())
      .filter((c) => !c.is_archived && (!subjectId || c.subject_id === subjectId))
      .sort((a, b) => a.display_order - b.display_order || a.created_at.localeCompare(b.created_at))
      .map((c) => ({
        ...c,
        page_count: pages.filter((p) => p.chapter_id === c.id).length,
      }));
  }

  async ensureChapter(actorId: string, subjectId: string, title: string): Promise<ChapterRecord> {
    const subj = this.subjects.get(subjectId);
    if (!subj) throw new Error('Selected subject does not exist.');
    const clean = normalizeChapterTitle(title);
    if (!clean) throw new Error('Chapter title is required.');
    const key = chapterTitleKey(clean);
    const existing = Array.from(this.chapters.values()).find(
      (c) => c.subject_id === subjectId && !c.is_archived && c.normalized_title === key
    );
    if (existing) return { ...existing };
    const maxOrder = Array.from(this.chapters.values())
      .filter((c) => c.subject_id === subjectId && !c.is_archived)
      .reduce((m, c) => Math.max(m, c.display_order), 0);
    const now = new Date().toISOString();
    const ch: ChapterRecord = {
      id: crypto.randomUUID(),
      class_id: this.classRecord.id,
      subject_id: subjectId,
      title: clean,
      normalized_title: key,
      display_order: maxOrder + 1,
      is_archived: false,
      created_by: actorId,
      created_at: now,
      updated_at: now,
    };
    this.chapters.set(ch.id, ch);
    return { ...ch };
  }

  async updateChapterByOwner(
    actorId: string,
    chapterId: string,
    updates: { title?: string; display_order?: number; is_archived?: boolean }
  ): Promise<ChapterRecord> {
    const ch = this.chapters.get(chapterId);
    if (!ch) throw new Error('Chapter not found');
    const now = new Date().toISOString();
    if (updates.title !== undefined) {
      const clean = normalizeChapterTitle(updates.title);
      if (clean.length < 1) throw new Error('Chapter title cannot be empty');
      const key = chapterTitleKey(clean);
      const dup = Array.from(this.chapters.values()).find(
        (c) => c.id !== chapterId && c.subject_id === ch.subject_id && !c.is_archived && c.normalized_title === key
      );
      if (dup) throw new Error(`Chapter "${clean}" already exists in this subject.`);
      ch.title = clean;
      ch.normalized_title = key;
    }
    if (updates.display_order !== undefined) ch.display_order = updates.display_order;
    if (updates.is_archived !== undefined) ch.is_archived = updates.is_archived;
    ch.updated_at = now;
    this.logAudit(actorId, 'chapter_updated', 'chapters', chapterId, null, updates as Record<string, unknown>);
    return { ...ch };
  }

  async deleteChapterByOwner(
    actorId: string,
    chapterId: string,
    reason?: string
  ): Promise<{ deletedChapterId: string; detachedPages: number }> {
    const ch = this.chapters.get(chapterId);
    if (!ch) {
      const task = this.tasks.get(chapterId);
      if (!task) throw new Error('Chapter not found');
      await this.permanentlyDeleteTaskByOwner(actorId, chapterId, reason || 'Chapter deleted by owner');
      return { deletedChapterId: chapterId, detachedPages: 0 };
    }
    this.chapters.delete(chapterId);
    for (const t of this.tasks.values()) {
      if (t.chapter_id === chapterId) t.chapter_id = null;
    }
    let detachedPages = 0;
    for (const sel of this.notebookSelections.values()) {
      if (sel.chapter_id === chapterId) {
        sel.chapter_id = null;
        detachedPages += 1;
      }
    }
    for (const [resId, res] of this.reservedPages.entries()) {
      if (res.chapter_id === chapterId && res.status === 'reserved') {
        this.reservedPages.delete(resId);
      }
    }
    this.logAudit(actorId, 'chapter_deleted', 'chapters', chapterId, { title: ch.title }, {
      detachedPages,
      reason: reason || null,
    });
    return { deletedChapterId: chapterId, detachedPages };
  }

  async reorderSubjectChaptersByOwner(
    actorId: string,
    subjectId: string,
    orderedChapterIds: string[]
  ): Promise<ChapterRecord[]> {
    const now = new Date().toISOString();
    orderedChapterIds.forEach((id, idx) => {
      const ch = this.chapters.get(id);
      if (ch && ch.subject_id === subjectId && !ch.is_archived) {
        ch.display_order = idx + 1;
        ch.updated_at = now;
      }
    });
    this.logAudit(actorId, 'subject_chapters_reordered', 'subjects', subjectId, null, { orderedChapterIds });
    return this.listChapters(subjectId);
  }

  async listReservedPages(subjectId?: string): Promise<ReservedPageRecord[]> {
    return Array.from(this.reservedPages.values())
      .filter((r) => r.status === 'reserved' && (!subjectId || r.subject_id === subjectId))
      .sort((a, b) => a.notebook_page_number - b.notebook_page_number);
  }

  async reserveNotebookPageNumber(
    actorId: string,
    input: { subjectId: string; chapterId?: string | null; notebookPageNumber: number; label?: string | null }
  ): Promise<ReservedPageRecord> {
    if (!this.subjects.get(input.subjectId)) throw new Error('Subject not found');
    const num = Math.trunc(input.notebookPageNumber);
    if (!Number.isInteger(num) || num < 1 || num > 9999) {
      throw new Error('Page number must be between 1 and 9999.');
    }
    if (input.chapterId) {
      const ch = this.chapters.get(input.chapterId);
      if (!ch || ch.subject_id !== input.subjectId) throw new Error('Chapter does not belong to selected subject.');
    }
    const subjectSelections = Array.from(this.notebookSelections.values()).filter(
      (s) => (s.subject_id ?? this.tasks.get(s.task_id)?.subject_id) === input.subjectId
    );
    if (subjectSelections.some((s) => !s.is_archived && s.selected_submission_page_id && s.notebook_page_number === num)) {
      throw new Error(`Page #${num} is already published in this subject notebook.`);
    }
    if (subjectSelections.some((s) => s.is_archived && s.notebook_page_number === num)) {
      throw new Error(`Page #${num} was previously archived/deleted and cannot be reused.`);
    }
    const alreadyReserved = Array.from(this.reservedPages.values()).find(
      (r) => r.subject_id === input.subjectId && r.status === 'reserved' && r.notebook_page_number === num
    );
    if (alreadyReserved) throw new Error(`Page #${num} is already reserved.`);

    const rec: ReservedPageRecord = {
      id: crypto.randomUUID(),
      class_id: this.classRecord.id,
      subject_id: input.subjectId,
      chapter_id: input.chapterId ?? null,
      notebook_page_number: num,
      status: 'reserved',
      label: input.label?.trim() || null,
      reserved_by: actorId,
      fulfilled_selection_id: null,
      created_at: new Date().toISOString(),
      fulfilled_at: null,
    };
    this.reservedPages.set(rec.id, rec);
    this.logAudit(actorId, 'notebook_page_reserved', 'reserved_page_numbers', rec.id, null, {
      subject_id: input.subjectId,
      notebook_page_number: num,
    });
    return { ...rec };
  }

  async cancelReservedPageNumber(actorId: string, reservationId: string): Promise<void> {
    const rec = this.reservedPages.get(reservationId);
    if (!rec) throw new Error('Reservation not found');
    rec.status = 'cancelled';
    this.logAudit(actorId, 'notebook_page_reservation_cancelled', 'reserved_page_numbers', reservationId, null, {
      notebook_page_number: rec.notebook_page_number,
    });
  }

  async getSubmissionDuplicateReport(submissionId: string): Promise<SubmissionDuplicateReport> {
    const sub = this.submissions.get(submissionId);
    if (!sub) throw new Error('Submission not found');
    const task = this.tasks.get(sub.task_id);
    const subjectId = task?.subject_id;

    const otherPages = Array.from(this.submissionPages.values())
      .filter((p) => p.submission_id !== submissionId)
      .map((p) => {
        const s = this.submissions.get(p.submission_id);
        return { ...p, contributor_name: s?.contributor_name || 'Student' };
      });
    const exactFileMatches = findExactFileDuplicates(sub.pages, otherPages);

    const activeSelections = Array.from(this.notebookSelections.values()).filter(
      (s) =>
        !s.is_archived &&
        s.selected_submission_page_id &&
        (s.subject_id ?? this.tasks.get(s.task_id)?.subject_id) === subjectId
    );
    const reservedList = subjectId ? await this.listReservedPages(subjectId) : [];

    const pageNumberConflicts: SubmissionDuplicateReport['pageNumberConflicts'] = [];
    const reservedNumberMatches: SubmissionDuplicateReport['reservedNumberMatches'] = [];
    for (const p of sub.pages) {
      if (p.notebook_page_number == null) continue;
      const hit = activeSelections.find((s) => s.notebook_page_number === p.notebook_page_number);
      if (hit) {
        const ch = hit.chapter_id ? this.chapters.get(hit.chapter_id) : null;
        pageNumberConflicts.push({
          pageId: p.id,
          requestedNumber: p.notebook_page_number,
          existingSelectionId: hit.id,
          existingChapterTitle: ch?.title ?? this.tasks.get(hit.task_id)?.title ?? null,
        });
      }
      const resHit = reservedList.find((r) => r.notebook_page_number === p.notebook_page_number);
      if (resHit) {
        reservedNumberMatches.push({
          pageId: p.id,
          notebookPageNumber: p.notebook_page_number,
          reservationId: resHit.id,
          label: resHit.label,
        });
      }
    }
    return { exactFileMatches, pageNumberConflicts, reservedNumberMatches };
  }

  async getSubjectNotebookTree(subjectId: string, _isOwner: boolean): Promise<SubjectNotebookData> {
    const subject = this.subjects.get(subjectId);
    if (!subject) throw new Error('Subject not found');
    const chapters = await this.listChapters(subjectId);
    const chapterMap = new Map(chapters.map((c) => [c.id, c]));
    const reservedPages = await this.listReservedPages(subjectId);
    const selections = Array.from(this.notebookSelections.values())
      .filter(
        (s) =>
          !s.is_archived &&
          s.selected_submission_page_id &&
          (s.subject_id ?? this.tasks.get(s.task_id)?.subject_id) === subjectId
      );
    const archivedNumbers = Array.from(
      new Set(
        Array.from(this.notebookSelections.values())
          .filter(
            (s) =>
              s.is_archived &&
              s.notebook_page_number != null &&
              (s.subject_id ?? this.tasks.get(s.task_id)?.subject_id) === subjectId
          )
          .map((s) => s.notebook_page_number as number)
      )
    );

    const savedOrder = this.pageOrderBySubject.get(subjectId) ?? [];
    const orderIdx = new Map(savedOrder.map((id, idx) => [id, idx]));

    const pages: SubjectNotebookPageItem[] = selections
      .sort((a, b) => {
        const oa = orderIdx.get(a.id);
        const ob = orderIdx.get(b.id);
        if (oa !== undefined && ob !== undefined) return oa - ob;
        if (oa !== undefined) return -1;
        if (ob !== undefined) return 1;
        return (a.display_order ?? a.slot_number) - (b.display_order ?? b.slot_number);
      })
      .map((s, idx) => {
        const task = this.tasks.get(s.task_id);
        const chId = s.chapter_id ?? task?.chapter_id ?? null;
        const ch = chId ? chapterMap.get(chId) : null;
        const subPage = s.selected_submission_page_id ? this.submissionPages.get(s.selected_submission_page_id) || null : null;
        return {
          selection_id: s.id,
          task_id: s.task_id,
          subject_id: subjectId,
          chapter_id: chId,
          chapter_title: ch?.title || task?.chapter || task?.title || 'General Notebook',
          display_order: s.display_order ?? idx + 1,
          notebook_page_number: s.notebook_page_number,
          slot_number: s.slot_number,
          slot_status: s.slot_status,
          include_in_compilation: s.include_in_compilation,
          is_archived: Boolean(s.is_archived),
          rotation: s.rotation_override,
          note: s.note,
          version: s.version,
          selected_submission_page_id: s.selected_submission_page_id,
          academic_date: task?.academic_date || '',
          task_title: task?.title || '',
          page: subPage ? { ...subPage } : null,
          alternatives: s.alternatives ?? [],
          version_history: s.version_history ?? [],
        };
      });

    const maxEver = Math.max(
      0,
      ...pages.map((p) => p.notebook_page_number ?? 0),
      ...archivedNumbers,
      ...reservedPages.map((r) => r.notebook_page_number)
    );
    return {
      subject: { ...subject },
      chapters,
      pages,
      reservedPages,
      nextPageNumber: maxEver + 1,
      archivedNumbers,
    };
  }

  async moveNotebookPageToChapter(
    actorId: string,
    selectionId: string,
    targetChapterId: string
  ): Promise<NotebookPageSelectionRecord> {
    const slot = this.notebookSelections.get(selectionId);
    if (!slot || slot.is_archived) throw new Error('Notebook page not found');
    const targetChapter = this.chapters.get(targetChapterId);
    if (!targetChapter || targetChapter.is_archived) throw new Error('Target chapter not found');
    const currentSubjectId = slot.subject_id ?? this.tasks.get(slot.task_id)?.subject_id;
    if (currentSubjectId && targetChapter.subject_id !== currentSubjectId) {
      throw new Error('Cannot move a page to a chapter in another subject.');
    }
    const prevChapterId = slot.chapter_id ?? null;
    slot.chapter_id = targetChapterId;
    slot.version = (slot.version || 1) + 1;
    slot.updated_at = new Date().toISOString();
    // Strictly preserve slot.notebook_page_number!
    this.logAudit(actorId, 'notebook_page_moved_chapter', 'notebook_page_selections', selectionId,
      { chapter_id: prevChapterId, notebook_page_number: slot.notebook_page_number },
      { chapter_id: targetChapterId, notebook_page_number: slot.notebook_page_number });
    return { ...slot };
  }

  async archiveNotebookPage(actorId: string, selectionId: string, archived: boolean, reason?: string): Promise<void> {
    const slot = this.notebookSelections.get(selectionId);
    if (!slot) throw new Error('Notebook page not found');
    slot.is_archived = archived;
    slot.include_in_compilation = !archived;
    slot.version = (slot.version || 1) + 1;
    slot.updated_at = new Date().toISOString();
    this.logAudit(actorId, archived ? 'notebook_page_archived' : 'notebook_page_restored', 'notebook_page_selections', selectionId, null, {
      notebook_page_number: slot.notebook_page_number,
      is_archived: archived,
    }, reason);
  }

  async createTask(input: CreateTaskInput): Promise<TaskRecord> {
    const taskId = crypto.randomUUID();
    const now = new Date().toISOString();
    const subj = this.subjects.get(input.subjectId);
    const creator = this.students.get(input.createdBy);

    let resolvedChapter: ChapterRecord | null = null;
    if (input.chapterId) {
      const found = this.chapters.get(input.chapterId);
      if (!found || found.subject_id !== input.subjectId || found.is_archived) {
        throw new Error('Selected chapter does not belong to this subject.');
      }
      resolvedChapter = found;
    } else {
      const chapterLabel = normalizeChapterTitle(input.chapter || input.title);
      if (chapterLabel) {
        resolvedChapter = await this.ensureChapter(input.createdBy, input.subjectId, chapterLabel);
      }
    }

    const task: TaskRecord = {
      id: taskId,
      class_id: input.classId,
      subject_id: input.subjectId,
      subject_name: subj?.name || 'Subject',
      subject_short_name: subj?.short_name || 'Subj',
      subject_code: subj?.code || 'SUB',
      academic_date: input.academicDate,
      title: input.title.trim(),
      chapter: resolvedChapter?.title || input.chapter?.trim() || null,
      chapter_id: resolvedChapter?.id ?? null,
      exercise: input.exercise?.trim() || null,
      page_numbers: input.pageNumbers?.trim() || null,
      question_numbers: input.questionNumbers?.trim() || null,
      instructions: input.instructions?.trim() || null,
      status: 'awaiting_review',
      expected_page_count: input.expectedPageCount || 1,
      created_by: input.createdBy,
      created_by_name: creator?.display_name || 'Student',
      finalised_by: null,
      finalised_at: null,
      merged_into_task_id: null,
      created_at: now,
      updated_at: now,
      submission_count: 0,
      total_pages_uploaded: 0,
      selected_pages_count: 0,
      missing_pages_count: 0,
    };
    this.tasks.set(taskId, task);
    // Never auto-create fake empty notebook slots on task creation.
    return task;
  }

  async updateTaskByOwner(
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
  ): Promise<TaskRecord> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error('Task not found');

    if (updates.title?.trim()) task.title = updates.title.trim();
    if (updates.academic_date) task.academic_date = updates.academic_date;
    if (updates.chapter !== undefined) task.chapter = updates.chapter?.trim() || null;
    if (updates.exercise !== undefined) task.exercise = updates.exercise?.trim() || null;
    if (updates.page_numbers !== undefined) task.page_numbers = updates.page_numbers?.trim() || null;
    if (updates.question_numbers !== undefined) task.question_numbers = updates.question_numbers?.trim() || null;
    if (updates.instructions !== undefined) task.instructions = updates.instructions?.trim() || null;
    if (updates.subject_id) {
      const subj = this.subjects.get(updates.subject_id);
      if (subj) {
        task.subject_id = subj.id;
        task.subject_name = subj.name;
        task.subject_short_name = subj.short_name;
        task.subject_code = subj.code;
      }
    }
    task.updated_at = new Date().toISOString();
    return { ...task };
  }

  async mergeTasksByOwner(
    actorId: string,
    sourceTaskId: string,
    targetTaskId: string,
    reason?: string
  ): Promise<TaskRecord> {
    const source = this.tasks.get(sourceTaskId);
    const target = this.tasks.get(targetTaskId);
    if (!source || !target) throw new Error('Source or target task not found');

    source.merged_into_task_id = targetTaskId;
    source.updated_at = new Date().toISOString();

    // Reassign submissions
    for (const sub of this.submissions.values()) {
      if (sub.task_id === sourceTaskId) {
        sub.task_id = targetTaskId;
      }
    }

    target.submission_count = Array.from(this.submissions.values()).filter(
      (s) => s.task_id === targetTaskId
    ).length;
    target.updated_at = new Date().toISOString();

    this.logAudit(actorId, 'task_merged', 'tasks', targetTaskId, { sourceTaskId }, { targetTaskId }, reason);
    return { ...target };
  }

  async reorderSubjectTasksByOwner(
    actorId: string,
    subjectId: string,
    orderedTaskIds: string[]
  ): Promise<TaskRecord[]> {
    this.taskOrderBySubject.set(subjectId, [...new Set(orderedTaskIds)]);
    this.logAudit(actorId, 'subject_tasks_reordered', 'subjects', subjectId, null, {
      ordered_task_ids: orderedTaskIds,
    });
    const list = await this.listTasks({ subjectId }, true);
    const order = this.taskOrderBySubject.get(subjectId) ?? [];
    const pos = new Map(order.map((id, idx) => [id, idx]));
    return list.sort((a, b) => {
      const pa = pos.get(a.id);
      const pb = pos.get(b.id);
      if (pa !== undefined && pb !== undefined) return pa - pb;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return a.academic_date.localeCompare(b.academic_date);
    });
  }

  async reorderSubjectPages(
    actorId: string,
    subjectId: string,
    orderedSelectionIds: string[]
  ): Promise<string[]> {
    const unique = [...new Set(orderedSelectionIds)];
    this.pageOrderBySubject.set(subjectId, unique);
    const now = new Date().toISOString();
    unique.forEach((id, idx) => {
      const sel = this.notebookSelections.get(id);
      if (sel && !sel.is_archived) {
        sel.display_order = idx + 1;
        sel.version = (sel.version || 1) + 1;
        sel.updated_at = now;
        // Strictly preserve sel.notebook_page_number!
      }
    });
    this.logAudit(actorId, 'subject_pages_reordered', 'subjects', subjectId, null, {
      ordered_selection_ids: unique,
    });
    return unique;
  }

  async finaliseTaskByOwner(actorId: string, taskId: string, finalised: boolean): Promise<TaskRecord> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error('Task not found');

    task.status = finalised ? 'finalised' : 'awaiting_review';
    task.finalised_by = finalised ? actorId : null;
    task.finalised_at = finalised ? new Date().toISOString() : null;
    task.updated_at = new Date().toISOString();

    return { ...task };
  }

  async permanentlyDeleteTaskByOwner(actorId: string, taskId: string, reason?: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error('Task not found');

    const submissions = Array.from(this.submissions.values()).filter((sub) => sub.task_id === taskId);
    const pageIds = new Set<string>();
    for (const sub of submissions) {
      for (const page of sub.pages ?? []) {
        pageIds.add(page.id);
        this.submissionPages.delete(page.id);
        await this.storage.deleteObject('notebook-pages', page.storage_path).catch(() => {});
      }
      this.submissions.delete(sub.id);
    }
    for (const [id, selection] of this.notebookSelections) {
      if (selection.task_id === taskId) this.notebookSelections.delete(id);
    }
    this.versionHistory = this.versionHistory.filter((entry) => entry.task_id !== taskId);
    for (const [id, report] of this.reports) {
      if (report.task_id === taskId || submissions.some((sub) => sub.id === report.submission_id)) this.reports.delete(id);
    }

    const stalePdfs = Array.from(this.pdfArchives.values()).filter((pdf) =>
      pdf.class_id === task.class_id &&
      ((pdf.pdf_type === 'daily_combined' && pdf.academic_date === task.academic_date) ||
        (pdf.pdf_type === 'subject_notebook' && pdf.subject_id === task.subject_id) ||
        pdf.pdf_type === 'complete_class_notebook')
    );
    for (const pdf of stalePdfs) {
      this.pdfArchives.delete(pdf.id);
      await this.storage.deleteObject('pdf-archives', pdf.storage_path).catch(() => {});
    }
    for (const other of this.tasks.values()) {
      if (other.merged_into_task_id === taskId) other.merged_into_task_id = null;
    }
    this.tasks.delete(taskId);
    this.logAudit(actorId, 'task_permanently_deleted', 'tasks', taskId,
      { title: task.title, academic_date: task.academic_date, subject_id: task.subject_id },
      { submissions_deleted: submissions.length, pages_deleted: pageIds.size, pdf_archives_deleted: stalePdfs.length },
      reason?.trim() || 'Task and all related records permanently deleted by owner');
  }

  async permanentlyDeleteTasksByOwner(actorId: string, taskIds: string[], reason?: string): Promise<number> {
    const uniqueIds = [...new Set(taskIds)];
    for (const taskId of uniqueIds) await this.permanentlyDeleteTaskByOwner(actorId, taskId, reason);
    return uniqueIds.length;
  }

  async createSubmission(input: CreateSubmissionInput): Promise<SubmissionRecord> {
    const pagesToInsert = validateSubmissionPages(input.pages);
    const subId = crypto.randomUUID();
    const now = new Date().toISOString();
    const contributor = this.students.get(input.contributorId);
    const task = this.tasks.get(input.taskId);

    const submission: SubmissionRecord = {
      id: subId,
      task_id: input.taskId,
      chapter_id: input.chapterId ?? task?.chapter_id ?? null,
      chapter_title: (input.chapterId ? this.chapters.get(input.chapterId)?.title : null) ?? task?.chapter ?? task?.title ?? null,
      contributor_id: input.contributorId,
      contributor_name: contributor?.display_name || 'Student',
      contributor_roll: contributor?.roll_number || '',
      academic_date: input.academicDate,
      notes: input.notes?.trim() || null,
      confirmation_checked: input.status === 'draft' ? Boolean(input.confirmationChecked) : true,
      is_hidden: false,
      hidden_reason: null,
      status: input.status || 'submitted',
      version: 1,
      review_note: null,
      reviewed_by: null,
      reviewed_at: null,
      submitted_at: now,
      updated_at: now,
      pages: [],
    };

    const pages: SubmissionPageRecord[] = [];
    for (let idx = 0; idx < pagesToInsert.length; idx++) {
      const p = pagesToInsert[idx];
      const pageId = crypto.randomUUID();
      const signedUrl = await this.storage.getSignedUrl('notebook-pages', p.storagePath, 3600);
      const pageRecord: StoredSubmissionPage = {
        id: pageId,
        submission_id: subId,
        page_number: p.pageNumber,
        display_position: p.displayPosition ?? idx + 1,
        notebook_page_number: p.notebookPageNumber ?? null,
        is_excluded: false,
        storage_bucket: 'notebook-pages',
        storage_path: p.storagePath,
        original_filename: p.originalFilename,
        mime_type: p.mimeType,
        file_size_bytes: p.fileSizeBytes,
        file_hash: p.fileHash ?? null,
        width: p.width,
        height: p.height,
        rotation: p.rotation,
        created_at: now,
        updated_at: now,
        signed_url: signedUrl,
      };
      this.submissionPages.set(pageId, pageRecord);
      pages.push(pageRecord);
    }

    submission.pages = pages;
    this.submissions.set(subId, submission);

    if (task) {
      task.submission_count = (task.submission_count || 0) + 1;
      task.total_pages_uploaded = (task.total_pages_uploaded || 0) + pages.length;
      task.updated_at = now;
    }

    return submission;
  }

  async listSubmissions(filters: SubmissionFilterOptions, isOwner: boolean): Promise<SubmissionRecord[]> {
    let list = Array.from(this.submissions.values());
    if (!isOwner || !filters.includeHidden) {
      list = list.filter((s) => !s.is_hidden);
    }
    if (filters.contributorId) {
      list = list.filter((s) => s.contributor_id === filters.contributorId);
    }
    if (filters.academicDate) {
      list = list.filter((s) => s.academic_date === filters.academicDate);
    }
    if (filters.status) {
      list = list.filter((s) => s.status === filters.status);
    }
    if (filters.taskId) {
      list = list.filter((s) => s.task_id === filters.taskId);
    }
    return list.sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
  }

  async approveSubmissionByOwner(
    actorId: string,
    submissionId: string,
    options?: {
      chapterId?: string | null;
      conflictStrategy?: 'fail' | 'replace' | 'shift';
      pageNumbers?: Record<string, number | null>;
    }
  ): Promise<{ taskId: string; finalised: boolean; publishedSelectionIds?: string[]; fulfilledReservations?: number }> {
    const submission = this.submissions.get(submissionId);
    if (!submission) throw new Error('Submission not found');
    if (submission.is_hidden) throw new Error('Unhide this submission before approving it.');
    const activeSubPages = submission.pages.filter((p) => !p.is_excluded);
    if (!activeSubPages.length) throw new Error('This submission has no active page records to approve.');

    const task = this.tasks.get(submission.task_id);
    if (!task) throw new Error('Related task not found.');
    const subjectId = task.subject_id;
    const targetChapterId = options?.chapterId ?? submission.chapter_id ?? task.chapter_id ?? null;
    if (targetChapterId) {
      const ch = this.chapters.get(targetChapterId);
      if (!ch || ch.subject_id !== subjectId || ch.is_archived) {
        throw new Error('Target chapter does not belong to this subject.');
      }
    }

    const conflictStrategy = options?.conflictStrategy ?? 'fail';
    const existingTaskSlots = Array.from(this.notebookSelections.values()).filter(
      (slot) => slot.task_id === submission.task_id
    );
    let maxSlot = existingTaskSlots.reduce((m, s) => Math.max(m, s.slot_number), 0);
    let maxDisplay = Array.from(this.notebookSelections.values())
      .filter((s) => (s.subject_id ?? this.tasks.get(s.task_id)?.subject_id) === subjectId && !s.is_archived)
      .reduce((m, s) => Math.max(m, s.display_order ?? s.slot_number), 0);

    const orderedPages = [...activeSubPages].sort(
      (a, b) => (a.display_position ?? a.page_number) - (b.display_position ?? b.page_number)
    );
    const publishedSelectionIds: string[] = [];
    let fulfilledReservations = 0;
    const now = new Date().toISOString();

    for (const page of orderedPages) {
      const alreadyPublished = Array.from(this.notebookSelections.values()).find(
        (s) => !s.is_archived && s.selected_submission_page_id === page.id
      );
      if (alreadyPublished) {
        publishedSelectionIds.push(alreadyPublished.id);
        continue;
      }

      const subjectSels = Array.from(this.notebookSelections.values()).filter(
        (s) => (s.subject_id ?? this.tasks.get(s.task_id)?.subject_id) === subjectId
      );
      const activeNumbers = subjectSels
        .filter((s) => !s.is_archived && s.selected_submission_page_id && s.notebook_page_number != null)
        .map((s) => s.notebook_page_number as number);
      const archivedNumbers = subjectSels
        .filter((s) => s.is_archived && s.notebook_page_number != null)
        .map((s) => s.notebook_page_number as number);
      const activeRes = await this.listReservedPages(subjectId);
      const reservedNumbers = activeRes.map((r) => r.notebook_page_number);

      const requestedNum =
        options?.pageNumbers && Object.prototype.hasOwnProperty.call(options.pageNumbers, page.id)
          ? options.pageNumbers[page.id]
          : page.notebook_page_number;

      const alloc = allocateSubjectPageNumber({
        activeNumbers,
        archivedNumbers,
        reservedNumbers,
        requestedNumber: requestedNum,
      });

      if (alloc.archivedConflict && !alloc.fulfillsReservation) {
        throw new Error(`Page #${alloc.assignedNumber} was previously deleted/archived and cannot be reused.`);
      }

      if (alloc.conflict) {
        const colliding = subjectSels.find(
          (s) => !s.is_archived && s.selected_submission_page_id && s.notebook_page_number === alloc.assignedNumber
        );
        if (conflictStrategy === 'replace' && colliding) {
          const prevPageId = colliding.selected_submission_page_id;
          const prevRot = colliding.rotation_override;
          colliding.selected_submission_page_id = page.id;
          colliding.selected_page = { ...page };
          colliding.rotation_override = page.rotation;
          colliding.chapter_id = targetChapterId ?? colliding.chapter_id;
          colliding.selected_by = actorId;
          colliding.version = (colliding.version || 1) + 1;
          colliding.updated_at = now;
          this.versionHistory.push({
            id: crypto.randomUUID(),
            selection_id: colliding.id,
            task_id: colliding.task_id,
            slot_number: colliding.slot_number,
            previous_submission_page_id: prevPageId,
            new_submission_page_id: page.id,
            previous_rotation: prevRot,
            new_rotation: page.rotation,
            action_type: 'replace',
            changed_by: actorId,
            changed_by_name: this.students.get(actorId)?.display_name || 'Owner',
            reason: 'Replaced existing page on approval',
            created_at: now,
          });
          publishedSelectionIds.push(colliding.id);
          continue;
        } else if (conflictStrategy === 'shift') {
          const activePairs = subjectSels
            .filter((s) => !s.is_archived && s.selected_submission_page_id && s.notebook_page_number != null)
            .map((s) => ({ id: s.id, notebook_page_number: s.notebook_page_number }));
          const shifts = computeNonDestructiveShift(activePairs, [alloc.assignedNumber]);
          for (const sh of shifts) {
            const targetSel = this.notebookSelections.get(sh.id);
            if (targetSel) {
              targetSel.notebook_page_number = sh.notebook_page_number;
              targetSel.version = (targetSel.version || 1) + 1;
              targetSel.updated_at = now;
            }
          }
        } else {
          throw new Error(`Page #${alloc.assignedNumber} is already used in this subject notebook.`);
        }
      }

      maxSlot += 1;
      maxDisplay += 1;
      const sel = await this.selectNotebookPage(actorId, 'owner', submission.task_id, maxSlot, {
        submissionPageId: page.id,
        rotationOverride: page.rotation,
        slotStatus: 'selected',
        includeInCompilation: true,
        actionType: 'select',
        reason: `Owner approved submission ${submissionId}`,
      });
      sel.subject_id = subjectId;
      sel.chapter_id = targetChapterId;
      sel.display_order = maxDisplay;
      sel.notebook_page_number = alloc.assignedNumber;
      const storedSel = this.notebookSelections.get(sel.id);
      if (storedSel) {
        storedSel.subject_id = subjectId;
        storedSel.chapter_id = targetChapterId;
        storedSel.display_order = maxDisplay;
        storedSel.notebook_page_number = alloc.assignedNumber;
      }

      const matchingRes = activeRes.find((r) => r.notebook_page_number === alloc.assignedNumber);
      if (matchingRes) {
        const resObj = this.reservedPages.get(matchingRes.id);
        if (resObj) {
          resObj.status = 'fulfilled';
          resObj.fulfilled_selection_id = sel.id;
          resObj.fulfilled_at = now;
          fulfilledReservations += 1;
        }
      }
      publishedSelectionIds.push(sel.id);
    }

    submission.status = 'approved';
    submission.chapter_id = targetChapterId;
    submission.reviewed_by = actorId;
    submission.reviewed_at = now;
    submission.version = (submission.version || 1) + 1;
    submission.updated_at = now;

    task.status = 'finalised';
    task.chapter_id = targetChapterId;
    task.finalised_by = actorId;
    task.finalised_at = now;
    task.updated_at = now;

    return {
      taskId: submission.task_id,
      finalised: true,
      publishedSelectionIds,
      fulfilledReservations,
    };
  }

  async bulkApproveSubmissionsByOwner(
    actorId: string,
    submissionIds: string[],
    options?: { conflictStrategy?: 'fail' | 'replace' | 'shift' }
  ): Promise<{ approvedCount: number; results: Array<{ submissionId: string; ok: boolean; error?: string }> }> {
    const results: Array<{ submissionId: string; ok: boolean; error?: string }> = [];
    let approvedCount = 0;
    for (const id of [...new Set(submissionIds)]) {
      try {
        await this.approveSubmissionByOwner(actorId, id, { conflictStrategy: options?.conflictStrategy ?? 'fail' });
        approvedCount += 1;
        results.push({ submissionId: id, ok: true });
      } catch (err) {
        results.push({ submissionId: id, ok: false, error: err instanceof Error ? err.message : 'Approval failed' });
      }
    }
    return { approvedCount, results };
  }

  async moderateSubmissionByOwner(
    actorId: string,
    submissionId: string,
    updates: { is_hidden: boolean; hidden_reason?: string | null }
  ): Promise<SubmissionRecord> {
    const sub = this.submissions.get(submissionId);
    if (!sub) throw new Error('Submission not found');

    sub.is_hidden = updates.is_hidden;
    sub.hidden_reason = updates.hidden_reason?.trim() || null;
    return { ...sub };
  }

  async deleteSubmissionByOwner(actorId: string, submissionId: string, reason?: string): Promise<void> {
    const sub = this.submissions.get(submissionId);
    if (!sub) return;

    for (const p of sub.pages || []) {
      this.submissionPages.delete(p.id);
      await this.storage.deleteObject('notebook-pages', p.storage_path).catch(() => {});
    }
    this.submissions.delete(submissionId);
    this.logAudit(actorId, 'submission_deleted', 'submissions', submissionId, null, null, reason);
  }

  async permanentlyDeleteSubmissionsByOwner(actorId: string, submissionIds: string[], reason?: string): Promise<number> {
    const uniqueIds = [...new Set(submissionIds)];
    for (const submissionId of uniqueIds) await this.deleteSubmissionByOwner(actorId, submissionId, reason);
    return uniqueIds.length;
  }

  async appendSubmissionPages(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    pages: CreateSubmissionPageInput[]
  ): Promise<SubmissionRecord> {
    const sub = this.submissions.get(submissionId);
    if (!sub) throw new Error('Submission not found');
    if (actorRole !== 'owner' && sub.contributor_id !== actorId) {
      throw new Error('Only the contributor or owner can add pages to this submission.');
    }
    const now = new Date().toISOString();
    const maxPos = sub.pages.reduce((m, p) => Math.max(m, p.display_position), 0);
    const maxPg = sub.pages.reduce((m, p) => Math.max(m, p.page_number), 0);
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const pageId = crypto.randomUUID();
      const signedUrl = await this.storage.getSignedUrl('notebook-pages', p.storagePath, 3600);
      const rec: StoredSubmissionPage = {
        id: pageId,
        submission_id: submissionId,
        page_number: maxPg + i + 1,
        display_position: p.displayPosition ?? maxPos + i + 1,
        notebook_page_number: p.notebookPageNumber ?? null,
        is_excluded: false,
        storage_bucket: 'notebook-pages',
        storage_path: p.storagePath,
        original_filename: p.originalFilename,
        mime_type: p.mimeType,
        file_size_bytes: p.fileSizeBytes,
        width: p.width,
        height: p.height,
        rotation: p.rotation as 0 | 90 | 180 | 270,
        created_at: now,
        updated_at: now,
        signed_url: signedUrl,
      };
      this.submissionPages.set(pageId, rec);
      sub.pages.push(rec);
    }
    sub.version += 1;
    sub.updated_at = now;
    return { ...sub, pages: [...sub.pages] };
  }

  async replaceSubmissionPage(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    pageId: string,
    newPage: CreateSubmissionPageInput
  ): Promise<SubmissionRecord> {
    const sub = this.submissions.get(submissionId);
    if (!sub) throw new Error('Submission not found');
    if (actorRole !== 'owner' && sub.contributor_id !== actorId) {
      throw new Error('Only the contributor or owner can replace pages in this submission.');
    }
    const existing = sub.pages.find((p) => p.id === pageId);
    if (!existing) throw new Error('Page not found');
    const now = new Date().toISOString();
    const signedUrl = await this.storage.getSignedUrl('notebook-pages', newPage.storagePath, 3600);
    existing.storage_path = newPage.storagePath;
    existing.original_filename = newPage.originalFilename;
    existing.mime_type = newPage.mimeType;
    existing.file_size_bytes = newPage.fileSizeBytes;
    existing.width = newPage.width;
    existing.height = newPage.height;
    existing.rotation = newPage.rotation as 0 | 90 | 180 | 270;
    existing.signed_url = signedUrl;
    existing.updated_at = now;
    sub.version += 1;
    sub.updated_at = now;
    return { ...sub, pages: [...sub.pages] };
  }

  async reorderSubmissionPages(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    orderedPageIds: string[],
    expectedVersion?: number
  ): Promise<SubmissionRecord> {
    const sub = this.submissions.get(submissionId);
    if (!sub) throw new Error('Submission not found');
    if (actorRole !== 'owner' && sub.contributor_id !== actorId) {
      throw new Error('Only the contributor or owner can reorder pages.');
    }
    if (expectedVersion !== undefined && sub.version !== expectedVersion) {
      throw new Error('Submission was modified by another session (version conflict). Reload and try again.');
    }
    sub.pages = reorderDisplayPositions(sub.pages, orderedPageIds);
    sub.version += 1;
    sub.updated_at = new Date().toISOString();
    return { ...sub, pages: [...sub.pages] };
  }

  async updateSubmissionPageMetadata(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    updates: Array<{
      pageId: string;
      notebook_page_number?: number | null;
      is_excluded?: boolean;
      rotation?: number;
    }>
  ): Promise<SubmissionRecord> {
    const sub = this.submissions.get(submissionId);
    if (!sub) throw new Error('Submission not found');
    if (actorRole !== 'owner' && sub.contributor_id !== actorId) {
      throw new Error('Only the contributor or owner can update page metadata.');
    }
    const now = new Date().toISOString();
    for (const u of updates) {
      const pg = sub.pages.find((p) => p.id === u.pageId);
      if (!pg) continue;
      if (u.notebook_page_number !== undefined) pg.notebook_page_number = u.notebook_page_number;
      if (u.is_excluded !== undefined) pg.is_excluded = u.is_excluded;
      if (u.rotation !== undefined) pg.rotation = u.rotation;
      pg.updated_at = now;
    }
    sub.version += 1;
    sub.updated_at = now;
    return { ...sub, pages: [...sub.pages] };
  }

  async updateSubmissionLifecycle(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    updates: {
      status: SubmissionLifecycleStatus;
      review_note?: string | null;
      expectedVersion?: number;
    }
  ): Promise<SubmissionRecord> {
    const sub = this.submissions.get(submissionId);
    if (!sub) throw new Error('Submission not found');
    if (actorRole !== 'owner' && sub.contributor_id !== actorId) {
      throw new Error('Not authorized to update this submission.');
    }
    if (updates.expectedVersion !== undefined && sub.version !== updates.expectedVersion) {
      throw new Error('Submission was modified by another session (version conflict). Reload and try again.');
    }
    const check = validateLifecycleTransition(sub.status, updates.status, actorRole);
    if (!check.ok) throw new Error(check.reason || 'Invalid lifecycle transition');
    const now = new Date().toISOString();
    sub.status = updates.status;
    if (updates.review_note !== undefined) sub.review_note = updates.review_note?.trim() || null;
    if (actorRole === 'owner') {
      sub.reviewed_by = actorId;
      sub.reviewed_at = now;
    }
    if (updates.status === 'submitted') {
      sub.confirmation_checked = true;
      sub.submitted_at = now;
    }
    sub.version += 1;
    sub.updated_at = now;
    if (actorRole === 'owner' && (updates.status === 'approved' || updates.status === 'finalized') && sub.pages.length > 0) {
      await this.approveSubmissionByOwner(actorId, submissionId);
      sub.status = updates.status;
    }
    this.logAudit(actorId, `submission_${updates.status}`, 'submissions', submissionId, null, {
      status: sub.status,
      review_note: sub.review_note,
    });
    return { ...sub, pages: [...sub.pages] };
  }

  async moveNotebookSlotToTask(
    actorId: string,
    selectionId: string,
    targetTaskId: string
  ): Promise<NotebookPageSelectionRecord> {
    const slot = this.notebookSelections.get(selectionId);
    if (!slot) throw new Error('Notebook page slot not found');
    const targetSlots = Array.from(this.notebookSelections.values()).filter((s) => s.task_id === targetTaskId);
    const nextSlotNum = targetSlots.reduce((m, s) => Math.max(m, s.slot_number), 0) + 1;
    slot.task_id = targetTaskId;
    slot.slot_number = nextSlotNum;
    slot.updated_at = new Date().toISOString();
    this.logAudit(actorId, 'notebook_slot_moved', 'notebook_page_selections', selectionId, null, {
      target_task_id: targetTaskId,
      slot_number: nextSlotNum,
    });
    return { ...slot };
  }

  async deleteNotebookSlots(_actorId: string, selectionIds: string[]): Promise<number> {
    let deleted = 0;
    for (const id of selectionIds) {
      if (this.notebookSelections.delete(id)) deleted += 1;
    }
    return deleted;
  }

  async updateNotebookSlotNumber(
    actorId: string,
    taskId: string,
    selectionId: string,
    notebookPageNumber: number | null
  ): Promise<NotebookPageSelectionRecord> {
    const slot = this.notebookSelections.get(selectionId);
    if (!slot || slot.task_id !== taskId) throw new Error('Notebook page slot not found');
    if (notebookPageNumber !== null) {
      const subjectId = slot.subject_id ?? this.tasks.get(taskId)?.subject_id;
      const num = Math.trunc(notebookPageNumber);
      const subjectSels = Array.from(this.notebookSelections.values()).filter(
        (s) => s.id !== selectionId && (s.subject_id ?? this.tasks.get(s.task_id)?.subject_id) === subjectId
      );
      if (subjectSels.some((s) => !s.is_archived && s.selected_submission_page_id && s.notebook_page_number === num)) {
        throw new Error(`Page #${num} is already assigned to another page in this subject notebook.`);
      }
      if (subjectSels.some((s) => s.is_archived && s.notebook_page_number === num)) {
        throw new Error(`Page #${num} was deleted/archived and cannot be reused.`);
      }
    }
    slot.notebook_page_number = notebookPageNumber;
    slot.version = (slot.version || 1) + 1;
    slot.updated_at = new Date().toISOString();
    this.logAudit(actorId, 'notebook_page_number_updated', 'notebook_page_selections', selectionId, null, {
      notebook_page_number: notebookPageNumber,
    });
    return { ...slot };
  }

  async selectNotebookPage(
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
  ): Promise<NotebookPageSelectionRecord> {
    let slot = Array.from(this.notebookSelections.values()).find(
      (s) => s.task_id === taskId && s.slot_number === slotNumber
    );

    const now = new Date().toISOString();
    if (!slot) {
      const slotId = crypto.randomUUID();
      slot = {
        id: slotId,
        task_id: taskId,
        slot_number: slotNumber,
        notebook_page_number: slotNumber,
        version: 1,
        selected_submission_page_id: input.submissionPageId ?? null,
        rotation_override: input.rotationOverride || 0,
        slot_status: input.slotStatus || 'selected',
        include_in_compilation: input.includeInCompilation !== undefined ? input.includeInCompilation : true,
        selected_by: actorId,
        selected_by_name: this.students.get(actorId)?.display_name || 'Member',
        note: input.note?.trim() || null,
        updated_at: now,
        alternatives: [],
        version_history: [],
      };
      this.notebookSelections.set(slotId, slot);
    } else {
      if (input.submissionPageId !== undefined) slot.selected_submission_page_id = input.submissionPageId;
      if (input.rotationOverride !== undefined) slot.rotation_override = input.rotationOverride;
      if (input.slotStatus) slot.slot_status = input.slotStatus;
      if (input.includeInCompilation !== undefined) slot.include_in_compilation = input.includeInCompilation;
      if (input.note !== undefined) slot.note = input.note?.trim() || null;
      slot.selected_by = actorId;
      slot.selected_by_name = this.students.get(actorId)?.display_name || 'Member';
      slot.updated_at = now;
    }

    if (slot.selected_submission_page_id) {
      const page = this.submissionPages.get(slot.selected_submission_page_id);
      if (page) {
        slot.selected_page = { ...page };
      }
    } else {
      slot.selected_page = null;
    }

    return { ...slot };
  }

  async addNotebookSlot(actorId: string, taskId: string, note?: string | null): Promise<NotebookPageSelectionRecord> {
    const existing = Array.from(this.notebookSelections.values()).filter((s) => s.task_id === taskId);
    const maxSlot = existing.reduce((max, s) => Math.max(max, s.slot_number), 0);
    const nextSlot = maxSlot + 1;

    const slotId = crypto.randomUUID();
    const slot: NotebookPageSelectionRecord = {
      id: slotId,
      task_id: taskId,
      slot_number: nextSlot,
      notebook_page_number: nextSlot,
      version: 1,
      selected_submission_page_id: null,
      rotation_override: 0,
      slot_status: 'awaiting_review',
      include_in_compilation: true,
      selected_by: actorId,
      selected_by_name: this.students.get(actorId)?.display_name || 'Owner',
      note: note?.trim() || null,
      updated_at: new Date().toISOString(),
      alternatives: [],
      version_history: [],
    };
    this.notebookSelections.set(slotId, slot);
    return slot;
  }

  async reorderNotebookSlots(
    actorId: string,
    taskId: string,
    orderedSelectionIds: string[]
  ): Promise<NotebookPageSelectionRecord[]> {
    const result: NotebookPageSelectionRecord[] = [];
    let idx = 1;
    for (const id of orderedSelectionIds) {
      const slot = this.notebookSelections.get(id);
      if (slot && slot.task_id === taskId) {
        slot.slot_number = idx++;
        slot.updated_at = new Date().toISOString();
        result.push({ ...slot });
      }
    }
    return result;
  }

  async restorePageVersion(
    actorId: string,
    versionHistoryId: string,
    reason?: string | null
  ): Promise<NotebookPageSelectionRecord> {
    const history = this.versionHistory.find((h) => h.id === versionHistoryId);
    if (!history) throw new Error('Version history record not found');
    return this.selectNotebookPage(actorId, 'owner', history.task_id, history.slot_number, {
      submissionPageId: history.previous_submission_page_id,
      rotationOverride: history.previous_rotation,
      actionType: 'restore',
      reason: reason || 'Restored previous version',
    });
  }

  async createReport(input: {
    taskId: string;
    submissionId: string;
    submissionPageId?: string | null;
    reportedBy: string;
    reasonCategory: ReportCategory;
    details: string;
  }): Promise<ReportRecord> {
    const reportId = crypto.randomUUID();
    const now = new Date().toISOString();
    const reporter = this.students.get(input.reportedBy);
    const task = this.tasks.get(input.taskId);

    const report: ReportRecord = {
      id: reportId,
      task_id: input.taskId,
      task_title: task?.title || 'Class 5 Task',
      subject_name: task?.subject_name || 'Subject',
      submission_id: input.submissionId,
      submission_page_id: input.submissionPageId ?? null,
      reported_by: input.reportedBy,
      reported_by_name: reporter?.display_name || 'Student',
      reason_category: input.reasonCategory,
      details: input.details.trim(),
      status: 'open',
      owner_note: null,
      reviewed_by: null,
      reviewed_at: null,
      created_at: now,
    };
    this.reports.set(reportId, report);
    return report;
  }

  async listReports(requesterId: string, isOwner: boolean): Promise<ReportRecord[]> {
    let list = Array.from(this.reports.values());
    if (!isOwner) {
      list = list.filter((r) => r.reported_by === requesterId);
    }
    return list.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async reviewReportByOwner(
    actorId: string,
    reportId: string,
    updates: { status: ReportStatus; owner_note?: string | null }
  ): Promise<ReportRecord> {
    const report = this.reports.get(reportId);
    if (!report) throw new Error('Report not found');

    report.status = updates.status;
    report.owner_note = updates.owner_note?.trim() || null;
    report.reviewed_by = actorId;
    report.reviewed_at = new Date().toISOString();
    return { ...report };
  }

  async buildPdfCompilationPayload(params: {
    pdfType: PdfArchiveType;
    academicDate?: string | null;
    subjectId?: string | null;
  }): Promise<PdfCompilationPayload> {
    const subject = params.subjectId ? this.subjects.get(params.subjectId) || null : null;
    const nowIst = formatIstTimestamp(new Date().toISOString());
    return {
      pdfType: params.pdfType,
      title: subject ? `${subject.name} Notebook` : 'Class 5 Daily Notebook',
      className: this.classRecord.name,
      academicDate: params.academicDate || null,
      subjectName: subject?.name || null,
      nextVersionNumber: 1,
      generatedAtIst: nowIst,
      entries: [],
      subject_page_order: params.subjectId ? (this.pageOrderBySubject.get(params.subjectId) ?? []) : undefined,
      warnings: [],
      totalSelectedPages: 0,
      totalMissingPages: 0,
    };
  }

  async savePublishedPdfArchive(input: {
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
  }): Promise<PdfArchiveRecord> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const storagePath = `pdf-archives/class5/${id}.pdf`;
    await this.storage.uploadObject('pdf-archives', storagePath, input.pdfBuffer, 'application/pdf');

    const downloadUrl = await this.storage.getSignedUrl('pdf-archives', storagePath, 86400);
    const archive: PdfArchiveRecord = {
      id,
      class_id: this.classRecord.id,
      pdf_type: input.pdfType,
      subject_id: input.subjectId ?? null,
      academic_date: input.academicDate ?? null,
      title: input.title,
      version_number: 1,
      status: 'published',
      storage_bucket: 'pdf-archives',
      storage_path: storagePath,
      file_size_bytes: input.pdfBuffer.length,
      page_count: input.pageCount,
      task_count: input.taskCount,
      missing_pages_count: input.missingPagesCount,
      generation_warnings: input.generationWarnings,
      generated_by: input.actorId,
      generated_by_name: this.students.get(input.actorId)?.display_name || 'Owner',
      signed_url: downloadUrl,
      published_at: now,
      created_at: now,
    };
    this.pdfArchives.set(id, archive);
    return archive;
  }

  async listPdfArchives(isOwner: boolean): Promise<PdfArchiveRecord[]> {
    let list = Array.from(this.pdfArchives.values());
    if (!isOwner) {
      list = list.filter((p) => p.status === 'published');
    }
    return list.sort((a, b) => b.published_at.localeCompare(a.published_at));
  }

  async updatePdfArchiveStatus(
    actorId: string,
    archiveId: string,
    status: PdfArchiveStatus
  ): Promise<PdfArchiveRecord> {
    const archive = this.pdfArchives.get(archiveId);
    if (!archive) throw new Error('PDF archive not found');
    archive.status = status;
    return { ...archive };
  }

  async createFeedback(input: {
    studentId: string;
    category: FeedbackCategory;
    subjectId?: string | null;
    rating: number;
    message: string;
  }): Promise<FeedbackRecord> {
    const student = this.students.get(input.studentId);
    if (!student) throw new Error('Student not found');
    const fb: FeedbackRecord = {
      id: crypto.randomUUID(),
      student_id: input.studentId,
      student_name: student.display_name,
      student_roll: student.roll_number,
      category: input.category,
      subject_id: input.subjectId ?? null,
      rating: Math.max(1, Math.min(5, Math.round(input.rating || 5))),
      message: input.message.trim(),
      status: 'open',
      owner_reply: null,
      reviewed_by: null,
      reviewed_at: null,
      created_at: new Date().toISOString(),
    };
    this.feedbacks.set(fb.id, fb);
    this.logAudit(input.studentId, 'student_feedback_submitted', 'student_feedback', fb.id, null, {
      category: fb.category,
      rating: fb.rating,
    });
    return { ...fb };
  }

  async listFeedback(requesterId: string, isOwner: boolean): Promise<FeedbackRecord[]> {
    const list = [...this.feedbacks.values()]
      .filter((f) => isOwner || f.student_id === requesterId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list.map((f) => ({ ...f }));
  }

  async reviewFeedbackByOwner(
    actorId: string,
    feedbackId: string,
    updates: { status: FeedbackStatus; owner_reply?: string | null }
  ): Promise<FeedbackRecord> {
    const fb = this.feedbacks.get(feedbackId);
    if (!fb) throw new Error('Feedback entry not found');
    fb.status = updates.status;
    fb.owner_reply = updates.owner_reply?.trim() || null;
    fb.reviewed_by = actorId;
    fb.reviewed_at = new Date().toISOString();
    this.logAudit(actorId, 'student_feedback_reviewed', 'student_feedback', feedbackId, null, {
      status: fb.status,
    });
    return { ...fb };
  }

  private async buildScoreboardEntries(): Promise<AdminScoreboardEntry[]> {
    const approvedSubs = Array.from(this.submissions.values()).filter(
      (s) => !s.is_hidden && (s.status === 'approved' || s.status === 'finalized')
    );
    const subCounts = new Map<string, number>();
    const pageCounts = new Map<string, number>();
    for (const sub of approvedSubs) {
      subCounts.set(sub.contributor_id, (subCounts.get(sub.contributor_id) ?? 0) + 1);
      const pgCount = Array.from(this.submissionPages.values()).filter(
        (p) => p.submission_id === sub.id && !p.is_excluded
      ).length;
      pageCounts.set(sub.contributor_id, (pageCounts.get(sub.contributor_id) ?? 0) + pgCount);
    }

    const students = Array.from(this.students.values()).filter(
      (s) => s.status === 'approved' && !s.roll_number.startsWith('REMOVED-')
    );

    const rows = await Promise.all(
      students.map(async (st) => {
        const scoreRow = this.studentScores.get(st.id);
        const approvedPages = pageCounts.get(st.id) ?? 0;
        const approvedSubmissions = subCounts.get(st.id) ?? 0;
        const points = scoreRow ? scoreRow.score_points : approvedPages * 10;
        const publicName = scoreRow?.display_alias?.trim() || st.display_name;
        const photoUrl = st.profile_photo_path
          ? await this.storage.getSignedUrl('student-avatars', st.profile_photo_path, 3600).catch(() => null)
          : null;
        return {
          rank: 0,
          student_id: st.id,
          public_name: publicName,
          score_points: points,
          approved_pages_count: approvedPages,
          approved_submissions_count: approvedSubmissions,
          badge_title: scoreRow?.badge_title ?? null,
          profile_photo_url: photoUrl,
          updated_at: scoreRow?.updated_at ?? st.updated_at,
          display_name: st.display_name,
          roll_number: st.roll_number,
          display_alias: scoreRow?.display_alias ?? null,
          admin_note: scoreRow?.admin_note ?? null,
          status: st.status,
        } satisfies AdminScoreboardEntry;
      })
    );

    rows.sort((a, b) => {
      if (b.score_points !== a.score_points) return b.score_points - a.score_points;
      if (b.approved_pages_count !== a.approved_pages_count) return b.approved_pages_count - a.approved_pages_count;
      return a.public_name.localeCompare(b.public_name);
    });

    return rows.map((row, idx) => ({ ...row, rank: idx + 1 }));
  }

  async listScoreboard(): Promise<ScoreboardEntry[]> {
    const entries = await this.buildScoreboardEntries();
    return entries.map((e) => ({
      rank: e.rank,
      student_id: e.student_id,
      public_name: e.public_name,
      score_points: e.score_points,
      approved_pages_count: e.approved_pages_count,
      approved_submissions_count: e.approved_submissions_count,
      badge_title: e.badge_title,
      profile_photo_url: e.profile_photo_url,
      updated_at: e.updated_at,
    }));
  }

  async listAdminScoreboard(): Promise<AdminScoreboardEntry[]> {
    return this.buildScoreboardEntries();
  }

  async updateStudentScoreByOwner(
    actorId: string,
    studentId: string,
    updates: {
      display_alias?: string | null;
      score_points?: number;
      badge_title?: string | null;
      admin_note?: string | null;
    }
  ): Promise<AdminScoreboardEntry> {
    const st = this.students.get(studentId);
    if (!st) throw new Error('Student not found');
    const prev = this.studentScores.get(studentId);
    const nextPoints =
      updates.score_points !== undefined
        ? Math.max(0, Math.trunc(updates.score_points))
        : prev?.score_points ?? 0;
    const now = new Date().toISOString();
    this.studentScores.set(studentId, {
      display_alias:
        updates.display_alias !== undefined
          ? updates.display_alias?.trim() || null
          : prev?.display_alias ?? null,
      score_points: nextPoints,
      badge_title:
        updates.badge_title !== undefined ? updates.badge_title?.trim() || null : prev?.badge_title ?? null,
      admin_note:
        updates.admin_note !== undefined ? updates.admin_note?.trim() || null : prev?.admin_note ?? null,
      updated_by: actorId,
      updated_at: now,
    });
    this.logAudit(actorId, 'student_score_updated', 'student_scores', studentId, prev ?? null, updates as Record<string, unknown>);
    const all = await this.listAdminScoreboard();
    return all.find((e) => e.student_id === studentId)!;
  }

  async listAuditLogs(limit: number = 120, offset: number = 0): Promise<AuditLogRecord[]> {
    return this.auditLogs.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, limit));
  }

  private liveAppConfig: Record<string, unknown> | null = null;

  async getLiveAppConfig(): Promise<Record<string, unknown> | null> {
    return this.liveAppConfig ? { ...this.liveAppConfig } : null;
  }

  async saveLiveAppConfig(actorId: string, config: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.liveAppConfig = { ...config };
    this.logAudit(
      actorId,
      'app_config_updated',
      'app_config',
      '00000000-0000-0000-0000-000000000001',
      null,
      config
    );
    return { ...this.liveAppConfig };
  }
}
