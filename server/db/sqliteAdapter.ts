import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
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
  PdfCompilationTaskEntry,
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
} from '../../src/types/classwork';
import { formatIstTimestamp, getTodayIstDate } from '../../src/utils/academicDate.ts';
import {
  checkTaskFinalisationEligibility,
  deriveEffectiveSlotStatus,
  normalizeRotation,
} from '../../src/utils/notebookRules.ts';
import {
  allocateSubjectPageNumber,
  chapterTitleKey,
  computeNonDestructiveShift,
  findExactFileDuplicates,
  normalizeChapterTitle,
  validateLifecycleTransition,
} from '../../src/utils/pageNumberingEngine.ts';
import { getConfiguredFirebaseProjectId } from '../firebaseAuth.ts';
import { hashPassword, verifyPassword } from '../security.ts';
import type { PrivateStorageService } from '../storage.ts';
import type {
  ClassworkRepository,
  CreateSubmissionInput,
  CreateSubmissionPageInput,
  CreateTaskInput,
  SubmissionFilterOptions,
  TaskFilterOptions,
} from './types.ts';

let DatabaseSyncClass: any = null;
try {
  const req = createRequire(import.meta.url);
  const sqlite = req('node:sqlite');
  DatabaseSyncClass = sqlite.DatabaseSync;
} catch {
  DatabaseSyncClass = null;
}

export function isSqliteSupported(): boolean {
  return typeof DatabaseSyncClass === 'function';
}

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

export class SqliteClassworkRepository implements ClassworkRepository {
  private readonly db: any;
  private readonly storage: PrivateStorageService;
  private readonly missingEnvVars: string[];
  private readonly supabaseSchemaPending: boolean;
  private readonly supabaseSchemaMessage: string | null;

  public static resolveDefaultDbPath(): string {
    if (process.env.CLASSWORK_DB_PATH) return process.env.CLASSWORK_DB_PATH;
    if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
      return path.join('/tmp', '.classwork_data', 'classwork.db');
    }
    try {
      const defaultDir = path.resolve(process.cwd(), '.classwork_data');
      fs.mkdirSync(defaultDir, { recursive: true });
      return path.join(defaultDir, 'classwork.db');
    } catch {
      return path.join('/tmp', '.classwork_data', 'classwork.db');
    }
  }

  constructor(
    storage: PrivateStorageService,
    missingEnvVars: string[],
    dbFilePath?: string,
    options?: { supabaseSchemaPending?: boolean; supabaseSchemaMessage?: string | null }
  ) {
    if (!DatabaseSyncClass) {
      throw new Error('Native SQLite is not supported in this Node.js runtime.');
    }
    this.storage = storage;
    this.missingEnvVars = missingEnvVars;
    this.supabaseSchemaPending = Boolean(options?.supabaseSchemaPending);
    this.supabaseSchemaMessage = options?.supabaseSchemaMessage ?? null;
    const resolvedDbPath = dbFilePath || SqliteClassworkRepository.resolveDefaultDbPath();
    try {
      fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
      this.db = new DatabaseSyncClass(resolvedDbPath);
    } catch {
      this.db = new DatabaseSyncClass(':memory:');
    }
    try {
      this.db.exec('PRAGMA foreign_keys = ON;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
      if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
        this.db.exec('PRAGMA journal_mode = DELETE;');
      } else {
        this.db.exec('PRAGMA journal_mode = WAL;');
      }
    } catch {
      // journal mode may not be allowed on in-memory or certain filesystems
    }
    this.initializeSchema();
    this.ensureSeedStructure();
    this.syncEnvOwnerIfConfigured();
  }

  close(): void {
    this.db.close();
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS classes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        invite_code TEXT NOT NULL,
        academic_year TEXT NOT NULL DEFAULT '2026-27',
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS students (
        id TEXT PRIMARY KEY,
        firebase_uid TEXT UNIQUE,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        display_name TEXT NOT NULL,
        roll_number TEXT NOT NULL,
        email TEXT UNIQUE,
        contact TEXT,
        profile_photo_path TEXT,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('owner', 'student')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'suspended')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (class_id, roll_number)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_students_single_owner
        ON students (role) WHERE role = 'owner';

      CREATE TABLE IF NOT EXISTS subjects (
        id TEXT PRIMARY KEY,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        short_name TEXT NOT NULL,
        code TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE (class_id, code)
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
        academic_date TEXT NOT NULL,
        title TEXT NOT NULL,
        chapter TEXT,
        exercise TEXT,
        page_numbers TEXT,
        question_numbers TEXT,
        instructions TEXT,
        status TEXT NOT NULL DEFAULT 'awaiting_review'
          CHECK (status IN ('awaiting_review', 'in_progress', 'needs_attention', 'finalised')),
        expected_page_count INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        finalised_by TEXT REFERENCES students(id) ON DELETE SET NULL,
        finalised_at TEXT,
        merged_into_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_date ON tasks (academic_date DESC);
      CREATE INDEX IF NOT EXISTS idx_tasks_subject ON tasks (subject_id, academic_date DESC);

      CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        contributor_id TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        academic_date TEXT NOT NULL,
        notes TEXT,
        confirmation_checked INTEGER NOT NULL DEFAULT 1 CHECK (confirmation_checked = 1),
        is_hidden INTEGER NOT NULL DEFAULT 0,
        hidden_reason TEXT,
        status TEXT NOT NULL DEFAULT 'submitted',
        version INTEGER NOT NULL DEFAULT 1,
        review_note TEXT,
        reviewed_by TEXT REFERENCES students(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        submitted_at TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT ''
      );

      CREATE INDEX IF NOT EXISTS idx_submissions_task ON submissions (task_id, submitted_at DESC);
      CREATE INDEX IF NOT EXISTS idx_submissions_contributor ON submissions (contributor_id, submitted_at DESC);

      CREATE TABLE IF NOT EXISTS submission_pages (
        id TEXT PRIMARY KEY,
        submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL,
        display_position INTEGER NOT NULL DEFAULT 1,
        notebook_page_number INTEGER,
        is_excluded INTEGER NOT NULL DEFAULT 0,
        storage_bucket TEXT NOT NULL DEFAULT 'notebook-pages',
        storage_path TEXT NOT NULL UNIQUE,
        original_filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL,
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        rotation INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT '',
        UNIQUE (submission_id, page_number)
      );

      CREATE INDEX IF NOT EXISTS idx_submission_pages_sub ON submission_pages (submission_id, display_position, page_number);

      CREATE TABLE IF NOT EXISTS notebook_page_selections (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        slot_number INTEGER NOT NULL,
        notebook_page_number INTEGER,
        selected_submission_page_id TEXT REFERENCES submission_pages(id) ON DELETE SET NULL,
        rotation_override INTEGER NOT NULL DEFAULT 0,
        slot_status TEXT NOT NULL DEFAULT 'awaiting_review'
          CHECK (slot_status IN ('awaiting_review', 'available_alternatives', 'selected', 'needs_replacement', 'missing', 'finalised')),
        include_in_compilation INTEGER NOT NULL DEFAULT 1,
        selected_by TEXT REFERENCES students(id) ON DELETE SET NULL,
        note TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        UNIQUE (task_id, slot_number)
      );

      CREATE TABLE IF NOT EXISTS page_version_history (
        id TEXT PRIMARY KEY,
        selection_id TEXT NOT NULL REFERENCES notebook_page_selections(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        slot_number INTEGER NOT NULL,
        previous_submission_page_id TEXT REFERENCES submission_pages(id) ON DELETE SET NULL,
        new_submission_page_id TEXT REFERENCES submission_pages(id) ON DELETE SET NULL,
        previous_rotation INTEGER NOT NULL DEFAULT 0,
        new_rotation INTEGER NOT NULL DEFAULT 0,
        action_type TEXT NOT NULL,
        changed_by TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        reason TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
        submission_page_id TEXT REFERENCES submission_pages(id) ON DELETE SET NULL,
        reported_by TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        reason_category TEXT NOT NULL,
        details TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open'
          CHECK (status IN ('open', 'reviewed', 'resolved', 'dismissed')),
        owner_note TEXT,
        reviewed_by TEXT REFERENCES students(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_pdf_archives (
        id TEXT PRIMARY KEY,
        class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
        pdf_type TEXT NOT NULL CHECK (pdf_type IN ('daily_combined', 'subject_notebook', 'complete_class_notebook')),
        subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
        academic_date TEXT,
        title TEXT NOT NULL,
        version_number INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'archived')),
        storage_bucket TEXT NOT NULL DEFAULT 'pdf-archives',
        storage_path TEXT NOT NULL UNIQUE,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        page_count INTEGER NOT NULL DEFAULT 0,
        task_count INTEGER NOT NULL DEFAULT 0,
        missing_pages_count INTEGER NOT NULL DEFAULT 0,
        generation_warnings TEXT NOT NULL DEFAULT '[]',
        generated_by TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        published_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        previous_value TEXT,
        new_value TEXT,
        note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    // Safe migration for existing local DB files created before firebase_uid existed
    const cols = this.db.prepare('PRAGMA table_info(students)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'firebase_uid')) {
      this.db.exec('ALTER TABLE students ADD COLUMN firebase_uid TEXT;');
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_students_firebase_uid ON students (firebase_uid);');
    }
    if (!cols.some((c) => c.name === 'contact')) {
      this.db.exec('ALTER TABLE students ADD COLUMN contact TEXT;');
    }
    if (!cols.some((c) => c.name === 'profile_photo_path')) {
      this.db.exec('ALTER TABLE students ADD COLUMN profile_photo_path TEXT;');
    }

    const subCols = this.db.prepare('PRAGMA table_info(submissions)').all() as Array<{ name: string }>;
    if (!subCols.some((c) => c.name === 'status')) {
      this.db.exec("ALTER TABLE submissions ADD COLUMN status TEXT NOT NULL DEFAULT 'submitted';");
    }
    if (!subCols.some((c) => c.name === 'version')) {
      this.db.exec('ALTER TABLE submissions ADD COLUMN version INTEGER NOT NULL DEFAULT 1;');
    }
    if (!subCols.some((c) => c.name === 'review_note')) {
      this.db.exec('ALTER TABLE submissions ADD COLUMN review_note TEXT;');
    }
    if (!subCols.some((c) => c.name === 'reviewed_by')) {
      this.db.exec('ALTER TABLE submissions ADD COLUMN reviewed_by TEXT;');
    }
    if (!subCols.some((c) => c.name === 'reviewed_at')) {
      this.db.exec('ALTER TABLE submissions ADD COLUMN reviewed_at TEXT;');
    }
    if (!subCols.some((c) => c.name === 'updated_at')) {
      this.db.exec("ALTER TABLE submissions ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';");
    }

    const pageCols = this.db.prepare('PRAGMA table_info(submission_pages)').all() as Array<{ name: string }>;
    if (!pageCols.some((c) => c.name === 'display_position')) {
      this.db.exec('ALTER TABLE submission_pages ADD COLUMN display_position INTEGER NOT NULL DEFAULT 1;');
      this.db.exec('UPDATE submission_pages SET display_position = page_number WHERE display_position = 1 AND page_number > 1;');
    }
    if (!pageCols.some((c) => c.name === 'notebook_page_number')) {
      this.db.exec('ALTER TABLE submission_pages ADD COLUMN notebook_page_number INTEGER;');
    }
    if (!pageCols.some((c) => c.name === 'is_excluded')) {
      this.db.exec('ALTER TABLE submission_pages ADD COLUMN is_excluded INTEGER NOT NULL DEFAULT 0;');
    }
    if (!pageCols.some((c) => c.name === 'updated_at')) {
      this.db.exec("ALTER TABLE submission_pages ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';");
    }

    const selCols = this.db.prepare('PRAGMA table_info(notebook_page_selections)').all() as Array<{ name: string }>;
    if (!selCols.some((c) => c.name === 'notebook_page_number')) {
      this.db.exec('ALTER TABLE notebook_page_selections ADD COLUMN notebook_page_number INTEGER;');
    }
    if (!selCols.some((c) => c.name === 'version')) {
      this.db.exec('ALTER TABLE notebook_page_selections ADD COLUMN version INTEGER NOT NULL DEFAULT 1;');
    }
    if (!selCols.some((c) => c.name === 'subject_id')) {
      this.db.exec('ALTER TABLE notebook_page_selections ADD COLUMN subject_id TEXT;');
    }
    if (!selCols.some((c) => c.name === 'chapter_id')) {
      this.db.exec('ALTER TABLE notebook_page_selections ADD COLUMN chapter_id TEXT;');
    }
    if (!selCols.some((c) => c.name === 'display_order')) {
      this.db.exec('ALTER TABLE notebook_page_selections ADD COLUMN display_order INTEGER;');
    }
    if (!selCols.some((c) => c.name === 'is_archived')) {
      this.db.exec('ALTER TABLE notebook_page_selections ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;');
    }

    const taskCols = this.db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
    if (!taskCols.some((c) => c.name === 'chapter_id')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN chapter_id TEXT;');
    }
    const subColsExtra = this.db.prepare('PRAGMA table_info(submissions)').all() as Array<{ name: string }>;
    if (!subColsExtra.some((c) => c.name === 'chapter_id')) {
      this.db.exec('ALTER TABLE submissions ADD COLUMN chapter_id TEXT;');
    }
    const pageColsExtra = this.db.prepare('PRAGMA table_info(submission_pages)').all() as Array<{ name: string }>;
    if (!pageColsExtra.some((c) => c.name === 'file_hash')) {
      this.db.exec('ALTER TABLE submission_pages ADD COLUMN file_hash TEXT;');
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chapters (
        id TEXT PRIMARY KEY,
        class_id TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        title TEXT NOT NULL,
        normalized_title TEXT NOT NULL,
        display_order INTEGER NOT NULL DEFAULT 1,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_chapters_subject_norm_active
        ON chapters (subject_id, normalized_title) WHERE is_archived = 0;

      CREATE TABLE IF NOT EXISTS reserved_page_numbers (
        id TEXT PRIMARY KEY,
        class_id TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        chapter_id TEXT,
        notebook_page_number INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'reserved',
        label TEXT,
        reserved_by TEXT,
        fulfilled_selection_id TEXT,
        created_at TEXT NOT NULL,
        fulfilled_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_reserved_subject_page_active
        ON reserved_page_numbers (subject_id, notebook_page_number) WHERE status = 'reserved';
    `);
  }

  private ensureSeedStructure(): void {
    const now = new Date().toISOString();
    let cls = this.db.prepare('SELECT id FROM classes LIMIT 1').get() as
      | { id: string }
      | undefined;

    if (!cls) {
      const classId = crypto.randomUUID();
      const inviteCode = process.env.CLASS_INVITE_CODE?.trim() || 'KVS5E-NX26';
      this.db
        .prepare(
          `INSERT INTO classes (id, name, description, invite_code, academic_year, timezone, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          classId,
          'Class 5E',
          'KV New Cantt, Prayagraj (1st Shift) — Student-Made Class 5E Digital Notebook Archive (Not an official KVS portal)',
          inviteCode,
          '2026-27',
          'Asia/Kolkata',
          now,
          now
        );
      cls = { id: classId };
    }

    const insertSubject = this.db.prepare(
      `INSERT OR IGNORE INTO subjects (id, class_id, name, short_name, code, sort_order, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    );
    for (const s of DEFAULT_SUBJECTS) {
      insertSubject.run(crypto.randomUUID(), cls.id, s.name, s.short_name, s.code, s.sort_order, now);
    }
  }

  private getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? String(row.value) : null;
  }

  private setMeta(key: string, value: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, now);
  }

  private syncEnvOwnerIfConfigured(): void {
    const now = new Date().toISOString();
    const cls = this.db.prepare('SELECT id, name, invite_code FROM classes LIMIT 1').get() as
      | { id: string; name: string; invite_code: string }
      | undefined;
    if (!cls) return;

    const configuredInvite = process.env.CLASS_INVITE_CODE?.trim() || 'KVS5E-NX26';
    if (cls.name !== 'Class 5E' || (process.env.CLASS_INVITE_CODE?.trim() && cls.invite_code !== configuredInvite)) {
      this.db
        .prepare('UPDATE classes SET name = ?, invite_code = ?, updated_at = ? WHERE id = ?')
        .run('Class 5E', configuredInvite, now, cls.id);
    }

    const ownerPassword = process.env.OWNER_INITIAL_PASSWORD?.trim();
    if (!ownerPassword) return;

    const ownerEmail = (process.env.OWNER_EMAIL?.trim() || 'owner@example.invalid').toLowerCase();
    const displayName = process.env.OWNER_DISPLAY_NAME?.trim() || 'Nishant singh';
    const envDigest = crypto
      .createHash('sha256')
      .update(`${ownerEmail}:${ownerPassword}`)
      .digest('hex');
    const savedDigest = this.getMeta('owner_env_secret_digest');

    const existingOwner = this.db
      .prepare("SELECT id, email, display_name FROM students WHERE role = 'owner' LIMIT 1")
      .get() as { id: string; email: string | null; display_name: string } | undefined;

    if (!existingOwner) {
      // If a stale non-owner row holds the owner email, promote it cleanly instead of throwing UNIQUE errors
      const existingByEmail = this.db
        .prepare("SELECT id FROM students WHERE LOWER(COALESCE(email, '')) = ? LIMIT 1")
        .get(ownerEmail) as { id: string } | undefined;

      if (existingByEmail) {
        this.db
          .prepare(
            `UPDATE students
             SET display_name = ?, roll_number = 'OWNER', email = ?, password_hash = ?, role = 'owner', status = 'approved', updated_at = ?
             WHERE id = ?`
          )
          .run(displayName, ownerEmail, hashPassword(ownerPassword), now, existingByEmail.id);
      } else {
        const ownerId = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO students (id, class_id, display_name, roll_number, email, password_hash, role, status, created_at, updated_at)
             VALUES (?, ?, ?, 'OWNER', ?, ?, 'owner', 'approved', ?, ?)`
          )
          .run(ownerId, cls.id, displayName, ownerEmail, hashPassword(ownerPassword), now, now);
      }
      this.setMeta('owner_env_secret_digest', envDigest);
      return;
    }

    // Owner already exists: keep email/display_name synced, and reset password if env secret rotated or email changed
    const emailChanged = (existingOwner.email || '').toLowerCase() !== ownerEmail;
    if (emailChanged) {
      // Clear conflicting email on any non-owner account first
      this.db
        .prepare("UPDATE students SET email = NULL, updated_at = ? WHERE LOWER(COALESCE(email, '')) = ? AND id <> ?")
        .run(now, ownerEmail, existingOwner.id);
    }

    if (savedDigest !== envDigest || emailChanged) {
      this.db
        .prepare(
          `UPDATE students
           SET display_name = ?, email = ?, roll_number = 'OWNER', status = 'approved', password_hash = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(displayName, ownerEmail, hashPassword(ownerPassword), now, existingOwner.id);
      this.setMeta('owner_env_secret_digest', envDigest);
    } else if (existingOwner.display_name !== displayName) {
      this.db
        .prepare('UPDATE students SET display_name = ?, updated_at = ? WHERE id = ?')
        .run(displayName, now, existingOwner.id);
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
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, previous_value, new_value, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        actorId,
        action,
        entityType,
        entityId,
        previousValue ? JSON.stringify(previousValue) : null,
        newValue ? JSON.stringify(newValue) : null,
        note ?? null,
        new Date().toISOString()
      );
  }

  private mapStudent(row: Record<string, unknown>): StudentProfile {
    return {
      id: String(row.id),
      class_id: String(row.class_id),
      display_name: String(row.display_name),
      roll_number: String(row.roll_number),
      email: row.email ? String(row.email) : null,
      contact: row.contact ? String(row.contact) : null,
      profile_photo_path: row.profile_photo_path ? String(row.profile_photo_path) : null,
      role: row.role as 'owner' | 'student',
      status: row.status as AccountStatus,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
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
    const row = this.db.prepare('SELECT * FROM classes LIMIT 1').get() as Record<
      string,
      unknown
    >;
    return {
      id: String(row.id),
      name: String(row.name),
      description: row.description ? String(row.description) : null,
      invite_code: String(row.invite_code),
      academic_year: String(row.academic_year),
      timezone: String(row.timezone),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  async updateClassSettings(
    actorId: string,
    updates: { name?: string; description?: string | null; academic_year?: string; invite_code?: string }
  ): Promise<ClassRecord> {
    const prev = await this.getClassRecord();
    const now = new Date().toISOString();
    const nextDescription =
      updates.description !== undefined ? updates.description : prev.description;
    const nextYear = updates.academic_year?.trim() || prev.academic_year;
    const nextInvite = updates.invite_code?.trim() || prev.invite_code;

    this.db
      .prepare(
        `UPDATE classes SET description = ?, academic_year = ?, invite_code = ?, updated_at = ? WHERE id = ?`
      )
      .run(nextDescription, nextYear, nextInvite, now, prev.id);

    const updated = await this.getClassRecord();
    this.logAudit(
      actorId,
      'class_settings_updated',
      'classes',
      prev.id,
      {
        description: prev.description,
        academic_year: prev.academic_year,
        invite_code_changed: prev.invite_code !== updated.invite_code,
      },
      {
        description: updated.description,
        academic_year: updated.academic_year,
        invite_code_changed: prev.invite_code !== updated.invite_code,
      }
    );
    return updated;
  }

  async hasOwnerAccount(): Promise<boolean> {
    const row = this.db.prepare("SELECT id FROM students WHERE role = 'owner' LIMIT 1").get();
    return Boolean(row);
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
    const cls = await this.getClassRecord();
    const now = new Date().toISOString();
    const normalizedEmail = input.email.trim().toLowerCase();
    const normalizedInvite = input.inviteCode.trim() || 'KVS5E-NX26';
    const displayName = input.displayName.trim() || 'Nishant singh';

    this.db.prepare('UPDATE classes SET name = ?, invite_code = ?, updated_at = ? WHERE id = ?').run(
      'Class 5E',
      normalizedInvite,
      now,
      cls.id
    );

    const existingByEmail = this.db
      .prepare("SELECT id FROM students WHERE LOWER(COALESCE(email, '')) = ? LIMIT 1")
      .get(normalizedEmail) as { id: string } | undefined;

    let ownerId: string;
    if (existingByEmail) {
      ownerId = existingByEmail.id;
      this.db
        .prepare(
          `UPDATE students
           SET display_name = ?, roll_number = 'OWNER', email = ?, password_hash = ?, role = 'owner', status = 'approved', updated_at = ?
           WHERE id = ?`
        )
        .run(displayName, normalizedEmail, hashPassword(input.password), now, ownerId);
    } else {
      ownerId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO students (id, class_id, display_name, roll_number, email, password_hash, role, status, created_at, updated_at)
           VALUES (?, ?, ?, 'OWNER', ?, ?, 'owner', 'approved', ?, ?)`
        )
        .run(ownerId, cls.id, displayName, normalizedEmail, hashPassword(input.password), now, now);
    }

    this.logAudit(ownerId, 'owner_bootstrapped', 'students', ownerId, null, {
      display_name: displayName,
      email: normalizedEmail,
    });

    const created = await this.getStudentById(ownerId);
    if (!created) throw new Error('Failed to retrieve bootstrapped owner');
    return created;
  }

  async registerStudent(input: {
    inviteCode: string;
    displayName: string;
    rollNumber: string;
    contact: string;
    password: string;
  }): Promise<StudentProfile> {
    const cls = await this.getClassRecord();
    if (cls.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error('Invalid class invite code. Ask the Class 5 archive owner for the current code.');
    }

    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === 'OWNER') {
      throw new Error('Roll number "OWNER" is reserved.');
    }

    const existingRoll = this.db
      .prepare('SELECT id FROM students WHERE class_id = ? AND UPPER(roll_number) = ?')
      .get(cls.id, normalizedRoll);
    if (existingRoll) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5.`);
    }

    const now = new Date().toISOString();
    const studentId = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO students (id, class_id, display_name, roll_number, email, contact, password_hash, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, 'student', 'pending', ?, ?)`
      )
      .run(
        studentId,
        cls.id,
        input.displayName.trim(),
        normalizedRoll,
        input.contact,
        hashPassword(input.password),
        now,
        now
      );

    const created = await this.getStudentById(studentId);
    if (!created) throw new Error('Failed to create student account');
    return created;
  }

  async authenticateUser(identifier: string, password: string): Promise<StudentProfile | null> {
    try {
      const trimmed = identifier.trim();
      const lower = trimmed.toLowerCase();
      const upper = trimmed.toUpperCase();

      const row = this.db
        .prepare(
          `SELECT * FROM students
           WHERE LOWER(COALESCE(email, '')) = ? OR UPPER(roll_number) = ?
           LIMIT 1`
        )
        .get(lower, upper) as (Record<string, unknown> & { password_hash: string }) | undefined;

      if (!row) return null;

      if (!verifyPassword(password, row.password_hash)) {
        return null;
      }

      this.logAudit(String(row.id), 'student_login_succeeded', 'students', String(row.id), null, {
        role: String(row.role),
      });
      return this.mapStudent(row);
    } catch (err) {
      console.error('[Sangrah SQLite authenticateUser Error]:', err);
      return null;
    }
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const row = this.db
      .prepare('SELECT id, role, password_hash FROM students WHERE id = ? LIMIT 1')
      .get(userId) as { id: string; role: 'owner' | 'student'; password_hash: string } | undefined;
    if (!row) throw new Error('Account not found.');

    if (!verifyPassword(currentPassword, row.password_hash)) {
      throw new Error('Current password is incorrect.');
    }

    const minLength = row.role === 'owner' ? 8 : 6;
    if (newPassword.length < minLength) {
      throw new Error(`New password must be at least ${minLength} characters long.`);
    }

    this.db
      .prepare('UPDATE students SET password_hash = ?, updated_at = ? WHERE id = ?')
      .run(hashPassword(newPassword), new Date().toISOString(), userId);

    this.logAudit(userId, 'password_changed', 'students', userId, null, { role: row.role });
  }

  async findOrLinkFirebaseUser(input: {
    firebaseUid: string;
    email: string | null;
    name: string | null;
  }): Promise<StudentProfile | null> {
    const byUid = this.db
      .prepare('SELECT * FROM students WHERE firebase_uid = ? LIMIT 1')
      .get(input.firebaseUid) as Record<string, unknown> | undefined;
    if (byUid) return this.mapStudent(byUid);

    const normalizedEmail = input.email?.trim().toLowerCase() || null;
    if (normalizedEmail) {
      const byEmail = this.db
        .prepare("SELECT * FROM students WHERE LOWER(COALESCE(email, '')) = ? LIMIT 1")
        .get(normalizedEmail) as Record<string, unknown> | undefined;
      if (byEmail) {
        this.db
          .prepare('UPDATE students SET firebase_uid = ?, updated_at = ? WHERE id = ?')
          .run(input.firebaseUid, new Date().toISOString(), String(byEmail.id));
        return this.mapStudent(byEmail);
      }

      // If this Firebase email matches configured OWNER_EMAIL and no owner exists yet, auto-bootstrap owner!
      const envOwnerEmail = process.env.OWNER_EMAIL?.trim().toLowerCase();
      if (envOwnerEmail && normalizedEmail === envOwnerEmail && !(await this.hasOwnerAccount())) {
        const cls = await this.getClassRecord();
        const now = new Date().toISOString();
        const ownerId = crypto.randomUUID();
        const ownerName =
          process.env.OWNER_DISPLAY_NAME?.trim() || input.name?.trim() || 'Sangrah Owner';
        this.db
          .prepare(
            `INSERT INTO students (id, firebase_uid, class_id, display_name, roll_number, email, password_hash, role, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'OWNER', ?, ?, 'owner', 'approved', ?, ?)`
          )
          .run(
            ownerId,
            input.firebaseUid,
            cls.id,
            ownerName,
            normalizedEmail,
            hashPassword(crypto.randomBytes(24).toString('hex')),
            now,
            now
          );
        this.logAudit(ownerId, 'owner_bootstrapped_firebase', 'students', ownerId, null, {
          email: normalizedEmail,
          display_name: ownerName,
        });
        return this.getStudentById(ownerId);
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
    const cls = await this.getClassRecord();
    if (cls.invite_code.trim().toUpperCase() !== input.inviteCode.trim().toUpperCase()) {
      throw new Error('Invalid Class 5E invite code. Ask the Sangrah owner for the current code.');
    }

    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === 'OWNER') throw new Error('Roll number "OWNER" is reserved.');

    const existingRoll = this.db
      .prepare('SELECT id FROM students WHERE class_id = ? AND UPPER(roll_number) = ?')
      .get(cls.id, normalizedRoll);
    if (existingRoll) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5E.`);
    }

    const now = new Date().toISOString();
    const studentId = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO students (id, firebase_uid, class_id, display_name, roll_number, email, contact, password_hash, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'student', 'pending', ?, ?)`
      )
      .run(
        studentId,
        input.firebaseUid,
        cls.id,
        input.displayName.trim(),
        normalizedRoll,
        input.email?.trim().toLowerCase() || null,
        input.contact,
        hashPassword(crypto.randomBytes(24).toString('hex')),
        now,
        now
      );

    const created = await this.getStudentById(studentId);
    if (!created) throw new Error('Failed to create Firebase student record');
    return created;
  }

  async getStudentById(id: string): Promise<StudentProfile | null> {
    const row = this.db.prepare('SELECT * FROM students WHERE id = ? LIMIT 1').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapStudent(row) : null;
  }

  async listStudents(): Promise<StudentProfile[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM students
         ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END,
                  CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
                  roll_number ASC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapStudent(r));
  }

  async updateStudentByOwner(
    actorId: string,
    studentId: string,
    updates: { display_name?: string; roll_number?: string; email?: string; contact?: string | null; status?: AccountStatus }
  ): Promise<StudentProfile> {
    const prev = await this.getStudentById(studentId);
    if (!prev) throw new Error('Student not found');
    if (prev.roll_number.startsWith('REMOVED-')) throw new Error('This student account was already removed.');
    if (prev.role === 'owner' && updates.status && updates.status !== 'approved') {
      throw new Error('The sole owner account cannot be suspended.');
    }

    const nextName = updates.display_name?.trim() || prev.display_name;
    const nextRoll = updates.roll_number?.trim().toUpperCase() || prev.roll_number;
    const nextEmail = updates.email?.trim().toLowerCase() || prev.email;
    const nextStatus = prev.role === 'owner' ? 'approved' : updates.status || prev.status;
    const nextContact = updates.contact === undefined ? prev.contact : updates.contact;

    if (nextRoll !== prev.roll_number) {
      const dup = this.db
        .prepare('SELECT id FROM students WHERE class_id = ? AND UPPER(roll_number) = ? AND id <> ?')
        .get(prev.class_id, nextRoll, studentId);
      if (dup) {
        throw new Error(`Roll number "${nextRoll}" is already assigned to another student.`);
      }
    }

    this.db
      .prepare('UPDATE students SET display_name = ?, roll_number = ?, email = ?, contact = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextRoll, nextEmail, nextContact, nextStatus, new Date().toISOString(), studentId);

    const updated = (await this.getStudentById(studentId))!;
    this.logAudit(
      actorId,
      prev.status !== updated.status ? `student_${updated.status}` : 'student_updated',
      'students',
      studentId,
      { display_name: prev.display_name, roll_number: prev.roll_number, email: prev.email, contact: prev.contact, status: prev.status },
      { display_name: updated.display_name, roll_number: updated.roll_number, email: updated.email, contact: updated.contact, status: updated.status }
    );
    return updated;
  }

  async updateOwnStudentProfile(
    studentId: string,
    updates: { display_name?: string; contact?: string | null; profile_photo_path?: string | null }
  ): Promise<StudentProfile> {
    const prev = await this.getStudentById(studentId);
    if (!prev) throw new Error('Student profile not found');
    this.db
      .prepare('UPDATE students SET display_name = ?, contact = ?, profile_photo_path = ?, updated_at = ? WHERE id = ?')
      .run(
        updates.display_name?.trim() || prev.display_name,
        updates.contact === undefined ? prev.contact : updates.contact,
        updates.profile_photo_path === undefined ? prev.profile_photo_path ?? null : updates.profile_photo_path,
        new Date().toISOString(),
        studentId
      );
    const updated = (await this.getStudentById(studentId))!;
    this.logAudit(
      studentId,
      'student_profile_updated',
      'students',
      studentId,
      { display_name: prev.display_name, contact: prev.contact },
      { display_name: updated.display_name, contact: updated.contact }
    );
    return updated;
  }

  async removeStudentByOwner(actorId: string, studentId: string, reason?: string): Promise<StudentProfile> {
    const prev = await this.getStudentById(studentId);
    if (!prev) throw new Error('Student not found');
    if (prev.role === 'owner') throw new Error('The owner account is protected and cannot be removed.');
    if (prev.roll_number.startsWith('REMOVED-')) throw new Error('This student account was already removed.');
    const ownerEmail = process.env.OWNER_EMAIL?.trim().toLowerCase();
    if (ownerEmail && prev.email?.toLowerCase() === ownerEmail) {
      throw new Error('The configured owner account is protected and cannot be removed.');
    }
    if (prev.profile_photo_path) {
      await this.storage.deleteObject('student-avatars', prev.profile_photo_path).catch(() => undefined);
    }
    const removedRoll = `REMOVED-${studentId.replace(/-/g, '').slice(0, 16)}`;
    this.db
      .prepare(`UPDATE students SET firebase_uid = NULL, email = NULL, contact = NULL,
        profile_photo_path = NULL, display_name = 'Former student', roll_number = ?,
        password_hash = ?, status = 'suspended', updated_at = ? WHERE id = ?`)
      .run(removedRoll, hashPassword(crypto.randomUUID()), new Date().toISOString(), studentId);
    this.logAudit(
      actorId,
      'student_account_removed',
      'students',
      studentId,
      { status: prev.status },
      { status: 'suspended', personal_data: 'anonymized' },
      reason ?? 'Sign-in revoked and profile anonymized; academic history retained.'
    );
    return (await this.getStudentById(studentId))!;
  }

  async listSubjects(): Promise<SubjectRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM subjects ORDER BY sort_order ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      class_id: String(r.class_id),
      name: String(r.name),
      short_name: String(r.short_name),
      code: String(r.code),
      sort_order: Number(r.sort_order),
      is_active: Boolean(r.is_active),
    }));
  }

  async updateSubjectByOwner(
    actorId: string,
    subjectId: string,
    updates: { name?: string; short_name?: string; is_active?: boolean }
  ): Promise<SubjectRecord> {
    const row = this.db.prepare('SELECT * FROM subjects WHERE id = ?').get(subjectId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error('Subject not found');

    const nextName = updates.name?.trim() || String(row.name);
    const nextShort = updates.short_name?.trim() || String(row.short_name);
    const nextActive = updates.is_active !== undefined ? (updates.is_active ? 1 : 0) : Number(row.is_active);

    this.db
      .prepare('UPDATE subjects SET name = ?, short_name = ?, is_active = ? WHERE id = ?')
      .run(nextName, nextShort, nextActive, subjectId);

    this.logAudit(
      actorId,
      'subject_updated',
      'subjects',
      subjectId,
      { name: row.name, short_name: row.short_name, is_active: Boolean(row.is_active) },
      { name: nextName, short_name: nextShort, is_active: Boolean(nextActive) }
    );

    return {
      id: String(row.id),
      class_id: String(row.class_id),
      name: nextName,
      short_name: nextShort,
      code: String(row.code),
      sort_order: Number(row.sort_order),
      is_active: Boolean(nextActive),
    };
  }

  async createSubjectByOwner(
    actorId: string,
    input: { name: string; short_name: string; code?: string }
  ): Promise<SubjectRecord> {
    const cls = await this.getClassRecord();
    const name = input.name.trim();
    const shortName = input.short_name.trim() || name.slice(0, 12);
    if (name.length < 2) throw new Error('Subject name must be at least 2 characters.');
    const existing = this.db.prepare('SELECT id, name, sort_order FROM subjects WHERE class_id = ?').all(cls.id) as Array<Record<string, unknown>>;
    if (existing.some((s) => String(s.name).toLowerCase() === name.toLowerCase())) {
      throw new Error(`Subject "${name}" already exists.`);
    }
    const maxOrder = existing.reduce((m, s) => Math.max(m, Number(s.sort_order ?? 0)), 0);
    const baseCode = (input.code?.trim() || shortName).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'SUBJ';
    const code = `${baseCode}${existing.length + 1}`.slice(0, 12);
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO subjects (id, class_id, name, short_name, code, sort_order, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(id, cls.id, name, shortName, code, maxOrder + 1, new Date().toISOString());
    this.logAudit(actorId, 'subject_created', 'subjects', id, null, { name, short_name: shortName, code });
    return {
      id,
      class_id: cls.id,
      name,
      short_name: shortName,
      code,
      sort_order: maxOrder + 1,
      is_active: true,
    };
  }

  async getDashboardSummary(selectedDate: string, isOwner: boolean, requesterId?: string): Promise<DashboardSummary> {
    const todayIst = getTodayIstDate();
    const subjects = await this.listSubjects();

    const subjectStats = subjects.map((subj) => {
      const dateCount = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM tasks
           WHERE subject_id = ? AND academic_date = ? AND merged_into_task_id IS NULL`
        )
        .get(subj.id, selectedDate) as { cnt: number };

      const totalCount = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM tasks
           WHERE subject_id = ? AND merged_into_task_id IS NULL`
        )
        .get(subj.id) as { cnt: number };

      const finalisedCount = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM tasks
           WHERE subject_id = ? AND status = 'finalised' AND merged_into_task_id IS NULL`
        )
        .get(subj.id) as { cnt: number };

      const missingCount = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM notebook_page_selections nps
           JOIN tasks t ON t.id = nps.task_id
           WHERE t.subject_id = ? AND t.merged_into_task_id IS NULL
             AND nps.include_in_compilation = 1
             AND (nps.slot_status = 'missing' OR nps.slot_status = 'needs_replacement' OR nps.selected_submission_page_id IS NULL)`
        )
        .get(subj.id) as { cnt: number };

      return {
        ...subj,
        dateTaskCount: Number(dateCount.cnt),
        totalTaskCount: Number(totalCount.cnt),
        finalisedTaskCount: Number(finalisedCount.cnt),
        missingPagesCount: Number(missingCount.cnt),
      };
    });

    const todayTasks = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM tasks WHERE academic_date = ? AND merged_into_task_id IS NULL`
      )
      .get(selectedDate) as { cnt: number };

    const pendingReview = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM tasks WHERE status <> 'finalised' AND merged_into_task_id IS NULL`
      )
      .get() as { cnt: number };

    const missingPages = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notebook_page_selections nps
         JOIN tasks t ON t.id = nps.task_id
         WHERE t.merged_into_task_id IS NULL
           AND nps.include_in_compilation = 1
           AND (nps.slot_status = 'missing' OR nps.slot_status = 'needs_replacement' OR nps.selected_submission_page_id IS NULL)`
      )
      .get() as { cnt: number };

    const openReports = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM reports WHERE status = 'open'`)
      .get() as { cnt: number };

    const pendingStudents = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM students WHERE status = 'pending'`)
      .get() as { cnt: number };

    const allVisibleSubmissions = await this.listSubmissions({ includeHidden: isOwner }, isOwner);
    const latestSubmissions = (
      isOwner
        ? allVisibleSubmissions
        : requesterId
          ? allVisibleSubmissions.filter((s) => s.contributor_id === requesterId)
          : []
    ).slice(0, 6);
    const recentPdfs = (await this.listPdfArchives(isOwner)).slice(0, 5);

    const recentDateRows = this.db
      .prepare(
        `SELECT t.academic_date,
                COUNT(DISTINCT t.id) AS task_count,
                COUNT(DISTINCT CASE WHEN s.is_hidden = 0 THEN s.id END) AS submission_count
         FROM tasks t
         LEFT JOIN submissions s ON s.task_id = t.id
         WHERE t.merged_into_task_id IS NULL
         GROUP BY t.academic_date
         ORDER BY t.academic_date DESC
         LIMIT 10`
      )
      .all() as Array<{ academic_date: string; task_count: number; submission_count: number }>;

    return {
      selectedDate,
      todayIst,
      subjects: subjectStats,
      todayTaskCount: Number(todayTasks.cnt),
      pendingReviewCount: Number(pendingReview.cnt),
      missingNotebookPagesCount: Number(missingPages.cnt),
      openReportsCount: Number(openReports.cnt),
      pendingStudentsCount: Number(pendingStudents.cnt),
      latestSubmissions,
      recentPdfs,
      recentDates: recentDateRows.map((r) => ({
        academic_date: String(r.academic_date),
        task_count: Number(r.task_count),
        submission_count: Number(r.submission_count),
      })),
    };
  }

  private async attachSignedUrlsToPages(pages: SubmissionPageRecord[]): Promise<SubmissionPageRecord[]> {
    return Promise.all(
      pages.map(async (p) => ({
        ...p,
        signed_url: await this.storage.getSignedUrl('notebook-pages', p.storage_path, 3600),
      }))
    );
  }

  private mapTaskSummaryRow(row: Record<string, unknown>): TaskRecord {
    return {
      id: String(row.id),
      class_id: String(row.class_id),
      subject_id: String(row.subject_id),
      subject_name: String(row.subject_name),
      subject_short_name: String(row.subject_short_name),
      subject_code: String(row.subject_code),
      academic_date: String(row.academic_date),
      title: String(row.title),
      chapter: row.chapter ? String(row.chapter) : null,
      exercise: row.exercise ? String(row.exercise) : null,
      page_numbers: row.page_numbers ? String(row.page_numbers) : null,
      question_numbers: row.question_numbers ? String(row.question_numbers) : null,
      instructions: row.instructions ? String(row.instructions) : null,
      status: row.status as TaskStatus,
      expected_page_count: Number(row.expected_page_count),
      created_by: String(row.created_by),
      created_by_name: String(row.created_by_name),
      finalised_by: row.finalised_by ? String(row.finalised_by) : null,
      finalised_at: row.finalised_at ? String(row.finalised_at) : null,
      merged_into_task_id: row.merged_into_task_id ? String(row.merged_into_task_id) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      submission_count: Number(row.submission_count ?? 0),
      total_pages_uploaded: Number(row.total_pages_uploaded ?? 0),
      selected_pages_count: Number(row.selected_pages_count ?? 0),
      missing_pages_count: Number(row.missing_pages_count ?? 0),
    };
  }

  async listTasks(filters: TaskFilterOptions, isOwner: boolean): Promise<TaskRecord[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (!filters.includeMerged) {
      where.push('t.merged_into_task_id IS NULL');
    }
    if (filters.subjectId) {
      where.push('t.subject_id = ?');
      params.push(filters.subjectId);
    }
    if (filters.academicDate) {
      where.push('t.academic_date = ?');
      params.push(filters.academicDate);
    }
    if (filters.dateFrom) {
      where.push('t.academic_date >= ?');
      params.push(filters.dateFrom);
    }
    if (filters.dateTo) {
      where.push('t.academic_date <= ?');
      params.push(filters.dateTo);
    }
    if (filters.status) {
      where.push('t.status = ?');
      params.push(filters.status);
    }
    if (filters.contributorId) {
      where.push(
        `EXISTS (SELECT 1 FROM submissions subf WHERE subf.task_id = t.id AND subf.contributor_id = ? ${
          isOwner ? '' : 'AND subf.is_hidden = 0'
        })`
      );
      params.push(filters.contributorId);
    }
    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      where.push(
        `(LOWER(t.title) LIKE ? OR LOWER(COALESCE(t.chapter, '')) LIKE ? OR LOWER(COALESCE(t.exercise, '')) LIKE ? OR LOWER(COALESCE(t.question_numbers, '')) LIKE ? OR LOWER(subj.name) LIKE ? OR t.academic_date LIKE ? OR EXISTS (
          SELECT 1 FROM submissions sq JOIN students stq ON stq.id = sq.contributor_id
          WHERE sq.task_id = t.id AND LOWER(stq.display_name) LIKE ?
        ))`
      );
      params.push(q, q, q, q, q, q, q);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const hiddenFilter = isOwner ? '' : 'AND sub.is_hidden = 0';

    const rows = this.db
      .prepare(
        `SELECT t.*,
                subj.name AS subject_name,
                subj.short_name AS subject_short_name,
                subj.code AS subject_code,
                creator.display_name AS created_by_name,
                (SELECT COUNT(*) FROM submissions sub WHERE sub.task_id = t.id ${hiddenFilter}) AS submission_count,
                (SELECT COUNT(*) FROM submission_pages sp JOIN submissions sub ON sub.id = sp.submission_id WHERE sub.task_id = t.id ${hiddenFilter}) AS total_pages_uploaded,
                (SELECT COUNT(*) FROM notebook_page_selections nps WHERE nps.task_id = t.id AND nps.include_in_compilation = 1 AND nps.selected_submission_page_id IS NOT NULL) AS selected_pages_count,
                (SELECT COUNT(*) FROM notebook_page_selections nps WHERE nps.task_id = t.id AND nps.include_in_compilation = 1 AND (nps.slot_status = 'missing' OR nps.slot_status = 'needs_replacement' OR nps.selected_submission_page_id IS NULL)) AS missing_pages_count
         FROM tasks t
         JOIN subjects subj ON subj.id = t.subject_id
         JOIN students creator ON creator.id = t.created_by
         ${whereSql}
         ORDER BY t.academic_date DESC, subj.sort_order ASC, t.created_at DESC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => this.mapTaskSummaryRow(r));
  }

  private ensureTaskSlots(taskId: string, minSlots: number): void {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT MAX(slot_number) AS max_slot FROM notebook_page_selections WHERE task_id = ?')
      .get(taskId) as { max_slot: number | null };
    const currentMax = Number(existing.max_slot ?? 0);
    if (minSlots <= currentMax) return;

    const insertSlot = this.db.prepare(
      `INSERT OR IGNORE INTO notebook_page_selections
       (id, task_id, slot_number, selected_submission_page_id, rotation_override, slot_status, include_in_compilation, selected_by, note, updated_at)
       VALUES (?, ?, ?, NULL, 0, 'awaiting_review', 1, NULL, NULL, ?)`
    );
    for (let slot = currentMax + 1; slot <= minSlots; slot++) {
      insertSlot.run(crypto.randomUUID(), taskId, slot, now);
    }
  }

  private recomputeTaskStatus(taskId: string): void {
    const task = this.db.prepare('SELECT status FROM tasks WHERE id = ?').get(taskId) as
      | { status: TaskStatus }
      | undefined;
    if (!task || task.status === 'finalised') return;

    const slots = this.db
      .prepare(
        'SELECT slot_status, selected_submission_page_id, include_in_compilation FROM notebook_page_selections WHERE task_id = ?'
      )
      .all(taskId) as Array<{
      slot_status: PageSlotStatus;
      selected_submission_page_id: string | null;
      include_in_compilation: number;
    }>;

    const included = slots.filter((s) => Boolean(s.include_in_compilation));
    const hasNeedsAttention = included.some(
      (s) => s.slot_status === 'missing' || s.slot_status === 'needs_replacement'
    );
    const hasSelected = included.some((s) => Boolean(s.selected_submission_page_id));

    let nextStatus: TaskStatus = 'awaiting_review';
    if (hasNeedsAttention) {
      nextStatus = 'needs_attention';
    } else if (hasSelected) {
      nextStatus = 'in_progress';
    }

    this.db
      .prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?')
      .run(nextStatus, new Date().toISOString(), taskId);
  }

  async getTaskDetail(taskId: string, isOwner: boolean): Promise<TaskRecord | null> {
    const hiddenFilter = isOwner ? '' : 'AND sub.is_hidden = 0';
    const row = this.db
      .prepare(
        `SELECT t.*,
                subj.name AS subject_name,
                subj.short_name AS subject_short_name,
                subj.code AS subject_code,
                creator.display_name AS created_by_name,
                (SELECT COUNT(*) FROM submissions sub WHERE sub.task_id = t.id ${hiddenFilter}) AS submission_count,
                (SELECT COUNT(*) FROM submission_pages sp JOIN submissions sub ON sub.id = sp.submission_id WHERE sub.task_id = t.id ${hiddenFilter}) AS total_pages_uploaded,
                (SELECT COUNT(*) FROM notebook_page_selections nps WHERE nps.task_id = t.id AND nps.include_in_compilation = 1 AND nps.selected_submission_page_id IS NOT NULL) AS selected_pages_count,
                (SELECT COUNT(*) FROM notebook_page_selections nps WHERE nps.task_id = t.id AND nps.include_in_compilation = 1 AND (nps.slot_status = 'missing' OR nps.slot_status = 'needs_replacement' OR nps.selected_submission_page_id IS NULL)) AS missing_pages_count
         FROM tasks t
         JOIN subjects subj ON subj.id = t.subject_id
         JOIN students creator ON creator.id = t.created_by
         WHERE t.id = ?
         LIMIT 1`
      )
      .get(taskId) as Record<string, unknown> | undefined;

    if (!row) return null;

    const task = this.mapTaskSummaryRow(row);
    const submissions = await this.getSubmissionsForTask(taskId, isOwner);
    const maxPagesInSub = submissions.reduce((acc, s) => Math.max(acc, s.pages.length), 0);
    this.ensureTaskSlots(taskId, Math.max(task.expected_page_count, maxPagesInSub, 1));

    const pageById = new Map<string, SubmissionPageRecord>();
    for (const sub of submissions) {
      if (sub.is_hidden && !isOwner) continue;
      for (const pg of sub.pages) {
        pageById.set(pg.id, pg);
      }
    }

    const selectionRows = this.db
      .prepare(
        `SELECT nps.*, st.display_name AS selected_by_name
         FROM notebook_page_selections nps
         LEFT JOIN students st ON st.id = nps.selected_by
         WHERE nps.task_id = ?
         ORDER BY nps.slot_number ASC`
      )
      .all(taskId) as Array<Record<string, unknown>>;

    const historyRows = this.db
      .prepare(
        `SELECT pvh.*, st.display_name AS changed_by_name
         FROM page_version_history pvh
         JOIN students st ON st.id = pvh.changed_by
         WHERE pvh.task_id = ?
         ORDER BY pvh.created_at DESC`
      )
      .all(taskId) as Array<Record<string, unknown>>;

    const historyBySelection = new Map<string, PageVersionHistoryRecord[]>();
    for (const h of historyRows) {
      const selId = String(h.selection_id);
      const list = historyBySelection.get(selId) ?? [];
      list.push({
        id: String(h.id),
        selection_id: selId,
        task_id: String(h.task_id),
        slot_number: Number(h.slot_number),
        previous_submission_page_id: h.previous_submission_page_id
          ? String(h.previous_submission_page_id)
          : null,
        new_submission_page_id: h.new_submission_page_id ? String(h.new_submission_page_id) : null,
        previous_rotation: Number(h.previous_rotation),
        new_rotation: Number(h.new_rotation),
        action_type: h.action_type as PageVersionHistoryRecord['action_type'],
        changed_by: String(h.changed_by),
        changed_by_name: String(h.changed_by_name),
        reason: h.reason ? String(h.reason) : null,
        created_at: String(h.created_at),
      });
      historyBySelection.set(selId, list);
    }

    const selections: NotebookPageSelectionRecord[] = await Promise.all(selectionRows.map(async (s) => {
      const slotNum = Number(s.slot_number);
      const selectedId = s.selected_submission_page_id ? String(s.selected_submission_page_id) : null;
      let selectedPage = selectedId ? pageById.get(selectedId) ?? null : null;
      if (selectedId && !selectedPage) {
        const crossRow = this.db
          .prepare(
            `SELECT sp.*, s.contributor_id, st.display_name AS contributor_name
             FROM submission_pages sp
             JOIN submissions s ON s.id = sp.submission_id
             JOIN students st ON st.id = s.contributor_id
             WHERE sp.id = ?`
          )
          .get(selectedId) as Record<string, unknown> | undefined;
        if (crossRow) {
          const signedUrl = await this.storage
            .getSignedUrl('notebook-pages', String(crossRow.storage_path), 3600)
            .catch(() => '');
          selectedPage = {
            id: String(crossRow.id),
            submission_id: String(crossRow.submission_id),
            page_number: Number(crossRow.page_number),
            display_position: crossRow.display_position !== undefined && crossRow.display_position !== null
              ? Number(crossRow.display_position)
              : Number(crossRow.page_number),
            notebook_page_number: crossRow.notebook_page_number !== undefined && crossRow.notebook_page_number !== null
              ? Number(crossRow.notebook_page_number)
              : Number(crossRow.page_number),
            is_excluded: Boolean(crossRow.is_excluded),
            storage_bucket: String(crossRow.storage_bucket),
            storage_path: String(crossRow.storage_path),
            original_filename: String(crossRow.original_filename),
            mime_type: String(crossRow.mime_type),
            file_size_bytes: Number(crossRow.file_size_bytes),
            width: Number(crossRow.width),
            height: Number(crossRow.height),
            rotation: Number(crossRow.rotation),
            created_at: String(crossRow.created_at),
            signed_url: signedUrl,
            contributor_id: crossRow.contributor_id ? String(crossRow.contributor_id) : undefined,
            contributor_name: crossRow.contributor_name ? String(crossRow.contributor_name) : undefined,
          };
        }
      }

      // Candidate pages matching this slot number first, plus any other uploaded pages in this task for flexible cross-slot curation
      const slotMatchingPages: SubmissionPageRecord[] = [];
      const otherPages: SubmissionPageRecord[] = [];
      for (const sub of submissions) {
        if (sub.is_hidden) continue;
        for (const pg of sub.pages) {
          if (pg.page_number === slotNum) {
            slotMatchingPages.push(pg);
          } else {
            otherPages.push(pg);
          }
        }
      }

      const alternatives = [...slotMatchingPages, ...otherPages];
      const effectiveStatus = deriveEffectiveSlotStatus({
        selectedPageId: selectedId,
        alternativesCount: slotMatchingPages.length > 0 ? slotMatchingPages.length : alternatives.length,
        currentStatus: s.slot_status as PageSlotStatus,
        includeInCompilation: Boolean(s.include_in_compilation),
        taskFinalised: task.status === 'finalised',
      });

      return {
        id: String(s.id),
        task_id: taskId,
        slot_number: slotNum,
        notebook_page_number: s.notebook_page_number !== null && s.notebook_page_number !== undefined
          ? Number(s.notebook_page_number)
          : (selectedPage?.notebook_page_number ?? slotNum),
        selected_submission_page_id: selectedId,
        rotation_override: Number(s.rotation_override),
        slot_status: effectiveStatus,
        include_in_compilation: Boolean(s.include_in_compilation),
        selected_by: s.selected_by ? String(s.selected_by) : null,
        selected_by_name: s.selected_by_name ? String(s.selected_by_name) : null,
        note: s.note ? String(s.note) : null,
        version: s.version !== undefined && s.version !== null ? Number(s.version) : 1,
        updated_at: String(s.updated_at),
        selected_page: selectedPage,
        alternatives,
        version_history: historyBySelection.get(String(s.id)) ?? [],
      };
    }));

    return {
      ...task,
      submissions,
      selections,
    };
  }

  private async getSubmissionsForTask(taskId: string, isOwner: boolean): Promise<SubmissionRecord[]> {
    const subRows = this.db
      .prepare(
        `SELECT s.*, st.display_name AS contributor_name, st.roll_number AS contributor_roll,
                t.title AS task_title, t.subject_id, subj.name AS subject_name, subj.short_name AS subject_short_name
         FROM submissions s
         JOIN students st ON st.id = s.contributor_id
         JOIN tasks t ON t.id = s.task_id
         JOIN subjects subj ON subj.id = t.subject_id
         WHERE s.task_id = ? ${isOwner ? '' : 'AND s.is_hidden = 0'}
         ORDER BY s.submitted_at DESC`
      )
      .all(taskId) as Array<Record<string, unknown>>;

    return this.hydrateSubmissionRows(subRows);
  }

  private async hydrateSubmissionRows(subRows: Array<Record<string, unknown>>): Promise<SubmissionRecord[]> {
    const results: SubmissionRecord[] = [];
    for (const s of subRows) {
      const pageRows = this.db
        .prepare('SELECT * FROM submission_pages WHERE submission_id = ? ORDER BY display_position ASC, page_number ASC')
        .all(String(s.id)) as Array<Record<string, unknown>>;

      const rawPages: SubmissionPageRecord[] = pageRows.map((p) => ({
        id: String(p.id),
        submission_id: String(p.submission_id),
        page_number: Number(p.page_number),
        display_position: p.display_position !== undefined && p.display_position !== null
          ? Number(p.display_position)
          : Number(p.page_number),
        notebook_page_number: p.notebook_page_number !== undefined && p.notebook_page_number !== null
          ? Number(p.notebook_page_number)
          : null,
        is_excluded: Boolean(p.is_excluded),
        storage_bucket: String(p.storage_bucket),
        storage_path: String(p.storage_path),
        original_filename: String(p.original_filename),
        mime_type: String(p.mime_type),
        file_size_bytes: Number(p.file_size_bytes),
        width: Number(p.width),
        height: Number(p.height),
        rotation: Number(p.rotation),
        created_at: String(p.created_at),
        updated_at: p.updated_at ? String(p.updated_at) : String(p.created_at),
        contributor_id: String(s.contributor_id),
        contributor_name: String(s.contributor_name),
        contributor_roll: String(s.contributor_roll),
        submitted_at: String(s.submitted_at),
      }));

      const pages = await this.attachSignedUrlsToPages(rawPages);

      results.push({
        id: String(s.id),
        task_id: String(s.task_id),
        contributor_id: String(s.contributor_id),
        contributor_name: String(s.contributor_name),
        contributor_roll: String(s.contributor_roll),
        academic_date: String(s.academic_date),
        notes: s.notes ? String(s.notes) : null,
        confirmation_checked: Boolean(s.confirmation_checked),
        is_hidden: Boolean(s.is_hidden),
        hidden_reason: s.hidden_reason ? String(s.hidden_reason) : null,
        status: (s.status ? String(s.status) : 'submitted') as SubmissionLifecycleStatus,
        version: s.version !== undefined && s.version !== null ? Number(s.version) : 1,
        review_note: s.review_note ? String(s.review_note) : null,
        reviewed_by: s.reviewed_by ? String(s.reviewed_by) : null,
        reviewed_at: s.reviewed_at ? String(s.reviewed_at) : null,
        submitted_at: String(s.submitted_at),
        updated_at: s.updated_at ? String(s.updated_at) : String(s.submitted_at),
        pages,
        task_title: s.task_title ? String(s.task_title) : undefined,
        subject_id: s.subject_id ? String(s.subject_id) : undefined,
        subject_name: s.subject_name ? String(s.subject_name) : undefined,
        subject_short_name: s.subject_short_name ? String(s.subject_short_name) : undefined,
      });
    }
    return results;
  }

  async listChapters(subjectId?: string): Promise<ChapterRecord[]> {
    const rows = (
      subjectId
        ? this.db.prepare('SELECT * FROM chapters WHERE is_archived = 0 AND subject_id = ? ORDER BY display_order ASC, created_at ASC').all(subjectId)
        : this.db.prepare('SELECT * FROM chapters WHERE is_archived = 0 ORDER BY display_order ASC, created_at ASC').all()
    ) as Array<Record<string, unknown>>;
    const counts = this.db
      .prepare('SELECT chapter_id, COUNT(*) AS cnt FROM notebook_page_selections WHERE is_archived = 0 AND selected_submission_page_id IS NOT NULL AND chapter_id IS NOT NULL GROUP BY chapter_id')
      .all() as Array<{ chapter_id: string; cnt: number }>;
    const countMap = new Map(counts.map((c) => [String(c.chapter_id), Number(c.cnt)]));
    return rows.map((r) => ({
      id: String(r.id),
      class_id: String(r.class_id),
      subject_id: String(r.subject_id),
      title: String(r.title),
      normalized_title: String(r.normalized_title),
      display_order: Number(r.display_order ?? 1),
      is_archived: Boolean(r.is_archived),
      created_by: r.created_by ? String(r.created_by) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
      page_count: countMap.get(String(r.id)) ?? 0,
    }));
  }

  async ensureChapter(actorId: string, subjectId: string, title: string): Promise<ChapterRecord> {
    const subj = this.db.prepare('SELECT class_id FROM subjects WHERE id = ?').get(subjectId) as { class_id: string } | undefined;
    if (!subj) throw new Error('Selected subject does not exist.');
    const clean = normalizeChapterTitle(title);
    if (!clean) throw new Error('Chapter title is required.');
    const norm = chapterTitleKey(clean);
    const existing = this.db
      .prepare('SELECT * FROM chapters WHERE subject_id = ? AND normalized_title = ? AND is_archived = 0')
      .get(subjectId, norm) as Record<string, unknown> | undefined;
    if (existing) {
      return {
        id: String(existing.id),
        class_id: String(existing.class_id),
        subject_id: String(existing.subject_id),
        title: String(existing.title),
        normalized_title: String(existing.normalized_title),
        display_order: Number(existing.display_order ?? 1),
        is_archived: Boolean(existing.is_archived),
        created_by: existing.created_by ? String(existing.created_by) : null,
        created_at: String(existing.created_at),
        updated_at: String(existing.updated_at),
      };
    }
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(display_order), 0) AS max_ord FROM chapters WHERE subject_id = ? AND is_archived = 0')
      .get(subjectId) as { max_ord: number };
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const nextOrder = Number(maxRow?.max_ord ?? 0) + 1;
    this.db
      .prepare('INSERT INTO chapters (id, class_id, subject_id, title, normalized_title, display_order, is_archived, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)')
      .run(id, subj.class_id, subjectId, clean, norm, nextOrder, actorId, now, now);
    return {
      id,
      class_id: subj.class_id,
      subject_id: subjectId,
      title: clean,
      normalized_title: norm,
      display_order: nextOrder,
      is_archived: false,
      created_by: actorId,
      created_at: now,
      updated_at: now,
    };
  }

  async updateChapterByOwner(
    actorId: string,
    chapterId: string,
    updates: { title?: string; display_order?: number; is_archived?: boolean }
  ): Promise<ChapterRecord> {
    const cur = this.db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId) as Record<string, unknown> | undefined;
    if (!cur) throw new Error('Chapter not found');
    const now = new Date().toISOString();
    let nextTitle = String(cur.title);
    let nextNorm = String(cur.normalized_title);
    if (updates.title !== undefined) {
      nextTitle = normalizeChapterTitle(updates.title);
      if (!nextTitle) throw new Error('Chapter title cannot be empty');
      nextNorm = chapterTitleKey(nextTitle);
      const dup = this.db
        .prepare('SELECT id FROM chapters WHERE id <> ? AND subject_id = ? AND normalized_title = ? AND is_archived = 0')
        .get(chapterId, String(cur.subject_id), nextNorm);
      if (dup) throw new Error(`Chapter "${nextTitle}" already exists in this subject.`);
    }
    const nextOrder = updates.display_order !== undefined ? updates.display_order : Number(cur.display_order ?? 1);
    const nextArchived = updates.is_archived !== undefined ? (updates.is_archived ? 1 : 0) : Number(cur.is_archived ?? 0);
    this.db
      .prepare('UPDATE chapters SET title = ?, normalized_title = ?, display_order = ?, is_archived = ?, updated_at = ? WHERE id = ?')
      .run(nextTitle, nextNorm, nextOrder, nextArchived, now, chapterId);
    this.logAudit(actorId, 'chapter_updated', 'chapters', chapterId, null, updates as Record<string, unknown>);
    return {
      id: chapterId,
      class_id: String(cur.class_id),
      subject_id: String(cur.subject_id),
      title: nextTitle,
      normalized_title: nextNorm,
      display_order: nextOrder,
      is_archived: Boolean(nextArchived),
      created_by: cur.created_by ? String(cur.created_by) : null,
      created_at: String(cur.created_at),
      updated_at: now,
    };
  }

  async deleteChapterByOwner(
    actorId: string,
    chapterId: string,
    reason?: string
  ): Promise<{ deletedChapterId: string; detachedPages: number }> {
    const cur = this.db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId) as Record<string, unknown> | undefined;
    if (!cur) {
      const taskRow = this.db.prepare('SELECT id FROM tasks WHERE id = ?').get(chapterId) as { id: string } | undefined;
      if (!taskRow) throw new Error('Chapter not found');
      await this.permanentlyDeleteTaskByOwner(actorId, chapterId, reason || 'Chapter deleted by owner');
      return { deletedChapterId: chapterId, detachedPages: 0 };
    }
    const selCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM notebook_page_selections WHERE chapter_id = ?')
      .get(chapterId) as { cnt: number };
    const detachedPages = Number(selCountRow?.cnt ?? 0);
    this.db.prepare('UPDATE tasks SET chapter_id = NULL WHERE chapter_id = ?').run(chapterId);
    this.db.prepare('UPDATE notebook_page_selections SET chapter_id = NULL WHERE chapter_id = ?').run(chapterId);
    this.db.prepare("DELETE FROM reserved_page_numbers WHERE chapter_id = ? AND status = 'reserved'").run(chapterId);
    this.db.prepare('DELETE FROM chapters WHERE id = ?').run(chapterId);
    this.logAudit(actorId, 'chapter_deleted', 'chapters', chapterId, { title: String(cur.title) }, {
      detachedPages,
      reason: reason || null,
    });
    return { deletedChapterId: chapterId, detachedPages };
  }

  async reorderSubjectChaptersByOwner(actorId: string, subjectId: string, orderedChapterIds: string[]): Promise<ChapterRecord[]> {
    const now = new Date().toISOString();
    const stmt = this.db.prepare('UPDATE chapters SET display_order = ?, updated_at = ? WHERE id = ? AND subject_id = ?');
    orderedChapterIds.forEach((id, idx) => stmt.run(idx + 1, now, id, subjectId));
    this.logAudit(actorId, 'subject_chapters_reordered', 'subjects', subjectId, null, { orderedChapterIds });
    return this.listChapters(subjectId);
  }

  async listReservedPages(subjectId?: string): Promise<ReservedPageRecord[]> {
    const rows = (
      subjectId
        ? this.db.prepare("SELECT * FROM reserved_page_numbers WHERE status = 'reserved' AND subject_id = ? ORDER BY notebook_page_number ASC").all(subjectId)
        : this.db.prepare("SELECT * FROM reserved_page_numbers WHERE status = 'reserved' ORDER BY notebook_page_number ASC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      class_id: String(r.class_id),
      subject_id: String(r.subject_id),
      chapter_id: r.chapter_id ? String(r.chapter_id) : null,
      notebook_page_number: Number(r.notebook_page_number),
      status: r.status as 'reserved' | 'fulfilled' | 'cancelled',
      label: r.label ? String(r.label) : null,
      reserved_by: r.reserved_by ? String(r.reserved_by) : null,
      fulfilled_selection_id: r.fulfilled_selection_id ? String(r.fulfilled_selection_id) : null,
      created_at: String(r.created_at),
      fulfilled_at: r.fulfilled_at ? String(r.fulfilled_at) : null,
    }));
  }

  async reserveNotebookPageNumber(
    actorId: string,
    input: { subjectId: string; chapterId?: string | null; notebookPageNumber: number; label?: string | null }
  ): Promise<ReservedPageRecord> {
    const subj = this.db.prepare('SELECT class_id FROM subjects WHERE id = ?').get(input.subjectId) as { class_id: string } | undefined;
    if (!subj) throw new Error('Subject not found');
    const num = Math.trunc(input.notebookPageNumber);
    if (!Number.isInteger(num) || num < 1 || num > 9999) throw new Error('Page number must be between 1 and 9999.');
    const existingActive = this.db
      .prepare('SELECT id FROM notebook_page_selections WHERE subject_id = ? AND notebook_page_number = ? AND is_archived = 0 AND selected_submission_page_id IS NOT NULL')
      .get(input.subjectId, num);
    if (existingActive) throw new Error(`Page #${num} is already published in this subject notebook.`);
    const existingArchived = this.db
      .prepare('SELECT id FROM notebook_page_selections WHERE subject_id = ? AND notebook_page_number = ? AND is_archived = 1')
      .get(input.subjectId, num);
    if (existingArchived) throw new Error(`Page #${num} was deleted/archived and cannot be reused.`);
    const existingRes = this.db
      .prepare("SELECT id FROM reserved_page_numbers WHERE subject_id = ? AND notebook_page_number = ? AND status = 'reserved'")
      .get(input.subjectId, num);
    if (existingRes) throw new Error(`Page #${num} is already reserved.`);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO reserved_page_numbers (id, class_id, subject_id, chapter_id, notebook_page_number, status, label, reserved_by, created_at) VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?, ?)")
      .run(id, subj.class_id, input.subjectId, input.chapterId ?? null, num, input.label?.trim() || null, actorId, now);
    return {
      id,
      class_id: subj.class_id,
      subject_id: input.subjectId,
      chapter_id: input.chapterId ?? null,
      notebook_page_number: num,
      status: 'reserved',
      label: input.label?.trim() || null,
      reserved_by: actorId,
      fulfilled_selection_id: null,
      created_at: now,
      fulfilled_at: null,
    };
  }

  async cancelReservedPageNumber(actorId: string, reservationId: string): Promise<void> {
    this.db.prepare("UPDATE reserved_page_numbers SET status = 'cancelled' WHERE id = ?").run(reservationId);
    this.logAudit(actorId, 'notebook_page_reservation_cancelled', 'reserved_page_numbers', reservationId, null, null);
  }

  async getSubmissionDuplicateReport(submissionId: string): Promise<SubmissionDuplicateReport> {
    const sub = (await this.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
    if (!sub) throw new Error('Submission not found');
    const otherRows = this.db
      .prepare(`SELECT sp.id, sp.submission_id, sp.file_hash, st.display_name AS contributor_name
                FROM submission_pages sp
                JOIN submissions s ON s.id = sp.submission_id
                JOIN students st ON st.id = s.contributor_id
                WHERE sp.submission_id <> ? AND sp.file_hash IS NOT NULL`)
      .all(submissionId) as Array<{ id: string; submission_id: string; file_hash: string; contributor_name: string }>;
    const exactFileMatches = findExactFileDuplicates(sub.pages, otherRows);

    const activeSelections = this.db
      .prepare(`SELECT nps.id, nps.notebook_page_number, COALESCE(c.title, t.title) AS chapter_title
                FROM notebook_page_selections nps
                JOIN tasks t ON t.id = nps.task_id
                LEFT JOIN chapters c ON c.id = COALESCE(nps.chapter_id, t.chapter_id)
                WHERE COALESCE(nps.subject_id, t.subject_id) = ?
                  AND COALESCE(nps.is_archived, 0) = 0
                  AND nps.selected_submission_page_id IS NOT NULL`)
      .all(sub.subject_id || '') as Array<{ id: string; notebook_page_number: number | null; chapter_title: string | null }>;
    const reservedList = sub.subject_id ? await this.listReservedPages(sub.subject_id) : [];

    const pageNumberConflicts: SubmissionDuplicateReport['pageNumberConflicts'] = [];
    const reservedNumberMatches: SubmissionDuplicateReport['reservedNumberMatches'] = [];
    for (const p of sub.pages) {
      if (p.notebook_page_number == null) continue;
      const hit = activeSelections.find((s) => s.notebook_page_number === p.notebook_page_number);
      if (hit) {
        pageNumberConflicts.push({
          pageId: p.id,
          requestedNumber: p.notebook_page_number,
          existingSelectionId: hit.id,
          existingChapterTitle: hit.chapter_title,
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

  async getSubjectNotebookTree(subjectId: string, isOwner: boolean): Promise<SubjectNotebookData> {
    const subjRow = this.db.prepare('SELECT * FROM subjects WHERE id = ?').get(subjectId) as Record<string, unknown> | undefined;
    if (!subjRow) throw new Error('Subject not found');
    const subject: SubjectRecord = {
      id: String(subjRow.id),
      class_id: String(subjRow.class_id),
      name: String(subjRow.name),
      short_name: String(subjRow.short_name),
      code: String(subjRow.code),
      sort_order: Number(subjRow.sort_order ?? 0),
      is_active: Boolean(subjRow.is_active),
    };
    const chapters = await this.listChapters(subjectId);
    const reservedPages = await this.listReservedPages(subjectId);
    const selRows = this.db
      .prepare(`SELECT nps.*, t.academic_date, t.title AS task_title, t.chapter AS task_chapter, COALESCE(nps.chapter_id, t.chapter_id) AS resolved_chapter_id
                FROM notebook_page_selections nps
                JOIN tasks t ON t.id = nps.task_id
                WHERE COALESCE(nps.subject_id, t.subject_id) = ?
                  AND t.merged_into_task_id IS NULL
                  AND COALESCE(nps.is_archived, 0) = 0
                  AND nps.selected_submission_page_id IS NOT NULL
                ORDER BY COALESCE(nps.display_order, nps.slot_number) ASC, nps.slot_number ASC`)
      .all(subjectId) as Array<Record<string, unknown>>;
    const archivedRows = this.db
      .prepare(`SELECT nps.notebook_page_number
                FROM notebook_page_selections nps
                JOIN tasks t ON t.id = nps.task_id
                WHERE COALESCE(nps.subject_id, t.subject_id) = ? AND COALESCE(nps.is_archived, 0) = 1 AND nps.notebook_page_number IS NOT NULL`)
      .all(subjectId) as Array<{ notebook_page_number: number }>;
    const archivedNumbers = [...new Set(archivedRows.map((r) => Number(r.notebook_page_number)))];

    const chapterMap = new Map(chapters.map((c) => [c.id, c]));
    const pages: SubjectNotebookPageItem[] = [];
    for (let idx = 0; idx < selRows.length; idx++) {
      const r = selRows[idx];
      const spRow = this.db
        .prepare(`SELECT sp.*, s.contributor_id, st.display_name AS contributor_name, st.roll_number AS contributor_roll, s.submitted_at
                  FROM submission_pages sp
                  JOIN submissions s ON s.id = sp.submission_id
                  JOIN students st ON st.id = s.contributor_id
                  WHERE sp.id = ?`)
        .get(String(r.selected_submission_page_id)) as Record<string, unknown> | undefined;
      const page: SubmissionPageRecord | null = spRow
        ? {
            id: String(spRow.id),
            submission_id: String(spRow.submission_id),
            page_number: Number(spRow.page_number),
            display_position: Number(spRow.display_position ?? spRow.page_number),
            notebook_page_number: spRow.notebook_page_number != null ? Number(spRow.notebook_page_number) : null,
            is_excluded: Boolean(spRow.is_excluded),
            storage_bucket: String(spRow.storage_bucket),
            storage_path: String(spRow.storage_path),
            original_filename: String(spRow.original_filename),
            mime_type: String(spRow.mime_type),
            file_size_bytes: Number(spRow.file_size_bytes),
            file_hash: spRow.file_hash ? String(spRow.file_hash) : null,
            width: Number(spRow.width ?? 0),
            height: Number(spRow.height ?? 0),
            rotation: Number(spRow.rotation ?? 0),
            created_at: String(spRow.created_at),
            signed_url: await this.storage.getSignedUrl('notebook-pages', String(spRow.storage_path), 3600).catch(() => ''),
            contributor_id: String(spRow.contributor_id),
            contributor_name: String(spRow.contributor_name),
            contributor_roll: String(spRow.contributor_roll),
            submitted_at: String(spRow.submitted_at),
          }
        : null;
      const chId = r.resolved_chapter_id ? String(r.resolved_chapter_id) : null;
      pages.push({
        selection_id: String(r.id),
        task_id: String(r.task_id),
        subject_id: subjectId,
        chapter_id: chId,
        chapter_title: (chId ? chapterMap.get(chId)?.title : null) || (r.task_chapter ? String(r.task_chapter) : String(r.task_title || 'General Notebook')),
        display_order: r.display_order != null ? Number(r.display_order) : idx + 1,
        notebook_page_number: r.notebook_page_number != null ? Number(r.notebook_page_number) : null,
        slot_number: Number(r.slot_number),
        slot_status: r.slot_status as PageSlotStatus,
        include_in_compilation: Boolean(r.include_in_compilation),
        is_archived: false,
        rotation: Number(r.rotation_override ?? 0),
        note: r.note ? String(r.note) : null,
        version: Number(r.version ?? 1),
        selected_submission_page_id: String(r.selected_submission_page_id),
        academic_date: String(r.academic_date ?? ''),
        task_title: String(r.task_title ?? ''),
        page,
        alternatives: [],
        version_history: isOwner ? [] : [],
      });
    }
    const maxEver = Math.max(
      0,
      ...pages.map((p) => p.notebook_page_number ?? 0),
      ...archivedNumbers,
      ...reservedPages.map((r) => r.notebook_page_number)
    );
    return {
      subject,
      chapters,
      pages,
      reservedPages,
      nextPageNumber: maxEver + 1,
      archivedNumbers,
    };
  }

  async moveNotebookPageToChapter(actorId: string, selectionId: string, targetChapterId: string): Promise<NotebookPageSelectionRecord> {
    const ch = this.db.prepare('SELECT * FROM chapters WHERE id = ? AND is_archived = 0').get(targetChapterId) as Record<string, unknown> | undefined;
    if (!ch) throw new Error('Target chapter not found');
    const sel = this.db.prepare('SELECT nps.*, t.subject_id AS task_subject_id FROM notebook_page_selections nps JOIN tasks t ON t.id = nps.task_id WHERE nps.id = ?').get(selectionId) as Record<string, unknown> | undefined;
    if (!sel) throw new Error('Notebook page not found');
    const subId = sel.subject_id ? String(sel.subject_id) : String(sel.task_subject_id);
    if (String(ch.subject_id) !== subId) throw new Error('Cannot move page to a chapter in another subject.');
    const now = new Date().toISOString();
    this.db.prepare('UPDATE notebook_page_selections SET chapter_id = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?').run(targetChapterId, now, selectionId);
    this.logAudit(actorId, 'notebook_page_moved_chapter', 'notebook_page_selections', selectionId, null, { chapter_id: targetChapterId, notebook_page_number: sel.notebook_page_number });
    const detail = await this.getTaskDetail(String(sel.task_id), true);
    const found = detail?.selections?.find((s) => s.id === selectionId);
    if (!found) throw new Error('Moved page not found');
    return found;
  }

  async archiveNotebookPage(actorId: string, selectionId: string, archived: boolean, reason?: string): Promise<void> {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE notebook_page_selections SET is_archived = ?, include_in_compilation = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?')
      .run(archived ? 1 : 0, archived ? 0 : 1, now, selectionId);
    this.logAudit(actorId, archived ? 'notebook_page_archived' : 'notebook_page_restored', 'notebook_page_selections', selectionId, null, { is_archived: archived }, reason);
  }

  async createTask(input: CreateTaskInput): Promise<TaskRecord> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const expectedPages = Math.max(1, Math.min(50, input.expectedPageCount || 1));

    let chapterId = input.chapterId ?? null;
    let chapterTitle = input.chapter?.trim() || null;
    if (chapterId) {
      const ch = this.db.prepare('SELECT id, subject_id, title FROM chapters WHERE id = ? AND is_archived = 0').get(chapterId) as { id: string; subject_id: string; title: string } | undefined;
      if (!ch || ch.subject_id !== input.subjectId) throw new Error('Selected chapter does not belong to this subject.');
      chapterTitle = ch.title;
    } else {
      const ensured = await this.ensureChapter(input.createdBy, input.subjectId, chapterTitle || input.title);
      chapterId = ensured.id;
      chapterTitle = ensured.title;
    }

    this.db
      .prepare(
        `INSERT INTO tasks
         (id, class_id, subject_id, chapter_id, academic_date, title, chapter, exercise, page_numbers, question_numbers, instructions, status, expected_page_count, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_review', ?, ?, ?, ?)`
      )
      .run(
        id,
        input.classId,
        input.subjectId,
        chapterId,
        input.academicDate,
        input.title.trim(),
        chapterTitle,
        input.exercise?.trim() || null,
        input.pageNumbers?.trim() || null,
        input.questionNumbers?.trim() || null,
        input.instructions?.trim() || null,
        expectedPages,
        input.createdBy,
        now,
        now
      );

    // Never auto-create fake empty notebook slots on task creation.
    const created = await this.getTaskDetail(id, true);
    if (!created) throw new Error('Failed to load created task');
    return created;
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
    const prev = await this.getTaskDetail(taskId, true);
    if (!prev) throw new Error('Task not found');

    const nextDate = updates.academic_date || prev.academic_date;
    const nextTitle = updates.title?.trim() || prev.title;
    const nextSubjectId = updates.subject_id || prev.subject_id;
    const nextChapter = updates.chapter !== undefined ? updates.chapter : prev.chapter;
    const nextExercise = updates.exercise !== undefined ? updates.exercise : prev.exercise;
    const nextPages = updates.page_numbers !== undefined ? updates.page_numbers : prev.page_numbers;
    const nextQuestions =
      updates.question_numbers !== undefined ? updates.question_numbers : prev.question_numbers;
    const nextInstructions =
      updates.instructions !== undefined ? updates.instructions : prev.instructions;

    this.db
      .prepare(
        `UPDATE tasks
         SET academic_date = ?, title = ?, subject_id = ?, chapter = ?, exercise = ?,
             page_numbers = ?, question_numbers = ?, instructions = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextDate,
        nextTitle,
        nextSubjectId,
        nextChapter,
        nextExercise,
        nextPages,
        nextQuestions,
        nextInstructions,
        new Date().toISOString(),
        taskId
      );

    if (nextDate !== prev.academic_date) {
      this.logAudit(
        actorId,
        'task_academic_date_changed',
        'tasks',
        taskId,
        { academic_date: prev.academic_date, title: prev.title },
        { academic_date: nextDate, title: nextTitle },
        updates.date_change_reason?.trim() || 'Academic date updated by owner'
      );
    } else {
      this.logAudit(
        actorId,
        'task_updated',
        'tasks',
        taskId,
        { title: prev.title, subject_id: prev.subject_id },
        { title: nextTitle, subject_id: nextSubjectId }
      );
    }

    return (await this.getTaskDetail(taskId, true))!;
  }

  async mergeTasksByOwner(
    actorId: string,
    sourceTaskId: string,
    targetTaskId: string,
    reason?: string
  ): Promise<TaskRecord> {
    if (sourceTaskId === targetTaskId) {
      throw new Error('Cannot merge a task into itself.');
    }
    const source = await this.getTaskDetail(sourceTaskId, true);
    const target = await this.getTaskDetail(targetTaskId, true);
    if (!source || !target) throw new Error('Source or target task not found');

    this.db.prepare('UPDATE submissions SET task_id = ? WHERE task_id = ?').run(targetTaskId, sourceTaskId);
    this.db.prepare('UPDATE reports SET task_id = ? WHERE task_id = ?').run(targetTaskId, sourceTaskId);
    this.db
      .prepare('UPDATE tasks SET merged_into_task_id = ?, updated_at = ? WHERE id = ?')
      .run(targetTaskId, new Date().toISOString(), sourceTaskId);

    this.logAudit(
      actorId,
      'tasks_merged',
      'tasks',
      targetTaskId,
      { source_task_id: sourceTaskId, source_title: source.title },
      { target_task_id: targetTaskId, target_title: target.title },
      reason?.trim() || `Merged "${source.title}" into "${target.title}"`
    );

    return (await this.getTaskDetail(targetTaskId, true))!;
  }

  async reorderSubjectTasksByOwner(
    actorId: string,
    subjectId: string,
    orderedTaskIds: string[]
  ): Promise<TaskRecord[]> {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS subject_task_order (
        subject_id TEXT PRIMARY KEY,
        ordered_task_ids TEXT NOT NULL
      );
    `);
    const unique = [...new Set(orderedTaskIds)];
    this.db
      .prepare(
        `INSERT INTO subject_task_order (subject_id, ordered_task_ids) VALUES (?, ?)
         ON CONFLICT(subject_id) DO UPDATE SET ordered_task_ids = excluded.ordered_task_ids`
      )
      .run(subjectId, JSON.stringify(unique));
    this.logAudit(actorId, 'subject_tasks_reordered', 'subjects', subjectId, null, {
      ordered_task_ids: unique,
    });
    const list = await this.listTasks({ subjectId }, true);
    const pos = new Map(unique.map((id, idx) => [id, idx]));
    return list.sort((a, b) => {
      const pa = pos.get(a.id);
      const pb = pos.get(b.id);
      if (pa !== undefined && pb !== undefined) return pa - pb;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return a.academic_date.localeCompare(b.academic_date);
    });
  }

  async finaliseTaskByOwner(actorId: string, taskId: string, finalised: boolean): Promise<TaskRecord> {
    const task = await this.getTaskDetail(taskId, true);
    if (!task) throw new Error('Task not found');

    const now = new Date().toISOString();
    if (finalised) {
      const check = checkTaskFinalisationEligibility(task.selections ?? []);
      if (!check.canFinalise) {
        throw new Error(check.reason ?? 'Task is not eligible for finalisation.');
      }
      this.db
        .prepare(
          `UPDATE tasks SET status = 'finalised', finalised_by = ?, finalised_at = ?, updated_at = ? WHERE id = ?`
        )
        .run(actorId, now, now, taskId);

      this.db
        .prepare(
          `UPDATE notebook_page_selections
           SET slot_status = 'finalised', updated_at = ?
           WHERE task_id = ? AND include_in_compilation = 1 AND selected_submission_page_id IS NOT NULL`
        )
        .run(now, taskId);

      this.logAudit(actorId, 'task_finalised', 'tasks', taskId, { status: task.status }, { status: 'finalised' });
    } else {
      this.db
        .prepare(
          `UPDATE tasks SET status = 'in_progress', finalised_by = NULL, finalised_at = NULL, updated_at = ? WHERE id = ?`
        )
        .run(now, taskId);

      this.db
        .prepare(
          `UPDATE notebook_page_selections
           SET slot_status = 'selected', updated_at = ?
           WHERE task_id = ? AND slot_status = 'finalised'`
        )
        .run(now, taskId);

      this.recomputeTaskStatus(taskId);
      this.logAudit(
        actorId,
        'task_reopened',
        'tasks',
        taskId,
        { status: 'finalised' },
        { status: 'in_progress' }
      );
    }

    return (await this.getTaskDetail(taskId, true))!;
  }

  async permanentlyDeleteTaskByOwner(actorId: string, taskId: string, reason?: string): Promise<void> {
    const task = this.db.prepare('SELECT id, class_id, subject_id, academic_date, title FROM tasks WHERE id = ?').get(taskId) as
      | { id: string; class_id: string; subject_id: string; academic_date: string; title: string }
      | undefined;
    if (!task) throw new Error('Task not found');

    const pages = this.db.prepare(
      `SELECT sp.storage_bucket, sp.storage_path FROM submission_pages sp
       JOIN submissions s ON s.id = sp.submission_id WHERE s.task_id = ?`
    ).all(taskId) as Array<{ storage_bucket: string; storage_path: string }>;
    const subs = this.db.prepare('SELECT id FROM submissions WHERE task_id = ?').all(taskId) as Array<{ id: string }>;
    const pdfs = this.db.prepare(
      `SELECT id, storage_bucket, storage_path FROM daily_pdf_archives
       WHERE class_id = ? AND (
         (pdf_type = 'daily_combined' AND academic_date = ?) OR
         (pdf_type = 'subject_notebook' AND subject_id = ?) OR
         pdf_type = 'complete_class_notebook'
       )`
    ).all(task.class_id, task.academic_date, task.subject_id) as Array<{ id: string; storage_bucket: string; storage_path: string }>;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM reports WHERE task_id = ?').run(taskId);
      this.db.prepare('DELETE FROM page_version_history WHERE task_id = ?').run(taskId);
      this.db.prepare('DELETE FROM notebook_page_selections WHERE task_id = ?').run(taskId);
      this.db.prepare('UPDATE tasks SET merged_into_task_id = NULL WHERE merged_into_task_id = ?').run(taskId);
      if (pdfs.length) {
        const placeholders = pdfs.map(() => '?').join(',');
        this.db.prepare(`DELETE FROM daily_pdf_archives WHERE id IN (${placeholders})`).run(...pdfs.map((pdf) => pdf.id));
      }
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
      this.logAudit(actorId, 'task_permanently_deleted', 'tasks', taskId,
        { title: task.title, academic_date: task.academic_date, subject_id: task.subject_id },
        { submissions_deleted: subs.length, pages_deleted: pages.length, pdf_archives_deleted: pdfs.length },
        reason?.trim() || 'Task and all related records permanently deleted by owner');
      this.db.exec('COMMIT');
    } catch (txErr) {
      this.db.exec('ROLLBACK');
      throw txErr;
    }

    const failures: string[] = [];
    for (const object of [...pages, ...pdfs]) {
      const bucket = object.storage_bucket;
      if (!['notebook-pages', 'pdf-archives'].includes(bucket)) continue;
      try {
        await this.storage.deleteObject(bucket as 'notebook-pages' | 'pdf-archives', object.storage_path);
      } catch (err) {
        failures.push(`${bucket}/${object.storage_path}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (failures.length) {
      throw new Error(`Task database records were deleted and audited, but ${failures.length} Storage object(s) could not be removed. Retry cleanup: ${failures.slice(0, 3).join('; ')}`);
    }
  }

  async permanentlyDeleteTasksByOwner(actorId: string, taskIds: string[], reason?: string): Promise<number> {
    const uniqueIds = [...new Set(taskIds)];
    for (const taskId of uniqueIds) await this.permanentlyDeleteTaskByOwner(actorId, taskId, reason);
    return uniqueIds.length;
  }

  async createSubmission(input: CreateSubmissionInput): Promise<SubmissionRecord> {
    if (!input.confirmationChecked) {
      throw new Error('Mandatory accuracy confirmation must be checked before submission.');
    }
    if (!input.pages.length) {
      throw new Error('At least one notebook page image is required.');
    }

    const taskExists = this.db.prepare('SELECT id, chapter_id, expected_page_count FROM tasks WHERE id = ?').get(input.taskId) as
      | { id: string; chapter_id: string | null; expected_page_count: number }
      | undefined;
    if (!taskExists) throw new Error('Selected task does not exist.');

    const submissionId = crypto.randomUUID();
    const now = new Date().toISOString();
    const status: SubmissionLifecycleStatus = input.status ?? 'submitted';
    const resolvedChapterId = input.chapterId ?? taskExists.chapter_id ?? null;

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO submissions (id, task_id, chapter_id, contributor_id, academic_date, notes, confirmation_checked, is_hidden, status, version, submitted_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?, 1, ?, ?)`
        )
        .run(
          submissionId,
          input.taskId,
          resolvedChapterId,
          input.contributorId,
          input.academicDate,
          input.notes?.trim() || null,
          status,
          now,
          now
        );

      const insertPage = this.db.prepare(
        `INSERT INTO submission_pages
         (id, submission_id, page_number, display_position, notebook_page_number, is_excluded, storage_bucket, storage_path, original_filename, mime_type, file_size_bytes, file_hash, width, height, rotation, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      input.pages.forEach((p, idx) => {
        insertPage.run(
          crypto.randomUUID(),
          submissionId,
          p.pageNumber,
          p.displayPosition ?? idx + 1,
          p.notebookPageNumber ?? null,
          p.storageBucket,
          p.storagePath,
          p.originalFilename,
          p.mimeType,
          p.fileSizeBytes,
          p.fileHash ?? null,
          p.width,
          p.height,
          normalizeRotation(p.rotation),
          now,
          now
        );
      });
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const hydrated = await this.listSubmissions({ includeHidden: true, status }, true);
    const created = hydrated.find((s) => s.id === submissionId);
    if (!created) throw new Error('Failed to retrieve created submission');
    return created;
  }

  async listSubmissions(filters: SubmissionFilterOptions, isOwner: boolean): Promise<SubmissionRecord[]> {
    const where: string[] = ['t.merged_into_task_id IS NULL'];
    const params: Array<string | number> = [];

    if (!isOwner || !filters.includeHidden) {
      where.push('s.is_hidden = 0');
    }
    if (filters.status) {
      where.push("COALESCE(s.status, 'submitted') = ?");
      params.push(filters.status);
    } else if (!isOwner && !filters.contributorId) {
      where.push("COALESCE(s.status, 'submitted') NOT IN ('draft', 'uploading')");
    }
    if (filters.subjectId) {
      where.push('t.subject_id = ?');
      params.push(filters.subjectId);
    }
    if (filters.academicDate) {
      where.push('t.academic_date = ?');
      params.push(filters.academicDate);
    }
    if (filters.dateFrom) {
      where.push('t.academic_date >= ?');
      params.push(filters.dateFrom);
    }
    if (filters.dateTo) {
      where.push('t.academic_date <= ?');
      params.push(filters.dateTo);
    }
    if (filters.contributorId) {
      where.push('s.contributor_id = ?');
      params.push(filters.contributorId);
    }
    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      where.push(
        `(LOWER(t.title) LIKE ? OR LOWER(COALESCE(t.chapter, '')) LIKE ? OR LOWER(COALESCE(t.exercise, '')) LIKE ? OR LOWER(subj.name) LIKE ? OR LOWER(st.display_name) LIKE ? OR t.academic_date LIKE ?)`
      );
      params.push(q, q, q, q, q, q);
    }

    const subRows = this.db
      .prepare(
        `SELECT s.*, st.display_name AS contributor_name, st.roll_number AS contributor_roll,
                t.title AS task_title, t.subject_id, subj.name AS subject_name, subj.short_name AS subject_short_name
         FROM submissions s
         JOIN students st ON st.id = s.contributor_id
         JOIN tasks t ON t.id = s.task_id
         JOIN subjects subj ON subj.id = t.subject_id
         WHERE ${where.join(' AND ')}
         ORDER BY s.submitted_at DESC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    return this.hydrateSubmissionRows(subRows);
  }

  async appendSubmissionPages(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    pages: CreateSubmissionPageInput[]
  ): Promise<SubmissionRecord> {
    if (!pages.length) throw new Error('At least one page is required to append.');
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(submissionId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('Submission not found');
    if (actorRole !== 'owner' && String(existing.contributor_id) !== actorId) {
      throw new Error('You do not have permission to edit this submission.');
    }
    const status = String(existing.status || 'submitted') as SubmissionLifecycleStatus;
    if (actorRole !== 'owner' && status === 'finalized') {
      throw new Error('Finalized submissions cannot be modified.');
    }

    const now = new Date().toISOString();
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(page_number), 0) AS max_page, COALESCE(MAX(display_position), 0) AS max_pos FROM submission_pages WHERE submission_id = ?')
      .get(submissionId) as { max_page: number; max_pos: number };
    let nextPageNum = Number(maxRow.max_page) + 1;
    let nextPos = Number(maxRow.max_pos) + 1;

    this.db.exec('BEGIN');
    try {
      const insertPage = this.db.prepare(
        `INSERT INTO submission_pages
         (id, submission_id, page_number, display_position, notebook_page_number, is_excluded, storage_bucket, storage_path, original_filename, mime_type, file_size_bytes, width, height, rotation, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const p of pages) {
        insertPage.run(
          crypto.randomUUID(),
          submissionId,
          nextPageNum++,
          p.displayPosition ?? nextPos++,
          p.notebookPageNumber ?? null,
          p.storageBucket,
          p.storagePath,
          p.originalFilename,
          p.mimeType,
          p.fileSizeBytes,
          p.width,
          p.height,
          normalizeRotation(p.rotation),
          now,
          now
        );
      }
      this.db
        .prepare('UPDATE submissions SET version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?')
        .run(now, submissionId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const updated = (await this.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
    if (!updated) throw new Error('Submission not found after append.');
    return updated;
  }

  async replaceSubmissionPage(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    pageId: string,
    newPage: CreateSubmissionPageInput
  ): Promise<SubmissionRecord> {
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(submissionId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('Submission not found');
    if (actorRole !== 'owner' && String(existing.contributor_id) !== actorId) {
      throw new Error('You do not have permission to edit this submission.');
    }
    const pageRow = this.db
      .prepare('SELECT * FROM submission_pages WHERE id = ? AND submission_id = ?')
      .get(pageId, submissionId) as Record<string, unknown> | undefined;
    if (!pageRow) throw new Error('Page not found in this submission.');

    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE submission_pages
           SET storage_bucket = ?, storage_path = ?, original_filename = ?, mime_type = ?, file_size_bytes = ?, width = ?, height = ?, rotation = ?, updated_at = ?
           WHERE id = ? AND submission_id = ?`
        )
        .run(
          newPage.storageBucket,
          newPage.storagePath,
          newPage.originalFilename,
          newPage.mimeType,
          newPage.fileSizeBytes,
          newPage.width,
          newPage.height,
          normalizeRotation(newPage.rotation),
          now,
          pageId,
          submissionId
        );
      this.db
        .prepare('UPDATE submissions SET version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?')
        .run(now, submissionId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const oldPath = String(pageRow.storage_path || '');
    if (oldPath && oldPath !== newPage.storagePath) {
      await this.storage.deleteObjects('notebook-pages', [oldPath]).catch(() => undefined);
    }

    const updated = (await this.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
    if (!updated) throw new Error('Submission not found after replace.');
    return updated;
  }

  async reorderSubmissionPages(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    orderedPageIds: string[],
    expectedVersion?: number
  ): Promise<SubmissionRecord> {
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(submissionId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('Submission not found');
    if (actorRole !== 'owner' && String(existing.contributor_id) !== actorId) {
      throw new Error('You do not have permission to reorder this submission.');
    }
    const currentVersion = Number(existing.version ?? 1);
    if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
      throw new Error(`Version conflict: expected v${expectedVersion}, current is v${currentVersion}. Please refresh.`);
    }

    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      const updatePos = this.db.prepare(
        'UPDATE submission_pages SET display_position = ?, updated_at = ? WHERE id = ? AND submission_id = ?'
      );
      orderedPageIds.forEach((pageId, idx) => {
        updatePos.run(idx + 1, now, pageId, submissionId);
      });
      this.db
        .prepare('UPDATE submissions SET version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?')
        .run(now, submissionId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const updated = (await this.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
    if (!updated) throw new Error('Submission not found after reorder.');
    return updated;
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
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(submissionId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('Submission not found');
    if (actorRole !== 'owner' && String(existing.contributor_id) !== actorId) {
      throw new Error('You do not have permission to update this submission.');
    }

    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      for (const u of updates) {
        const sets: string[] = ['updated_at = ?'];
        const vals: Array<string | number | null> = [now];
        if (u.notebook_page_number !== undefined) {
          sets.push('notebook_page_number = ?');
          vals.push(u.notebook_page_number);
        }
        if (u.is_excluded !== undefined) {
          sets.push('is_excluded = ?');
          vals.push(u.is_excluded ? 1 : 0);
        }
        if (u.rotation !== undefined) {
          sets.push('rotation = ?');
          vals.push(normalizeRotation(u.rotation));
        }
        vals.push(u.pageId, submissionId);
        this.db
          .prepare(`UPDATE submission_pages SET ${sets.join(', ')} WHERE id = ? AND submission_id = ?`)
          .run(...vals);
      }
      this.db
        .prepare('UPDATE submissions SET version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?')
        .run(now, submissionId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const updated = (await this.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
    if (!updated) throw new Error('Submission not found after metadata update.');
    return updated;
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
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(submissionId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('Submission not found');
    if (actorRole !== 'owner' && String(existing.contributor_id) !== actorId) {
      throw new Error('You do not have permission to update this submission.');
    }

    const currentStatus = (existing.status ? String(existing.status) : 'submitted') as SubmissionLifecycleStatus;
    const currentVersion = Number(existing.version ?? 1);
    if (updates.expectedVersion !== undefined && updates.expectedVersion !== currentVersion) {
      throw new Error(`Version conflict: expected v${updates.expectedVersion}, current is v${currentVersion}. Please refresh.`);
    }

    const check = validateLifecycleTransition(currentStatus, updates.status, actorRole);
    if (!check.ok) {
      throw new Error(check.reason || 'Invalid lifecycle transition');
    }

    const now = new Date().toISOString();
    const isOwnerReview = actorRole === 'owner' && ['under_review', 'changes_requested', 'approved', 'finalized'].includes(updates.status);

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE submissions
           SET status = ?,
               review_note = COALESCE(?, review_note),
               reviewed_by = CASE WHEN ? THEN ? ELSE reviewed_by END,
               reviewed_at = CASE WHEN ? THEN ? ELSE reviewed_at END,
               submitted_at = CASE WHEN ? = 'submitted' AND ? = 'draft' THEN ? ELSE submitted_at END,
               version = COALESCE(version, 1) + 1,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          updates.status,
          updates.review_note !== undefined ? (updates.review_note?.trim() || null) : null,
          isOwnerReview ? 1 : 0,
          actorId,
          isOwnerReview ? 1 : 0,
          now,
          updates.status,
          currentStatus,
          now,
          now,
          submissionId
        );

      if (updates.status === 'submitted' && currentStatus === 'draft') {
        const pageCountRow = this.db
          .prepare('SELECT COUNT(*) AS cnt FROM submission_pages WHERE submission_id = ?')
          .get(submissionId) as { cnt: number };
        this.ensureTaskSlots(String(existing.task_id), Math.max(1, Number(pageCountRow.cnt)));
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    if (actorRole === 'owner' && (updates.status === 'approved' || updates.status === 'finalized')) {
      await this.approveSubmissionByOwner(actorId, submissionId).catch(() => undefined);
    }

    this.logAudit(actorId, 'submission_lifecycle_updated', 'submissions', submissionId, { status: currentStatus }, {
      status: updates.status,
      review_note: updates.review_note ?? null,
    });

    const updated = (await this.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
    if (!updated) throw new Error('Submission not found after lifecycle update.');
    return updated;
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
    const submission = (await this.listSubmissions({ includeHidden: true }, true)).find((item) => item.id === submissionId);
    if (!submission) throw new Error('Submission not found');
    if (submission.is_hidden) throw new Error('Unhide this submission before approving it.');
    const activePages = submission.pages.filter((p) => !p.is_excluded);
    if (!activePages.length) throw new Error('This submission has no active page records to approve.');

    const existingDetail = await this.getTaskDetail(submission.task_id, true);
    if (!existingDetail) throw new Error('Related task not found.');
    const subjectId = existingDetail.subject_id;
    const targetChapterId = options?.chapterId ?? submission.chapter_id ?? existingDetail.chapter_id ?? null;
    const conflictStrategy = options?.conflictStrategy ?? 'fail';

    const existingSlots = existingDetail.selections ?? [];
    let maxSlot = existingSlots.reduce((m, s) => Math.max(m, s.slot_number), 0);
    const maxDisplayRow = this.db
      .prepare('SELECT COALESCE(MAX(display_order), 0) AS max_d FROM notebook_page_selections WHERE subject_id = ? AND COALESCE(is_archived, 0) = 0')
      .get(subjectId) as { max_d: number };
    let maxDisplay = Number(maxDisplayRow?.max_d ?? 0);

    const orderedPages = [...activePages].sort(
      (a, b) => (a.display_position ?? a.page_number) - (b.display_position ?? b.page_number)
    );
    const publishedSelectionIds: string[] = [];
    let fulfilledReservations = 0;
    const now = new Date().toISOString();

    for (const page of orderedPages) {
      const already = this.db
        .prepare('SELECT id FROM notebook_page_selections WHERE selected_submission_page_id = ? AND COALESCE(is_archived, 0) = 0')
        .get(page.id) as { id: string } | undefined;
      if (already) {
        publishedSelectionIds.push(already.id);
        continue;
      }

      const subjectSels = this.db
        .prepare(`SELECT nps.id, nps.notebook_page_number, COALESCE(nps.is_archived, 0) AS is_archived, nps.selected_submission_page_id
                  FROM notebook_page_selections nps
                  JOIN tasks t ON t.id = nps.task_id
                  WHERE COALESCE(nps.subject_id, t.subject_id) = ?`)
        .all(subjectId) as Array<{ id: string; notebook_page_number: number | null; is_archived: number; selected_submission_page_id: string | null }>;
      const activeNumbers = subjectSels
        .filter((s) => !s.is_archived && s.selected_submission_page_id && s.notebook_page_number != null)
        .map((s) => Number(s.notebook_page_number));
      const archivedNumbers = subjectSels
        .filter((s) => s.is_archived && s.notebook_page_number != null)
        .map((s) => Number(s.notebook_page_number));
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
          (s) => !s.is_archived && s.selected_submission_page_id && Number(s.notebook_page_number) === alloc.assignedNumber
        );
        if (conflictStrategy === 'replace' && colliding) {
          const curSel = this.db.prepare('SELECT task_id, slot_number FROM notebook_page_selections WHERE id = ?').get(colliding.id) as { task_id: string; slot_number: number };
          await this.selectNotebookPage(actorId, 'owner', curSel.task_id, curSel.slot_number, {
            submissionPageId: page.id,
            rotationOverride: page.rotation,
            slotStatus: 'selected',
            includeInCompilation: true,
            actionType: 'replace',
            reason: `Replaced existing page on approval`,
          });
          publishedSelectionIds.push(colliding.id);
          continue;
        } else if (conflictStrategy === 'shift') {
          const shifts = computeNonDestructiveShift(
            subjectSels
              .filter((s) => !s.is_archived && s.selected_submission_page_id && s.notebook_page_number != null)
              .map((s) => ({ id: s.id, notebook_page_number: Number(s.notebook_page_number) })),
            [alloc.assignedNumber]
          );
          for (const sh of shifts) {
            this.db
              .prepare('UPDATE notebook_page_selections SET notebook_page_number = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?')
              .run(sh.notebook_page_number, now, sh.id);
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
      this.db
        .prepare('UPDATE notebook_page_selections SET subject_id = ?, chapter_id = ?, display_order = ?, notebook_page_number = ?, is_archived = 0, updated_at = ? WHERE id = ?')
        .run(subjectId, targetChapterId, maxDisplay, alloc.assignedNumber, now, sel.id);

      const matchingRes = activeRes.find((r) => r.notebook_page_number === alloc.assignedNumber);
      if (matchingRes) {
        this.db
          .prepare("UPDATE reserved_page_numbers SET status = 'fulfilled', fulfilled_selection_id = ?, fulfilled_at = ? WHERE id = ?")
          .run(sel.id, now, matchingRes.id);
        fulfilledReservations += 1;
      }
      publishedSelectionIds.push(sel.id);
    }

    if (this.db.prepare('SELECT status FROM submissions WHERE id = ?').get(submissionId)?.status !== 'finalized') {
      this.db
        .prepare("UPDATE submissions SET status = 'approved', chapter_id = COALESCE(?, chapter_id), reviewed_by = ?, reviewed_at = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?")
        .run(targetChapterId, actorId, now, now, submissionId);
    }

    const task = await this.getTaskDetail(submission.task_id, true);
    if (!task) throw new Error('Task not found after approval.');
    const finalisation = checkTaskFinalisationEligibility(task.selections ?? []);
    const finalised = finalisation.canFinalise;
    await this.finaliseTaskByOwner(actorId, task.id, finalised);
    return { taskId: task.id, finalised, publishedSelectionIds, fulfilledReservations };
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
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(submissionId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('Submission not found');

    this.db
      .prepare('UPDATE submissions SET is_hidden = ?, hidden_reason = ? WHERE id = ?')
      .run(updates.is_hidden ? 1 : 0, updates.hidden_reason?.trim() || null, submissionId);

    this.logAudit(
      actorId,
      updates.is_hidden ? 'submission_hidden' : 'submission_restored',
      'submissions',
      submissionId,
      { is_hidden: Boolean(existing.is_hidden) },
      { is_hidden: updates.is_hidden, hidden_reason: updates.hidden_reason ?? null }
    );

    const all = await this.listSubmissions({ includeHidden: true }, true);
    const updated = all.find((s) => s.id === submissionId);
    if (!updated) throw new Error('Submission not found after update');
    return updated;
  }

  async deleteSubmissionByOwner(actorId: string, submissionId: string, reason?: string): Promise<void> {
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(submissionId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('Submission not found');

    const pages = this.db
      .prepare('SELECT storage_path FROM submission_pages WHERE submission_id = ?')
      .all(submissionId) as Array<{ storage_path: string }>;

    this.db.prepare('DELETE FROM submissions WHERE id = ?').run(submissionId);

    for (const p of pages) {
      await this.storage.deleteObject('notebook-pages', p.storage_path).catch(() => {});
    }

    this.logAudit(
      actorId,
      'submission_deleted',
      'submissions',
      submissionId,
      { task_id: existing.task_id, contributor_id: existing.contributor_id },
      null,
      reason?.trim() || 'Removed by owner'
    );
  }

  async permanentlyDeleteSubmissionsByOwner(actorId: string, submissionIds: string[], reason?: string): Promise<number> {
    const uniqueIds = [...new Set(submissionIds)];
    for (const submissionId of uniqueIds) await this.deleteSubmissionByOwner(actorId, submissionId, reason);
    return uniqueIds.length;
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
    this.ensureTaskSlots(taskId, slotNumber);

    const current = this.db
      .prepare('SELECT * FROM notebook_page_selections WHERE task_id = ? AND slot_number = ?')
      .get(taskId, slotNumber) as Record<string, unknown>;

    const selectionId = String(current.id);
    const prevPageId = current.selected_submission_page_id
      ? String(current.selected_submission_page_id)
      : null;
    const prevRotation = Number(current.rotation_override);

    // Students may record an explicit page replacement suggestion into version history,
    // while only the owner mutates the compiled selection.
    if (actorRole !== 'owner') {
      if (!input.submissionPageId) {
        throw new Error('Select a replacement page to suggest.');
      }
      this.db
        .prepare(
          `INSERT INTO page_version_history
           (id, selection_id, task_id, slot_number, previous_submission_page_id, new_submission_page_id, previous_rotation, new_rotation, action_type, changed_by, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'student_suggestion', ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          selectionId,
          taskId,
          slotNumber,
          prevPageId,
          input.submissionPageId,
          prevRotation,
          prevRotation,
          actorId,
          input.reason?.trim() || 'Suggested clearer alternative page for review',
          new Date().toISOString()
        );

      const detail = await this.getTaskDetail(taskId, false);
      const slot = detail?.selections?.find((s) => s.slot_number === slotNumber);
      if (!slot) throw new Error('Slot not found');
      return slot;
    }

    const now = new Date().toISOString();
    const nextPageId =
      input.submissionPageId !== undefined ? input.submissionPageId : prevPageId;
    const nextRotation =
      input.rotationOverride !== undefined
        ? normalizeRotation(input.rotationOverride)
        : prevRotation;
    const nextInclude =
      input.includeInCompilation !== undefined
        ? input.includeInCompilation
          ? 1
          : 0
        : Number(current.include_in_compilation);

    let nextStatus: PageSlotStatus = input.slotStatus ?? (current.slot_status as PageSlotStatus);
    if (!input.slotStatus) {
      if (!nextInclude) {
        nextStatus = 'awaiting_review';
      } else if (nextPageId) {
        nextStatus = 'selected';
      } else {
        nextStatus = 'missing';
      }
    }

    const nextNote = input.note !== undefined ? input.note : (current.note ? String(current.note) : null);

    this.db
      .prepare(
        `UPDATE notebook_page_selections
         SET selected_submission_page_id = ?, rotation_override = ?, slot_status = ?,
             include_in_compilation = ?, selected_by = ?, note = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextPageId, nextRotation, nextStatus, nextInclude, actorId, nextNote, now, selectionId);

    const actionType =
      input.actionType ??
      (nextStatus === 'missing'
        ? 'mark_missing'
        : nextStatus === 'needs_replacement'
          ? 'mark_needs_replacement'
          : !nextInclude
            ? 'remove_from_compilation'
            : prevPageId && nextPageId && prevPageId !== nextPageId
              ? 'replace'
              : prevRotation !== nextRotation && prevPageId === nextPageId
                ? 'rotate'
                : 'select');

    this.db
      .prepare(
        `INSERT INTO page_version_history
         (id, selection_id, task_id, slot_number, previous_submission_page_id, new_submission_page_id, previous_rotation, new_rotation, action_type, changed_by, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        selectionId,
        taskId,
        slotNumber,
        prevPageId,
        nextPageId,
        prevRotation,
        nextRotation,
        actionType,
        actorId,
        input.reason?.trim() || null,
        now
      );

    this.recomputeTaskStatus(taskId);

    this.logAudit(
      actorId,
      `notebook_page_${actionType}`,
      'notebook_page_selections',
      selectionId,
      {
        slot_number: slotNumber,
        selected_submission_page_id: prevPageId,
        rotation_override: prevRotation,
      },
      {
        slot_number: slotNumber,
        selected_submission_page_id: nextPageId,
        rotation_override: nextRotation,
        slot_status: nextStatus,
        include_in_compilation: Boolean(nextInclude),
      },
      input.reason ?? null
    );

    const detail = await this.getTaskDetail(taskId, true);
    const slot = detail?.selections?.find((s) => s.slot_number === slotNumber);
    if (!slot) throw new Error('Slot not found after update');
    return slot;
  }

  async addNotebookSlot(
    actorId: string,
    taskId: string,
    note?: string | null
  ): Promise<NotebookPageSelectionRecord> {
    const row = this.db
      .prepare('SELECT MAX(slot_number) AS max_slot FROM notebook_page_selections WHERE task_id = ?')
      .get(taskId) as { max_slot: number | null };
    const nextSlot = Number(row.max_slot ?? 0) + 1;
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    this.db
      .prepare(
        `INSERT INTO notebook_page_selections
         (id, task_id, slot_number, selected_submission_page_id, rotation_override, slot_status, include_in_compilation, selected_by, note, updated_at)
         VALUES (?, ?, ?, NULL, 0, 'missing', 1, ?, ?, ?)`
      )
      .run(id, taskId, nextSlot, actorId, note?.trim() || 'Missing page slot added by owner', now);

    this.db
      .prepare('UPDATE tasks SET expected_page_count = ?, updated_at = ? WHERE id = ?')
      .run(nextSlot, now, taskId);

    this.recomputeTaskStatus(taskId);
    this.logAudit(actorId, 'notebook_slot_added', 'notebook_page_selections', id, null, {
      task_id: taskId,
      slot_number: nextSlot,
    });

    const detail = await this.getTaskDetail(taskId, true);
    return detail!.selections!.find((s) => s.slot_number === nextSlot)!;
  }

  async reorderNotebookSlots(
    actorId: string,
    taskId: string,
    orderedSelectionIds: string[]
  ): Promise<NotebookPageSelectionRecord[]> {
    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      // Two-pass shift inside a single transaction to satisfy UNIQUE(task_id, slot_number)
      orderedSelectionIds.forEach((selId, idx) => {
        this.db
          .prepare('UPDATE notebook_page_selections SET slot_number = ? WHERE id = ? AND task_id = ?')
          .run(1000 + idx + 1, selId, taskId);
      });
      orderedSelectionIds.forEach((selId, idx) => {
        this.db
          .prepare('UPDATE notebook_page_selections SET slot_number = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ? AND task_id = ?')
          .run(idx + 1, now, selId, taskId);
      });
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    this.logAudit(actorId, 'notebook_slots_reordered', 'tasks', taskId, null, {
      ordered_selection_ids: orderedSelectionIds,
    });

    const detail = await this.getTaskDetail(taskId, true);
    return detail?.selections ?? [];
  }

  async reorderSubjectPages(
    actorId: string,
    subjectId: string,
    orderedSelectionIds: string[]
  ): Promise<string[]> {
    const unique = [...new Set(orderedSelectionIds)];
    this.setMeta(`subject_page_order:${subjectId}`, JSON.stringify(unique));
    const now = new Date().toISOString();
    const stmt = this.db.prepare('UPDATE notebook_page_selections SET display_order = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ?');
    unique.forEach((id, idx) => stmt.run(idx + 1, now, id));
    this.logAudit(actorId, 'subject_pages_reordered', 'subjects', subjectId, null, {
      ordered_selection_ids: unique,
    });
    return unique;
  }

  async moveNotebookSlotToTask(
    actorId: string,
    selectionId: string,
    targetTaskId: string
  ): Promise<NotebookPageSelectionRecord> {
    const row = this.db
      .prepare('SELECT MAX(slot_number) AS max_slot FROM notebook_page_selections WHERE task_id = ?')
      .get(targetTaskId) as { max_slot: number | null };
    const nextSlot = Number(row?.max_slot ?? 0) + 1;
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE notebook_page_selections SET task_id = ?, slot_number = ?, updated_at = ? WHERE id = ?')
      .run(targetTaskId, nextSlot, now, selectionId);
    this.logAudit(actorId, 'notebook_slot_moved', 'notebook_page_selections', selectionId, null, {
      target_task_id: targetTaskId,
      slot_number: nextSlot,
    });
    const detail = await this.getTaskDetail(targetTaskId, true);
    const moved = detail?.selections?.find((s) => s.id === selectionId);
    if (!moved) throw new Error('Moved page slot not found');
    return moved;
  }

  async deleteNotebookSlots(actorId: string, selectionIds: string[]): Promise<number> {
    const unique = [...new Set(selectionIds)].filter(Boolean);
    if (unique.length === 0) return 0;
    const placeholders = unique.map(() => '?').join(',');
    const info = this.db
      .prepare(`DELETE FROM notebook_page_selections WHERE id IN (${placeholders})`)
      .run(...unique) as { changes?: number };
    this.logAudit(actorId, 'notebook_slots_bulk_deleted', 'notebook_page_selections', null, null, {
      selection_ids: unique,
    });
    return Number(info?.changes ?? unique.length);
  }

  async updateNotebookSlotNumber(
    actorId: string,
    taskId: string,
    selectionId: string,
    notebookPageNumber: number | null
  ): Promise<NotebookPageSelectionRecord> {
    const now = new Date().toISOString();
    if (notebookPageNumber !== null) {
      const task = this.db.prepare('SELECT subject_id FROM tasks WHERE id = ?').get(taskId) as { subject_id: string } | undefined;
      if (task) {
        const collision = this.db
          .prepare(`SELECT nps.id FROM notebook_page_selections nps
                    JOIN tasks t ON t.id = nps.task_id
                    WHERE nps.id <> ? AND COALESCE(nps.subject_id, t.subject_id) = ?
                      AND nps.notebook_page_number = ? AND COALESCE(nps.is_archived, 0) = 0
                      AND nps.selected_submission_page_id IS NOT NULL`)
          .get(selectionId, task.subject_id, notebookPageNumber);
        if (collision) {
          throw new Error(`Page #${notebookPageNumber} is already assigned to another page in this subject notebook.`);
        }
        const archived = this.db
          .prepare(`SELECT nps.id FROM notebook_page_selections nps
                    JOIN tasks t ON t.id = nps.task_id
                    WHERE nps.id <> ? AND COALESCE(nps.subject_id, t.subject_id) = ?
                      AND nps.notebook_page_number = ? AND COALESCE(nps.is_archived, 0) = 1`)
          .get(selectionId, task.subject_id, notebookPageNumber);
        if (archived) {
          throw new Error(`Page #${notebookPageNumber} was deleted/archived and cannot be reused.`);
        }
      }
    }
    this.db
      .prepare('UPDATE notebook_page_selections SET notebook_page_number = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ? AND task_id = ?')
      .run(notebookPageNumber, now, selectionId, taskId);
    this.logAudit(actorId, 'notebook_slot_number_updated', 'notebook_page_selections', selectionId, null, {
      task_id: taskId,
      notebook_page_number: notebookPageNumber,
    });
    const detail = await this.getTaskDetail(taskId, true);
    const found = detail?.selections?.find((s) => s.id === selectionId);
    if (!found) throw new Error('Selection slot not found');
    return found;
  }

  async restorePageVersion(
    actorId: string,
    versionHistoryId: string,
    reason?: string | null
  ): Promise<NotebookPageSelectionRecord> {
    const hist = this.db
      .prepare('SELECT * FROM page_version_history WHERE id = ?')
      .get(versionHistoryId) as Record<string, unknown> | undefined;
    if (!hist) throw new Error('Version history record not found');

    const targetPageId = hist.previous_submission_page_id
      ? String(hist.previous_submission_page_id)
      : null;

    return this.selectNotebookPage(
      actorId,
      'owner',
      String(hist.task_id),
      Number(hist.slot_number),
      {
        submissionPageId: targetPageId,
        rotationOverride: Number(hist.previous_rotation),
        slotStatus: targetPageId ? 'selected' : 'missing',
        includeInCompilation: true,
        actionType: 'restore',
        reason: reason?.trim() || 'Restored previous page from version history',
      }
    );
  }

  async createReport(input: {
    taskId: string;
    submissionId: string;
    submissionPageId?: string | null;
    reportedBy: string;
    reasonCategory: ReportCategory;
    details: string;
  }): Promise<ReportRecord> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO reports (id, task_id, submission_id, submission_page_id, reported_by, reason_category, details, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`
      )
      .run(
        id,
        input.taskId,
        input.submissionId,
        input.submissionPageId ?? null,
        input.reportedBy,
        input.reasonCategory,
        input.details.trim(),
        now
      );

    const list = await this.listReports(input.reportedBy, true);
    return list.find((r) => r.id === id)!;
  }

  async listReports(requesterId: string, isOwner: boolean): Promise<ReportRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT r.*, t.title AS task_title, subj.name AS subject_name, st.display_name AS reported_by_name
         FROM reports r
         JOIN tasks t ON t.id = r.task_id
         JOIN subjects subj ON subj.id = t.subject_id
         JOIN students st ON st.id = r.reported_by
         ${isOwner ? '' : 'WHERE r.reported_by = ?'}
         ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC`
      )
      .all(...(isOwner ? [] : [requesterId])) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      task_id: String(r.task_id),
      task_title: String(r.task_title),
      subject_name: String(r.subject_name),
      submission_id: String(r.submission_id),
      submission_page_id: r.submission_page_id ? String(r.submission_page_id) : null,
      reported_by: String(r.reported_by),
      reported_by_name: String(r.reported_by_name),
      reason_category: r.reason_category as ReportCategory,
      details: String(r.details),
      status: r.status as ReportStatus,
      owner_note: r.owner_note ? String(r.owner_note) : null,
      reviewed_by: r.reviewed_by ? String(r.reviewed_by) : null,
      reviewed_at: r.reviewed_at ? String(r.reviewed_at) : null,
      created_at: String(r.created_at),
    }));
  }

  async reviewReportByOwner(
    actorId: string,
    reportId: string,
    updates: { status: ReportStatus; owner_note?: string | null }
  ): Promise<ReportRecord> {
    const existing = this.db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('Report not found');

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE reports SET status = ?, owner_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`
      )
      .run(updates.status, updates.owner_note?.trim() || null, actorId, now, reportId);

    this.logAudit(
      actorId,
      'report_reviewed',
      'reports',
      reportId,
      { status: existing.status },
      { status: updates.status, owner_note: updates.owner_note ?? null }
    );

    const list = await this.listReports(actorId, true);
    return list.find((r) => r.id === reportId)!;
  }

  async buildPdfCompilationPayload(params: {
    pdfType: PdfArchiveType;
    academicDate?: string | null;
    subjectId?: string | null;
  }): Promise<PdfCompilationPayload> {
    const cls = await this.getClassRecord();
    const subjects = await this.listSubjects();
    const subjectMap = new Map(subjects.map((s) => [s.id, s]));

    let tasks: TaskRecord[] = [];
    let title = '';
    let subjectName: string | null = null;
    let academicDate: string | null = null;

    if (params.pdfType === 'daily_combined') {
      academicDate = params.academicDate || getTodayIstDate();
      tasks = await this.listTasks({ academicDate }, true);
      title = `Class 5 Daily Work — ${academicDate}`;
    } else if (params.pdfType === 'subject_notebook') {
      if (!params.subjectId) throw new Error('Subject is required for Subject Notebook PDF.');
      const subj = subjectMap.get(params.subjectId);
      if (!subj) throw new Error('Subject not found.');
      subjectName = subj.name;
      tasks = await this.listTasks({ subjectId: params.subjectId }, true);
      tasks.sort((a, b) => a.academic_date.localeCompare(b.academic_date));
      title = `Class 5 ${subj.short_name} Digital Notebook`;
    } else {
      tasks = await this.listTasks({}, true);
      tasks.sort((a, b) => {
        const sA = subjectMap.get(a.subject_id)?.sort_order ?? 99;
        const sB = subjectMap.get(b.subject_id)?.sort_order ?? 99;
        if (sA !== sB) return sA - sB;
        return a.academic_date.localeCompare(b.academic_date);
      });
      title = 'Complete Class 5 Digital Notebook';
    }

    const versionRow = this.db
      .prepare(
        `SELECT MAX(version_number) AS max_ver FROM daily_pdf_archives
         WHERE pdf_type = ?
           AND COALESCE(academic_date, '') = COALESCE(?, '')
           AND COALESCE(subject_id, '') = COALESCE(?, '')`
      )
      .get(params.pdfType, academicDate, params.subjectId ?? null) as { max_ver: number | null };

    const nextVersionNumber = Number(versionRow.max_ver ?? 0) + 1;

    const entries: PdfCompilationTaskEntry[] = [];
    const warnings: string[] = [];
    let totalSelectedPages = 0;
    let totalMissingPages = 0;

    for (const summaryTask of tasks) {
      const detail = await this.getTaskDetail(summaryTask.id, true);
      if (!detail || !detail.selections) continue;

      const selectedPages: PdfCompilationTaskEntry['pages'] = [];
      const missingSlots: number[] = [];

      for (const slot of detail.selections) {
        if (!slot.include_in_compilation) continue;
        if (!slot.selected_page || slot.slot_status === 'missing') {
          missingSlots.push(slot.slot_number);
          totalMissingPages += 1;
          continue;
        }
        if (slot.slot_status === 'needs_replacement') {
          warnings.push(
            `${detail.subject_short_name} · "${detail.title}" (Page ${slot.slot_number}) is marked "Needs replacement".`
          );
        }
        selectedPages.push({
          selection_id: slot.id,
          slot_number: slot.slot_number,
          slot_status: slot.slot_status,
          rotation: normalizeRotation(slot.rotation_override || slot.selected_page.rotation),
          width: slot.selected_page.width || 1200,
          height: slot.selected_page.height || 1600,
          contributor_name: slot.selected_page.contributor_name || 'Student',
          contributor_roll: slot.selected_page.contributor_roll || '',
          submitted_at: slot.selected_page.submitted_at || detail.created_at,
          signed_url: slot.selected_page.signed_url || '',
          mime_type: slot.selected_page.mime_type,
        });
        totalSelectedPages += 1;
      }

      if (missingSlots.length > 0) {
        warnings.push(
          `${detail.subject_short_name} · "${detail.title}" (${detail.academic_date}) has ${missingSlots.length} missing page slot(s): Page ${missingSlots.join(', ')}.`
        );
      }

      if (selectedPages.length > 0) {
        entries.push({
          task: detail,
          pages: selectedPages,
          missingSlots,
        });
      }
    }

    if (entries.length === 0) {
      warnings.push(
        'No explicitly selected notebook pages were found for this compilation scope. Select pages in the Digital Notebook before publishing.'
      );
    }

    const rawOrder = params.subjectId ? this.getMeta(`subject_page_order:${params.subjectId}`) : null;
    let subjectPageOrder: string[] | undefined;
    if (rawOrder) {
      try { subjectPageOrder = JSON.parse(rawOrder) as string[]; } catch { subjectPageOrder = undefined; }
    }

    return {
      pdfType: params.pdfType,
      title,
      className: cls.name,
      academicDate,
      subjectName,
      nextVersionNumber,
      generatedAtIst: formatIstTimestamp(new Date().toISOString()),
      entries,
      subject_page_order: subjectPageOrder,
      warnings,
      totalSelectedPages,
      totalMissingPages,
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
    const cls = await this.getClassRecord();
    const versionRow = this.db
      .prepare(
        `SELECT MAX(version_number) AS max_ver FROM daily_pdf_archives
         WHERE pdf_type = ?
           AND COALESCE(academic_date, '') = COALESCE(?, '')
           AND COALESCE(subject_id, '') = COALESCE(?, '')`
      )
      .get(input.pdfType, input.academicDate ?? null, input.subjectId ?? null) as { max_ver: number | null };

    const versionNumber = Number(versionRow.max_ver ?? 0) + 1;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const safeSlug = `${input.pdfType}_v${versionNumber}_${id.slice(0, 8)}.pdf`;
    const storagePath = `class5/${safeSlug}`;

    await this.storage.uploadObject('pdf-archives', storagePath, input.pdfBuffer, 'application/pdf');

    // Keep previous versions accessible in archive status
    this.db
      .prepare(
        `UPDATE daily_pdf_archives
         SET status = 'archived'
         WHERE pdf_type = ?
           AND COALESCE(academic_date, '') = COALESCE(?, '')
           AND COALESCE(subject_id, '') = COALESCE(?, '')
           AND status = 'published'`
      )
      .run(input.pdfType, input.academicDate ?? null, input.subjectId ?? null);

    this.db
      .prepare(
        `INSERT INTO daily_pdf_archives
         (id, class_id, pdf_type, subject_id, academic_date, title, version_number, status, storage_bucket, storage_path, file_size_bytes, page_count, task_count, missing_pages_count, generation_warnings, generated_by, published_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'published', 'pdf-archives', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        cls.id,
        input.pdfType,
        input.subjectId ?? null,
        input.academicDate ?? null,
        input.title.trim(),
        versionNumber,
        storagePath,
        input.pdfBuffer.length,
        input.pageCount,
        input.taskCount,
        input.missingPagesCount,
        JSON.stringify(input.generationWarnings),
        input.actorId,
        now,
        now
      );

    this.logAudit(input.actorId, 'pdf_published', 'daily_pdf_archives', id, null, {
      title: input.title,
      pdf_type: input.pdfType,
      version_number: versionNumber,
      page_count: input.pageCount,
    });

    const list = await this.listPdfArchives(true);
    return list.find((a) => a.id === id)!;
  }

  async listPdfArchives(isOwner: boolean): Promise<PdfArchiveRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT a.*, subj.name AS subject_name, st.display_name AS generated_by_name
         FROM daily_pdf_archives a
         LEFT JOIN subjects subj ON subj.id = a.subject_id
         JOIN students st ON st.id = a.generated_by
         ${isOwner ? '' : "WHERE a.status IN ('published', 'archived')"}
         ORDER BY a.published_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    return Promise.all(
      rows.map(async (r) => {
        let warnings: string[] = [];
        try {
          warnings = JSON.parse(String(r.generation_warnings || '[]'));
        } catch {
          warnings = [];
        }
        return {
          id: String(r.id),
          class_id: String(r.class_id),
          pdf_type: r.pdf_type as PdfArchiveType,
          subject_id: r.subject_id ? String(r.subject_id) : null,
          subject_name: r.subject_name ? String(r.subject_name) : null,
          academic_date: r.academic_date ? String(r.academic_date) : null,
          title: String(r.title),
          version_number: Number(r.version_number),
          status: r.status as PdfArchiveStatus,
          storage_bucket: String(r.storage_bucket),
          storage_path: String(r.storage_path),
          file_size_bytes: Number(r.file_size_bytes),
          page_count: Number(r.page_count),
          task_count: Number(r.task_count),
          missing_pages_count: Number(r.missing_pages_count),
          generation_warnings: warnings,
          generated_by: String(r.generated_by),
          generated_by_name: String(r.generated_by_name),
          published_at: String(r.published_at),
          created_at: String(r.created_at),
          signed_url: await this.storage.getSignedUrl('pdf-archives', String(r.storage_path), 3600),
        };
      })
    );
  }

  async updatePdfArchiveStatus(
    actorId: string,
    archiveId: string,
    status: PdfArchiveStatus
  ): Promise<PdfArchiveRecord> {
    const existing = this.db.prepare('SELECT * FROM daily_pdf_archives WHERE id = ?').get(archiveId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('PDF archive not found');

    this.db.prepare('UPDATE daily_pdf_archives SET status = ? WHERE id = ?').run(status, archiveId);
    this.logAudit(
      actorId,
      'pdf_status_updated',
      'daily_pdf_archives',
      archiveId,
      { status: existing.status },
      { status }
    );

    const list = await this.listPdfArchives(true);
    return list.find((a) => a.id === archiveId)!;
  }

  private ensureFeedbackTable() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS student_feedback (
        id TEXT PRIMARY KEY,
        student_id TEXT NOT NULL,
        category TEXT NOT NULL,
        subject_id TEXT,
        rating INTEGER NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        owner_reply TEXT,
        reviewed_by TEXT,
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  async createFeedback(input: {
    studentId: string;
    category: FeedbackCategory;
    subjectId?: string | null;
    rating: number;
    message: string;
  }): Promise<FeedbackRecord> {
    this.ensureFeedbackTable();
    const student = await this.getStudentById(input.studentId);
    if (!student) throw new Error('Student not found');
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const rating = Math.max(1, Math.min(5, Math.round(input.rating || 5)));
    this.db
      .prepare(
        `INSERT INTO student_feedback (id, student_id, category, subject_id, rating, message, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`
      )
      .run(id, input.studentId, input.category, input.subjectId ?? null, rating, input.message.trim(), now);
    this.logAudit(input.studentId, 'student_feedback_submitted', 'student_feedback', id, null, {
      category: input.category,
      rating,
    });
    return {
      id,
      student_id: input.studentId,
      student_name: student.display_name,
      student_roll: student.roll_number,
      category: input.category,
      subject_id: input.subjectId ?? null,
      rating,
      message: input.message.trim(),
      status: 'open',
      owner_reply: null,
      reviewed_by: null,
      reviewed_at: null,
      created_at: now,
    };
  }

  async listFeedback(requesterId: string, isOwner: boolean): Promise<FeedbackRecord[]> {
    this.ensureFeedbackTable();
    const rows = (
      isOwner
        ? this.db
            .prepare(
              `SELECT f.*, st.display_name AS student_name, st.roll_number AS student_roll
               FROM student_feedback f
               JOIN students st ON st.id = f.student_id
               ORDER BY f.created_at DESC`
            )
            .all()
        : this.db
            .prepare(
              `SELECT f.*, st.display_name AS student_name, st.roll_number AS student_roll
               FROM student_feedback f
               JOIN students st ON st.id = f.student_id
               WHERE f.student_id = ?
               ORDER BY f.created_at DESC`
            )
            .all(requesterId)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      student_id: String(r.student_id),
      student_name: String(r.student_name ?? 'Student'),
      student_roll: String(r.student_roll ?? ''),
      category: r.category as FeedbackCategory,
      subject_id: r.subject_id ? String(r.subject_id) : null,
      rating: Number(r.rating ?? 5),
      message: String(r.message ?? ''),
      status: r.status as FeedbackStatus,
      owner_reply: r.owner_reply ? String(r.owner_reply) : null,
      reviewed_by: r.reviewed_by ? String(r.reviewed_by) : null,
      reviewed_at: r.reviewed_at ? String(r.reviewed_at) : null,
      created_at: String(r.created_at),
    }));
  }

  async reviewFeedbackByOwner(
    actorId: string,
    feedbackId: string,
    updates: { status: FeedbackStatus; owner_reply?: string | null }
  ): Promise<FeedbackRecord> {
    this.ensureFeedbackTable();
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE student_feedback SET status = ?, owner_reply = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?')
      .run(updates.status, updates.owner_reply?.trim() || null, actorId, now, feedbackId);
    this.logAudit(actorId, 'student_feedback_reviewed', 'student_feedback', feedbackId, null, {
      status: updates.status,
    });
    const list = await this.listFeedback(actorId, true);
    const updated = list.find((f) => f.id === feedbackId);
    if (!updated) throw new Error('Feedback entry not found');
    return updated;
  }

  private ensureScoreboardTable() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS student_scores (
        student_id TEXT PRIMARY KEY,
        display_alias TEXT,
        score_points INTEGER NOT NULL DEFAULT 0,
        badge_title TEXT,
        admin_note TEXT,
        updated_by TEXT,
        updated_at TEXT NOT NULL
      );
    `);
  }

  private async buildScoreboardEntries(): Promise<AdminScoreboardEntry[]> {
    this.ensureScoreboardTable();
    const students = this.db
      .prepare(
        `SELECT id, display_name, roll_number, profile_photo_path, status, updated_at
         FROM students
         WHERE status = 'approved' AND roll_number NOT LIKE 'REMOVED-%'`
      )
      .all() as Array<Record<string, unknown>>;

    const scoreRows = this.db.prepare('SELECT * FROM student_scores').all() as Array<Record<string, unknown>>;
    const scoreMap = new Map<string, Record<string, unknown>>();
    for (const r of scoreRows) scoreMap.set(String(r.student_id), r);

    const subStats = this.db
      .prepare(
        `SELECT s.contributor_id,
                COUNT(DISTINCT s.id) AS sub_count,
                COUNT(DISTINCT CASE WHEN COALESCE(sp.is_excluded, 0) = 0 THEN sp.id END) AS page_count
         FROM submissions s
         LEFT JOIN submission_pages sp ON sp.submission_id = s.id
         WHERE s.is_hidden = 0 AND s.status IN ('approved', 'finalized')
         GROUP BY s.contributor_id`
      )
      .all() as Array<{ contributor_id: string; sub_count: number; page_count: number }>;

    const countMap = new Map<string, { subs: number; pages: number }>();
    for (const row of subStats) {
      countMap.set(String(row.contributor_id), {
        subs: Number(row.sub_count ?? 0),
        pages: Number(row.page_count ?? 0),
      });
    }

    const entries = await Promise.all(
      students.map(async (st) => {
        const id = String(st.id);
        const sRow = scoreMap.get(id);
        const counts = countMap.get(id) ?? { subs: 0, pages: 0 };
        const points = sRow ? Number(sRow.score_points ?? 0) : counts.pages * 10;
        const alias = sRow?.display_alias ? String(sRow.display_alias).trim() : null;
        const publicName = alias || String(st.display_name);
        const photoPath = st.profile_photo_path ? String(st.profile_photo_path) : null;
        const photoUrl = photoPath
          ? await this.storage.getSignedUrl('student-avatars', photoPath, 3600).catch(() => null)
          : null;
        return {
          rank: 0,
          student_id: id,
          public_name: publicName,
          score_points: points,
          approved_pages_count: counts.pages,
          approved_submissions_count: counts.subs,
          badge_title: sRow?.badge_title ? String(sRow.badge_title) : null,
          profile_photo_url: photoUrl,
          updated_at: sRow?.updated_at ? String(sRow.updated_at) : String(st.updated_at),
          display_name: String(st.display_name),
          roll_number: String(st.roll_number),
          display_alias: alias,
          admin_note: sRow?.admin_note ? String(sRow.admin_note) : null,
          status: st.status as AccountStatus,
        } satisfies AdminScoreboardEntry;
      })
    );

    entries.sort((a, b) => {
      if (b.score_points !== a.score_points) return b.score_points - a.score_points;
      if (b.approved_pages_count !== a.approved_pages_count) return b.approved_pages_count - a.approved_pages_count;
      return a.public_name.localeCompare(b.public_name);
    });

    return entries.map((e, idx) => ({ ...e, rank: idx + 1 }));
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
    this.ensureScoreboardTable();
    const st = await this.getStudentById(studentId);
    if (!st) throw new Error('Student not found');
    const prev = this.db.prepare('SELECT * FROM student_scores WHERE student_id = ?').get(studentId) as
      | Record<string, unknown>
      | undefined;
    const now = new Date().toISOString();
    const nextAlias =
      updates.display_alias !== undefined
        ? updates.display_alias?.trim() || null
        : prev?.display_alias
          ? String(prev.display_alias)
          : null;
    const nextPoints =
      updates.score_points !== undefined
        ? Math.max(0, Math.trunc(updates.score_points))
        : prev
          ? Number(prev.score_points ?? 0)
          : 0;
    const nextBadge =
      updates.badge_title !== undefined
        ? updates.badge_title?.trim() || null
        : prev?.badge_title
          ? String(prev.badge_title)
          : null;
    const nextNote =
      updates.admin_note !== undefined
        ? updates.admin_note?.trim() || null
        : prev?.admin_note
          ? String(prev.admin_note)
          : null;

    this.db
      .prepare(
        `INSERT INTO student_scores (student_id, display_alias, score_points, badge_title, admin_note, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(student_id) DO UPDATE SET
           display_alias = excluded.display_alias,
           score_points = excluded.score_points,
           badge_title = excluded.badge_title,
           admin_note = excluded.admin_note,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(studentId, nextAlias, nextPoints, nextBadge, nextNote, actorId, now);

    this.logAudit(actorId, 'student_score_updated', 'student_scores', studentId, prev ?? null, updates as Record<string, unknown>);
    const all = await this.listAdminScoreboard();
    return all.find((e) => e.student_id === studentId)!;
  }

  async listAuditLogs(limit: number = 100, offset: number = 0): Promise<AuditLogRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT l.*, st.display_name AS actor_name, st.role AS actor_role
         FROM audit_logs l
         JOIN students st ON st.id = l.actor_id
         ORDER BY l.created_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(Math.max(1, Math.min(300, limit)), Math.max(0, Math.trunc(offset))) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      actor_id: String(r.actor_id),
      actor_name: String(r.actor_name),
      actor_role: r.actor_role as 'owner' | 'student',
      action: String(r.action),
      entity_type: String(r.entity_type),
      entity_id: r.entity_id ? String(r.entity_id) : null,
      previous_value: r.previous_value ? JSON.parse(String(r.previous_value)) : null,
      new_value: r.new_value ? JSON.parse(String(r.new_value)) : null,
      note: r.note ? String(r.note) : null,
      created_at: String(r.created_at),
    }));
  }

  async getLiveAppConfig(): Promise<Record<string, unknown> | null> {
    const row = this.db.prepare("SELECT value FROM app_meta WHERE key = 'live_app_config'").get() as
      | { value: string }
      | undefined;
    if (!row?.value) return null;
    try {
      return JSON.parse(row.value) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  async saveLiveAppConfig(actorId: string, config: Record<string, unknown>): Promise<Record<string, unknown>> {
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO app_meta (key, value, updated_at) VALUES ('live_app_config', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
      )
      .run(JSON.stringify(config), now);
    this.logAudit(
      actorId,
      'app_config_updated',
      'app_config',
      '00000000-0000-0000-0000-000000000001',
      null,
      config
    );
    return config;
  }
}
