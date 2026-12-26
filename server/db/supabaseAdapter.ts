import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@supabase/supabase-js';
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
import type { PrivateStorageService } from '../storage.ts';
import type {
  ClassworkRepository,
  CreateSubmissionInput,
  CreateSubmissionPageInput,
  CreateTaskInput,
  SubmissionFilterOptions,
  TaskFilterOptions,
} from './types.ts';
import { toSubmissionPageInsertRow, validateSubmissionPages } from './submissionPageValidation.ts';

function syntheticStudentEmail(rollNumber: string): string {
  const safe = rollNumber.toLowerCase().replace(/[^a-z0-9]/g, '');
  return `roll-${safe}@class5.classwork.local`;
}

export class SupabaseClassworkRepository implements ClassworkRepository {
  private readonly admin: SupabaseClient;
  private readonly anon: SupabaseClient;
  private readonly storage: PrivateStorageService;
  private legacyColsPromise: Promise<{
    selectionLegacyCols: boolean;
    pdfLegacyCols: boolean;
    reportLegacyCols: boolean;
    studentIsOwner: boolean;
    taskMergedInto: boolean;
    auditOldValue: boolean;
    historyChangedAt: boolean;
    submissionLifecycleCols: boolean;
    pagePositionCols: boolean;
    selectionNumberCols: boolean;
    chaptersTable: boolean;
    reservedPagesTable: boolean;
    pageFileHash: boolean;
    selectionSubjectCols: boolean;
  }> | null = null;

  constructor(
    supabaseUrl: string,
    supabaseAnonKey: string,
    supabaseServiceRoleKey: string,
    storage: PrivateStorageService
  ) {
    this.admin = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    this.anon = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    this.storage = storage;
  }

  private async getLegacyCols() {
    if (!this.legacyColsPromise) {
      this.legacyColsPromise = (async () => {
        const hasCol = async (table: string, col: string) => {
          const { error } = await this.admin.from(table).select(col).limit(1);
          return !error;
        };
        const [
          selectionLegacyCols,
          pdfLegacyCols,
          reportLegacyCols,
          studentIsOwner,
          taskMergedInto,
          auditOldValue,
          historyChangedAt,
          submissionLifecycleCols,
          pagePositionCols,
          selectionNumberCols,
          chaptersTable,
          reservedPagesTable,
          pageFileHash,
          selectionSubjectCols,
        ] = await Promise.all([
          hasCol('notebook_page_selections', 'page_number'),
          hasCol('daily_pdf_archives', 'version'),
          hasCol('reports', 'reporter_id'),
          hasCol('students', 'is_owner'),
          hasCol('tasks', 'merged_into'),
          hasCol('audit_logs', 'old_value'),
          hasCol('page_version_history', 'changed_at'),
          hasCol('submissions', 'status'),
          hasCol('submission_pages', 'display_position'),
          hasCol('notebook_page_selections', 'notebook_page_number'),
          hasCol('chapters', 'id'),
          hasCol('reserved_page_numbers', 'id'),
          hasCol('submission_pages', 'file_hash'),
          hasCol('notebook_page_selections', 'is_archived'),
        ]);
        return {
          selectionLegacyCols,
          pdfLegacyCols,
          reportLegacyCols,
          studentIsOwner,
          taskMergedInto,
          auditOldValue,
          historyChangedAt,
          submissionLifecycleCols,
          pagePositionCols,
          selectionNumberCols,
          chaptersTable,
          reservedPagesTable,
          pageFileHash,
          selectionSubjectCols,
        };
      })();
    }
    return this.legacyColsPromise;
  }

  private async checkedWrite(
    operation: () => PromiseLike<{ error: { message: string } | null }>,
    description: string
  ): Promise<void> {
    const { error } = await operation();
    if (error) throw new Error(`${description}: ${error.message}`);
  }

  private async getSignedUrlIfPresent(
    bucket: 'notebook-pages' | 'pdf-archives',
    storagePath: string
  ): Promise<string> {
    try {
      return await this.storage.getSignedUrl(bucket, storagePath, 3600);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Legacy uploads can leave database metadata behind after their Storage
      // object was removed or was never migrated. Keep listings available while
      // rendering that attachment as unavailable.
      if (/\bobject not found\b/i.test(message)) {
        console.warn(`[storage] Missing ${bucket} object referenced by a record; continuing without its signed URL.`);
        return '';
      }
      throw error;
    }
  }

  private async logAudit(
    actorId: string,
    action: string,
    entityType: string,
    entityId: string | null,
    previousValue: Record<string, unknown> | null,
    newValue: Record<string, unknown> | null,
    note?: string | null
  ): Promise<void> {
    const { data: actor, error: actorError } = await this.admin
      .from('students')
      .select('class_id')
      .eq('id', actorId)
      .maybeSingle();
    if (actorError) throw new Error(`Unable to resolve audit actor class: ${actorError.message}`);
    if (!actor?.class_id) throw new Error('Cannot write audit event: actor has no class scope.');
    const legacy = await this.getLegacyCols();
    const auditRow: Record<string, unknown> = {
      actor_id: actorId,
      class_id: actor.class_id,
      action,
      entity_type: entityType,
      entity_id: entityId,
      previous_value: previousValue,
      new_value: newValue,
      note: note ?? null,
    };
    if (legacy.auditOldValue) {
      auditRow.old_value = previousValue;
    }
    const { error: auditError } = await this.admin.from('audit_logs').insert(auditRow);
    if (auditError) throw new Error(`Unable to write audit event: ${auditError.message}`);
  }

  async verifySchemaReady(): Promise<{ ok: boolean; reason?: string }> {
    const probes: Array<{ table: string; columns: string }> = [
      { table: 'classes', columns: 'id, name, invite_code, academic_year, timezone' },
      { table: 'students', columns: 'id, auth_user_id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status' },
      { table: 'subjects', columns: 'id, class_id, name, short_name, code, sort_order, is_active' },
      { table: 'tasks', columns: 'id, class_id, subject_id, academic_date, title, chapter, exercise, page_numbers, question_numbers, instructions, status, expected_page_count, created_by, finalised_by, finalised_at, merged_into_task_id, created_at, updated_at' },
      { table: 'submissions', columns: 'id, task_id, contributor_id, academic_date, notes, confirmation_checked, is_hidden, hidden_reason, submitted_at' },
      { table: 'submission_pages', columns: 'id, submission_id, page_number, storage_bucket, storage_path, original_filename, mime_type, file_size, file_size_bytes, width, height, rotation, created_at' },
      { table: 'notebook_page_selections', columns: 'id, task_id, slot_number, selected_submission_page_id, rotation_override, slot_status, include_in_compilation, selected_by, note, updated_at' },
      { table: 'page_version_history', columns: 'id, selection_id, task_id, slot_number, previous_submission_page_id, new_submission_page_id, previous_rotation, new_rotation, action_type, changed_by, reason, created_at' },
      { table: 'reports', columns: 'id, task_id, submission_id, submission_page_id, reported_by, reason_category, details, status, owner_note, reviewed_by, reviewed_at, created_at' },
      { table: 'daily_pdf_archives', columns: 'id, class_id, pdf_type, subject_id, academic_date, title, version_number, status, storage_bucket, storage_path, file_size_bytes, page_count, task_count, missing_pages_count, generation_warnings, generated_by, published_at, created_at' },
      { table: 'audit_logs', columns: 'id, actor_id, class_id, action, entity_type, entity_id, previous_value, new_value, note, created_at' },
    ];

    const timeoutPromise = new Promise<{ ok: boolean; reason: string }>((resolve) =>
      setTimeout(() => resolve({ ok: false, reason: 'Database connection check timed out (10000ms).' }), 10000)
    );

    const checkPromise = (async () => {
      try {
        const results = await Promise.all(
          probes.map(async (probe) => {
            const { error } = await this.admin.from(probe.table).select(probe.columns).limit(1);
            if (error) {
              return `Supabase table "${probe.table}" is missing required columns (${error.message}). Run the required migrations in supabase/migrations in order.`;
            }
            return null;
          })
        );
        const failedReason = results.find(Boolean);
        if (failedReason) {
          return { ok: false, reason: failedReason };
        }

        const { data: clsRows } = await this.admin.from('classes').select('id').limit(1);
        if (!clsRows || clsRows.length === 0) {
          return {
            ok: false,
            reason: 'Class 5E seed row not found in Supabase. Run supabase/migrations/0001_initial_schema.sql in Supabase SQL Editor.',
          };
        }
        return { ok: true };
      } catch (err: any) {
        return { ok: false, reason: err?.message || 'Database query failed' };
      }
    })();

    return Promise.race([checkPromise, timeoutPromise]);
  }

  private async upsertSupabaseAuthUser(
    email: string,
    password: string,
    metadata: Record<string, unknown>,
    updateExistingPassword = true
  ): Promise<string> {
    const normalizedEmail = email.trim().toLowerCase();
    const { data: created, error: createErr } = await this.admin.auth.admin.createUser({
      email: normalizedEmail,
      password,
      email_confirm: true,
      user_metadata: metadata,
    });

    if (!createErr && created?.user) {
      return created.user.id;
    }

    const errMsg = (createErr?.message || '').toLowerCase();
    if (errMsg.includes('already') || errMsg.includes('exists') || errMsg.includes('registered')) {
      const { data: listed, error: listErr } = await this.admin.auth.admin.listUsers({
        page: 1,
        perPage: 1000,
      });
      if (listErr) {
        throw new Error(`Unable to look up existing auth account: ${listErr.message}`);
      }
      const existing = (listed?.users || []).find(
        (u) => (u.email || '').trim().toLowerCase() === normalizedEmail
      );
      if (!existing) {
        throw new Error(createErr?.message || 'Auth user already exists but could not be located.');
      }

      if (!updateExistingPassword) {
        return existing.id;
      }

      const { error: updateErr } = await this.admin.auth.admin.updateUserById(existing.id, {
        password,
        email_confirm: true,
        user_metadata: metadata,
      });
      if (updateErr) {
        throw new Error(`Failed to reset existing auth account password: ${updateErr.message}`);
      }
      return existing.id;
    }

    throw new Error(createErr?.message || 'Failed to provision Supabase auth user');
  }

  async syncEnvOwnerIfConfigured(): Promise<void> {
    const cls = await this.getClassRecord();
    const now = new Date().toISOString();
    const configuredInvite = process.env.CLASS_INVITE_CODE?.trim() || 'KVS5E-NX26';

    if (cls.name !== 'Class 5E' || (process.env.CLASS_INVITE_CODE?.trim() && cls.invite_code !== configuredInvite)) {
      await this.checkedWrite(() => this.admin
        .from('classes')
        .update({ name: 'Class 5E', invite_code: configuredInvite, updated_at: now })
        .eq('id', cls.id), 'Unable to update class settings');
    }

    const ownerPassword = process.env.OWNER_INITIAL_PASSWORD?.trim();
    if (!ownerPassword) return;

    const ownerEmail = (process.env.OWNER_EMAIL?.trim() || 'owner@example.invalid').toLowerCase();
    const displayName = process.env.OWNER_DISPLAY_NAME?.trim() || 'Nishant singh';

    const authUserId = await this.upsertSupabaseAuthUser(
      ownerEmail,
      ownerPassword,
      { display_name: displayName, role: 'owner' },
      false
    );

    const { data: existingOwner } = await this.admin
      .from('students')
      .select('id, email')
      .eq('role', 'owner')
      .limit(1)
      .maybeSingle();

    if (existingOwner) {
      if ((existingOwner.email || '').toLowerCase() !== ownerEmail) {
        await this.checkedWrite(() => this.admin
          .from('students')
          .update({ email: null, updated_at: now })
          .ilike('email', ownerEmail)
          .neq('id', existingOwner.id), 'Unable to normalize owner email');
      }
      await this.checkedWrite(() => this.admin
        .from('students')
        .update({
          auth_user_id: authUserId,
          display_name: displayName,
          email: ownerEmail,
          roll_number: 'OWNER',
          status: 'approved',
          updated_at: now,
        })
        .eq('id', existingOwner.id), 'Unable to update owner profile');
      return;
    }

    const { data: existingByEmail } = await this.admin
      .from('students')
      .select('id')
      .ilike('email', ownerEmail)
      .limit(1)
      .maybeSingle();

    if (existingByEmail) {
      await this.checkedWrite(() => this.admin
        .from('students')
        .update({
          auth_user_id: authUserId,
          display_name: displayName,
          email: ownerEmail,
          roll_number: 'OWNER',
          role: 'owner',
          status: 'approved',
          updated_at: now,
        })
        .eq('id', existingByEmail.id), 'Unable to link owner profile');
    } else {
      await this.checkedWrite(() => this.admin.from('students').insert({
        id: crypto.randomUUID(),
        auth_user_id: authUserId,
        class_id: cls.id,
        display_name: displayName,
        roll_number: 'OWNER',
        email: ownerEmail,
        role: 'owner',
        status: 'approved',
      }), 'Unable to create owner profile');
    }
  }

  async getInfrastructureStatus(): Promise<InfrastructureStatus> {
    const firebaseProjectId = getConfiguredFirebaseProjectId();
    return {
      mode: 'supabase',
      supabaseConfigured: true,
      supabaseSchemaPending: false,
      supabaseSchemaMessage: null,
      firebaseConfigured: Boolean(firebaseProjectId),
      firebaseProjectId,
      missingEnvVars: [],
      ownerBootstrapped: await this.hasOwnerAccount(),
      timezone: 'Asia/Kolkata',
    };
  }

  async getClassRecord(): Promise<ClassRecord> {
    const { data, error } = await this.admin
      .from('classes')
      .select('*')
      .order('created_at', { ascending: true })
      .limit(1)
      .single();
    if (error || !data) {
      throw new Error(
        `Class 5E record not found in Supabase. Run supabase/migrations/0001_initial_schema.sql first. (${error?.message ?? ''})`
      );
    }
    const row = data as Record<string, unknown>;
    return {
      id: String(row.id),
      name: String(row.name || 'Class 5E'),
      description: row.description ? String(row.description) : null,
      invite_code: String(row.invite_code || process.env.CLASS_INVITE_CODE?.trim() || 'KVS5E-NX26'),
      academic_year: String(row.academic_year || '2026-27'),
      timezone: String(row.timezone || 'Asia/Kolkata'),
      created_at: String(row.created_at || new Date().toISOString()),
      updated_at: String(row.updated_at || new Date().toISOString()),
    };
  }

  async updateClassSettings(
    actorId: string,
    updates: { name?: string; description?: string | null; academic_year?: string; invite_code?: string }
  ): Promise<ClassRecord> {
    const prev = await this.getClassRecord();
    const { data, error } = await this.admin
      .from('classes')
      .update({
        description: updates.description !== undefined ? updates.description : prev.description,
        academic_year: updates.academic_year?.trim() || prev.academic_year,
        invite_code: updates.invite_code?.trim() || prev.invite_code,
        updated_at: new Date().toISOString(),
      })
      .eq('id', prev.id)
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to update class settings');

    await this.logAudit(
      actorId,
      'class_settings_updated',
      'classes',
      prev.id,
      { academic_year: prev.academic_year },
      { academic_year: data.academic_year, invite_code_changed: prev.invite_code !== data.invite_code }
    );
    return data as ClassRecord;
  }

  async hasOwnerAccount(): Promise<boolean> {
    const { data } = await this.admin
      .from('students')
      .select('id')
      .eq('role', 'owner')
      .limit(1);
    return Boolean(data && data.length > 0);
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
    const email = input.email.trim().toLowerCase();
    const displayName = input.displayName.trim() || 'Nishant singh';
    const inviteCode = input.inviteCode.trim() || 'KVS5E-NX26';
    const now = new Date().toISOString();

    const authUserId = await this.upsertSupabaseAuthUser(email, input.password, {
      display_name: displayName,
      role: 'owner',
    });

    await this.checkedWrite(() => this.admin
      .from('classes')
      .update({ name: 'Class 5E', invite_code: inviteCode, updated_at: now })
      .eq('id', cls.id), 'Unable to update class invite settings');

    const { data: existingByEmail } = await this.admin
      .from('students')
      .select('id')
      .ilike('email', email)
      .limit(1)
      .maybeSingle();

    let profile: Record<string, unknown> | null = null;
    let profErr: { message?: string } | null = null;

    if (existingByEmail) {
      const updated = await this.admin
        .from('students')
        .update({
          auth_user_id: authUserId,
          display_name: displayName,
          roll_number: 'OWNER',
          email,
          role: 'owner',
          status: 'approved',
          updated_at: now,
        })
        .eq('id', existingByEmail.id)
        .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
        .single();
      profile = (updated.data as Record<string, unknown> | null) ?? null;
      profErr = updated.error;
    } else {
      const inserted = await this.admin
        .from('students')
        .insert({
          id: crypto.randomUUID(),
          auth_user_id: authUserId,
          class_id: cls.id,
          display_name: displayName,
          roll_number: 'OWNER',
          email,
          role: 'owner',
          status: 'approved',
        })
        .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
        .single();
      profile = (inserted.data as Record<string, unknown> | null) ?? null;
      profErr = inserted.error;
    }

    if (profErr || !profile) {
      throw new Error(profErr?.message || 'Failed to create owner profile');
    }

    await this.logAudit(String(profile.id), 'owner_bootstrapped', 'students', String(profile.id), null, {
      display_name: profile.display_name,
      email,
    });
    return profile as unknown as StudentProfile;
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
    if (normalizedRoll === 'OWNER') throw new Error('Roll number "OWNER" is reserved.');

    const { data: dup } = await this.admin
      .from('students')
      .select('id')
      .eq('class_id', cls.id)
      .ilike('roll_number', normalizedRoll)
      .limit(1);
    if (dup && dup.length > 0) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5.`);
    }

    const internalEmail = syntheticStudentEmail(normalizedRoll);
    const { data: authData, error: authErr } = await this.admin.auth.admin.createUser({
      email: internalEmail,
      password: input.password,
      email_confirm: true,
      user_metadata: { display_name: input.displayName.trim(), roll_number: normalizedRoll },
    });
    if (authErr || !authData.user) {
      throw new Error(authErr?.message || 'Failed to create student authentication record');
    }

    const { data: profile, error: profErr } = await this.admin
      .from('students')
      .insert({
        id: crypto.randomUUID(),
        auth_user_id: authData.user.id,
        class_id: cls.id,
        display_name: input.displayName.trim(),
        roll_number: normalizedRoll,
        email: internalEmail,
        contact: input.contact,
        role: 'student',
        status: 'pending',
      })
      .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
      .single();

    if (profErr || !profile) {
      await this.admin.auth.admin.deleteUser(authData.user.id);
      throw new Error(profErr?.message || 'Failed to register student profile');
    }

    return profile as StudentProfile;
  }

  async authenticateUser(identifier: string, password: string): Promise<StudentProfile | null> {
    try {
      const trimmed = identifier.trim();
      const selectCols = 'id, class_id, display_name, roll_number, email, contact, role, status, created_at, updated_at';

      let found: Record<string, unknown> | null = null;
      if (trimmed.includes('@')) {
        const { data } = await this.admin
          .from('students')
          .select(selectCols)
          .ilike('email', trimmed)
          .limit(1)
          .maybeSingle();
        found = (data as Record<string, unknown> | null) ?? null;
      } else {
        const { data } = await this.admin
          .from('students')
          .select(selectCols)
          .ilike('roll_number', trimmed)
          .limit(1)
          .maybeSingle();
        found = (data as Record<string, unknown> | null) ?? null;
      }

      if (!found || !found.email) return null;

      const { data: authRes, error } = await this.anon.auth.signInWithPassword({
        email: String(found.email),
        password,
      });
      if (error || !authRes.user) return null;
      await this.logAudit(String(found.id), 'student_login_succeeded', 'students', String(found.id), null, {
        role: String(found.role),
      });
      return found as unknown as StudentProfile;
    } catch (err) {
      console.error('[Sangrah Supabase authenticateUser Error]:', err);
      return null;
    }
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
    const { data: row, error } = await this.admin
      .from('students')
      .select('id, auth_user_id, email, role')
      .eq('id', userId)
      .maybeSingle();

    if (error || !row || !row.email || !row.auth_user_id) {
      throw new Error('Password login is not linked to this account.');
    }

    const { error: verifyErr } = await this.anon.auth.signInWithPassword({
      email: String(row.email),
      password: currentPassword,
    });
    if (verifyErr) {
      throw new Error('Current password is incorrect.');
    }

    const minLength = row.role === 'owner' ? 8 : 6;
    if (newPassword.length < minLength) {
      throw new Error(`New password must be at least ${minLength} characters long.`);
    }

    const { error: updateErr } = await this.admin.auth.admin.updateUserById(String(row.auth_user_id), {
      password: newPassword,
    });
    if (updateErr) {
      throw new Error(updateErr.message || 'Failed to update password.');
    }

    await this.logAudit(userId, 'password_changed', 'students', userId, null, { role: row.role });
  }

  async findOrLinkFirebaseUser(input: {
    firebaseUid: string;
    email: string | null;
    name: string | null;
  }): Promise<StudentProfile | null> {
    const uid = input.firebaseUid.trim();
    const { data: byUid } = await this.admin
      .from('students')
      .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
      .eq('firebase_uid', uid)
      .limit(1)
      .maybeSingle();
      if (byUid) {
        await this.logAudit(String(byUid.id), 'student_login_succeeded', 'students', String(byUid.id), null, {
          role: String(byUid.role),
          method: 'google',
        });
        return byUid as StudentProfile;
      }

    const normalizedEmail = input.email ? input.email.trim().toLowerCase() : null;
    if (normalizedEmail) {
      const { data: byEmail } = await this.admin
        .from('students')
        .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
        .ilike('email', normalizedEmail)
        .limit(1)
        .maybeSingle();

      if (byEmail) {
        await this.admin
          .from('students')
          .update({ firebase_uid: uid, updated_at: new Date().toISOString() })
          .eq('id', byEmail.id);
        await this.logAudit(String(byEmail.id), 'student_login_succeeded', 'students', String(byEmail.id), null, {
          role: String(byEmail.role),
          method: 'google',
        });
        return byEmail as StudentProfile;
      }

      // Auto-bootstrap sole owner if OWNER_EMAIL matches verified Firebase email and no owner exists yet
      const configuredOwnerEmail = (process.env.OWNER_EMAIL || '').trim().toLowerCase();
      if (configuredOwnerEmail && configuredOwnerEmail === normalizedEmail && !(await this.hasOwnerAccount())) {
        const cls = await this.getClassRecord();
        const ownerName = (process.env.OWNER_DISPLAY_NAME || input.name || 'Archive Owner').trim();
        const { data: created, error } = await this.admin
          .from('students')
          .insert({
            id: crypto.randomUUID(),
            class_id: cls.id,
            firebase_uid: uid,
            display_name: ownerName,
            roll_number: 'OWNER',
            email: normalizedEmail,
            role: 'owner',
            status: 'approved',
          })
          .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
          .single();
        if (!error && created) {
          await this.logAudit(created.id, 'owner_bootstrapped_firebase', 'students', created.id, null, {
            display_name: created.display_name,
            email: normalizedEmail,
          });
          return created as StudentProfile;
        }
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
      throw new Error('Invalid class invite code. Ask the Class 5E archive owner for the current code.');
    }

    const uid = input.firebaseUid.trim();
    const existingByUid = await this.findOrLinkFirebaseUser({
      firebaseUid: uid,
      email: input.email,
      name: input.displayName,
    });
    if (existingByUid) return existingByUid;

    const normalizedRoll = input.rollNumber.trim().toUpperCase();
    if (normalizedRoll === 'OWNER') throw new Error('Roll number "OWNER" is reserved.');

    const { data: dup } = await this.admin
      .from('students')
      .select('id')
      .eq('class_id', cls.id)
      .ilike('roll_number', normalizedRoll)
      .limit(1);
    if (dup && dup.length > 0) {
      throw new Error(`Roll number "${normalizedRoll}" is already registered in Class 5E.`);
    }

    const emailVal = input.email ? input.email.trim().toLowerCase() : syntheticStudentEmail(normalizedRoll);
    const { data: profile, error: profErr } = await this.admin
      .from('students')
      .insert({
        id: crypto.randomUUID(),
        class_id: cls.id,
        firebase_uid: uid,
        display_name: input.displayName.trim(),
        roll_number: normalizedRoll,
        email: emailVal,
        contact: input.contact,
        role: 'student',
        status: 'pending',
      })
      .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
      .single();

    if (profErr || !profile) {
      throw new Error(profErr?.message || 'Failed to register Firebase student profile');
    }

    return profile as StudentProfile;
  }

  async getStudentById(id: string): Promise<StudentProfile | null> {
    const { data } = await this.admin
      .from('students')
      .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
      .eq('id', id)
      .maybeSingle();
    return (data as StudentProfile) || null;
  }

  async listStudents(): Promise<StudentProfile[]> {
    const { data, error } = await this.admin
      .from('students')
      .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
      .order('roll_number', { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []) as StudentProfile[];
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

    if (updates.email && prev.role === 'owner') {
      throw new Error('The owner sign-in email can only be changed through the owner account settings.');
    }
    if (updates.email && updates.email.trim().toLowerCase() !== (prev.email || '').toLowerCase()) {
      const nextEmail = updates.email.trim().toLowerCase();
      const { data: duplicate } = await this.admin.from('students').select('id').ilike('email', nextEmail).neq('id', studentId).limit(1);
      if (duplicate?.length) throw new Error('That email address is already assigned to another student.');
      const { data: authLink, error: authLinkError } = await this.admin
        .from('students')
        .select('auth_user_id, firebase_uid')
        .eq('id', studentId)
        .single();
      if (authLinkError) throw new Error(authLinkError.message);
      if (!authLink?.auth_user_id && authLink?.firebase_uid) {
        throw new Error('A Google sign-in email is controlled by Google. Update the student contact field instead.');
      }
      if (authLink?.auth_user_id) {
        const { error: authEmailError } = await this.admin.auth.admin.updateUserById(String(authLink.auth_user_id), {
          email: nextEmail,
          email_confirm: true,
        });
        if (authEmailError) throw new Error(`Could not update sign-in email: ${authEmailError.message}`);
      }
    }

    const { data, error } = await this.admin
      .from('students')
      .update({
        display_name: updates.display_name?.trim() || prev.display_name,
        roll_number: updates.roll_number?.trim().toUpperCase() || prev.roll_number,
        email: updates.email?.trim().toLowerCase() || prev.email,
        contact: updates.contact === undefined ? prev.contact : updates.contact,
        status: prev.role === 'owner' ? 'approved' : updates.status || prev.status,
        updated_at: new Date().toISOString(),
      })
      .eq('id', studentId)
      .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to update student');

    await this.logAudit(
      actorId,
      prev.status !== data.status ? `student_${data.status}` : 'student_updated',
      'students',
      studentId,
      { display_name: prev.display_name, roll_number: prev.roll_number, email: prev.email, contact: prev.contact, status: prev.status },
      { display_name: data.display_name, roll_number: data.roll_number, email: data.email, contact: data.contact, status: data.status }
    );
    return data as StudentProfile;
  }

  async updateOwnStudentProfile(
    studentId: string,
    updates: { display_name?: string; contact?: string | null; profile_photo_path?: string | null }
  ): Promise<StudentProfile> {
    const prev = await this.getStudentById(studentId);
    if (!prev) throw new Error('Student profile not found');
    const { data, error } = await this.admin
      .from('students')
      .update({
        display_name: updates.display_name?.trim() || prev.display_name,
        contact: updates.contact === undefined ? prev.contact : updates.contact,
        profile_photo_path:
          updates.profile_photo_path === undefined ? prev.profile_photo_path ?? null : updates.profile_photo_path,
        updated_at: new Date().toISOString(),
      })
      .eq('id', studentId)
      .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to update profile');
    await this.logAudit(
      studentId,
      'student_profile_updated',
      'students',
      studentId,
      { display_name: prev.display_name, contact: prev.contact },
      { display_name: data.display_name, contact: data.contact }
    );
    return data as StudentProfile;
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

    const { data: authLink, error: authLinkError } = await this.admin
      .from('students')
      .select('auth_user_id')
      .eq('id', studentId)
      .single();
    if (authLinkError) throw new Error(authLinkError.message);
    if (authLink?.auth_user_id) {
      const { error } = await this.admin.auth.admin.deleteUser(String(authLink.auth_user_id));
      if (error && !/not found|user not found/i.test(error.message)) {
        throw new Error(`Could not revoke the student's sign-in: ${error.message}`);
      }
    }

    if (prev.profile_photo_path) {
      await this.storage.deleteObject('student-avatars', prev.profile_photo_path).catch(() => undefined);
    }

    const removedRoll = `REMOVED-${studentId.replace(/-/g, '').slice(0, 16)}`;
    const { data, error } = await this.admin
      .from('students')
      .update({
        auth_user_id: null,
        firebase_uid: null,
        email: null,
        contact: null,
        profile_photo_path: null,
        display_name: 'Former student',
        roll_number: removedRoll,
        status: 'suspended',
        updated_at: new Date().toISOString(),
      })
      .eq('id', studentId)
      .select('id, class_id, display_name, roll_number, email, contact, profile_photo_path, role, status, created_at, updated_at')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to remove student account');
    await this.logAudit(
      actorId,
      'student_account_removed',
      'students',
      studentId,
      { status: prev.status },
      { status: 'suspended', personal_data: 'anonymized' },
      reason?.trim() || 'Account sign-in revoked and personal profile anonymized; academic history retained.'
    );
    return data as StudentProfile;
  }

  async listSubjects(): Promise<SubjectRecord[]> {
    const cls = await this.getClassRecord();
    const { data, error } = await this.admin
      .from('subjects')
      .select('*')
      .eq('class_id', cls.id)
      .order('sort_order', { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []) as SubjectRecord[];
  }

  async updateSubjectByOwner(
    actorId: string,
    subjectId: string,
    updates: { name?: string; short_name?: string; is_active?: boolean }
  ): Promise<SubjectRecord> {
    const cls = await this.getClassRecord();
    const { data: prev } = await this.admin
      .from('subjects')
      .select('*')
      .eq('id', subjectId)
      .eq('class_id', cls.id)
      .single();
    if (!prev) throw new Error('Subject not found');
    const { data, error } = await this.admin
      .from('subjects')
      .update({
        name: updates.name?.trim() || prev.name,
        short_name: updates.short_name?.trim() || prev.short_name,
        is_active: updates.is_active !== undefined ? updates.is_active : prev.is_active,
      })
      .eq('id', subjectId)
      .eq('class_id', cls.id)
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to update subject');
    await this.logAudit(actorId, 'subject_updated', 'subjects', subjectId, prev, data);
    return data as SubjectRecord;
  }

  async createSubjectByOwner(
    actorId: string,
    input: { name: string; short_name: string; code?: string }
  ): Promise<SubjectRecord> {
    const cls = await this.getClassRecord();
    const name = input.name.trim();
    const shortName = input.short_name.trim() || name.slice(0, 12);
    if (name.length < 2) throw new Error('Subject name must be at least 2 characters.');

    const existing = await this.listSubjects();
    if (existing.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Subject "${name}" already exists.`);
    }
    const maxOrder = existing.reduce((m, s) => Math.max(m, Number(s.sort_order ?? 0)), 0);
    const baseCode = (input.code?.trim() || shortName).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'SUBJ';
    const code = `${baseCode}${existing.length + 1}`.slice(0, 12);

    const { data, error } = await this.admin
      .from('subjects')
      .insert({
        class_id: cls.id,
        name,
        short_name: shortName,
        code,
        sort_order: maxOrder + 1,
        is_active: true,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to create subject');
    await this.logAudit(actorId, 'subject_created', 'subjects', String(data.id), null, data);
    return data as SubjectRecord;
  }

  async getDashboardSummary(selectedDate: string, isOwner: boolean, requesterId?: string): Promise<DashboardSummary> {
    const todayIst = getTodayIstDate();
    const [subjects, allTasks, allSubmissions, allPdfs, reports, students] = await Promise.all([
      this.listSubjects(),
      this.listTasks({}, isOwner),
      this.listSubmissions({ includeHidden: isOwner }, isOwner),
      this.listPdfArchives(isOwner),
      isOwner ? this.listReports('', true) : Promise.resolve([]),
      isOwner ? this.listStudents() : Promise.resolve([]),
    ]);

    const subjectStats = subjects.map((subj) => {
      const subTasks = allTasks.filter((t) => t.subject_id === subj.id);
      return {
        ...subj,
        dateTaskCount: subTasks.filter((t) => t.academic_date === selectedDate).length,
        totalTaskCount: subTasks.length,
        finalisedTaskCount: subTasks.filter((t) => t.status === 'finalised').length,
        missingPagesCount: subTasks.reduce((sum, t) => sum + t.missing_pages_count, 0),
      };
    });

    const dateMap = new Map<string, { task_count: number; submission_count: number }>();
    for (const t of allTasks) {
      const cur = dateMap.get(t.academic_date) ?? { task_count: 0, submission_count: 0 };
      cur.task_count += 1;
      cur.submission_count += t.submission_count;
      dateMap.set(t.academic_date, cur);
    }

    const recentDates = Array.from(dateMap.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 10)
      .map(([academic_date, counts]) => ({ academic_date, ...counts }));

    return {
      selectedDate,
      todayIst,
      subjects: subjectStats,
      todayTaskCount: allTasks.filter((t) => t.academic_date === selectedDate).length,
      pendingReviewCount: allTasks.filter((t) => t.status !== 'finalised').length,
      missingNotebookPagesCount: allTasks.reduce((sum, t) => sum + t.missing_pages_count, 0),
      openReportsCount: reports.filter((r) => r.status === 'open').length,
      pendingStudentsCount: students.filter((s) => s.status === 'pending').length,
      latestSubmissions: (
        isOwner
          ? allSubmissions
          : requesterId
            ? allSubmissions.filter((s) => s.contributor_id === requesterId)
            : []
      ).slice(0, 6),
      recentPdfs: allPdfs.slice(0, 5),
      recentDates,
    };
  }

  async listTasks(filters: TaskFilterOptions, isOwner: boolean): Promise<TaskRecord[]> {
    let query = this.admin
      .from('tasks')
      .select(
        `*,
         subject:subjects(name, short_name, code, sort_order),
         creator:students!tasks_created_by_fkey(display_name),
         submissions(id, contributor_id, is_hidden, submission_pages(id)),
         selections:notebook_page_selections(slot_status, selected_submission_page_id, include_in_compilation)`
      )
      .order('academic_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (!filters.includeMerged) query = query.is('merged_into_task_id', null);
    if (filters.subjectId) query = query.eq('subject_id', filters.subjectId);
    if (filters.academicDate) query = query.eq('academic_date', filters.academicDate);
    if (filters.dateFrom) query = query.gte('academic_date', filters.dateFrom);
    if (filters.dateTo) query = query.lte('academic_date', filters.dateTo);
    if (filters.status) query = query.eq('status', filters.status);

    const { data, error } = await query;
    if (error) throw new Error(error.message);

    let mapped: TaskRecord[] = (data ?? []).map((row: Record<string, unknown>) => {
      const subject = (row.subject as Record<string, unknown>) || {};
      const creator = (row.creator as Record<string, unknown>) || {};
      const subs = ((row.submissions as Array<Record<string, unknown>>) || []).filter(
        (s) => isOwner || !s.is_hidden
      );
      const sels = ((row.selections as Array<Record<string, unknown>>) || []).filter(
        (s) => s.include_in_compilation !== false
      );

      return {
        id: String(row.id),
        class_id: String(row.class_id),
        subject_id: String(row.subject_id),
        subject_name: String(subject.name ?? ''),
        subject_short_name: String(subject.short_name ?? ''),
        subject_code: String(subject.code ?? ''),
        academic_date: String(row.academic_date),
        title: String(row.title),
        chapter: row.chapter ? String(row.chapter) : null,
        exercise: row.exercise ? String(row.exercise) : null,
        page_numbers: row.page_numbers ? String(row.page_numbers) : null,
        question_numbers: row.question_numbers ? String(row.question_numbers) : null,
        instructions: row.instructions ? String(row.instructions) : null,
        status: row.status as TaskStatus,
        expected_page_count: Number(row.expected_page_count ?? 1),
        created_by: String(row.created_by),
        created_by_name: String(creator.display_name ?? 'Student'),
        finalised_by: row.finalised_by ? String(row.finalised_by) : null,
        finalised_at: row.finalised_at ? String(row.finalised_at) : null,
        merged_into_task_id: row.merged_into_task_id ? String(row.merged_into_task_id) : null,
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
        submission_count: subs.length,
        total_pages_uploaded: subs.reduce(
          (sum, s) => sum + (((s.submission_pages as unknown[]) || []).length),
          0
        ),
        selected_pages_count: sels.filter((s) => Boolean(s.selected_submission_page_id)).length,
        missing_pages_count: sels.filter(
          (s) =>
            s.slot_status === 'missing' ||
            s.slot_status === 'needs_replacement' ||
            !s.selected_submission_page_id
        ).length,
      };
    });

    if (filters.contributorId) {
      const subs = await this.listSubmissions({ contributorId: filters.contributorId }, isOwner);
      const taskIds = new Set(subs.map((s) => s.task_id));
      mapped = mapped.filter((t) => taskIds.has(t.id));
    }

    if (filters.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      mapped = mapped.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          (t.chapter ?? '').toLowerCase().includes(q) ||
          (t.exercise ?? '').toLowerCase().includes(q) ||
          t.subject_name.toLowerCase().includes(q) ||
          t.academic_date.includes(q)
      );
    }

    if (filters.subjectId) {
      const orderMap = await this.getSubjectTaskOrderMap();
      const order = orderMap[filters.subjectId];
      if (order?.length) {
        const pos = new Map(order.map((id, idx) => [id, idx]));
        mapped.sort((a, b) => {
          const pa = pos.get(a.id);
          const pb = pos.get(b.id);
          if (pa !== undefined && pb !== undefined) return pa - pb;
          if (pa !== undefined) return -1;
          if (pb !== undefined) return 1;
          return a.academic_date.localeCompare(b.academic_date);
        });
      }
    }

    return mapped;
  }

  private async getSubjectTaskOrderMap(): Promise<Record<string, string[]>> {
    const { data } = await this.admin
      .from('classes')
      .select('settings')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    const settings = (data?.settings as Record<string, unknown>) || {};
    const map = settings.task_order_by_subject;
    return map && typeof map === 'object' ? (map as Record<string, string[]>) : {};
  }

  private async ensureTaskSlots(taskId: string, minSlots: number): Promise<void> {
    const legacy = await this.getLegacyCols();
    const { data, error: readError } = await this.admin
      .from('notebook_page_selections')
      .select('slot_number')
      .eq('task_id', taskId);
    if (readError) throw new Error(`Unable to inspect notebook page slots: ${readError.message}`);
    const existing = new Set((data ?? []).map((d) => Number(d.slot_number)));
    const toInsert = [];
    for (let slot = 1; slot <= minSlots; slot++) {
      if (!existing.has(slot)) {
        const row: Record<string, unknown> = {
          task_id: taskId,
          slot_number: slot,
          slot_status: 'awaiting_review',
          include_in_compilation: true,
        };
        if (legacy.selectionLegacyCols) {
          row.page_number = slot;
          row.status = 'awaiting_review';
        }
        toInsert.push(row);
      }
    }
    if (toInsert.length > 0) {
      const { error } = await this.admin.from('notebook_page_selections').insert(toInsert);
      if (error) throw new Error(`Unable to create notebook page slots: ${error.message}`);
    }
  }

  private async rollbackSubmissionWrite(submissionId: string, storagePaths: string[]): Promise<void> {
    const { error } = await this.admin.from('submissions').delete().eq('id', submissionId);
    if (error) console.error('[submission cleanup] Could not roll back submission metadata:', error);
    await this.storage.deleteObjects('notebook-pages', storagePaths).catch((cleanupError) => {
      console.error('[submission cleanup] Could not remove page objects after metadata insert failed:', cleanupError);
    });
  }

  async getTaskDetail(taskId: string, isOwner: boolean): Promise<TaskRecord | null> {
    const [{ data: tRow, error: tErr }, submissions] = await Promise.all([
      this.admin
        .from('tasks')
        .select('*, subject:subjects(name, short_name, code), creator:students!tasks_created_by_fkey(display_name)')
        .eq('id', taskId)
        .maybeSingle(),
      this.listSubmissions({ taskId, includeHidden: isOwner }, isOwner),
    ]);
    if (tErr || !tRow) return null;

    const maxPages = submissions.reduce((m, s) => Math.max(m, s.pages.length), 0);
    await this.ensureTaskSlots(taskId, Math.max(Number(tRow.expected_page_count ?? 1), maxPages, 1));

    const [{ data: selRows }, { data: histRows }] = await Promise.all([
      this.admin
        .from('notebook_page_selections')
        .select('*, selector:students!notebook_page_selections_selected_by_fkey(display_name)')
        .eq('task_id', taskId)
        .order('slot_number', { ascending: true }),
      this.admin
        .from('page_version_history')
        .select('*, changer:students!page_version_history_changed_by_fkey(display_name)')
        .eq('task_id', taskId)
        .order('created_at', { ascending: false }),
    ]);

    const selList = (selRows ?? []) as Array<Record<string, unknown>>;
    const selectedCount = selList.filter((s) => s.selected_submission_page_id && s.include_in_compilation).length;
    const missingCount = selList.filter((s) => s.slot_status === 'missing').length;
    const subj = (tRow.subject as Record<string, unknown>) || {};
    const creator = (tRow.creator as Record<string, unknown>) || {};
    const totalPagesUploaded = submissions.reduce((sum, s) => sum + s.pages.length, 0);
    const task: TaskRecord = {
      id: String(tRow.id),
      class_id: String(tRow.class_id),
      subject_id: String(tRow.subject_id),
      subject_name: String(subj.name ?? ''),
      subject_short_name: String(subj.short_name ?? ''),
      subject_code: String(subj.code ?? ''),
      academic_date: String(tRow.academic_date),
      title: String(tRow.title),
      chapter: tRow.chapter ? String(tRow.chapter) : null,
      exercise: tRow.exercise ? String(tRow.exercise) : null,
      page_numbers: tRow.page_numbers ? String(tRow.page_numbers) : null,
      question_numbers: tRow.question_numbers ? String(tRow.question_numbers) : null,
      instructions: tRow.instructions ? String(tRow.instructions) : null,
      status: tRow.status as TaskRecord['status'],
      expected_page_count: Number(tRow.expected_page_count ?? 1),
      created_by: String(tRow.created_by),
      created_by_name: String(creator.display_name ?? ''),
      finalised_by: tRow.finalised_by ? String(tRow.finalised_by) : null,
      finalised_at: tRow.finalised_at ? String(tRow.finalised_at) : null,
      merged_into_task_id: tRow.merged_into_task_id ? String(tRow.merged_into_task_id) : null,
      created_at: String(tRow.created_at),
      updated_at: String(tRow.updated_at),
      submission_count: submissions.length,
      total_pages_uploaded: totalPagesUploaded,
      selected_pages_count: selectedCount,
      missing_pages_count: missingCount,
    };

    const pageById = new Map<string, SubmissionPageRecord>();
    for (const sub of submissions) {
      for (const pg of sub.pages) pageById.set(pg.id, pg);
    }

    // Also hydrate any selected pages imported from other tasks/submissions
    const externalPageIds = [
      ...new Set(
        ((selRows ?? []) as Array<Record<string, unknown>>)
          .map((s) => (s.selected_submission_page_id ? String(s.selected_submission_page_id) : ''))
          .filter((id) => id && !pageById.has(id))
      ),
    ];
    if (externalPageIds.length > 0) {
      const { data: extPages, error: extErr } = await this.admin
        .from('submission_pages')
        .select('*')
        .in('id', externalPageIds);
      if (extErr) console.error('[getTaskDetail] Failed to load external pages:', extErr.message);

      const extSubIds = [
        ...new Set(((extPages ?? []) as Array<Record<string, unknown>>).map((p) => String(p.submission_id)).filter(Boolean)),
      ];
      const extSubMap = new Map<string, Record<string, unknown>>();
      if (extSubIds.length > 0) {
        const { data: extSubs } = await this.admin
          .from('submissions')
          .select('id, contributor_id, submitted_at, contributor:students!submissions_contributor_id_fkey(display_name, roll_number)')
          .in('id', extSubIds);
        for (const s of (extSubs ?? []) as Array<Record<string, unknown>>) {
          extSubMap.set(String(s.id), s);
        }
      }

      const extPaths = (extPages ?? [])
        .map((p: Record<string, unknown>) => (p.storage_path ? String(p.storage_path) : ''))
        .filter(Boolean);
      const extUrls = await this.storage.getSignedUrls('notebook-pages', extPaths, 3600);
      for (const p of (extPages ?? []) as Array<Record<string, unknown>>) {
        const sub = extSubMap.get(String(p.submission_id)) || {};
        const contributor = (sub.contributor as Record<string, unknown>) || {};
        const path = String(p.storage_path ?? '');
        pageById.set(String(p.id), {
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
          storage_path: path,
          original_filename: String(p.original_filename),
          mime_type: String(p.mime_type),
          file_size_bytes: Number(p.file_size_bytes),
          width: Number(p.width ?? 0),
          height: Number(p.height ?? 0),
          rotation: Number(p.rotation ?? 0),
          created_at: String(p.created_at),
          updated_at: p.updated_at ? String(p.updated_at) : String(p.created_at),
          signed_url: extUrls[path] ?? '',
          contributor_id: sub.contributor_id ? String(sub.contributor_id) : '',
          contributor_name: String(contributor.display_name ?? 'Student'),
          contributor_roll: String(contributor.roll_number ?? ''),
          submitted_at: sub.submitted_at ? String(sub.submitted_at) : String(p.created_at),
        });
      }
    }

    const histMap = new Map<string, PageVersionHistoryRecord[]>();
    for (const h of (histRows ?? []) as Array<Record<string, unknown>>) {
      const selId = String(h.selection_id);
      const arr = histMap.get(selId) ?? [];
      arr.push({
        id: String(h.id),
        selection_id: selId,
        task_id: taskId,
        slot_number: Number(h.slot_number),
        previous_submission_page_id: h.previous_submission_page_id
          ? String(h.previous_submission_page_id)
          : null,
        new_submission_page_id: h.new_submission_page_id ? String(h.new_submission_page_id) : null,
        previous_rotation: Number(h.previous_rotation ?? 0),
        new_rotation: Number(h.new_rotation ?? 0),
        action_type: h.action_type as PageVersionHistoryRecord['action_type'],
        changed_by: String(h.changed_by),
        changed_by_name: String(((h.changer as Record<string, unknown>) || {}).display_name ?? 'User'),
        reason: h.reason ? String(h.reason) : null,
        created_at: String(h.created_at),
      });
      histMap.set(selId, arr);
    }

    const legacy = await this.getLegacyCols();
    let settingsPageNumMap: Record<string, number | null> = {};
    if (!legacy.selectionNumberCols) {
      const { data: clsSettingsRow } = await this.admin
        .from('classes')
        .select('settings')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      const sObj = (clsSettingsRow?.settings as Record<string, unknown>) || {};
      if (sObj.page_numbers_by_selection && typeof sObj.page_numbers_by_selection === 'object') {
        settingsPageNumMap = sObj.page_numbers_by_selection as Record<string, number | null>;
      }
    }

    const selections: NotebookPageSelectionRecord[] = ((selRows ?? []) as Array<Record<string, unknown>>).map(
      (s) => {
        const slotNum = Number(s.slot_number);
        const selId = s.selected_submission_page_id ? String(s.selected_submission_page_id) : null;
        const slotMatching: SubmissionPageRecord[] = [];
        const otherPages: SubmissionPageRecord[] = [];
        for (const sub of submissions) {
          if (sub.is_hidden) continue;
          for (const pg of sub.pages) {
            if (pg.page_number === slotNum) slotMatching.push(pg);
            else otherPages.push(pg);
          }
        }
        const alternatives = [...slotMatching, ...otherPages];
        const selectedPage = selId ? pageById.get(selId) ?? null : null;
        const rowId = String(s.id);
        const hasSettingsOverride = Object.prototype.hasOwnProperty.call(settingsPageNumMap, rowId);
        return {
          id: rowId,
          task_id: taskId,
          slot_number: slotNum,
          notebook_page_number: s.notebook_page_number !== undefined && s.notebook_page_number !== null
            ? Number(s.notebook_page_number)
            : hasSettingsOverride
              ? settingsPageNumMap[rowId]
              : (selectedPage?.notebook_page_number ?? slotNum),
          selected_submission_page_id: selId,
          rotation_override: Number(s.rotation_override ?? 0),
          slot_status: deriveEffectiveSlotStatus({
            selectedPageId: selId,
            alternativesCount: slotMatching.length || alternatives.length,
            currentStatus: s.slot_status as PageSlotStatus,
            includeInCompilation: Boolean(s.include_in_compilation),
            taskFinalised: task.status === 'finalised',
          }),
          include_in_compilation: Boolean(s.include_in_compilation),
          selected_by: s.selected_by ? String(s.selected_by) : null,
          selected_by_name: s.selector
            ? String((s.selector as Record<string, unknown>).display_name ?? '')
            : null,
          note: s.note ? String(s.note) : null,
          version: s.version !== undefined && s.version !== null ? Number(s.version) : 1,
          updated_at: String(s.updated_at),
          selected_page: selectedPage,
          alternatives,
          version_history: histMap.get(String(s.id)) ?? [],
        };
      }
    );

    return { ...task, submissions, selections };
  }

  async listChapters(subjectId?: string): Promise<ChapterRecord[]> {
    const legacy = await this.getLegacyCols();
    if (!legacy.chaptersTable) {
      const tasks = await this.listTasks(subjectId ? { subjectId } : {}, true);
      const seen = new Map<string, ChapterRecord>();
      for (const t of tasks) {
        const clean = normalizeChapterTitle(t.chapter || t.title);
        const key = `${t.subject_id}::${chapterTitleKey(clean)}`;
        if (!seen.has(key)) {
          seen.set(key, {
            id: t.id,
            class_id: t.class_id,
            subject_id: t.subject_id,
            title: clean,
            normalized_title: chapterTitleKey(clean),
            display_order: seen.size + 1,
            is_archived: false,
            created_by: t.created_by,
            created_at: t.created_at,
            updated_at: t.updated_at,
            page_count: t.selected_pages_count,
          });
        } else {
          const existing = seen.get(key)!;
          existing.page_count = (existing.page_count ?? 0) + t.selected_pages_count;
        }
      }
      return Array.from(seen.values());
    }

    let query = this.admin
      .from('chapters')
      .select('*')
      .eq('is_archived', false)
      .order('display_order', { ascending: true })
      .order('created_at', { ascending: true });
    if (subjectId) query = query.eq('subject_id', subjectId);
    const { data, error } = await query;
    if (error) throw new Error(error.message);

    const { data: countRows } = await this.admin
      .from('notebook_page_selections')
      .select('chapter_id')
      .eq('is_archived', false)
      .not('selected_submission_page_id', 'is', null)
      .not('chapter_id', 'is', null);
    const countMap = new Map<string, number>();
    for (const r of (countRows ?? []) as Array<Record<string, unknown>>) {
      const cid = String(r.chapter_id);
      countMap.set(cid, (countMap.get(cid) ?? 0) + 1);
    }

    return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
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
    const legacy = await this.getLegacyCols();
    const clean = normalizeChapterTitle(title);
    if (!clean) throw new Error('Chapter title is required.');
    const norm = chapterTitleKey(clean);
    if (!legacy.chaptersTable) {
      const existing = (await this.listChapters(subjectId)).find((c) => c.normalized_title === norm);
      if (existing) return existing;
      const cls = await this.getClassRecord();
      const created = await this.createTask({
        classId: cls.id,
        subjectId,
        academicDate: getTodayIstDate(),
        title: clean,
        chapter: clean,
        expectedPageCount: 1,
        createdBy: actorId,
      });
      return {
        id: created.id,
        class_id: created.class_id,
        subject_id: subjectId,
        title: clean,
        normalized_title: norm,
        display_order: 1,
        is_archived: false,
        created_by: actorId,
        created_at: created.created_at,
        updated_at: created.updated_at,
      };
    }

    const { data, error } = await this.admin.rpc('ensure_subject_chapter', {
      p_actor_id: actorId,
      p_subject_id: subjectId,
      p_title: clean,
    });
    if (error || !data) throw new Error(error?.message || 'Unable to create or load chapter');
    const r = data as Record<string, unknown>;
    return {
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
    };
  }

  async updateChapterByOwner(
    actorId: string,
    chapterId: string,
    updates: { title?: string; display_order?: number; is_archived?: boolean }
  ): Promise<ChapterRecord> {
    const legacy = await this.getLegacyCols();
    if (!legacy.chaptersTable) {
      const updated = await this.updateTaskByOwner(actorId, chapterId, {
        title: updates.title,
        chapter: updates.title,
      });
      return {
        id: updated.id,
        class_id: updated.class_id,
        subject_id: updated.subject_id,
        title: updated.chapter || updated.title,
        normalized_title: chapterTitleKey(updated.chapter || updated.title),
        display_order: 1,
        is_archived: false,
        created_by: updated.created_by,
        created_at: updated.created_at,
        updated_at: updated.updated_at,
      };
    }
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (updates.title !== undefined) {
      const clean = normalizeChapterTitle(updates.title);
      if (!clean) throw new Error('Chapter title cannot be empty');
      patch.title = clean;
      patch.normalized_title = chapterTitleKey(clean);
    }
    if (updates.display_order !== undefined) patch.display_order = updates.display_order;
    if (updates.is_archived !== undefined) patch.is_archived = updates.is_archived;

    const { data, error } = await this.admin
      .from('chapters')
      .update(patch)
      .eq('id', chapterId)
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to update chapter');
    await this.logAudit(actorId, 'chapter_updated', 'chapters', chapterId, null, patch);
    return {
      id: String(data.id),
      class_id: String(data.class_id),
      subject_id: String(data.subject_id),
      title: String(data.title),
      normalized_title: String(data.normalized_title),
      display_order: Number(data.display_order ?? 1),
      is_archived: Boolean(data.is_archived),
      created_by: data.created_by ? String(data.created_by) : null,
      created_at: String(data.created_at),
      updated_at: String(data.updated_at),
    };
  }

  async deleteChapterByOwner(
    actorId: string,
    chapterId: string,
    reason?: string
  ): Promise<{ deletedChapterId: string; detachedPages: number }> {
    const legacy = await this.getLegacyCols();
    if (legacy.chaptersTable) {
      const { data: chapterRow } = await this.admin
        .from('chapters')
        .select('id, title')
        .eq('id', chapterId)
        .maybeSingle();

      if (chapterRow) {
        const { data: linkedSelections } = await this.admin
          .from('notebook_page_selections')
          .select('id')
          .eq('chapter_id', chapterId);
        const detachedPages = (linkedSelections ?? []).length;

        await this.admin.from('tasks').update({ chapter_id: null }).eq('chapter_id', chapterId);
        await this.admin.from('notebook_page_selections').update({ chapter_id: null }).eq('chapter_id', chapterId);
        if (legacy.reservedPagesTable) {
          await this.admin
            .from('reserved_page_numbers')
            .delete()
            .eq('chapter_id', chapterId)
            .eq('status', 'reserved');
        }
        const { error: delErr } = await this.admin.from('chapters').delete().eq('id', chapterId);
        if (delErr) throw new Error(delErr.message);
        await this.logAudit(actorId, 'chapter_deleted', 'chapters', chapterId, { title: String(chapterRow.title) }, {
          detachedPages,
          reason: reason || null,
        });
        return { deletedChapterId: chapterId, detachedPages };
      }
    }

    const { data: taskRow } = await this.admin.from('tasks').select('id').eq('id', chapterId).maybeSingle();
    if (!taskRow) throw new Error('Chapter not found');
    await this.permanentlyDeleteTaskByOwner(actorId, chapterId, reason || 'Chapter deleted by owner');
    return { deletedChapterId: chapterId, detachedPages: 0 };
  }

  async reorderSubjectChaptersByOwner(
    actorId: string,
    subjectId: string,
    orderedChapterIds: string[]
  ): Promise<ChapterRecord[]> {
    const legacy = await this.getLegacyCols();
    if (!legacy.chaptersTable) {
      await this.reorderSubjectTasksByOwner(actorId, subjectId, orderedChapterIds);
      return this.listChapters(subjectId);
    }
    const now = new Date().toISOString();
    await Promise.all(
      orderedChapterIds.map((id, idx) =>
        this.admin
          .from('chapters')
          .update({ display_order: idx + 1, updated_at: now })
          .eq('id', id)
          .eq('subject_id', subjectId)
      )
    );
    await this.logAudit(actorId, 'subject_chapters_reordered', 'subjects', subjectId, null, { orderedChapterIds });
    return this.listChapters(subjectId);
  }

  async listReservedPages(subjectId?: string): Promise<ReservedPageRecord[]> {
    const legacy = await this.getLegacyCols();
    if (!legacy.reservedPagesTable) return [];
    let query = this.admin
      .from('reserved_page_numbers')
      .select('*')
      .eq('status', 'reserved')
      .order('notebook_page_number', { ascending: true });
    if (subjectId) query = query.eq('subject_id', subjectId);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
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
    const legacy = await this.getLegacyCols();
    if (!legacy.reservedPagesTable) {
      throw new Error('Database migration 0014 is pending: run supabase/RUN_PENDING_MIGRATIONS_0012_TO_0014.sql in Supabase SQL Editor first.');
    }
    const num = Math.trunc(input.notebookPageNumber);
    if (!Number.isInteger(num) || num < 1 || num > 9999) {
      throw new Error('Page number must be between 1 and 9999.');
    }
    const [{ data: activePage }, { data: archivedPage }] = await Promise.all([
      this.admin
        .from('notebook_page_selections')
        .select('id')
        .eq('subject_id', input.subjectId)
        .eq('notebook_page_number', num)
        .eq('is_archived', false)
        .not('selected_submission_page_id', 'is', null)
        .limit(1)
        .maybeSingle(),
      this.admin
        .from('notebook_page_selections')
        .select('id')
        .eq('subject_id', input.subjectId)
        .eq('notebook_page_number', num)
        .eq('is_archived', true)
        .limit(1)
        .maybeSingle(),
    ]);
    if (activePage) throw new Error(`Page #${num} is already published in this subject notebook.`);
    if (archivedPage) throw new Error(`Page #${num} was deleted/archived and cannot be reused.`);

    const cls = await this.getClassRecord();
    const { data, error } = await this.admin
      .from('reserved_page_numbers')
      .insert({
        class_id: cls.id,
        subject_id: input.subjectId,
        chapter_id: input.chapterId ?? null,
        notebook_page_number: num,
        status: 'reserved',
        label: input.label?.trim() || null,
        reserved_by: actorId,
      })
      .select('*')
      .single();
    if (error || !data) {
      if (error && /uq_reserved_subject_page_active|duplicate key/i.test(error.message)) {
        throw new Error(`Page #${num} is already reserved in this subject notebook.`);
      }
      throw new Error(error?.message || `Page #${num} could not be reserved.`);
    }
    await this.logAudit(actorId, 'notebook_page_reserved', 'reserved_page_numbers', String(data.id), null, {
      subject_id: input.subjectId,
      notebook_page_number: num,
    });
    return {
      id: String(data.id),
      class_id: String(data.class_id),
      subject_id: String(data.subject_id),
      chapter_id: data.chapter_id ? String(data.chapter_id) : null,
      notebook_page_number: Number(data.notebook_page_number),
      status: data.status as 'reserved' | 'fulfilled' | 'cancelled',
      label: data.label ? String(data.label) : null,
      reserved_by: data.reserved_by ? String(data.reserved_by) : null,
      fulfilled_selection_id: null,
      created_at: String(data.created_at),
      fulfilled_at: null,
    };
  }

  async cancelReservedPageNumber(actorId: string, reservationId: string): Promise<void> {
    const legacy = await this.getLegacyCols();
    if (!legacy.reservedPagesTable) return;
    await this.checkedWrite(
      () => this.admin.from('reserved_page_numbers').update({ status: 'cancelled' }).eq('id', reservationId),
      'Unable to cancel reserved page number'
    );
    await this.logAudit(actorId, 'notebook_page_reservation_cancelled', 'reserved_page_numbers', reservationId, null, null);
  }

  async getSubmissionDuplicateReport(submissionId: string): Promise<SubmissionDuplicateReport> {
    const legacy = await this.getLegacyCols();
    const { data: subRow, error: subErr } = await this.admin
      .from('submissions')
      .select('id, task_id, task:tasks!submissions_task_id_fkey(subject_id), pages:submission_pages(*)')
      .eq('id', submissionId)
      .maybeSingle();
    if (subErr || !subRow) throw new Error(subErr?.message || 'Submission not found');
    const rawTask = Array.isArray(subRow.task) ? subRow.task[0] : subRow.task;
    const taskObj = (rawTask as unknown as Record<string, unknown>) || {};
    const subjectId = taskObj.subject_id ? String(taskObj.subject_id) : '';
    const subPages = ((subRow.pages as Array<Record<string, unknown>>) || []).map((p) => ({
      id: String(p.id),
      original_filename: String(p.original_filename ?? ''),
      notebook_page_number: p.notebook_page_number != null ? Number(p.notebook_page_number) : null,
      file_hash: p.file_hash ? String(p.file_hash) : null,
    }));

    let exactFileMatches: SubmissionDuplicateReport['exactFileMatches'] = [];
    if (legacy.pageFileHash) {
      const hashes = subPages.map((p) => p.file_hash).filter((h): h is string => Boolean(h));
      if (hashes.length > 0) {
        const { data: hashHits } = await this.admin
          .from('submission_pages')
          .select('id, submission_id, file_hash, submission:submissions!submission_pages_submission_id_fkey(contributor:students!submissions_contributor_id_fkey(display_name))')
          .in('file_hash', hashes)
          .neq('submission_id', submissionId);
        const mappedHits = ((hashHits ?? []) as Array<Record<string, unknown>>).map((h) => {
          const s = (h.submission as Record<string, unknown>) || {};
          const st = (s.contributor as Record<string, unknown>) || {};
          return {
            id: String(h.id),
            submission_id: String(h.submission_id),
            file_hash: String(h.file_hash),
            contributor_name: String(st.display_name ?? 'Student'),
          };
        });
        exactFileMatches = findExactFileDuplicates(subPages, mappedHits);
      }
    }

    const pageNumberConflicts: SubmissionDuplicateReport['pageNumberConflicts'] = [];
    const reservedNumberMatches: SubmissionDuplicateReport['reservedNumberMatches'] = [];
    if (subjectId) {
      const [activeNums, reserved] = await Promise.all([
        this.getSubjectSelectionNumbers(subjectId),
        this.listReservedPages(subjectId),
      ]);
      for (const p of subPages) {
        if (p.notebook_page_number == null) continue;
        const hit = activeNums.find((a) => a.notebook_page_number === p.notebook_page_number);
        if (hit) {
          pageNumberConflicts.push({
            pageId: p.id,
            requestedNumber: p.notebook_page_number,
            existingSelectionId: hit.id,
            existingChapterTitle: null,
          });
        }
        const resHit = reserved.find((r) => r.notebook_page_number === p.notebook_page_number);
        if (resHit) {
          reservedNumberMatches.push({
            pageId: p.id,
            notebookPageNumber: p.notebook_page_number,
            reservationId: resHit.id,
            label: resHit.label,
          });
        }
      }
    }
    return { exactFileMatches, pageNumberConflicts, reservedNumberMatches };
  }

  async getSubjectNotebookTree(subjectId: string, isOwner: boolean): Promise<SubjectNotebookData> {
    const legacy = await this.getLegacyCols();
    const [{ data: subjRow, error: subjErr }, chapters, reservedPages] = await Promise.all([
      this.admin.from('subjects').select('*').eq('id', subjectId).single(),
      this.listChapters(subjectId),
      this.listReservedPages(subjectId),
    ]);
    if (subjErr || !subjRow) throw new Error('Subject not found');
    const subject: SubjectRecord = {
      id: String(subjRow.id),
      class_id: String(subjRow.class_id),
      name: String(subjRow.name),
      short_name: String(subjRow.short_name),
      code: String(subjRow.code),
      sort_order: Number(subjRow.sort_order ?? 0),
      is_active: Boolean(subjRow.is_active),
    };

    const { data: taskRows } = await this.admin
      .from('tasks')
      .select('id, title, chapter, academic_date')
      .eq('subject_id', subjectId)
      .is('merged_into_task_id', null);
    const taskMap = new Map<string, Record<string, unknown>>(
      ((taskRows ?? []) as Array<Record<string, unknown>>).map((t) => [String(t.id), t])
    );
    const taskIds = Array.from(taskMap.keys());
    if (taskIds.length === 0) {
      const maxRes = reservedPages.reduce((m, r) => Math.max(m, r.notebook_page_number), 0);
      return { subject, chapters, pages: [], reservedPages, nextPageNumber: maxRes + 1, archivedNumbers: [] };
    }

    let selQuery = this.admin
      .from('notebook_page_selections')
      .select('*')
      .in('task_id', taskIds)
      .not('selected_submission_page_id', 'is', null);
    if (legacy.selectionSubjectCols) {
      selQuery = selQuery.order('display_order', { ascending: true }).order('slot_number', { ascending: true });
    } else {
      selQuery = selQuery.order('slot_number', { ascending: true });
    }
    const { data: rawSels, error: selErr } = await selQuery;
    if (selErr) throw new Error(selErr.message);

    const allSels = (rawSels ?? []) as Array<Record<string, unknown>>;
    const archivedNumbers = [
      ...new Set(
        allSels
          .filter((s) => Boolean(s.is_archived) && s.notebook_page_number != null)
          .map((s) => Number(s.notebook_page_number))
      ),
    ];
    const activeSels = allSels.filter((s) => !Boolean(s.is_archived));

    const { data: clsRow } = await this.admin
      .from('classes')
      .select('settings')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    const clsSettings = (clsRow?.settings as Record<string, unknown>) || {};
    const legacyPageNums = (clsSettings.page_numbers_by_selection as Record<string, number | null>) || {};
    const legacyPageOrder = ((clsSettings.page_order_by_subject as Record<string, string[]>) || {})[subjectId] || [];

    const pageIds = [...new Set(activeSels.map((s) => String(s.selected_submission_page_id)).filter(Boolean))];
    const subPageMap = new Map<string, SubmissionPageRecord>();
    if (pageIds.length > 0) {
      const { data: pageRows } = await this.admin
        .from('submission_pages')
        .select('*, submission:submissions!submission_pages_submission_id_fkey(contributor_id, submitted_at, contributor:students!submissions_contributor_id_fkey(display_name, roll_number))')
        .in('id', pageIds);
      const storagePaths = ((pageRows ?? []) as Array<Record<string, unknown>>).map((p) => String(p.storage_path)).filter(Boolean);
      const signedUrls = await this.storage.getSignedUrls('notebook-pages', storagePaths, 3600);
      for (const p of (pageRows ?? []) as Array<Record<string, unknown>>) {
        const sub = (p.submission as Record<string, unknown>) || {};
        const st = (sub.contributor as Record<string, unknown>) || {};
        subPageMap.set(String(p.id), {
          id: String(p.id),
          submission_id: String(p.submission_id),
          page_number: Number(p.page_number),
          display_position: Number(p.display_position ?? p.page_number),
          notebook_page_number: p.notebook_page_number != null ? Number(p.notebook_page_number) : null,
          is_excluded: Boolean(p.is_excluded),
          storage_bucket: String(p.storage_bucket),
          storage_path: String(p.storage_path),
          original_filename: String(p.original_filename),
          mime_type: String(p.mime_type),
          file_size_bytes: Number(p.file_size_bytes),
          file_hash: p.file_hash ? String(p.file_hash) : null,
          width: Number(p.width ?? 0),
          height: Number(p.height ?? 0),
          rotation: Number(p.rotation ?? 0),
          created_at: String(p.created_at),
          signed_url: signedUrls[String(p.storage_path)] ?? '',
          contributor_id: sub.contributor_id ? String(sub.contributor_id) : undefined,
          contributor_name: String(st.display_name ?? ''),
          contributor_roll: String(st.roll_number ?? ''),
          submitted_at: sub.submitted_at ? String(sub.submitted_at) : undefined,
        });
      }
    }

    const chapterMap = new Map(chapters.map((c) => [c.id, c]));
    const orderIdx = new Map(legacyPageOrder.map((id, idx) => [id, idx]));
    if (!legacy.selectionSubjectCols && legacyPageOrder.length > 0) {
      activeSels.sort((a, b) => {
        const oa = orderIdx.get(String(a.id));
        const ob = orderIdx.get(String(b.id));
        if (oa !== undefined && ob !== undefined) return oa - ob;
        if (oa !== undefined) return -1;
        if (ob !== undefined) return 1;
        return Number(a.slot_number) - Number(b.slot_number);
      });
    }

    const pages: SubjectNotebookPageItem[] = activeSels.map((s, idx) => {
      const tid = String(s.task_id);
      const t = taskMap.get(tid) || {};
      const resolvedChId = s.chapter_id ? String(s.chapter_id) : (legacy.chaptersTable ? null : tid);
      const ch = resolvedChId ? chapterMap.get(resolvedChId) : null;
      const pgNum = legacy.selectionNumberCols
        ? (s.notebook_page_number != null ? Number(s.notebook_page_number) : null)
        : (legacyPageNums[String(s.id)] ?? null);
      return {
        selection_id: String(s.id),
        task_id: tid,
        subject_id: subjectId,
        chapter_id: resolvedChId,
        chapter_title: ch?.title || (t.chapter ? String(t.chapter) : String(t.title || 'General Notebook')),
        display_order: s.display_order != null ? Number(s.display_order) : idx + 1,
        notebook_page_number: pgNum,
        slot_number: Number(s.slot_number),
        slot_status: s.slot_status as PageSlotStatus,
        include_in_compilation: Boolean(s.include_in_compilation),
        is_archived: false,
        rotation: Number(s.rotation_override ?? 0),
        note: s.note ? String(s.note) : null,
        version: Number(s.version ?? 1),
        selected_submission_page_id: s.selected_submission_page_id ? String(s.selected_submission_page_id) : null,
        academic_date: String(t.academic_date ?? ''),
        task_title: String(t.title ?? ''),
        page: s.selected_submission_page_id ? (subPageMap.get(String(s.selected_submission_page_id)) ?? null) : null,
        alternatives: [],
        version_history: isOwner ? [] : [],
      };
    });

    const maxEver = Math.max(
      0,
      ...pages.map((p) => p.notebook_page_number ?? 0),
      ...archivedNumbers,
      ...reservedPages.map((r) => r.notebook_page_number)
    );
    return { subject, chapters, pages, reservedPages, nextPageNumber: maxEver + 1, archivedNumbers };
  }

  async moveNotebookPageToChapter(
    actorId: string,
    selectionId: string,
    targetChapterId: string
  ): Promise<NotebookPageSelectionRecord> {
    const legacy = await this.getLegacyCols();
    if (!legacy.chaptersTable) {
      return this.moveNotebookSlotToTask(actorId, selectionId, targetChapterId);
    }
    const { data, error } = await this.admin.rpc('move_notebook_page_to_chapter', {
      p_actor_id: actorId,
      p_selection_id: selectionId,
      p_target_chapter_id: targetChapterId,
    });
    if (error) throw new Error(error.message);
    const { data: row } = await this.admin.from('notebook_page_selections').select('task_id').eq('id', selectionId).single();
    const detail = row?.task_id ? await this.getTaskDetail(String(row.task_id), true) : null;
    const found = detail?.selections?.find((s) => s.id === selectionId);
    if (!found) {
      return {
        id: selectionId,
        task_id: String(row?.task_id ?? ''),
        slot_number: 1,
        notebook_page_number: data?.notebook_page_number != null ? Number(data.notebook_page_number) : null,
        version: 1,
        selected_submission_page_id: null,
        rotation_override: 0,
        slot_status: 'selected',
        include_in_compilation: true,
        selected_by: actorId,
        note: null,
        updated_at: new Date().toISOString(),
        alternatives: [],
        version_history: [],
      };
    }
    return found;
  }

  async archiveNotebookPage(actorId: string, selectionId: string, archived: boolean, reason?: string): Promise<void> {
    const legacy = await this.getLegacyCols();
    const now = new Date().toISOString();
    if (legacy.selectionSubjectCols) {
      await this.checkedWrite(
        () =>
          this.admin
            .from('notebook_page_selections')
            .update({
              is_archived: archived,
              include_in_compilation: !archived,
              archived_at: archived ? now : null,
              archived_by: archived ? actorId : null,
              updated_at: now,
            })
            .eq('id', selectionId),
        archived ? 'Unable to archive notebook page' : 'Unable to restore notebook page'
      );
    } else {
      await this.checkedWrite(
        () =>
          this.admin
            .from('notebook_page_selections')
            .update({ include_in_compilation: !archived, updated_at: now })
            .eq('id', selectionId),
        'Unable to update notebook page visibility'
      );
    }
    await this.logAudit(actorId, archived ? 'notebook_page_archived' : 'notebook_page_restored', 'notebook_page_selections', selectionId, null, { is_archived: archived }, reason);
  }

  async createTask(input: CreateTaskInput): Promise<TaskRecord> {
    const legacy = await this.getLegacyCols();
    let chapterId = input.chapterId ?? null;
    let chapterTitle = input.chapter?.trim() || null;

    if (legacy.chaptersTable) {
      if (chapterId) {
        const { data: chRow } = await this.admin
          .from('chapters')
          .select('id, subject_id, title')
          .eq('id', chapterId)
          .eq('is_archived', false)
          .maybeSingle();
        if (!chRow || String(chRow.subject_id) !== input.subjectId) {
          throw new Error('Selected chapter does not belong to this subject.');
        }
        chapterTitle = String(chRow.title);
      } else {
        const ensured = await this.ensureChapter(input.createdBy, input.subjectId, chapterTitle || input.title);
        chapterId = ensured.id;
        chapterTitle = ensured.title;
      }
    }

    const insertPayload: Record<string, unknown> = {
      class_id: input.classId,
      subject_id: input.subjectId,
      academic_date: input.academicDate,
      title: input.title.trim(),
      chapter: chapterTitle,
      exercise: input.exercise?.trim() || null,
      page_numbers: input.pageNumbers?.trim() || null,
      question_numbers: input.questionNumbers?.trim() || null,
      instructions: input.instructions?.trim() || null,
      expected_page_count: Math.max(1, input.expectedPageCount || 1),
      created_by: input.createdBy,
    };
    if (legacy.chaptersTable && chapterId) {
      insertPayload.chapter_id = chapterId;
    }

    const { data, error } = await this.admin
      .from('tasks')
      .insert(insertPayload)
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to create task');
    const expectedCount = Math.max(1, input.expectedPageCount || 1);
    // Never create fake empty notebook_page_selections on task creation.
    return {
      id: String(data.id),
      class_id: String(data.class_id),
      subject_id: String(data.subject_id),
      subject_name: '',
      subject_short_name: '',
      subject_code: '',
      academic_date: String(data.academic_date),
      title: String(data.title),
      chapter: data.chapter ? String(data.chapter) : null,
      chapter_id: data.chapter_id ? String(data.chapter_id) : chapterId,
      exercise: data.exercise ? String(data.exercise) : null,
      page_numbers: data.page_numbers ? String(data.page_numbers) : null,
      question_numbers: data.question_numbers ? String(data.question_numbers) : null,
      instructions: data.instructions ? String(data.instructions) : null,
      status: (data.status as TaskStatus) || 'awaiting_review',
      expected_page_count: expectedCount,
      created_by: String(data.created_by),
      created_by_name: '',
      finalised_by: null,
      finalised_at: null,
      merged_into_task_id: null,
      created_at: String(data.created_at),
      updated_at: String(data.updated_at),
      submission_count: 0,
      total_pages_uploaded: 0,
      selected_pages_count: 0,
      missing_pages_count: 0,
    };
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
    const { error } = await this.admin
      .from('tasks')
      .update({
        academic_date: nextDate,
        title: updates.title?.trim() || prev.title,
        subject_id: updates.subject_id || prev.subject_id,
        chapter: updates.chapter !== undefined ? updates.chapter : prev.chapter,
        exercise: updates.exercise !== undefined ? updates.exercise : prev.exercise,
        page_numbers: updates.page_numbers !== undefined ? updates.page_numbers : prev.page_numbers,
        question_numbers:
          updates.question_numbers !== undefined ? updates.question_numbers : prev.question_numbers,
        instructions: updates.instructions !== undefined ? updates.instructions : prev.instructions,
        updated_at: new Date().toISOString(),
      })
      .eq('id', taskId);
    if (error) throw new Error(error.message);

    await this.logAudit(
      actorId,
      nextDate !== prev.academic_date ? 'task_academic_date_changed' : 'task_updated',
      'tasks',
      taskId,
      { academic_date: prev.academic_date, title: prev.title },
      { academic_date: nextDate, title: updates.title?.trim() || prev.title },
      updates.date_change_reason ?? null
    );
    return (await this.getTaskDetail(taskId, true))!;
  }

  async mergeTasksByOwner(
    actorId: string,
    sourceTaskId: string,
    targetTaskId: string,
    reason?: string
  ): Promise<TaskRecord> {
    if (sourceTaskId === targetTaskId) throw new Error('Cannot merge a task into itself.');
    await this.checkedWrite(() => this.admin.from('submissions').update({ task_id: targetTaskId }).eq('task_id', sourceTaskId), 'Unable to move submissions during task merge');
    await this.checkedWrite(() => this.admin.from('reports').update({ task_id: targetTaskId }).eq('task_id', sourceTaskId), 'Unable to move reports during task merge');
    const legacy = await this.getLegacyCols();
    const mergeUpdate: Record<string, unknown> = {
      merged_into_task_id: targetTaskId,
      updated_at: new Date().toISOString(),
    };
    if (legacy.taskMergedInto) {
      mergeUpdate.merged_into = targetTaskId;
    }
    await this.checkedWrite(() => this.admin
      .from('tasks')
      .update(mergeUpdate)
      .eq('id', sourceTaskId), 'Unable to mark merged task');
    await this.logAudit(
      actorId,
      'tasks_merged',
      'tasks',
      targetTaskId,
      { source_task_id: sourceTaskId },
      { target_task_id: targetTaskId },
      reason ?? null
    );
    return (await this.getTaskDetail(targetTaskId, true))!;
  }

  async reorderSubjectTasksByOwner(
    actorId: string,
    subjectId: string,
    orderedTaskIds: string[]
  ): Promise<TaskRecord[]> {
    const { data: clsRow, error: clsErr } = await this.admin
      .from('classes')
      .select('id, settings')
      .order('created_at', { ascending: true })
      .limit(1)
      .single();
    if (clsErr || !clsRow) throw new Error('Class record not found');

    const prevSettings = (clsRow.settings as Record<string, unknown>) || {};
    const prevMap =
      prevSettings.task_order_by_subject && typeof prevSettings.task_order_by_subject === 'object'
        ? (prevSettings.task_order_by_subject as Record<string, string[]>)
        : {};
    const uniqueIds = [...new Set(orderedTaskIds)];
    const nextSettings = {
      ...prevSettings,
      task_order_by_subject: {
        ...prevMap,
        [subjectId]: uniqueIds,
      },
    };

    await this.checkedWrite(
      () =>
        this.admin
          .from('classes')
          .update({ settings: nextSettings, updated_at: new Date().toISOString() })
          .eq('id', clsRow.id),
      'Unable to save subject task order'
    );

    await this.logAudit(actorId, 'subject_tasks_reordered', 'subjects', subjectId, null, {
      ordered_task_ids: uniqueIds,
    });

    return this.listTasks({ subjectId }, true);
  }

  async finaliseTaskByOwner(actorId: string, taskId: string, finalised: boolean): Promise<TaskRecord> {
    const task = await this.getTaskDetail(taskId, true);
    if (!task) throw new Error('Task not found');
    const legacy = await this.getLegacyCols();
    const now = new Date().toISOString();
    if (finalised) {
      const check = checkTaskFinalisationEligibility(task.selections ?? []);
      if (!check.canFinalise) throw new Error(check.reason || 'Task cannot be finalised yet.');
      await this.checkedWrite(() => this.admin
        .from('tasks')
        .update({ status: 'finalised', finalised_by: actorId, finalised_at: now, updated_at: now })
        .eq('id', taskId), 'Unable to finalise task');
      const slotUpdate: Record<string, unknown> = { slot_status: 'finalised', updated_at: now };
      if (legacy.selectionLegacyCols) slotUpdate.status = 'finalised';
      await this.checkedWrite(() => this.admin
        .from('notebook_page_selections')
        .update(slotUpdate)
        .eq('task_id', taskId)
        .eq('include_in_compilation', true)
        .not('selected_submission_page_id', 'is', null), 'Unable to finalise selected notebook pages');
      await this.logAudit(actorId, 'task_finalised', 'tasks', taskId, { status: task.status }, { status: 'finalised' });
    } else {
      await this.checkedWrite(() => this.admin
        .from('tasks')
        .update({ status: 'in_progress', finalised_by: null, finalised_at: null, updated_at: now })
        .eq('id', taskId), 'Unable to reopen task');
      const slotUpdate: Record<string, unknown> = { slot_status: 'selected', updated_at: now };
      if (legacy.selectionLegacyCols) slotUpdate.status = 'selected';
      await this.checkedWrite(() => this.admin
        .from('notebook_page_selections')
        .update(slotUpdate)
        .eq('task_id', taskId)
        .eq('slot_status', 'finalised'), 'Unable to restore notebook page states');
      await this.logAudit(actorId, 'task_reopened', 'tasks', taskId, { status: 'finalised' }, { status: 'in_progress' });
    }
    return (await this.getTaskDetail(taskId, true))!;
  }

  async permanentlyDeleteTaskByOwner(actorId: string, taskId: string, reason?: string): Promise<void> {
    const { data, error } = await this.admin.rpc('admin_permanently_delete_task', {
      p_actor_id: actorId,
      p_task_id: taskId,
      p_reason: reason ?? null,
    });
    if (error) {
      if (/owner authorization required/i.test(error.message)) throw new Error(error.message);

      // Safe owner-verified direct cleanup fallback whenever remote RPC is missing or outdated.
      const { data: actor, error: actorErr } = await this.admin
        .from('students')
        .select('id, class_id, role, status')
        .eq('id', actorId)
        .single();
      if (actorErr || !actor || actor.role !== 'owner' || actor.status !== 'approved') {
        throw new Error('Owner authorization required');
      }
      const { data: task, error: taskErr } = await this.admin
        .from('tasks')
        .select('id, class_id, title, academic_date, subject_id')
        .eq('id', taskId)
        .single();
      if (taskErr || !task) throw new Error('Task not found');

      const { data: subs } = await this.admin.from('submissions').select('id').eq('task_id', taskId);
      const subIds = (subs ?? []).map((s) => String(s.id));
      let pageObjects: Array<{ bucket?: string; path?: string }> = [];
      let pageIds: string[] = [];
      if (subIds.length > 0) {
        const { data: pages } = await this.admin
          .from('submission_pages')
          .select('id, storage_bucket, storage_path')
          .in('submission_id', subIds);
        pageIds = (pages ?? []).map((p) => String(p.id));
        pageObjects = (pages ?? []).map((p) => ({ bucket: p.storage_bucket, path: p.storage_path }));
      }

      const { data: pdfs } = await this.admin
        .from('daily_pdf_archives')
        .select('id, pdf_type, academic_date, subject_id, storage_bucket, storage_path')
        .eq('class_id', task.class_id);
      const stalePdfs = (pdfs ?? []).filter(
        (a) =>
          (a.pdf_type === 'daily_combined' && a.academic_date === task.academic_date) ||
          (a.pdf_type === 'subject_notebook' && a.subject_id === task.subject_id) ||
          a.pdf_type === 'complete_class_notebook'
      );
      const pdfObjects = stalePdfs.map((a) => ({ bucket: a.storage_bucket, path: a.storage_path }));

      const legacy = await this.getLegacyCols();
      // Detach cross-task notebook slots referencing this task's submission pages so deletes never hit FK errors
      if (pageIds.length > 0) {
        const detachSlot: Record<string, unknown> = {
          selected_submission_page_id: null,
          slot_status: 'missing',
          updated_at: new Date().toISOString(),
        };
        if (legacy.selectionLegacyCols) {
          detachSlot.submission_page_id = null;
          detachSlot.status = 'missing';
        }
        await this.admin.from('notebook_page_selections').update(detachSlot).in('selected_submission_page_id', pageIds);
        if (legacy.selectionLegacyCols) {
          await this.admin.from('notebook_page_selections').update(detachSlot).in('submission_page_id', pageIds);
        }
        await this.admin.from('page_version_history').update({ previous_submission_page_id: null }).in('previous_submission_page_id', pageIds);
        await this.admin.from('page_version_history').update({ new_submission_page_id: null }).in('new_submission_page_id', pageIds);
      }

      const unmergeUpdate: Record<string, unknown> = { merged_into_task_id: null };
      if (legacy.taskMergedInto) unmergeUpdate.merged_into = null;
      await Promise.all([
        this.checkedWrite(() => this.admin.from('page_version_history').delete().eq('task_id', taskId), 'Unable to clear page version history'),
        this.checkedWrite(() => this.admin.from('notebook_page_selections').delete().eq('task_id', taskId), 'Unable to clear notebook slots'),
        this.checkedWrite(() => this.admin.from('reports').delete().eq('task_id', taskId), 'Unable to clear task reports'),
        this.checkedWrite(() => this.admin.from('tasks').update(unmergeUpdate).eq('merged_into_task_id', taskId), 'Unable to clear merged task references'),
        ...(stalePdfs.length > 0
          ? [this.checkedWrite(() => this.admin.from('daily_pdf_archives').delete().in('id', stalePdfs.map((p) => p.id)), 'Unable to invalidate stale PDFs')]
          : []),
      ]);
      if (subIds.length > 0) {
        await this.checkedWrite(() => this.admin.from('submissions').delete().eq('task_id', taskId), 'Unable to clear task submissions');
      }
      await this.checkedWrite(() => this.admin.from('tasks').delete().eq('id', taskId), 'Unable to delete task');

      await Promise.all([
        this.logAudit(
          actorId,
          'task_permanently_deleted',
          'tasks',
          taskId,
          { title: task.title, academic_date: task.academic_date, subject_id: task.subject_id },
          { submissions_deleted: subIds.length, pages_deleted: pageObjects.length, pdf_archives_invalidated: stalePdfs.length },
          reason?.trim() || 'Task and all related uploads, notebook history, reports, and stale PDFs permanently deleted by owner.'
        ),
        this.removeTaskStorageObjects({ page_objects: pageObjects, pdf_objects: pdfObjects }),
      ]);
      return;
    }
    if (!data || typeof data !== 'object') throw new Error('Task deletion did not return a cleanup receipt. Apply migration 0005 first.');
    await this.removeTaskStorageObjects(data as Record<string, unknown>);
  }

  async permanentlyDeleteTasksByOwner(actorId: string, taskIds: string[], reason?: string): Promise<number> {
    const uniqueIds = [...new Set(taskIds)];
    if (!uniqueIds.length) return 0;
    const { data, error } = await this.admin.rpc('admin_permanently_delete_tasks', {
      p_actor_id: actorId,
      p_task_ids: uniqueIds,
      p_reason: reason ?? null,
    });
    if (error) {
      if (/owner authorization required/i.test(error.message)) throw new Error(error.message);
      for (const taskId of uniqueIds) {
        await this.permanentlyDeleteTaskByOwner(actorId, taskId, reason);
      }
      return uniqueIds.length;
    }
    if (!data || typeof data !== 'object') throw new Error('Bulk deletion did not return a cleanup receipt. Apply migration 0007 first.');
    const receipt = data as Record<string, unknown>;
    await this.removeTaskStorageObjects(receipt);
    return Number(receipt.deleted_count ?? uniqueIds.length);
  }

  private async removeTaskStorageObjects(receipt: Record<string, unknown>): Promise<void> {
    const objects = [
      ...((receipt.page_objects as Array<{ bucket?: string; path?: string }>) ?? []),
      ...((receipt.pdf_objects as Array<{ bucket?: string; path?: string }>) ?? []),
    ];
    const byBucket = new Map<'notebook-pages' | 'pdf-archives', string[]>();
    for (const object of objects) {
      if (!object.path || (object.bucket !== 'notebook-pages' && object.bucket !== 'pdf-archives')) continue;
      const paths = byBucket.get(object.bucket) ?? [];
      paths.push(object.path);
      byBucket.set(object.bucket, paths);
    }
    const failures: string[] = [];
    await Promise.all([...byBucket].map(async ([bucket, paths]) => {
      try {
        await this.storage.deleteObjects(bucket, paths);
      } catch (err) {
        failures.push(`${bucket}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }));
    if (failures.length) {
      console.warn(`[storage] Database records deleted, but some storage cleanup failed: ${failures.join('; ')}`);
    }
  }

  async createSubmission(input: CreateSubmissionInput): Promise<SubmissionRecord> {
    if (!input.confirmationChecked) throw new Error('Confirmation checkbox is required.');
    const pagesToInsert = validateSubmissionPages(input.pages);
    const legacy = await this.getLegacyCols();
    const status: SubmissionLifecycleStatus = input.status ?? 'submitted';
    const submittedAt = new Date().toISOString();

    const subPayload: Record<string, unknown> = {
      task_id: input.taskId,
      contributor_id: input.contributorId,
      academic_date: input.academicDate,
      notes: input.notes?.trim() || null,
      confirmation_checked: true,
    };
    if (legacy.submissionLifecycleCols) {
      subPayload.status = status;
      subPayload.version = 1;
      subPayload.updated_at = submittedAt;
    }
    if (legacy.chaptersTable && input.chapterId) {
      subPayload.chapter_id = input.chapterId;
    }

    const { data: sub, error } = await this.admin
      .from('submissions')
      .insert(subPayload)
      .select('id')
      .single();
    if (error || !sub) throw new Error(error?.message || 'Failed to create submission');

    const pageRowsToInsert = pagesToInsert.map((page, idx) => {
      const base = toSubmissionPageInsertRow(sub.id, page);
      const row: Record<string, unknown> = legacy.pagePositionCols
        ? {
            ...base,
            display_position: page.displayPosition ?? idx + 1,
            notebook_page_number: page.notebookPageNumber ?? null,
            is_excluded: false,
            updated_at: submittedAt,
          }
        : (() => {
            const { display_position: _dp, notebook_page_number: _npn, ...legacyBase } = base as Record<string, unknown>;
            return legacyBase;
          })();
      if (legacy.pageFileHash && page.fileHash) {
        row.file_hash = page.fileHash;
      }
      return row;
    });

    const { data: insertedPages, error: pageErr } = await this.admin
      .from('submission_pages')
      .insert(pageRowsToInsert)
      .select('*');
    if (pageErr) {
      await this.rollbackSubmissionWrite(sub.id, pagesToInsert.map((page) => page.storagePath));
      throw new Error(pageErr.message);
    }
    // Never auto-create fake empty awaiting_review slots on submission.
    const [{ data: contributor }, signedUrlMap] = await Promise.all([
      this.admin
        .from('students')
        .select('display_name, roll_number')
        .eq('id', input.contributorId)
        .maybeSingle(),
      this.storage.getSignedUrls(
        'notebook-pages',
        (insertedPages ?? []).map((p) => String(p.storage_path)),
        3600
      ),
    ]);
    const pages: SubmissionPageRecord[] = (insertedPages ?? []).map((page) => ({
      id: String(page.id),
      submission_id: String(page.submission_id),
      page_number: Number(page.page_number),
      display_position: page.display_position !== undefined && page.display_position !== null
        ? Number(page.display_position)
        : Number(page.page_number),
      notebook_page_number: page.notebook_page_number !== undefined && page.notebook_page_number !== null
        ? Number(page.notebook_page_number)
        : null,
      is_excluded: Boolean(page.is_excluded),
      storage_bucket: String(page.storage_bucket),
      storage_path: String(page.storage_path),
      original_filename: String(page.original_filename),
      mime_type: String(page.mime_type),
      file_size_bytes: Number(page.file_size_bytes),
      width: Number(page.width ?? 0),
      height: Number(page.height ?? 0),
      rotation: Number(page.rotation ?? 0),
      created_at: String(page.created_at ?? submittedAt),
      updated_at: page.updated_at ? String(page.updated_at) : String(page.created_at ?? submittedAt),
      signed_url: signedUrlMap[String(page.storage_path)] ?? '',
    }));
    return {
      id: String(sub.id),
      task_id: input.taskId,
      contributor_id: input.contributorId,
      contributor_name: String(contributor?.display_name ?? 'Student'),
      contributor_roll: String(contributor?.roll_number ?? ''),
      academic_date: input.academicDate,
      notes: input.notes?.trim() || null,
      confirmation_checked: true,
      is_hidden: false,
      hidden_reason: null,
      status,
      version: 1,
      review_note: null,
      reviewed_by: null,
      reviewed_at: null,
      submitted_at: submittedAt,
      updated_at: submittedAt,
      pages,
    };
  }

  async listSubmissions(filters: SubmissionFilterOptions, isOwner: boolean): Promise<SubmissionRecord[]> {
    let query = this.admin
      .from('submissions')
      .select(
        `*,
         contributor:students!submissions_contributor_id_fkey(display_name, roll_number),
         task:tasks!submissions_task_id_fkey(title, subject_id, academic_date, merged_into_task_id, subject:subjects(name, short_name)),
         pages:submission_pages(*)`
      )
      .order('submitted_at', { ascending: false });

    if (!isOwner || !filters.includeHidden) query = query.eq('is_hidden', false);
    if (filters.contributorId) query = query.eq('contributor_id', filters.contributorId);
    if (filters.taskId) query = query.eq('task_id', filters.taskId);

    const { data, error } = await query;
    if (error) throw new Error(error.message);

    const matchingRows = ((data ?? []) as Array<Record<string, unknown>>).filter((row) => {
      const task = (row.task as Record<string, unknown>) || {};
      if (task.merged_into_task_id) return false;
      const rowStatus = (row.status ? String(row.status) : 'submitted') as SubmissionLifecycleStatus;
      if (filters.status && rowStatus !== filters.status) return false;
      if (!filters.status && !isOwner && !filters.contributorId && (rowStatus === 'draft' || rowStatus === 'uploading')) {
        return false;
      }
      if (filters.subjectId && task.subject_id !== filters.subjectId) return false;
      if (filters.academicDate && task.academic_date !== filters.academicDate) return false;
      if (filters.dateFrom && String(task.academic_date) < filters.dateFrom) return false;
      if (filters.dateTo && String(task.academic_date) > filters.dateTo) return false;

      if (filters.search?.trim()) {
        const contributor = (row.contributor as Record<string, unknown>) || {};
        const subject = (task.subject as Record<string, unknown>) || {};
        const q = filters.search.trim().toLowerCase();
        const hay = `${task.title ?? ''} ${subject.name ?? ''} ${contributor.display_name ?? ''} ${task.academic_date ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const allStoragePaths: string[] = [];
    for (const row of matchingRows) {
      const rawPages = (row.pages as Array<Record<string, unknown>>) || [];
      for (const p of rawPages) {
        if (p.storage_path) allStoragePaths.push(String(p.storage_path));
      }
    }
    const signedUrlMap = await this.storage.getSignedUrls('notebook-pages', allStoragePaths, 3600);

    const hydrated: SubmissionRecord[] = matchingRows.map((row) => {
      const task = (row.task as Record<string, unknown>) || {};
      const contributor = (row.contributor as Record<string, unknown>) || {};
      const subject = (task.subject as Record<string, unknown>) || {};
      const rawPages = ((row.pages as Array<Record<string, unknown>>) || []).sort(
        (a, b) =>
          Number(a.display_position ?? a.page_number) - Number(b.display_position ?? b.page_number) ||
          Number(a.page_number) - Number(b.page_number)
      );
      const pages: SubmissionPageRecord[] = rawPages.map((p) => {
        const path = String(p.storage_path);
        return {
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
          storage_path: path,
          original_filename: String(p.original_filename),
          mime_type: String(p.mime_type),
          file_size_bytes: Number(p.file_size_bytes),
          width: Number(p.width ?? 0),
          height: Number(p.height ?? 0),
          rotation: Number(p.rotation ?? 0),
          created_at: String(p.created_at),
          updated_at: p.updated_at ? String(p.updated_at) : String(p.created_at),
          signed_url: signedUrlMap[path] ?? '',
          contributor_id: String(row.contributor_id),
          contributor_name: String(contributor.display_name ?? ''),
          contributor_roll: String(contributor.roll_number ?? ''),
          submitted_at: String(row.submitted_at),
        };
      });

      return {
        id: String(row.id),
        task_id: String(row.task_id),
        contributor_id: String(row.contributor_id),
        contributor_name: String(contributor.display_name ?? ''),
        contributor_roll: String(contributor.roll_number ?? ''),
        academic_date: String(row.academic_date),
        notes: row.notes ? String(row.notes) : null,
        confirmation_checked: Boolean(row.confirmation_checked),
        is_hidden: Boolean(row.is_hidden),
        hidden_reason: row.hidden_reason ? String(row.hidden_reason) : null,
        status: (row.status ? String(row.status) : 'submitted') as SubmissionLifecycleStatus,
        version: row.version !== undefined && row.version !== null ? Number(row.version) : 1,
        review_note: row.review_note ? String(row.review_note) : null,
        reviewed_by: row.reviewed_by ? String(row.reviewed_by) : null,
        reviewed_at: row.reviewed_at ? String(row.reviewed_at) : null,
        submitted_at: String(row.submitted_at),
        updated_at: row.updated_at ? String(row.updated_at) : String(row.submitted_at),
        pages,
        task_title: task.title ? String(task.title) : undefined,
        subject_id: task.subject_id ? String(task.subject_id) : undefined,
        subject_name: subject.name ? String(subject.name) : undefined,
        subject_short_name: subject.short_name ? String(subject.short_name) : undefined,
      };
    });
    return hydrated;
  }

  async appendSubmissionPages(
    actorId: string,
    actorRole: 'owner' | 'student',
    submissionId: string,
    pages: CreateSubmissionPageInput[]
  ): Promise<SubmissionRecord> {
    if (!pages.length) throw new Error('At least one page is required to append.');
    const legacy = await this.getLegacyCols();
    const { data: existing, error: fetchErr } = await this.admin
      .from('submissions')
      .select('*')
      .eq('id', submissionId)
      .maybeSingle();
    if (fetchErr || !existing) throw new Error('Submission not found');
    const existingRow = existing as Record<string, unknown>;
    if (actorRole !== 'owner' && String(existingRow.contributor_id) !== actorId) {
      throw new Error('You do not have permission to edit this submission.');
    }
    const status = String(existingRow.status ?? 'submitted') as SubmissionLifecycleStatus;
    if (actorRole !== 'owner' && status === 'finalized') {
      throw new Error('Finalized submissions cannot be modified.');
    }

    const { data: existingPages } = await this.admin
      .from('submission_pages')
      .select('*')
      .eq('submission_id', submissionId);
    let maxPageNum = 0;
    let maxPos = 0;
    for (const p of (existingPages ?? []) as Array<Record<string, unknown>>) {
      maxPageNum = Math.max(maxPageNum, Number(p.page_number ?? 0));
      maxPos = Math.max(maxPos, Number(p.display_position ?? p.page_number ?? 0));
    }

    const now = new Date().toISOString();
    const rows = validateSubmissionPages(pages).map((p, idx) => {
      const base = toSubmissionPageInsertRow(submissionId, {
        ...p,
        pageNumber: maxPageNum + idx + 1,
      });
      if (legacy.pagePositionCols) {
        return {
          ...base,
          display_position: p.displayPosition ?? maxPos + idx + 1,
          notebook_page_number: p.notebookPageNumber ?? null,
          is_excluded: false,
          updated_at: now,
        };
      }
      const { display_position: _dp, notebook_page_number: _npn, ...legacyBase } = base as Record<string, unknown>;
      return legacyBase;
    });

    const { error: insErr } = await this.admin.from('submission_pages').insert(rows);
    if (insErr) throw new Error(insErr.message);

    if (legacy.submissionLifecycleCols) {
      await this.admin
        .from('submissions')
        .update({ version: Number((existing as Record<string, unknown>).version ?? 1) + 1, updated_at: now })
        .eq('id', submissionId);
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
    const legacy = await this.getLegacyCols();
    const { data: existing, error: fetchErr } = await this.admin
      .from('submissions')
      .select('*')
      .eq('id', submissionId)
      .maybeSingle();
    if (fetchErr || !existing) throw new Error('Submission not found');
    const existingRow = existing as Record<string, unknown>;
    if (actorRole !== 'owner' && String(existingRow.contributor_id) !== actorId) {
      throw new Error('You do not have permission to edit this submission.');
    }
    const { data: pageRow } = await this.admin
      .from('submission_pages')
      .select('id, storage_path')
      .eq('id', pageId)
      .eq('submission_id', submissionId)
      .maybeSingle();
    if (!pageRow) throw new Error('Page not found in this submission.');

    const now = new Date().toISOString();
    const updatePayload: Record<string, unknown> = {
      storage_bucket: newPage.storageBucket,
      storage_path: newPage.storagePath,
      original_filename: newPage.originalFilename,
      mime_type: newPage.mimeType,
      file_size_bytes: newPage.fileSizeBytes,
      width: newPage.width,
      height: newPage.height,
      rotation: normalizeRotation(newPage.rotation),
    };
    if (legacy.pagePositionCols) updatePayload.updated_at = now;

    await this.checkedWrite(
      () => this.admin.from('submission_pages').update(updatePayload).eq('id', pageId).eq('submission_id', submissionId),
      'Unable to replace submission page'
    );

    if (legacy.submissionLifecycleCols) {
      await this.admin
        .from('submissions')
        .update({ version: Number((existing as Record<string, unknown>).version ?? 1) + 1, updated_at: now })
        .eq('id', submissionId);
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
    const legacy = await this.getLegacyCols();
    const { data: existing, error: fetchErr } = await this.admin
      .from('submissions')
      .select('*')
      .eq('id', submissionId)
      .maybeSingle();
    if (fetchErr || !existing) throw new Error('Submission not found');
    const existingRow = existing as Record<string, unknown>;
    if (actorRole !== 'owner' && String(existingRow.contributor_id) !== actorId) {
      throw new Error('You do not have permission to reorder this submission.');
    }
    const currentVersion = Number(existingRow.version ?? 1);
    if (expectedVersion !== undefined && legacy.submissionLifecycleCols && expectedVersion !== currentVersion) {
      throw new Error(`Version conflict: expected v${expectedVersion}, current is v${currentVersion}. Please refresh.`);
    }

    const { error: rpcErr } = await this.admin.rpc('reorder_submission_pages', {
      p_actor_id: actorId,
      p_submission_id: submissionId,
      p_ordered_page_ids: orderedPageIds,
      p_expected_version: expectedVersion ?? null,
    });
    if (rpcErr) {
      const missingRpc = /reorder_submission_pages|PGRST202|does not exist/i.test(rpcErr.message);
      if (!missingRpc) throw new Error(rpcErr.message);
      const now = new Date().toISOString();
      if (legacy.pagePositionCols) {
        await Promise.all(
          orderedPageIds.map((pid, idx) =>
            this.checkedWrite(
              () =>
                this.admin
                  .from('submission_pages')
                  .update({ display_position: idx + 1, updated_at: now })
                  .eq('id', pid)
                  .eq('submission_id', submissionId),
              'Unable to reorder submission pages'
            )
          )
        );
      } else {
        await Promise.all(
          orderedPageIds.map((pid, idx) =>
            this.checkedWrite(
              () => this.admin.from('submission_pages').update({ page_number: 1000 + idx + 1 }).eq('id', pid).eq('submission_id', submissionId),
              'Unable to stage page reorder'
            )
          )
        );
        await Promise.all(
          orderedPageIds.map((pid, idx) =>
            this.checkedWrite(
              () => this.admin.from('submission_pages').update({ page_number: idx + 1 }).eq('id', pid).eq('submission_id', submissionId),
              'Unable to save page reorder'
            )
          )
        );
      }
      if (legacy.submissionLifecycleCols) {
        await this.admin
          .from('submissions')
          .update({ version: currentVersion + 1, updated_at: now })
          .eq('id', submissionId);
      }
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
    const legacy = await this.getLegacyCols();
    const { data: existing, error: fetchErr } = await this.admin
      .from('submissions')
      .select('*')
      .eq('id', submissionId)
      .maybeSingle();
    if (fetchErr || !existing) throw new Error('Submission not found');
    if (actorRole !== 'owner' && String((existing as Record<string, unknown>).contributor_id) !== actorId) {
      throw new Error('You do not have permission to update this submission.');
    }

    const now = new Date().toISOString();
    await Promise.all(
      updates.map((u) => {
        const patch: Record<string, unknown> = {};
        if (legacy.pagePositionCols) {
          patch.updated_at = now;
          if (u.notebook_page_number !== undefined) patch.notebook_page_number = u.notebook_page_number;
          if (u.is_excluded !== undefined) patch.is_excluded = u.is_excluded;
        }
        if (u.rotation !== undefined) patch.rotation = normalizeRotation(u.rotation);
        if (Object.keys(patch).length === 0) return Promise.resolve();
        return this.checkedWrite(
          () => this.admin.from('submission_pages').update(patch).eq('id', u.pageId).eq('submission_id', submissionId),
          'Unable to update submission page metadata'
        );
      })
    );

    if (legacy.submissionLifecycleCols) {
      await this.admin
        .from('submissions')
        .update({ version: Number((existing as Record<string, unknown>).version ?? 1) + 1, updated_at: now })
        .eq('id', submissionId);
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
    const legacy = await this.getLegacyCols();
    const { data: existing, error: fetchErr } = await this.admin
      .from('submissions')
      .select('*')
      .eq('id', submissionId)
      .maybeSingle();
    if (fetchErr || !existing) throw new Error('Submission not found');
    const existingRow = existing as Record<string, unknown>;
    if (actorRole !== 'owner' && String(existingRow.contributor_id) !== actorId) {
      throw new Error('You do not have permission to update this submission.');
    }

    const currentStatus = String(existingRow.status ?? 'submitted') as SubmissionLifecycleStatus;
    const currentVersion = Number(existingRow.version ?? 1);
    if (updates.expectedVersion !== undefined && legacy.submissionLifecycleCols && updates.expectedVersion !== currentVersion) {
      throw new Error(`Version conflict: expected v${updates.expectedVersion}, current is v${currentVersion}. Please refresh.`);
    }

    const check = validateLifecycleTransition(currentStatus, updates.status, actorRole);
    if (!check.ok) throw new Error(check.reason || 'Invalid lifecycle transition');

    const now = new Date().toISOString();
    if (legacy.submissionLifecycleCols) {
      const patch: Record<string, unknown> = {
        status: updates.status,
        version: currentVersion + 1,
        updated_at: now,
      };
      if (updates.review_note !== undefined) patch.review_note = updates.review_note?.trim() || null;
      if (actorRole === 'owner' && ['under_review', 'changes_requested', 'approved', 'finalized'].includes(updates.status)) {
        patch.reviewed_by = actorId;
        patch.reviewed_at = now;
      }
      if (updates.status === 'submitted' && currentStatus === 'draft') {
        patch.submitted_at = now;
      }
      await this.checkedWrite(
        () => this.admin.from('submissions').update(patch).eq('id', submissionId),
        'Unable to update submission lifecycle'
      );
    }

    if (updates.status === 'submitted' && currentStatus === 'draft') {
      const { count } = await this.admin
        .from('submission_pages')
        .select('id', { count: 'exact', head: true })
        .eq('submission_id', submissionId);
      await this.ensureTaskSlots(String(existingRow.task_id), Math.max(1, count ?? 1));
    }

    if (actorRole === 'owner' && (updates.status === 'approved' || updates.status === 'finalized')) {
      await this.approveSubmissionByOwner(actorId, submissionId).catch(() => undefined);
    }

    await this.logAudit(actorId, 'submission_lifecycle_updated', 'submissions', submissionId, { status: currentStatus }, {
      status: updates.status,
      review_note: updates.review_note ?? null,
    });

    const updated = (await this.listSubmissions({ includeHidden: true }, true)).find((s) => s.id === submissionId);
    if (!updated) throw new Error('Submission not found after lifecycle update.');
    return updated;
  }

  async getTaskSubjectId(taskId: string): Promise<string | null> {
    const { data } = await this.admin
      .from('tasks')
      .select('subject_id')
      .eq('id', taskId)
      .maybeSingle();
    return data?.subject_id ? String(data.subject_id) : null;
  }

  async getSubjectSelectionNumbers(
    subjectId: string
  ): Promise<Array<{ id: string; taskId: string; notebook_page_number: number | null }>> {
    const legacy = await this.getLegacyCols();
    const { data: taskRows } = await this.admin
      .from('tasks')
      .select('id')
      .eq('subject_id', subjectId)
      .is('merged_into_task_id', null);
    const taskIds = (taskRows ?? []).map((t) => String(t.id));
    if (taskIds.length === 0) return [];
    if (!legacy.selectionNumberCols) {
      const [{ data: selRows }, { data: clsRow }] = await Promise.all([
        this.admin
          .from('notebook_page_selections')
          .select('id, task_id, slot_number, selected_submission_page_id')
          .in('task_id', taskIds)
          .not('selected_submission_page_id', 'is', null),
        this.admin
          .from('classes')
          .select('settings')
          .order('created_at', { ascending: true })
          .limit(1)
          .maybeSingle(),
      ]);
      const clsSettings = (clsRow?.settings as Record<string, unknown>) || {};
      const legacyNums = (clsSettings.page_numbers_by_selection as Record<string, number | null>) || {};
      return (selRows ?? []).map((s) => ({
        id: String(s.id),
        taskId: String(s.task_id),
        notebook_page_number: legacyNums[String(s.id)] ?? null,
      }));
    }
    let query = this.admin
      .from('notebook_page_selections')
      .select('id, task_id, notebook_page_number, selected_submission_page_id')
      .in('task_id', taskIds)
      .not('selected_submission_page_id', 'is', null)
      .not('notebook_page_number', 'is', null);
    if (legacy.selectionSubjectCols) {
      query = query.eq('is_archived', false);
    }
    const { data: selRows } = await query;
    return (selRows ?? []).map((s) => ({
      id: String(s.id),
      taskId: String(s.task_id),
      notebook_page_number: Number(s.notebook_page_number),
    }));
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
    const legacy = await this.getLegacyCols();
    if (legacy.chaptersTable && legacy.selectionSubjectCols) {
      const { data: rpcRes, error: rpcErr } = await this.admin.rpc('approve_and_publish_submission', {
        p_actor_id: actorId,
        p_submission_id: submissionId,
        p_chapter_id: options?.chapterId ?? null,
        p_conflict_strategy: options?.conflictStrategy ?? 'fail',
        p_page_numbers: options?.pageNumbers ?? null,
      });
      if (rpcErr) {
        const msg = rpcErr.message || 'Approval failed';
        if (msg.includes('PAGE_CONFLICT:')) {
          const [, conflictNum] = msg.split(':');
          throw new Error(`Page #${conflictNum} already exists in this subject notebook. Choose Replace, Shift, or enter a different page number.`);
        }
        if (msg.includes('ARCHIVED_PAGE_NUMBER:')) {
          const [, arcNum] = msg.split(':');
          throw new Error(`Page #${arcNum} was deleted/archived and cannot be reused.`);
        }
        throw new Error(msg);
      }
      const resObj = (rpcRes as Record<string, unknown>) || {};
      return {
        taskId: String(resObj.task_id ?? ''),
        finalised: true,
        publishedSelectionIds: Array.isArray(resObj.published_selection_ids)
          ? resObj.published_selection_ids.map(String)
          : [],
        fulfilledReservations: Number(resObj.fulfilled_reservations ?? 0),
      };
    }

    const { data: subRow, error: subErr } = await this.admin
      .from('submissions')
      .select('id, task_id, is_hidden, pages:submission_pages(*)')
      .eq('id', submissionId)
      .maybeSingle();
    if (subErr) throw new Error(subErr.message);
    if (!subRow) throw new Error('Submission not found');
    if (subRow.is_hidden) throw new Error('Unhide this submission before approving it.');
    const rawPages = ((subRow.pages as Array<Record<string, unknown>>) || []).filter((p) => !Boolean(p.is_excluded));
    if (!rawPages.length) {
      throw new Error('This submission has no saved page records. Restore its uploaded photos before approving it.');
    }
    const subTaskId = String(subRow.task_id);
    const [{ data: taskRow }, { data: existingSelRows }] = await Promise.all([
      this.admin.from('tasks').select('subject_id').eq('id', subTaskId).maybeSingle(),
      this.admin
        .from('notebook_page_selections')
        .select('id, slot_number, selected_submission_page_id')
        .eq('task_id', subTaskId),
    ]);
    const existingSlots = (existingSelRows ?? []).map((s) => ({
      id: String(s.id),
      slot_number: Number(s.slot_number),
      selected_submission_page_id: s.selected_submission_page_id ? String(s.selected_submission_page_id) : null,
    }));
    const ownPageIds = new Set(rawPages.map((p) => String(p.id)));
    let maxSlot = existingSlots.reduce((m, s) => Math.max(m, s.slot_number), 0);

    const subjectNums = taskRow?.subject_id ? await this.getSubjectSelectionNumbers(String(taskRow.subject_id)) : [];
    const activeNumbers = subjectNums.map((s) => s.notebook_page_number).filter((n): n is number => n != null);
    let maxSubjectPg = activeNumbers.reduce((m, n) => Math.max(m, n), 0);

    const orderedPages = [...rawPages].sort(
      (a, b) => Number(a.display_position ?? a.page_number) - Number(b.display_position ?? b.page_number)
    );
    const maxTargetSlot = Math.max(maxSlot, orderedPages.length);
    await this.ensureTaskSlots(subTaskId, maxTargetSlot);

    const publishedSelectionIds: string[] = [];
    for (const page of orderedPages) {
      const pageId = String(page.id);
      const alreadyInSlot = existingSlots.find((s) => s.selected_submission_page_id === pageId);
      let targetSlotNum = alreadyInSlot?.slot_number ?? Number(page.page_number);
      const occupant = existingSlots.find((s) => s.slot_number === targetSlotNum);
      if (occupant && occupant.selected_submission_page_id && !ownPageIds.has(occupant.selected_submission_page_id)) {
        maxSlot += 1;
        targetSlotNum = maxSlot;
      }
      const sel = await this.selectNotebookPage(actorId, 'owner', subTaskId, targetSlotNum, {
        submissionPageId: pageId,
        rotationOverride: Number(page.rotation ?? 0),
        slotStatus: 'selected',
        includeInCompilation: true,
        actionType: 'select',
        reason: `Owner approved submission ${submissionId}`,
      });
      const explicitPgNum =
        options?.pageNumbers && Object.prototype.hasOwnProperty.call(options.pageNumbers, pageId)
          ? options.pageNumbers[pageId]
          : (page.notebook_page_number !== undefined && page.notebook_page_number !== null
              ? Number(page.notebook_page_number)
              : null);
      const targetPgNum = explicitPgNum ?? ++maxSubjectPg;
      await this.updateNotebookSlotNumber(actorId, subTaskId, sel.id, targetPgNum);
      maxSubjectPg = Math.max(maxSubjectPg, targetPgNum);
      publishedSelectionIds.push(sel.id);
    }

    if (legacy.submissionLifecycleCols) {
      await this.admin
        .from('submissions')
        .update({ status: 'approved', reviewed_by: actorId, reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', submissionId);
    }

    await this.finaliseTaskByOwner(actorId, subTaskId, true);
    return { taskId: subTaskId, finalised: true, publishedSelectionIds, fulfilledReservations: 0 };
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
    await this.checkedWrite(() => this.admin
      .from('submissions')
      .update({ is_hidden: updates.is_hidden, hidden_reason: updates.hidden_reason?.trim() || null })
      .eq('id', submissionId), 'Unable to update submission visibility');
    await this.logAudit(
      actorId,
      updates.is_hidden ? 'submission_hidden' : 'submission_restored',
      'submissions',
      submissionId,
      null,
      updates
    );
    const all = await this.listSubmissions({ includeHidden: true }, true);
    return all.find((s) => s.id === submissionId)!;
  }

  async deleteSubmissionByOwner(actorId: string, submissionId: string, reason?: string): Promise<void> {
    const { data, error } = await this.admin.rpc('admin_delete_submission', {
      p_actor_id: actorId,
      p_submission_id: submissionId,
      p_reason: reason ?? null,
    });
    if (error) {
      if (/owner authorization required/i.test(error.message)) throw new Error(error.message);

      // Safe owner-verified direct cleanup fallback whenever remote RPC is missing or outdated.
      const { data: submission, error: submissionError } = await this.admin
        .from('submissions')
        .select('task_id')
        .eq('id', submissionId)
        .single();
      if (submissionError || !submission) throw new Error(submissionError?.message || 'Submission not found.');
      const { data: task, error: taskError } = await this.admin
        .from('tasks')
        .select('class_id')
        .eq('id', submission.task_id)
        .single();
      if (taskError || !task?.class_id) throw new Error(taskError?.message || 'Submission task has no class scope.');
      const { data: actor, error: actorError } = await this.admin
        .from('students')
        .select('class_id, role, status')
        .eq('id', actorId)
        .single();
      if (actorError || !actor || actor.role !== 'owner' || actor.status !== 'approved' || actor.class_id !== task.class_id) {
        throw new Error(actorError?.message || 'Owner authorization and matching class scope are required.');
      }
      const { data: pages, error: pageError } = await this.admin
        .from('submission_pages')
        .select('id, storage_bucket, storage_path')
        .eq('submission_id', submissionId);
      if (pageError) throw new Error(`Unable to read submission files before deletion: ${pageError.message}`);
      const pageIds = (pages ?? []).map((p) => String(p.id));

      // Clear referencing rows so foreign keys never block deletion
      await this.checkedWrite(
        () => this.admin.from('reports').delete().eq('submission_id', submissionId),
        'Unable to clear submission reports'
      );
      if (pageIds.length > 0) {
        const legacy = await this.getLegacyCols();
        const clearSlot: Record<string, unknown> = {
          selected_submission_page_id: null,
          slot_status: 'missing',
          updated_at: new Date().toISOString(),
        };
        if (legacy.selectionLegacyCols) {
          clearSlot.submission_page_id = null;
          clearSlot.status = 'missing';
        }
        await this.checkedWrite(
          () => this.admin.from('notebook_page_selections').update(clearSlot).in('selected_submission_page_id', pageIds),
          'Unable to detach deleted pages from notebook slots'
        );
        await this.checkedWrite(
          () => this.admin.from('page_version_history').update({ previous_submission_page_id: null }).in('previous_submission_page_id', pageIds),
          'Unable to clear previous page history references'
        );
        await this.checkedWrite(
          () => this.admin.from('page_version_history').update({ new_submission_page_id: null }).in('new_submission_page_id', pageIds),
          'Unable to clear new page history references'
        );
      }

      const { error: deleteError } = await this.admin.from('submissions').delete().eq('id', submissionId);
      if (deleteError) throw new Error(`Unable to delete submission: ${deleteError.message}`);
      await this.logAudit(actorId, 'submission_deleted', 'submissions', submissionId, null, {
        pages_deleted: pages?.length ?? 0,
      }, reason ?? null);
      await this.removeTaskStorageObjects({
        page_objects: (pages ?? []).map((page) => ({ bucket: page.storage_bucket, path: page.storage_path })),
      });
      return;
    }
    if (!data || typeof data !== 'object') throw new Error('Submission deletion did not return a cleanup receipt. Apply migration 0009 first.');
    await this.removeTaskStorageObjects({ page_objects: (data as Record<string, unknown>).page_objects });
  }

  async permanentlyDeleteSubmissionsByOwner(actorId: string, submissionIds: string[], reason?: string): Promise<number> {
    const uniqueIds = [...new Set(submissionIds)];
    if (!uniqueIds.length) return 0;
    const { data, error } = await this.admin.rpc('admin_permanently_delete_submissions', {
      p_actor_id: actorId,
      p_submission_ids: uniqueIds,
      p_reason: reason ?? null,
    });
    if (error) {
      if (/owner authorization required/i.test(error.message)) throw new Error(error.message);
      for (const submissionId of uniqueIds) {
        await this.deleteSubmissionByOwner(actorId, submissionId, reason);
      }
      return uniqueIds.length;
    }
    if (!data || typeof data !== 'object') throw new Error('Bulk submission deletion did not return a cleanup receipt. Apply migration 0007 first.');
    const receipt = data as Record<string, unknown>;
    await this.removeTaskStorageObjects(receipt);
    return Number(receipt.deleted_count ?? uniqueIds.length);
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
    await this.ensureTaskSlots(taskId, slotNumber);
    const { data: current, error } = await this.admin
      .from('notebook_page_selections')
      .select('*')
      .eq('task_id', taskId)
      .eq('slot_number', slotNumber)
      .single();
    if (error || !current) throw new Error('Notebook page slot not found');

    const legacy = await this.getLegacyCols();
    if (actorRole !== 'owner') {
      const historyRow: Record<string, unknown> = {
        selection_id: current.id,
        task_id: taskId,
        slot_number: slotNumber,
        previous_submission_page_id: current.selected_submission_page_id,
        new_submission_page_id: input.submissionPageId,
        previous_rotation: current.rotation_override,
        new_rotation: current.rotation_override,
        action_type: 'student_suggestion',
        changed_by: actorId,
        reason: input.reason?.trim() || 'Suggested clearer alternative page',
      };
      if (legacy.historyChangedAt) historyRow.changed_at = new Date().toISOString();
      await this.checkedWrite(() => this.admin.from('page_version_history').insert(historyRow), 'Unable to record student page suggestion');
      const detail = await this.getTaskDetail(taskId, false);
      return detail!.selections!.find((s) => s.slot_number === slotNumber)!;
    }

    const nextPageId =
      input.submissionPageId !== undefined ? input.submissionPageId : current.selected_submission_page_id;
    const nextRotation =
      input.rotationOverride !== undefined
        ? normalizeRotation(input.rotationOverride)
        : Number(current.rotation_override ?? 0);
    const nextInclude =
      input.includeInCompilation !== undefined ? input.includeInCompilation : Boolean(current.include_in_compilation);
    const nextStatus: PageSlotStatus =
      input.slotStatus ?? (!nextInclude ? 'awaiting_review' : nextPageId ? 'selected' : 'missing');

    const slotUpdate: Record<string, unknown> = {
      selected_submission_page_id: nextPageId,
      rotation_override: nextRotation,
      slot_status: nextStatus,
      include_in_compilation: nextInclude,
      selected_by: actorId,
      note: input.note !== undefined ? input.note : current.note,
      updated_at: new Date().toISOString(),
    };
    if (legacy.selectionLegacyCols) {
      slotUpdate.submission_page_id = nextPageId;
      slotUpdate.status = nextStatus;
    }
    await this.checkedWrite(() => this.admin
      .from('notebook_page_selections')
      .update(slotUpdate)
      .eq('id', current.id), 'Unable to update notebook page selection');

    const actionType = input.actionType ?? (current.selected_submission_page_id ? 'replace' : 'select');
    const historyRow: Record<string, unknown> = {
      selection_id: current.id,
      task_id: taskId,
      slot_number: slotNumber,
      previous_submission_page_id: current.selected_submission_page_id,
      new_submission_page_id: nextPageId,
      previous_rotation: current.rotation_override,
      new_rotation: nextRotation,
      action_type: actionType,
      changed_by: actorId,
      reason: input.reason?.trim() || null,
    };
    if (legacy.historyChangedAt) historyRow.changed_at = new Date().toISOString();
    await this.checkedWrite(() => this.admin.from('page_version_history').insert(historyRow), 'Unable to record notebook page history');

    await this.logAudit(
      actorId,
      `notebook_page_${actionType}`,
      'notebook_page_selections',
      current.id,
      { selected_submission_page_id: current.selected_submission_page_id },
      { selected_submission_page_id: nextPageId, slot_status: nextStatus },
      input.reason ?? null
    );

    const detail = await this.getTaskDetail(taskId, true);
    return detail!.selections!.find((s) => s.slot_number === slotNumber)!;
  }

  async addNotebookSlot(actorId: string, taskId: string, note?: string | null): Promise<NotebookPageSelectionRecord> {
    const legacy = await this.getLegacyCols();
    const { data, error: readError } = await this.admin
      .from('notebook_page_selections')
      .select('slot_number')
      .eq('task_id', taskId)
      .order('slot_number', { ascending: false })
      .limit(1);
    if (readError) throw new Error(`Unable to determine the next notebook slot: ${readError.message}`);
    const nextSlot = (data && data[0] ? Number(data[0].slot_number) : 0) + 1;
    const insertRow: Record<string, unknown> = {
      task_id: taskId,
      slot_number: nextSlot,
      slot_status: 'missing',
      include_in_compilation: true,
      selected_by: actorId,
      note: note?.trim() || 'Missing page slot added by owner',
    };
    if (legacy.selectionLegacyCols) {
      insertRow.page_number = nextSlot;
      insertRow.status = 'missing';
    }
    await this.checkedWrite(() => this.admin.from('notebook_page_selections').insert(insertRow), 'Unable to add notebook page slot');
    await this.checkedWrite(() => this.admin.from('tasks').update({ expected_page_count: nextSlot }).eq('id', taskId), 'Unable to update expected task page count');
    const detail = await this.getTaskDetail(taskId, true);
    return detail!.selections!.find((s) => s.slot_number === nextSlot)!;
  }

  async reorderNotebookSlots(
    actorId: string,
    taskId: string,
    orderedSelectionIds: string[]
  ): Promise<NotebookPageSelectionRecord[]> {
    const legacy = await this.getLegacyCols();
    const { error: rpcErr } = await this.admin.rpc('reorder_notebook_slots_v2', {
      p_actor_id: actorId,
      p_task_id: taskId,
      p_ordered_selection_ids: orderedSelectionIds,
    });
    if (rpcErr) {
      const missingRpc = /reorder_notebook_slots_v2|PGRST202|does not exist/i.test(rpcErr.message);
      if (!missingRpc) throw new Error(rpcErr.message);
      await Promise.all(
        orderedSelectionIds.map((id, i) => {
          const stageUpdate: Record<string, unknown> = { slot_number: 1000 + i + 1 };
          if (legacy.selectionLegacyCols) stageUpdate.page_number = 1000 + i + 1;
          return this.checkedWrite(
            () =>
              this.admin
                .from('notebook_page_selections')
                .update(stageUpdate)
                .eq('id', id)
                .eq('task_id', taskId),
            'Unable to stage notebook slot reorder'
          );
        })
      );
      const now = new Date().toISOString();
      await Promise.all(
        orderedSelectionIds.map((id, i) => {
          const finalUpdate: Record<string, unknown> = { slot_number: i + 1, updated_at: now };
          if (legacy.selectionLegacyCols) finalUpdate.page_number = i + 1;
          return this.checkedWrite(
            () =>
              this.admin
                .from('notebook_page_selections')
                .update(finalUpdate)
                .eq('id', id)
                .eq('task_id', taskId),
            'Unable to save notebook slot order'
          );
        })
      );
    }
    await this.logAudit(actorId, 'notebook_slots_reordered', 'tasks', taskId, null, {
      ordered_selection_ids: orderedSelectionIds,
    });
    const { data: rows } = await this.admin
      .from('notebook_page_selections')
      .select('*')
      .eq('task_id', taskId)
      .order('slot_number', { ascending: true });
    return ((rows ?? []) as Array<Record<string, unknown>>).map((s) => ({
      id: String(s.id),
      task_id: String(s.task_id),
      slot_number: Number(s.slot_number),
      notebook_page_number: s.notebook_page_number !== undefined && s.notebook_page_number !== null
        ? Number(s.notebook_page_number)
        : Number(s.slot_number),
      selected_submission_page_id: s.selected_submission_page_id ? String(s.selected_submission_page_id) : null,
      rotation_override: Number(s.rotation_override ?? 0),
      slot_status: s.slot_status as PageSlotStatus,
      include_in_compilation: Boolean(s.include_in_compilation),
      selected_by: s.selected_by ? String(s.selected_by) : null,
      note: s.note ? String(s.note) : null,
      version: s.version !== undefined && s.version !== null ? Number(s.version) : 1,
      updated_at: String(s.updated_at),
      alternatives: [],
      version_history: [],
    }));
  }

  async reorderSubjectPages(
    actorId: string,
    subjectId: string,
    orderedSelectionIds: string[]
  ): Promise<string[]> {
    const legacy = await this.getLegacyCols();
    const uniqueIds = [...new Set(orderedSelectionIds)];
    if (legacy.selectionSubjectCols) {
      const { error } = await this.admin.rpc('reorder_subject_notebook_pages', {
        p_actor_id: actorId,
        p_subject_id: subjectId,
        p_ordered_selection_ids: uniqueIds,
      });
      if (error) throw new Error(error.message);
      await this.logAudit(actorId, 'subject_pages_reordered', 'subjects', subjectId, null, {
        ordered_selection_ids: uniqueIds,
      });
      return uniqueIds;
    }
    const { data: clsRow, error: clsErr } = await this.admin
      .from('classes')
      .select('id, settings')
      .order('created_at', { ascending: true })
      .limit(1)
      .single();
    if (clsErr || !clsRow) throw new Error('Class record not found');

    const prevSettings = (clsRow.settings as Record<string, unknown>) || {};
    const prevMap =
      prevSettings.page_order_by_subject && typeof prevSettings.page_order_by_subject === 'object'
        ? (prevSettings.page_order_by_subject as Record<string, string[]>)
        : {};
    const nextSettings = {
      ...prevSettings,
      page_order_by_subject: {
        ...prevMap,
        [subjectId]: uniqueIds,
      },
    };
    await this.checkedWrite(
      () =>
        this.admin
          .from('classes')
          .update({ settings: nextSettings, updated_at: new Date().toISOString() })
          .eq('id', clsRow.id),
      'Unable to save subject page order'
    );
    await this.logAudit(actorId, 'subject_pages_reordered', 'subjects', subjectId, null, {
      ordered_selection_ids: uniqueIds,
    });
    return uniqueIds;
  }

  async moveNotebookSlotToTask(
    actorId: string,
    selectionId: string,
    targetTaskId: string
  ): Promise<NotebookPageSelectionRecord> {
    const legacy = await this.getLegacyCols();
    const { data: maxRows } = await this.admin
      .from('notebook_page_selections')
      .select('slot_number')
      .eq('task_id', targetTaskId)
      .order('slot_number', { ascending: false })
      .limit(1);
    const nextSlot = Number((maxRows?.[0] as Record<string, unknown> | undefined)?.slot_number ?? 0) + 1;
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = {
      task_id: targetTaskId,
      slot_number: nextSlot,
      updated_at: now,
    };
    if (legacy.selectionLegacyCols) patch.page_number = nextSlot;
    await this.checkedWrite(
      () => this.admin.from('notebook_page_selections').update(patch).eq('id', selectionId),
      'Unable to move page to target chapter'
    );
    await this.logAudit(actorId, 'notebook_slot_moved', 'notebook_page_selections', selectionId, null, {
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

    // Delete in safe batches so large clears never hit PostgREST URL length limits
    const CHUNK = 40;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const batch = unique.slice(i, i + CHUNK);
      // Clear version history rows referencing these selections first in case remote FK lacks ON DELETE CASCADE
      await this.admin.from('page_version_history').delete().in('selection_id', batch);
      await this.checkedWrite(
        () => this.admin.from('notebook_page_selections').delete().in('id', batch),
        'Unable to delete selected notebook pages'
      );
    }

    // Prune deleted IDs from classes.settings order & manual page-number maps (leaves every other subject & submission untouched!)
    const { data: clsRow } = await this.admin
      .from('classes')
      .select('id, settings')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (clsRow) {
      const idSet = new Set(unique);
      const prevSettings = (clsRow.settings as Record<string, unknown>) || {};
      let dirty = false;
      const nextSettings: Record<string, unknown> = { ...prevSettings };

      if (prevSettings.page_order_by_subject && typeof prevSettings.page_order_by_subject === 'object') {
        const prevMap = prevSettings.page_order_by_subject as Record<string, string[]>;
        const nextMap: Record<string, string[]> = {};
        for (const [subjKey, arr] of Object.entries(prevMap)) {
          if (Array.isArray(arr)) {
            const filtered = arr.filter((id) => !idSet.has(id));
            if (filtered.length !== arr.length) dirty = true;
            nextMap[subjKey] = filtered;
          }
        }
        nextSettings.page_order_by_subject = nextMap;
      }

      if (prevSettings.page_numbers_by_selection && typeof prevSettings.page_numbers_by_selection === 'object') {
        const prevNums = prevSettings.page_numbers_by_selection as Record<string, number | null>;
        const nextNums: Record<string, number | null> = {};
        for (const [selKey, val] of Object.entries(prevNums)) {
          if (idSet.has(selKey)) {
            dirty = true;
            continue;
          }
          nextNums[selKey] = val;
        }
        nextSettings.page_numbers_by_selection = nextNums;
      }

      if (dirty) {
        await this.admin
          .from('classes')
          .update({ settings: nextSettings, updated_at: new Date().toISOString() })
          .eq('id', clsRow.id);
      }
    }

    await this.logAudit(actorId, 'notebook_slots_bulk_deleted', 'notebook_page_selections', null, null, {
      selection_ids: unique,
    });
    return unique.length;
  }

  async updateNotebookSlotNumber(
    actorId: string,
    taskId: string,
    selectionId: string,
    notebookPageNumber: number | null
  ): Promise<NotebookPageSelectionRecord> {
    const legacy = await this.getLegacyCols();
    const now = new Date().toISOString();
    if (notebookPageNumber !== null) {
      const subjectId = await this.getTaskSubjectId(taskId);
      if (subjectId) {
        const subjectNums = await this.getSubjectSelectionNumbers(subjectId);
        const dup = subjectNums.find((s) => s.id !== selectionId && s.notebook_page_number === notebookPageNumber);
        if (dup) {
          throw new Error(`Page #${notebookPageNumber} is already assigned to another page in this subject notebook.`);
        }
        if (legacy.selectionSubjectCols) {
          const { data: archivedHit } = await this.admin
            .from('notebook_page_selections')
            .select('id')
            .eq('subject_id', subjectId)
            .eq('notebook_page_number', notebookPageNumber)
            .eq('is_archived', true)
            .limit(1)
            .maybeSingle();
          if (archivedHit) {
            throw new Error(`Page #${notebookPageNumber} was previously deleted/archived and cannot be reused.`);
          }
        }
      }
    }
    if (legacy.selectionNumberCols) {
      await this.checkedWrite(
        () =>
          this.admin
            .from('notebook_page_selections')
            .update({ notebook_page_number: notebookPageNumber, updated_at: now })
            .eq('id', selectionId)
            .eq('task_id', taskId),
        'Unable to update notebook page number'
      );
    } else {
      const { data: clsRow } = await this.admin
        .from('classes')
        .select('id, settings')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (clsRow) {
        const prevSettings = (clsRow.settings as Record<string, unknown>) || {};
        const prevNums =
          prevSettings.page_numbers_by_selection && typeof prevSettings.page_numbers_by_selection === 'object'
            ? (prevSettings.page_numbers_by_selection as Record<string, number | null>)
            : {};
        await this.checkedWrite(
          () =>
            this.admin
              .from('classes')
              .update({
                settings: {
                  ...prevSettings,
                  page_numbers_by_selection: { ...prevNums, [selectionId]: notebookPageNumber },
                },
                updated_at: now,
              })
              .eq('id', clsRow.id),
          'Unable to save notebook page number'
        );
      }
    }
    await this.logAudit(actorId, 'notebook_slot_number_updated', 'notebook_page_selections', selectionId, null, {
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
    const { data: hist } = await this.admin
      .from('page_version_history')
      .select('*')
      .eq('id', versionHistoryId)
      .single();
    if (!hist) throw new Error('Version history entry not found');
    return this.selectNotebookPage(actorId, 'owner', hist.task_id, hist.slot_number, {
      submissionPageId: hist.previous_submission_page_id,
      rotationOverride: hist.previous_rotation,
      slotStatus: hist.previous_submission_page_id ? 'selected' : 'missing',
      includeInCompilation: true,
      actionType: 'restore',
      reason: reason?.trim() || 'Restored from version history',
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
    const legacy = await this.getLegacyCols();
    const reportRow: Record<string, unknown> = {
      task_id: input.taskId,
      submission_id: input.submissionId,
      submission_page_id: input.submissionPageId ?? null,
      reported_by: input.reportedBy,
      reason_category: input.reasonCategory,
      details: input.details.trim(),
    };
    if (legacy.reportLegacyCols) {
      reportRow.reporter_id = input.reportedBy;
      reportRow.reason = input.details.trim() || input.reasonCategory;
    }
    const { data, error } = await this.admin
      .from('reports')
      .insert(reportRow)
      .select('id')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to submit report');
    const list = await this.listReports(input.reportedBy, true);
    return list.find((r) => r.id === data.id)!;
  }

  async listReports(requesterId: string, isOwner: boolean): Promise<ReportRecord[]> {
    let query = this.admin
      .from('reports')
      .select(
        `*, task:tasks(title, subject:subjects(name)), reporter:students!reports_reported_by_fkey(display_name)`
      )
      .order('created_at', { ascending: false });
    if (!isOwner) query = query.eq('reported_by', requesterId);
    const { data, error } = await query;
    if (error) throw new Error(error.message);

    return ((data ?? []) as Array<Record<string, unknown>>).map((r) => {
      const task = (r.task as Record<string, unknown>) || {};
      const subject = (task.subject as Record<string, unknown>) || {};
      const reporter = (r.reporter as Record<string, unknown>) || {};
      return {
        id: String(r.id),
        task_id: String(r.task_id),
        task_title: String(task.title ?? ''),
        subject_name: String(subject.name ?? ''),
        submission_id: String(r.submission_id),
        submission_page_id: r.submission_page_id ? String(r.submission_page_id) : null,
        reported_by: String(r.reported_by),
        reported_by_name: String(reporter.display_name ?? ''),
        reason_category: r.reason_category as ReportCategory,
        details: String(r.details),
        status: r.status as ReportStatus,
        owner_note: r.owner_note ? String(r.owner_note) : null,
        reviewed_by: r.reviewed_by ? String(r.reviewed_by) : null,
        reviewed_at: r.reviewed_at ? String(r.reviewed_at) : null,
        created_at: String(r.created_at),
      };
    });
  }

  async reviewReportByOwner(
    actorId: string,
    reportId: string,
    updates: { status: ReportStatus; owner_note?: string | null }
  ): Promise<ReportRecord> {
    await this.checkedWrite(() => this.admin
      .from('reports')
      .update({
        status: updates.status,
        owner_note: updates.owner_note?.trim() || null,
        reviewed_by: actorId,
        reviewed_at: new Date().toISOString(),
      })
      .eq('id', reportId), 'Unable to review report');
    await this.logAudit(actorId, 'report_reviewed', 'reports', reportId, null, updates);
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
      if (!params.subjectId) throw new Error('Subject is required');
      const subj = subjectMap.get(params.subjectId);
      if (!subj) throw new Error('Subject not found');
      subjectName = subj.name;
      const orderMap = await this.getSubjectTaskOrderMap();
      const order = orderMap[params.subjectId] ?? [];
      const pos = new Map(order.map((id, idx) => [id, idx]));
      tasks = (await this.listTasks({ subjectId: params.subjectId }, true)).sort((a, b) => {
        const pa = pos.get(a.id);
        const pb = pos.get(b.id);
        if (pa !== undefined && pb !== undefined) return pa - pb;
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
        return a.academic_date.localeCompare(b.academic_date);
      });
      title = `Class 5 ${subj.short_name} Digital Notebook`;
    } else {
      const orderMap = await this.getSubjectTaskOrderMap();
      tasks = (await this.listTasks({}, true)).sort((a, b) => {
        const sA = subjectMap.get(a.subject_id)?.sort_order ?? 99;
        const sB = subjectMap.get(b.subject_id)?.sort_order ?? 99;
        if (sA !== sB) return sA - sB;
        const order = orderMap[a.subject_id] ?? [];
        const pos = new Map(order.map((id, idx) => [id, idx]));
        const pa = pos.get(a.id);
        const pb = pos.get(b.id);
        if (pa !== undefined && pb !== undefined) return pa - pb;
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
        return a.academic_date.localeCompare(b.academic_date);
      });
      title = 'Complete Class 5 Digital Notebook';
    }

    const existing = await this.listPdfArchives(true);
    const sameScope = existing.filter(
      (a) =>
        a.pdf_type === params.pdfType &&
        (a.academic_date ?? null) === (academicDate ?? null) &&
        (a.subject_id ?? null) === (params.subjectId ?? null)
    );
    const nextVersionNumber = sameScope.reduce((m, a) => Math.max(m, a.version_number), 0) + 1;

    const entries: PdfCompilationTaskEntry[] = [];
    const warnings: string[] = [];
    let totalSelectedPages = 0;
    let totalMissingPages = 0;

    const taskIds = tasks.map((t) => t.id);
    if (taskIds.length > 0) {
      const { data: selRows, error: selErr } = await this.admin
        .from('notebook_page_selections')
        .select('id, task_id, slot_number, slot_status, include_in_compilation, rotation_override, selected_submission_page_id')
        .in('task_id', taskIds)
        .order('slot_number', { ascending: true });
      if (selErr) throw new Error(selErr.message);

      const allSels = (selRows ?? []) as Array<Record<string, unknown>>;
      const pageIds = [
        ...new Set(
          allSels
            .map((s) => (s.selected_submission_page_id ? String(s.selected_submission_page_id) : ''))
            .filter(Boolean)
        ),
      ];

      const pageMap = new Map<string, Record<string, unknown>>();
      const signedUrlMap: Record<string, string> = {};
      if (pageIds.length > 0) {
        const { data: pageRows, error: pageErr } = await this.admin
          .from('submission_pages')
          .select('id, submission_id, storage_path, mime_type, width, height, rotation, created_at')
          .in('id', pageIds);
        if (pageErr) throw new Error(pageErr.message);

        const subIds = [
          ...new Set(((pageRows ?? []) as Array<Record<string, unknown>>).map((p) => String(p.submission_id)).filter(Boolean)),
        ];
        const subMap = new Map<string, Record<string, unknown>>();
        if (subIds.length > 0) {
          const { data: subRows } = await this.admin
            .from('submissions')
            .select('id, submitted_at, contributor:students!submissions_contributor_id_fkey(display_name, roll_number)')
            .in('id', subIds);
          for (const s of (subRows ?? []) as Array<Record<string, unknown>>) {
            subMap.set(String(s.id), s);
          }
        }

        const storagePaths: string[] = [];
        for (const p of (pageRows ?? []) as Array<Record<string, unknown>>) {
          pageMap.set(String(p.id), { ...p, submission: subMap.get(String(p.submission_id)) || {} });
          if (p.storage_path) storagePaths.push(String(p.storage_path));
        }
        Object.assign(signedUrlMap, await this.storage.getSignedUrls('notebook-pages', storagePaths, 3600));
      }

      const selsByTask = new Map<string, Array<Record<string, unknown>>>();
      for (const s of allSels) {
        const tid = String(s.task_id);
        const arr = selsByTask.get(tid) ?? [];
        arr.push(s);
        selsByTask.set(tid, arr);
      }

      for (const task of tasks) {
        const taskSels = selsByTask.get(task.id) ?? [];
        const pages: PdfCompilationTaskEntry['pages'] = [];
        const missingSlots: number[] = [];

        for (const slot of taskSels) {
          if (!slot.include_in_compilation) continue;
          const pageId = slot.selected_submission_page_id ? String(slot.selected_submission_page_id) : '';
          const pageRow = pageId ? pageMap.get(pageId) : undefined;
          if (!pageRow || slot.slot_status === 'missing') {
            missingSlots.push(Number(slot.slot_number));
            totalMissingPages += 1;
            continue;
          }
          const sub = (pageRow.submission as Record<string, unknown>) || {};
          const contributor = (sub.contributor as Record<string, unknown>) || {};
          const path = String(pageRow.storage_path ?? '');
          pages.push({
            selection_id: String(slot.id),
            slot_number: Number(slot.slot_number),
            slot_status: slot.slot_status as PdfCompilationTaskEntry['pages'][number]['slot_status'],
            rotation: normalizeRotation(Number(slot.rotation_override ?? 0) || Number(pageRow.rotation ?? 0)),
            width: Number(pageRow.width ?? 1200) || 1200,
            height: Number(pageRow.height ?? 1600) || 1600,
            contributor_name: String(contributor.display_name ?? 'Student'),
            contributor_roll: String(contributor.roll_number ?? ''),
            submitted_at: String(sub.submitted_at || pageRow.created_at || task.created_at),
            signed_url: signedUrlMap[path] ?? '',
            mime_type: String(pageRow.mime_type ?? 'image/jpeg'),
          });
          totalSelectedPages += 1;
        }

        if (missingSlots.length > 0) {
          warnings.push(
            `${task.subject_short_name} · "${task.title}" has missing page slot(s): Page ${missingSlots.join(', ')}.`
          );
        }
        if (pages.length > 0) {
          entries.push({ task, pages, missingSlots });
        }
      }
    }

    let subjectPageOrder: string[] | undefined;
    if (params.subjectId) {
      const { data: clsSettingsRow } = await this.admin
        .from('classes')
        .select('settings')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      const settingsObj = (clsSettingsRow?.settings as Record<string, unknown>) || {};
      const orderMap = settingsObj.page_order_by_subject as Record<string, string[]> | undefined;
      if (orderMap && Array.isArray(orderMap[params.subjectId])) {
        subjectPageOrder = orderMap[params.subjectId];
      }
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
    const existing = await this.listPdfArchives(true);
    const sameScope = existing.filter(
      (a) =>
        a.pdf_type === input.pdfType &&
        (a.academic_date ?? null) === (input.academicDate ?? null) &&
        (a.subject_id ?? null) === (input.subjectId ?? null)
    );
    const versionNumber = sameScope.reduce((m, a) => Math.max(m, a.version_number), 0) + 1;

    const storagePath = `class5/${input.pdfType}_v${versionNumber}_${crypto.randomUUID().slice(0, 8)}.pdf`;
    await this.storage.uploadObject('pdf-archives', storagePath, input.pdfBuffer, 'application/pdf');

    for (const prev of sameScope.filter((a) => a.status === 'published')) {
      await this.checkedWrite(() => this.admin.from('daily_pdf_archives').update({ status: 'archived' }).eq('id', prev.id), 'Unable to archive previous PDF version');
    }

    const legacy = await this.getLegacyCols();
    const pdfRow: Record<string, unknown> = {
      class_id: cls.id,
      pdf_type: input.pdfType,
      subject_id: input.subjectId ?? null,
      academic_date: input.academicDate ?? null,
      title: input.title.trim(),
      version_number: versionNumber,
      status: 'published',
      storage_bucket: 'pdf-archives',
      storage_path: storagePath,
      file_size_bytes: input.pdfBuffer.length,
      page_count: input.pageCount,
      task_count: input.taskCount,
      missing_pages_count: input.missingPagesCount,
      generation_warnings: input.generationWarnings,
      generated_by: input.actorId,
    };
    if (legacy.pdfLegacyCols) {
      pdfRow.version = versionNumber;
      pdfRow.published_by = input.actorId;
    }
    const { data, error } = await this.admin
      .from('daily_pdf_archives')
      .insert(pdfRow)
      .select('id')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to publish PDF archive');

    await this.logAudit(input.actorId, 'pdf_published', 'daily_pdf_archives', data.id, null, {
      title: input.title,
      version_number: versionNumber,
    });

    const list = await this.listPdfArchives(true);
    return list.find((a) => a.id === data.id)!;
  }

  async listPdfArchives(isOwner: boolean): Promise<PdfArchiveRecord[]> {
    let query = this.admin
      .from('daily_pdf_archives')
      .select('*, subject:subjects(name), generator:students!daily_pdf_archives_generated_by_fkey(display_name)')
      .order('published_at', { ascending: false });
    if (!isOwner) query = query.in('status', ['published', 'archived']);
    const { data, error } = await query;
    if (error) throw new Error(error.message);

    return Promise.all(
      ((data ?? []) as Array<Record<string, unknown>>).map(async (r) => ({
        id: String(r.id),
        class_id: String(r.class_id),
        pdf_type: r.pdf_type as PdfArchiveType,
        subject_id: r.subject_id ? String(r.subject_id) : null,
        subject_name: r.subject ? String((r.subject as Record<string, unknown>).name ?? '') : null,
        academic_date: r.academic_date ? String(r.academic_date) : null,
        title: String(r.title),
        version_number: Number(r.version_number),
        status: r.status as PdfArchiveStatus,
        storage_bucket: String(r.storage_bucket),
        storage_path: String(r.storage_path),
        file_size_bytes: Number(r.file_size_bytes ?? 0),
        page_count: Number(r.page_count ?? 0),
        task_count: Number(r.task_count ?? 0),
        missing_pages_count: Number(r.missing_pages_count ?? 0),
        generation_warnings: Array.isArray(r.generation_warnings)
          ? (r.generation_warnings as string[])
          : [],
        generated_by: String(r.generated_by),
        generated_by_name: String(((r.generator as Record<string, unknown>) || {}).display_name ?? ''),
        published_at: String(r.published_at),
        created_at: String(r.created_at),
        signed_url: await this.getSignedUrlIfPresent('pdf-archives', String(r.storage_path)),
      }))
    );
  }

  async updatePdfArchiveStatus(
    actorId: string,
    archiveId: string,
    status: PdfArchiveStatus
  ): Promise<PdfArchiveRecord> {
    await this.checkedWrite(() => this.admin.from('daily_pdf_archives').update({ status }).eq('id', archiveId), 'Unable to update PDF archive status');
    await this.logAudit(actorId, 'pdf_status_updated', 'daily_pdf_archives', archiveId, null, { status });
    const list = await this.listPdfArchives(true);
    return list.find((a) => a.id === archiveId)!;
  }

  async createFeedback(input: {
    studentId: string;
    category: FeedbackCategory;
    subjectId?: string | null;
    rating: number;
    message: string;
  }): Promise<FeedbackRecord> {
    const student = await this.getStudentById(input.studentId);
    if (!student) throw new Error('Student not found');
    const rating = Math.max(1, Math.min(5, Math.round(input.rating || 5)));
    const message = input.message.trim();

    const { data, error } = await this.admin
      .from('student_feedback')
      .insert({
        student_id: input.studentId,
        category: input.category,
        subject_id: input.subjectId ?? null,
        rating,
        message,
        status: 'open',
      })
      .select('*')
      .single();

    if (!error && data) {
      await this.logAudit(input.studentId, 'student_feedback_submitted', 'student_feedback', String(data.id), null, {
        category: input.category,
        rating,
      });
      return {
        id: String(data.id),
        student_id: String(data.student_id),
        student_name: student.display_name,
        student_roll: student.roll_number,
        category: data.category as FeedbackCategory,
        subject_id: data.subject_id ? String(data.subject_id) : null,
        rating: Number(data.rating ?? rating),
        message: String(data.message),
        status: (data.status as FeedbackStatus) || 'open',
        owner_reply: data.owner_reply ? String(data.owner_reply) : null,
        reviewed_by: data.reviewed_by ? String(data.reviewed_by) : null,
        reviewed_at: data.reviewed_at ? String(data.reviewed_at) : null,
        created_at: String(data.created_at),
      };
    }

    // Fallback when student_feedback table is not yet migrated in Supabase
    if (error && !/student_feedback|PGRST205|does not exist|could not find the table/i.test(error.message)) {
      throw new Error(error.message);
    }

    const cls = await this.getClassRecord();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const payload = {
      id,
      student_id: input.studentId,
      student_name: student.display_name,
      student_roll: student.roll_number,
      category: input.category,
      subject_id: input.subjectId ?? null,
      rating,
      message,
      status: 'open' as FeedbackStatus,
      owner_reply: null,
      reviewed_by: null,
      reviewed_at: null,
      created_at: now,
    };
    const { error: logErr } = await this.admin.from('audit_logs').insert({
      actor_id: input.studentId,
      class_id: cls.id,
      action: 'student_feedback_submitted',
      entity_type: 'student_feedback',
      entity_id: id,
      previous_value: null,
      new_value: payload,
      note: message,
    });
    if (logErr) throw new Error(logErr.message);
    return payload;
  }

  async listFeedback(requesterId: string, isOwner: boolean): Promise<FeedbackRecord[]> {
    let query = this.admin
      .from('student_feedback')
      .select('*, student:students!student_feedback_student_id_fkey(display_name, roll_number)')
      .order('created_at', { ascending: false });
    if (!isOwner) query = query.eq('student_id', requesterId);
    const { data, error } = await query;
    if (!error && data) {
      return (data as Array<Record<string, unknown>>).map((r) => {
        const st = (r.student as Record<string, unknown>) || {};
        return {
          id: String(r.id),
          student_id: String(r.student_id),
          student_name: String(st.display_name ?? 'Student'),
          student_roll: String(st.roll_number ?? ''),
          category: r.category as FeedbackCategory,
          subject_id: r.subject_id ? String(r.subject_id) : null,
          rating: Number(r.rating ?? 5),
          message: String(r.message ?? ''),
          status: (r.status as FeedbackStatus) || 'open',
          owner_reply: r.owner_reply ? String(r.owner_reply) : null,
          reviewed_by: r.reviewed_by ? String(r.reviewed_by) : null,
          reviewed_at: r.reviewed_at ? String(r.reviewed_at) : null,
          created_at: String(r.created_at),
        };
      });
    }

    if (error && !/student_feedback|PGRST205|does not exist|could not find the table/i.test(error.message)) {
      throw new Error(error.message);
    }

    // Fallback from audit_logs
    const { data: logs, error: logErr } = await this.admin
      .from('audit_logs')
      .select('*')
      .eq('entity_type', 'student_feedback')
      .order('created_at', { ascending: false })
      .limit(200);
    if (logErr) throw new Error(logErr.message);

    const byId = new Map<string, FeedbackRecord>();
    for (const row of ((logs ?? []) as Array<Record<string, unknown>>).reverse()) {
      const nv = (row.new_value as Record<string, unknown>) || {};
      const eid = row.entity_id ? String(row.entity_id) : '';
      if (!eid) continue;
      if (row.action === 'student_feedback_submitted') {
        byId.set(eid, {
          id: eid,
          student_id: String(nv.student_id ?? row.actor_id),
          student_name: String(nv.student_name ?? 'Student'),
          student_roll: String(nv.student_roll ?? ''),
          category: (nv.category as FeedbackCategory) || 'general',
          subject_id: nv.subject_id ? String(nv.subject_id) : null,
          rating: Number(nv.rating ?? 5),
          message: String(nv.message ?? row.note ?? ''),
          status: 'open',
          owner_reply: null,
          reviewed_by: null,
          reviewed_at: null,
          created_at: String(row.created_at),
        });
      } else if (row.action === 'student_feedback_reviewed' && byId.has(eid)) {
        const cur = byId.get(eid)!;
        cur.status = (nv.status as FeedbackStatus) || cur.status;
        cur.owner_reply = nv.owner_reply ? String(nv.owner_reply) : cur.owner_reply;
        cur.reviewed_by = String(row.actor_id);
        cur.reviewed_at = String(row.created_at);
      }
    }

    return [...byId.values()]
      .filter((f) => isOwner || f.student_id === requesterId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async reviewFeedbackByOwner(
    actorId: string,
    feedbackId: string,
    updates: { status: FeedbackStatus; owner_reply?: string | null }
  ): Promise<FeedbackRecord> {
    const now = new Date().toISOString();
    const { data, error } = await this.admin
      .from('student_feedback')
      .update({
        status: updates.status,
        owner_reply: updates.owner_reply?.trim() || null,
        reviewed_by: actorId,
        reviewed_at: now,
      })
      .eq('id', feedbackId)
      .select('*')
      .single();

    if (!error && data) {
      await this.logAudit(actorId, 'student_feedback_reviewed', 'student_feedback', feedbackId, null, {
        status: updates.status,
      });
      const list = await this.listFeedback(actorId, true);
      return list.find((f) => f.id === feedbackId)!;
    }

    if (error && !/student_feedback|PGRST205|does not exist|could not find the table/i.test(error.message)) {
      throw new Error(error.message);
    }

    await this.logAudit(actorId, 'student_feedback_reviewed', 'student_feedback', feedbackId, null, {
      status: updates.status,
      owner_reply: updates.owner_reply?.trim() || null,
    });
    const list = await this.listFeedback(actorId, true);
    const updated = list.find((f) => f.id === feedbackId);
    if (!updated) throw new Error('Feedback entry not found');
    return updated;
  }

  private async buildScoreboardEntries(): Promise<AdminScoreboardEntry[]> {
    const legacy = await this.getLegacyCols();
    const [studentsRes, scoresRes, subsRes] = await Promise.all([
      this.admin
        .from('students')
        .select('id, display_name, roll_number, profile_photo_path, status, updated_at')
        .eq('status', 'approved'),
      this.admin.from('student_scores').select('*'),
      legacy.submissionLifecycleCols
        ? this.admin
            .from('submissions')
            .select('id, contributor_id, is_hidden, status, submission_pages(id, is_excluded)')
            .eq('is_hidden', false)
        : this.admin
            .from('submissions')
            .select('id, contributor_id, is_hidden, submission_pages(id)')
            .eq('is_hidden', false),
    ]);

    if (studentsRes.error) throw new Error(studentsRes.error.message);
    if (subsRes.error) throw new Error(subsRes.error.message);

    const scoreMap = new Map<string, Record<string, unknown>>();
    if (!scoresRes.error) {
      for (const r of (scoresRes.data ?? []) as Array<Record<string, unknown>>) {
        scoreMap.set(String(r.student_id), r);
      }
    } else if (/student_scores|PGRST205|does not exist|could not find the table/i.test(scoresRes.error.message)) {
      // Fallback: read latest saved score overrides from audit_logs when migration 0015 hasn't run yet
      const { data: scoreLogs } = await this.admin
        .from('audit_logs')
        .select('entity_id, new_value, created_at')
        .eq('action', 'student_score_updated')
        .order('created_at', { ascending: false })
        .limit(500);
      for (const log of (scoreLogs ?? []) as Array<Record<string, unknown>>) {
        const sid = String(log.entity_id ?? '');
        if (!sid || scoreMap.has(sid)) continue;
        const nv = (log.new_value as Record<string, unknown>) || {};
        scoreMap.set(sid, { ...nv, student_id: sid, updated_at: String(log.created_at ?? '') });
      }
    } else {
      throw new Error(scoresRes.error.message);
    }

    const subCountMap = new Map<string, number>();
    const pageCountMap = new Map<string, number>();
    for (const row of (subsRes.data ?? []) as unknown as Array<Record<string, unknown>>) {
      const status = row.status ? String(row.status) : 'approved';
      if (legacy.submissionLifecycleCols && status !== 'approved' && status !== 'finalized') continue;
      const cid = String(row.contributor_id ?? '');
      if (!cid) continue;
      subCountMap.set(cid, (subCountMap.get(cid) ?? 0) + 1);
      const pgs = ((row.submission_pages as Array<Record<string, unknown>>) ?? []).filter((p) => !p.is_excluded);
      pageCountMap.set(cid, (pageCountMap.get(cid) ?? 0) + pgs.length);
    }

    const students = ((studentsRes.data ?? []) as Array<Record<string, unknown>>).filter(
      (s) => !String(s.roll_number ?? '').startsWith('REMOVED-')
    );

    const entries = await Promise.all(
      students.map(async (st) => {
        const id = String(st.id);
        const sRow = scoreMap.get(id);
        const subsCount = subCountMap.get(id) ?? 0;
        const pagesCount = pageCountMap.get(id) ?? 0;
        const points = sRow ? Number(sRow.score_points ?? 0) : pagesCount * 10;
        const alias = sRow?.display_alias ? String(sRow.display_alias).trim() : null;
        const publicName = alias || String(st.display_name ?? 'Student');
        const photoPath = st.profile_photo_path ? String(st.profile_photo_path) : null;
        const photoUrl = photoPath
          ? await this.storage.getSignedUrl('student-avatars', photoPath, 3600).catch(() => null)
          : null;
        return {
          rank: 0,
          student_id: id,
          public_name: publicName,
          score_points: points,
          approved_pages_count: pagesCount,
          approved_submissions_count: subsCount,
          badge_title: sRow?.badge_title ? String(sRow.badge_title) : null,
          profile_photo_url: photoUrl,
          updated_at: sRow?.updated_at ? String(sRow.updated_at) : String(st.updated_at),
          display_name: String(st.display_name ?? 'Student'),
          roll_number: String(st.roll_number ?? ''),
          display_alias: alias,
          admin_note: sRow?.admin_note ? String(sRow.admin_note) : null,
          status: (st.status as AccountStatus) || 'approved',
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
    const { data: existing, error: readErr } = await this.admin
      .from('student_scores')
      .select('*')
      .eq('student_id', studentId)
      .maybeSingle();

    const tableMissing = Boolean(
      readErr && /student_scores|PGRST205|does not exist|could not find the table/i.test(readErr.message)
    );
    if (readErr && !tableMissing) throw new Error(readErr.message);

    let prevRow = existing as Record<string, unknown> | null;
    if (tableMissing) {
      const { data: prevLogs } = await this.admin
        .from('audit_logs')
        .select('new_value')
        .eq('action', 'student_score_updated')
        .eq('entity_id', studentId)
        .order('created_at', { ascending: false })
        .limit(1);
      prevRow = (prevLogs?.[0]?.new_value as Record<string, unknown>) ?? null;
    }

    const now = new Date().toISOString();
    const payload = {
      student_id: studentId,
      display_alias:
        updates.display_alias !== undefined
          ? updates.display_alias?.trim() || null
          : prevRow?.display_alias ?? null,
      score_points:
        updates.score_points !== undefined
          ? Math.max(0, Math.trunc(updates.score_points))
          : Number(prevRow?.score_points ?? 0),
      badge_title:
        updates.badge_title !== undefined
          ? updates.badge_title?.trim() || null
          : prevRow?.badge_title ?? null,
      admin_note:
        updates.admin_note !== undefined
          ? updates.admin_note?.trim() || null
          : prevRow?.admin_note ?? null,
      updated_by: actorId,
      updated_at: now,
    };

    if (!tableMissing) {
      const { error } = await this.admin.from('student_scores').upsert(payload, { onConflict: 'student_id' });
      if (error && !/student_scores|PGRST205|does not exist|could not find the table/i.test(error.message)) {
        throw new Error(error.message);
      }
    }
    await this.logAudit(actorId, 'student_score_updated', 'student_scores', studentId, prevRow ?? null, payload);
    const all = await this.listAdminScoreboard();
    const found = all.find((e) => e.student_id === studentId);
    if (!found) throw new Error('Student not found');
    return found;
  }

  async listAuditLogs(limit: number = 100, offset: number = 0): Promise<AuditLogRecord[]> {
    const safeLimit = Math.max(1, Math.min(300, Math.trunc(limit)));
    const safeOffset = Math.max(0, Math.trunc(offset));
    const { data, error } = await this.admin
      .from('audit_logs')
      .select('*, actor:students!audit_logs_actor_id_fkey(display_name, role)')
      .order('created_at', { ascending: false })
      .range(safeOffset, safeOffset + safeLimit - 1);
    if (error) throw new Error(error.message);

    return ((data ?? []) as Array<Record<string, unknown>>).map((r) => {
      const actor = (r.actor as Record<string, unknown>) || {};
      return {
        id: String(r.id),
        actor_id: String(r.actor_id),
        actor_name: String(actor.display_name ?? ''),
        actor_role: (actor.role as 'owner' | 'student') || 'owner',
        action: String(r.action),
        entity_type: String(r.entity_type),
        entity_id: r.entity_id ? String(r.entity_id) : null,
        previous_value: (r.previous_value as Record<string, unknown>) ?? null,
        new_value: (r.new_value as Record<string, unknown>) ?? null,
        note: r.note ? String(r.note) : null,
        created_at: String(r.created_at),
      };
    });
  }

  async getLiveAppConfig(): Promise<Record<string, unknown> | null> {
    const { data, error } = await this.admin
      .from('audit_logs')
      .select('new_value')
      .eq('action', 'app_config_updated')
      .eq('entity_type', 'app_config')
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !data || data.length === 0) return null;
    return (data[0].new_value as Record<string, unknown>) ?? null;
  }

  async saveLiveAppConfig(actorId: string, config: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.logAudit(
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
