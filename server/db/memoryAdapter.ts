import crypto from 'node:crypto';
import type {
  AccountStatus,
  AuditLogRecord,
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
  StudentProfile,
  SubjectRecord,
  SubmissionLifecycleStatus,
  SubmissionPageRecord,
  SubmissionRecord,
  TaskRecord,
  TaskStatus,
  UserRole,
} from '../../src/types/classwork.ts';
import { formatIstTimestamp, getTodayIstDate } from '../../src/utils/academicDate.ts';
import { getConfiguredFirebaseProjectId } from '../firebaseAuth.ts';
import { hashPassword, verifyPassword } from '../security.ts';
import type { PrivateStorageService } from '../storage.ts';
import { reorderDisplayPositions, validateLifecycleTransition } from '../../src/utils/pageNumberingEngine.ts';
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

  async getDashboardSummary(selectedDate: string, isOwner: boolean): Promise<DashboardSummary> {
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

    const latestSubmissions = (await this.listSubmissions({ includeHidden: isOwner }, isOwner)).slice(0, 6);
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

  async createTask(input: CreateTaskInput): Promise<TaskRecord> {
    const taskId = crypto.randomUUID();
    const now = new Date().toISOString();
    const subj = this.subjects.get(input.subjectId);
    const creator = this.students.get(input.createdBy);

    const task: TaskRecord = {
      id: taskId,
      class_id: input.classId,
      subject_id: input.subjectId,
      subject_name: subj?.name || 'Subject',
      subject_short_name: subj?.short_name || 'Subj',
      subject_code: subj?.code || 'SUB',
      academic_date: input.academicDate,
      title: input.title.trim(),
      chapter: input.chapter?.trim() || null,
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

    // Create empty initial notebook slots
    for (let slot = 1; slot <= task.expected_page_count; slot++) {
      const slotId = crypto.randomUUID();
      this.notebookSelections.set(slotId, {
        id: slotId,
        task_id: taskId,
        slot_number: slot,
        notebook_page_number: slot,
        version: 1,
        selected_submission_page_id: null,
        rotation_override: 0,
        slot_status: 'awaiting_review',
        include_in_compilation: true,
        selected_by: null,
        selected_by_name: null,
        note: null,
        updated_at: now,
        alternatives: [],
        version_history: [],
      });
    }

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
    _actorId: string,
    subjectId: string,
    orderedSelectionIds: string[]
  ): Promise<string[]> {
    const unique = [...new Set(orderedSelectionIds)];
    this.pageOrderBySubject.set(subjectId, unique);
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

      // Auto-assign first submission pages to empty slots
      for (const p of pages) {
        const slot = Array.from(this.notebookSelections.values()).find(
          (s) => s.task_id === task.id && s.slot_number === p.page_number && !s.selected_submission_page_id
        );
        if (slot) {
          slot.selected_submission_page_id = p.id;
          slot.slot_status = 'awaiting_review';
          slot.selected_page = { ...p };
          slot.updated_at = now;
        }
      }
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

  async approveSubmissionByOwner(actorId: string, submissionId: string): Promise<{ taskId: string; finalised: boolean }> {
    const submission = this.submissions.get(submissionId);
    if (!submission) throw new Error('Submission not found');
    if (submission.is_hidden) throw new Error('Unhide this submission before approving it.');
    if (!submission.pages.length) throw new Error('This submission has no saved page records to approve.');

    const task = this.tasks.get(submission.task_id);
    const existingTaskSlots = Array.from(this.notebookSelections.values()).filter(
      (slot) => slot.task_id === submission.task_id
    );
    const ownPageIds = new Set(submission.pages.map((p) => p.id));
    let maxSlot = existingTaskSlots.reduce((m, s) => Math.max(m, s.slot_number), 0);

    // Find max subject-wide notebook_page_number so unnumbered pages continue forward
    const subjectTaskIds = task
      ? new Set(Array.from(this.tasks.values()).filter((t) => t.subject_id === task.subject_id).map((t) => t.id))
      : new Set([submission.task_id]);
    let maxSubjectPg = Array.from(this.notebookSelections.values())
      .filter((s) => subjectTaskIds.has(s.task_id) && s.notebook_page_number != null)
      .reduce((m, s) => Math.max(m, s.notebook_page_number ?? 0), 0);

    const orderedPages = [...submission.pages].sort(
      (a, b) => (a.display_position ?? a.page_number) - (b.display_position ?? b.page_number)
    );
    for (const page of orderedPages) {
      const alreadyInSlot = existingTaskSlots.find((s) => s.selected_submission_page_id === page.id);
      let targetSlotNum = alreadyInSlot?.slot_number ?? page.page_number;
      const occupant = existingTaskSlots.find((s) => s.slot_number === targetSlotNum);
      if (occupant && occupant.selected_submission_page_id && !ownPageIds.has(occupant.selected_submission_page_id)) {
        maxSlot += 1;
        targetSlotNum = maxSlot;
      }
      const sel = await this.selectNotebookPage(actorId, 'owner', submission.task_id, targetSlotNum, {
        submissionPageId: page.id,
        rotationOverride: page.rotation,
        slotStatus: 'selected',
        includeInCompilation: true,
        actionType: 'select',
        reason: `Owner approved submission ${submissionId}`,
      });
      const targetPgNum = page.notebook_page_number ?? (sel.notebook_page_number ?? ++maxSubjectPg);
      if (page.notebook_page_number != null || sel.notebook_page_number == null) {
        await this.updateNotebookSlotNumber(actorId, submission.task_id, sel.id, targetPgNum);
        maxSubjectPg = Math.max(maxSubjectPg, targetPgNum);
      }
    }

    const selections = Array.from(this.notebookSelections.values()).filter((slot) => slot.task_id === submission.task_id);
    const hasMissingIncluded = selections.some((slot) => slot.include_in_compilation && !slot.selected_submission_page_id);
    const finalised = !hasMissingIncluded && selections.length > 0;
    if (task) {
      task.status = finalised ? 'finalised' : 'in_progress';
      task.finalised_by = finalised ? actorId : null;
      task.finalised_at = finalised ? new Date().toISOString() : null;
      task.updated_at = new Date().toISOString();
    }
    return { taskId: submission.task_id, finalised };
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

  async listAuditLogs(limit: number = 120, offset: number = 0): Promise<AuditLogRecord[]> {
    return this.auditLogs.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, limit));
  }
}
