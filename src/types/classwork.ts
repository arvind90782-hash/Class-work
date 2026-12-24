export type UserRole = 'owner' | 'student';
export type AccountStatus = 'pending' | 'approved' | 'suspended';

export type TaskStatus =
  | 'awaiting_review'
  | 'in_progress'
  | 'needs_attention'
  | 'finalised';

export type SubmissionLifecycleStatus =
  | 'draft'
  | 'uploading'
  | 'submitted'
  | 'under_review'
  | 'changes_requested'
  | 'approved'
  | 'finalized';

export type PageSlotStatus =
  | 'awaiting_review'
  | 'available_alternatives'
  | 'selected'
  | 'needs_replacement'
  | 'missing'
  | 'finalised';

export type ReportCategory =
  | 'unclear_photo'
  | 'incomplete_work'
  | 'wrong_subject_or_date'
  | 'potential_error'
  | 'inappropriate'
  | 'other';

export type ReportStatus = 'open' | 'reviewed' | 'resolved' | 'dismissed';

export type PdfArchiveType =
  | 'daily_combined'
  | 'subject_notebook'
  | 'complete_class_notebook';

export type PdfArchiveStatus = 'draft' | 'published' | 'archived';

export interface ClassRecord {
  id: string;
  name: string;
  description: string | null;
  invite_code: string;
  academic_year: string;
  timezone: string;
  created_at: string;
  updated_at: string;
}

export interface StudentProfile {
  id: string;
  class_id: string;
  display_name: string;
  roll_number: string;
  email: string | null;
  contact: string | null;
  profile_photo_path?: string | null;
  profile_photo_url?: string | null;
  role: UserRole;
  status: AccountStatus;
  created_at: string;
  updated_at: string;
}

export interface SubjectRecord {
  id: string;
  class_id: string;
  name: string;
  short_name: string;
  code: string;
  sort_order: number;
  is_active: boolean;
}

export interface SubmissionPageRecord {
  id: string;
  submission_id: string;
  page_number: number;
  display_position: number;
  notebook_page_number: number | null;
  is_excluded: boolean;
  storage_bucket: string;
  storage_path: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  width: number;
  height: number;
  rotation: number;
  created_at: string;
  updated_at?: string;
  file_hash?: string | null;
  signed_url?: string;
  contributor_id?: string;
  contributor_name?: string;
  contributor_roll?: string;
  submitted_at?: string;
}

export interface ChapterRecord {
  id: string;
  class_id: string;
  subject_id: string;
  title: string;
  normalized_title: string;
  display_order: number;
  is_archived: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  page_count?: number;
}

export interface ReservedPageRecord {
  id: string;
  class_id: string;
  subject_id: string;
  chapter_id: string | null;
  notebook_page_number: number;
  status: 'reserved' | 'fulfilled' | 'cancelled';
  label: string | null;
  reserved_by: string | null;
  fulfilled_selection_id: string | null;
  created_at: string;
  fulfilled_at: string | null;
}

export interface SubmissionDuplicateReport {
  exactFileMatches: Array<{
    pageId: string;
    originalFilename: string;
    fileHash: string;
    matchingPageId: string;
    matchingSubmissionId: string;
    matchingContributorName: string;
  }>;
  pageNumberConflicts: Array<{
    pageId: string;
    requestedNumber: number;
    existingSelectionId: string;
    existingChapterTitle: string | null;
  }>;
  reservedNumberMatches: Array<{
    pageId: string;
    notebookPageNumber: number;
    reservationId: string;
    label: string | null;
  }>;
}

export interface SubmissionRecord {
  id: string;
  task_id: string;
  chapter_id?: string | null;
  chapter_title?: string | null;
  contributor_id: string;
  contributor_name: string;
  contributor_roll: string;
  academic_date: string;
  notes: string | null;
  confirmation_checked: boolean;
  is_hidden: boolean;
  hidden_reason: string | null;
  status: SubmissionLifecycleStatus;
  version: number;
  review_note?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  submitted_at: string;
  updated_at?: string;
  pages: SubmissionPageRecord[];
  task_title?: string;
  subject_id?: string;
  subject_name?: string;
  subject_short_name?: string;
}

export interface PageVersionHistoryRecord {
  id: string;
  selection_id: string;
  task_id: string;
  slot_number: number;
  previous_submission_page_id: string | null;
  new_submission_page_id: string | null;
  previous_rotation: number;
  new_rotation: number;
  action_type:
    | 'select'
    | 'replace'
    | 'restore'
    | 'rotate'
    | 'remove_from_compilation'
    | 'mark_missing'
    | 'mark_needs_replacement'
    | 'student_suggestion';
  changed_by: string;
  changed_by_name: string;
  reason: string | null;
  created_at: string;
}

export interface NotebookPageSelectionRecord {
  id: string;
  task_id: string;
  subject_id?: string;
  chapter_id?: string | null;
  slot_number: number;
  display_order?: number;
  notebook_page_number: number | null;
  is_archived?: boolean;
  version: number;
  selected_submission_page_id: string | null;
  rotation_override: number;
  slot_status: PageSlotStatus;
  include_in_compilation: boolean;
  selected_by: string | null;
  selected_by_name?: string | null;
  note: string | null;
  updated_at: string;
  selected_page?: SubmissionPageRecord | null;
  alternatives: SubmissionPageRecord[];
  version_history: PageVersionHistoryRecord[];
}

export interface TaskRecord {
  id: string;
  class_id: string;
  subject_id: string;
  subject_name: string;
  subject_short_name: string;
  subject_code: string;
  academic_date: string;
  title: string;
  chapter: string | null;
  chapter_id?: string | null;
  exercise: string | null;
  page_numbers: string | null;
  question_numbers: string | null;
  instructions: string | null;
  status: TaskStatus;
  expected_page_count: number;
  created_by: string;
  created_by_name: string;
  finalised_by: string | null;
  finalised_at: string | null;
  merged_into_task_id: string | null;
  created_at: string;
  updated_at: string;
  submission_count: number;
  total_pages_uploaded: number;
  selected_pages_count: number;
  missing_pages_count: number;
  submissions?: SubmissionRecord[];
  selections?: NotebookPageSelectionRecord[];
}

export interface ReportRecord {
  id: string;
  task_id: string;
  task_title: string;
  subject_name: string;
  submission_id: string;
  submission_page_id: string | null;
  reported_by: string;
  reported_by_name: string;
  reason_category: ReportCategory;
  details: string;
  status: ReportStatus;
  owner_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export interface PdfArchiveRecord {
  id: string;
  class_id: string;
  pdf_type: PdfArchiveType;
  subject_id: string | null;
  subject_name?: string | null;
  academic_date: string | null;
  title: string;
  version_number: number;
  status: PdfArchiveStatus;
  storage_bucket: string;
  storage_path: string;
  file_size_bytes: number;
  page_count: number;
  task_count: number;
  missing_pages_count: number;
  generation_warnings: string[];
  generated_by: string;
  generated_by_name: string;
  published_at: string;
  created_at: string;
  signed_url?: string;
}

export interface AuditLogRecord {
  id: string;
  actor_id: string;
  actor_name: string;
  actor_role: UserRole;
  action: string;
  entity_type: string;
  entity_id: string | null;
  previous_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  note: string | null;
  created_at: string;
}

export interface InfrastructureStatus {
  mode: 'supabase' | 'local_sqlite';
  supabaseConfigured: boolean;
  supabaseSchemaPending?: boolean;
  supabaseSchemaMessage?: string | null;
  firebaseConfigured: boolean;
  firebaseProjectId: string | null;
  missingEnvVars: string[];
  ownerBootstrapped: boolean;
  timezone: 'Asia/Kolkata';
}

export interface SimilarTaskSuggestion {
  task: TaskRecord;
  score: number;
  matchReasons: string[];
}

export interface AuthSessionResponse {
  authenticated: boolean;
  user: StudentProfile | null;
  classInfo: Pick<ClassRecord, 'id' | 'name' | 'description' | 'academic_year' | 'timezone'> & {
    invite_code?: string;
  };
  infrastructure: InfrastructureStatus;
}

export interface DashboardSummary {
  selectedDate: string;
  todayIst: string;
  subjects: Array<
    SubjectRecord & {
      dateTaskCount: number;
      totalTaskCount: number;
      finalisedTaskCount: number;
      missingPagesCount: number;
    }
  >;
  todayTaskCount: number;
  pendingReviewCount: number;
  missingNotebookPagesCount: number;
  openReportsCount: number;
  pendingStudentsCount: number;
  latestSubmissions: SubmissionRecord[];
  recentPdfs: PdfArchiveRecord[];
  recentDates: Array<{
    academic_date: string;
    task_count: number;
    submission_count: number;
  }>;
}

export interface PdfCompilationTaskEntry {
  task: TaskRecord;
  pages: Array<{
    selection_id?: string;
    slot_number: number;
    slot_status: PageSlotStatus;
    rotation: number;
    width: number;
    height: number;
    contributor_name: string;
    contributor_roll: string;
    submitted_at: string;
    signed_url: string;
    mime_type: string;
  }>;
  missingSlots: number[];
}

export type FeedbackCategory = 'general' | 'notebook_pages' | 'bug_report' | 'feature_request';
export type FeedbackStatus = 'open' | 'reviewed' | 'resolved';

export interface FeedbackRecord {
  id: string;
  student_id: string;
  student_name: string;
  student_roll: string;
  category: FeedbackCategory;
  subject_id?: string | null;
  rating: number;
  message: string;
  status: FeedbackStatus;
  owner_reply?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface PdfCompilationPayload {
  pdfType: PdfArchiveType;
  title: string;
  className: string;
  academicDate: string | null;
  subjectName: string | null;
  nextVersionNumber: number;
  generatedAtIst: string;
  entries: PdfCompilationTaskEntry[];
  subject_page_order?: string[];
  warnings: string[];
  totalSelectedPages: number;
  totalMissingPages: number;
}

export interface SubjectNotebookPageItem {
  selection_id: string;
  task_id: string;
  subject_id: string;
  chapter_id: string | null;
  chapter_title: string;
  display_order: number;
  notebook_page_number: number | null;
  slot_number: number;
  slot_status: PageSlotStatus;
  include_in_compilation: boolean;
  is_archived: boolean;
  rotation: number;
  note: string | null;
  version: number;
  selected_submission_page_id: string | null;
  academic_date: string;
  task_title: string;
  page: SubmissionPageRecord | null;
  alternatives: SubmissionPageRecord[];
  version_history: PageVersionHistoryRecord[];
}

export interface SubjectNotebookData {
  subject: SubjectRecord;
  chapters: ChapterRecord[];
  pages: SubjectNotebookPageItem[];
  reservedPages: ReservedPageRecord[];
  nextPageNumber: number;
  archivedNumbers: number[];
}

export interface ScoreboardEntry {
  rank: number;
  student_id: string;
  public_name: string;
  score_points: number;
  approved_pages_count: number;
  approved_submissions_count: number;
  badge_title: string | null;
  profile_photo_url: string | null;
  updated_at: string;
}

export interface AdminScoreboardEntry extends ScoreboardEntry {
  display_name: string;
  roll_number: string;
  display_alias: string | null;
  admin_note: string | null;
  status: AccountStatus;
}
