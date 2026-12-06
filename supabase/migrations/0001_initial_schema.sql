-- ==============================================================================
-- Classwork — Class 5 Digital Notebook & School Work Archive
-- Migration 0001: Complete Relational Schema, Indexes, RLS & Private Storage
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. classes
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  invite_code TEXT NOT NULL DEFAULT encode(gen_random_bytes(12), 'hex'),
  academic_year TEXT NOT NULL DEFAULT '2026-27',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade-safe column additions if an older classes table already existed
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS invite_code TEXT NOT NULL DEFAULT encode(gen_random_bytes(12), 'hex');
ALTER TABLE public.classes ALTER COLUMN invite_code SET DEFAULT encode(gen_random_bytes(12), 'hex');
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS academic_year TEXT NOT NULL DEFAULT '2026-27';
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata';
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- Older Classwork databases require this legacy column. The current app reads
-- invite_code, while the default keeps legacy NOT NULL inserts valid during upgrade.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'classes' AND column_name = 'invite_code_hash'
  ) THEN
    EXECUTE 'ALTER TABLE public.classes ALTER COLUMN invite_code_hash SET DEFAULT crypt(encode(gen_random_bytes(12), ''hex''), gen_salt(''bf''))';
    EXECUTE 'UPDATE public.classes SET invite_code_hash = crypt(encode(gen_random_bytes(12), ''hex''), gen_salt(''bf'')) WHERE invite_code_hash IS NULL';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_classes_name ON public.classes (name);

-- ------------------------------------------------------------------------------
-- 2. students (includes the sole owner/admin account with role = 'owner')
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  firebase_uid TEXT UNIQUE,
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 2 AND 80),
  roll_number TEXT NOT NULL CHECK (char_length(trim(roll_number)) BETWEEN 1 AND 24),
  email TEXT UNIQUE,
  contact TEXT,
  profile_photo_path TEXT,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('owner', 'student')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, roll_number)
);

-- Upgrade-safe column additions if an older students table already existed
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS firebase_uid TEXT UNIQUE;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS email TEXT UNIQUE;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS contact TEXT;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS profile_photo_path TEXT;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student';
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.students ALTER COLUMN id SET DEFAULT gen_random_uuid();
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'is_owner'
  ) THEN
    EXECUTE 'UPDATE public.students SET role = CASE WHEN is_owner THEN ''owner'' ELSE ''student'' END';
  END IF;
END $$;

-- Guarantee at most ONE owner across the entire platform
CREATE UNIQUE INDEX IF NOT EXISTS idx_students_single_owner
  ON public.students (role)
  WHERE role = 'owner';

CREATE INDEX IF NOT EXISTS idx_students_class_status ON public.students (class_id, status);
CREATE INDEX IF NOT EXISTS idx_students_auth_user_id ON public.students (auth_user_id);
CREATE INDEX IF NOT EXISTS idx_students_firebase_uid ON public.students (firebase_uid);

-- ------------------------------------------------------------------------------
-- 3. subjects (exact 6 Class 5 subjects)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  code TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, code)
);

-- Fill columns added to older versions of the Classwork schema before indexes/seeds use them.
ALTER TABLE public.subjects ADD COLUMN IF NOT EXISTS short_name TEXT;
ALTER TABLE public.subjects ADD COLUMN IF NOT EXISTS code TEXT;
ALTER TABLE public.subjects ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
UPDATE public.subjects SET short_name = name WHERE short_name IS NULL OR short_name = '';
UPDATE public.subjects SET code = CASE
  WHEN lower(name) = 'english' THEN 'ENG'
  WHEN lower(name) LIKE 'evs%' THEN 'EVS'
  WHEN lower(name) = 'hindi' THEN 'HIN'
  WHEN lower(name) = 'mathematics' THEN 'MAT'
  WHEN lower(name) = 'computer' THEN 'CMP'
  WHEN lower(name) = 'music' THEN 'MUS'
  ELSE 'SUBJ' || upper(substr(replace(id::text, '-', ''), 1, 8))
END WHERE code IS NULL OR code = '';
ALTER TABLE public.subjects ALTER COLUMN short_name SET NOT NULL;
ALTER TABLE public.subjects ALTER COLUMN code SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_subjects_class_code ON public.subjects (class_id, code);

CREATE INDEX IF NOT EXISTS idx_subjects_class_sort ON public.subjects (class_id, sort_order);

-- ------------------------------------------------------------------------------
-- 4. tasks (shared academic work records)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  academic_date DATE NOT NULL,
  title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 180),
  chapter TEXT,
  exercise TEXT,
  page_numbers TEXT,
  question_numbers TEXT,
  instructions TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting_review'
    CHECK (status IN ('awaiting_review', 'in_progress', 'needs_attention', 'finalised')),
  expected_page_count INT NOT NULL DEFAULT 1 CHECK (expected_page_count >= 1 AND expected_page_count <= 50),
  created_by UUID NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  finalised_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  finalised_at TIMESTAMPTZ,
  merged_into_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS chapter TEXT;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS exercise TEXT;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS page_numbers TEXT;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS question_numbers TEXT;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS instructions TEXT;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS expected_page_count INT NOT NULL DEFAULT 1;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS finalised_by UUID REFERENCES public.students(id) ON DELETE SET NULL;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS finalised_at TIMESTAMPTZ;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS merged_into_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tasks' AND column_name = 'merged_into'
  ) THEN
    EXECUTE 'UPDATE public.tasks SET merged_into_task_id = merged_into WHERE merged_into_task_id IS NULL';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_tasks_class_date ON public.tasks (class_id, academic_date DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_subject_date ON public.tasks (subject_id, academic_date DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON public.tasks (status);

-- ------------------------------------------------------------------------------
-- 5. submissions (student uploads attached to a task)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  contributor_id UUID NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  academic_date DATE NOT NULL,
  notes TEXT,
  confirmation_checked BOOLEAN NOT NULL DEFAULT TRUE CHECK (confirmation_checked = TRUE),
  is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
  hidden_reason TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.submissions ADD COLUMN IF NOT EXISTS academic_date DATE;
ALTER TABLE public.submissions ADD COLUMN IF NOT EXISTS confirmation_checked BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.submissions ADD COLUMN IF NOT EXISTS hidden_reason TEXT;
ALTER TABLE public.submissions ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
UPDATE public.submissions s
SET academic_date = COALESCE(t.academic_date, CURRENT_DATE)
FROM public.tasks t
WHERE s.task_id = t.id AND s.academic_date IS NULL;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'submissions' AND column_name = 'uploaded_at'
  ) THEN
    EXECUTE 'UPDATE public.submissions SET submitted_at = uploaded_at WHERE submitted_at IS NULL';
  END IF;
END $$;
UPDATE public.submissions SET academic_date = CURRENT_DATE WHERE academic_date IS NULL;
UPDATE public.submissions SET submitted_at = NOW() WHERE submitted_at IS NULL;
ALTER TABLE public.submissions ALTER COLUMN academic_date SET NOT NULL;
ALTER TABLE public.submissions ALTER COLUMN submitted_at SET DEFAULT NOW();
ALTER TABLE public.submissions ALTER COLUMN submitted_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_submissions_task ON public.submissions (task_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_contributor ON public.submissions (contributor_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_academic_date ON public.submissions (academic_date DESC);

-- ------------------------------------------------------------------------------
-- 6. submission_pages (immutable original page files in private Storage)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.submission_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL REFERENCES public.submissions(id) ON DELETE CASCADE,
  page_number INT NOT NULL CHECK (page_number >= 1 AND page_number <= 100),
  storage_bucket TEXT NOT NULL DEFAULT 'notebook-pages',
  storage_path TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  file_size_bytes INT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 15728640),
  width INT NOT NULL DEFAULT 0,
  height INT NOT NULL DEFAULT 0,
  rotation INT NOT NULL DEFAULT 0 CHECK (rotation IN (0, 90, 180, 270)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (submission_id, page_number)
);

ALTER TABLE public.submission_pages ADD COLUMN IF NOT EXISTS storage_bucket TEXT NOT NULL DEFAULT 'notebook-pages';
ALTER TABLE public.submission_pages ADD COLUMN IF NOT EXISTS original_filename TEXT;
ALTER TABLE public.submission_pages ADD COLUMN IF NOT EXISTS file_size_bytes INT;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'submission_pages' AND column_name = 'file_size'
  ) THEN
    EXECUTE 'UPDATE public.submission_pages SET file_size_bytes = file_size WHERE file_size_bytes IS NULL';
  END IF;
END $$;
UPDATE public.submission_pages
SET original_filename = regexp_replace(storage_path, '^.*/', '')
WHERE original_filename IS NULL;
UPDATE public.submission_pages SET file_size_bytes = 1 WHERE file_size_bytes IS NULL OR file_size_bytes < 1;
ALTER TABLE public.submission_pages ALTER COLUMN original_filename SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN file_size_bytes SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_submission_pages_submission ON public.submission_pages (submission_id, page_number);

-- ------------------------------------------------------------------------------
-- 7. notebook_page_selections (curated page slots per task)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notebook_page_selections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  slot_number INT NOT NULL CHECK (slot_number >= 1 AND slot_number <= 100),
  selected_submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  rotation_override INT NOT NULL DEFAULT 0 CHECK (rotation_override IN (0, 90, 180, 270)),
  slot_status TEXT NOT NULL DEFAULT 'awaiting_review'
    CHECK (slot_status IN ('awaiting_review', 'available_alternatives', 'selected', 'needs_replacement', 'missing', 'finalised')),
  include_in_compilation BOOLEAN NOT NULL DEFAULT TRUE,
  selected_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (task_id, slot_number)
);

ALTER TABLE public.notebook_page_selections ADD COLUMN IF NOT EXISTS slot_number INT;
ALTER TABLE public.notebook_page_selections ADD COLUMN IF NOT EXISTS selected_submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL;
ALTER TABLE public.notebook_page_selections ADD COLUMN IF NOT EXISTS rotation_override INT NOT NULL DEFAULT 0;
ALTER TABLE public.notebook_page_selections ADD COLUMN IF NOT EXISTS slot_status TEXT;
ALTER TABLE public.notebook_page_selections ADD COLUMN IF NOT EXISTS include_in_compilation BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.notebook_page_selections ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE public.notebook_page_selections ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notebook_page_selections' AND column_name = 'page_number'
  ) THEN
    EXECUTE 'UPDATE public.notebook_page_selections SET slot_number = page_number WHERE slot_number IS NULL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notebook_page_selections' AND column_name = 'submission_page_id'
  ) THEN
    EXECUTE 'UPDATE public.notebook_page_selections SET selected_submission_page_id = submission_page_id WHERE selected_submission_page_id IS NULL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notebook_page_selections' AND column_name = 'status'
  ) THEN
    EXECUTE 'UPDATE public.notebook_page_selections SET slot_status = CASE WHEN status = ''finalised'' THEN ''finalised'' WHEN status = ''selected'' THEN ''selected'' WHEN status = ''missing'' THEN ''missing'' ELSE ''awaiting_review'' END WHERE slot_status IS NULL';
  END IF;
END $$;
UPDATE public.notebook_page_selections SET slot_number = 1 WHERE slot_number IS NULL OR slot_number < 1;
UPDATE public.notebook_page_selections SET slot_status = 'awaiting_review' WHERE slot_status IS NULL;
ALTER TABLE public.notebook_page_selections ALTER COLUMN slot_number SET NOT NULL;
ALTER TABLE public.notebook_page_selections ALTER COLUMN slot_status SET DEFAULT 'awaiting_review';
ALTER TABLE public.notebook_page_selections ALTER COLUMN slot_status SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notebook_selections_task_slot
  ON public.notebook_page_selections (task_id, slot_number);
CREATE INDEX IF NOT EXISTS idx_notebook_selections_task ON public.notebook_page_selections (task_id, slot_number);

-- ------------------------------------------------------------------------------
-- 8. page_version_history (preserves every previous page selection for restore)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.page_version_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  selection_id UUID NOT NULL REFERENCES public.notebook_page_selections(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  slot_number INT NOT NULL,
  previous_submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  new_submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  previous_rotation INT NOT NULL DEFAULT 0,
  new_rotation INT NOT NULL DEFAULT 0,
  action_type TEXT NOT NULL CHECK (action_type IN ('select', 'replace', 'restore', 'rotate', 'remove_from_compilation', 'mark_missing', 'mark_needs_replacement', 'student_suggestion')),
  changed_by UUID NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.page_version_history ADD COLUMN IF NOT EXISTS task_id UUID REFERENCES public.tasks(id) ON DELETE CASCADE;
ALTER TABLE public.page_version_history ADD COLUMN IF NOT EXISTS slot_number INT;
ALTER TABLE public.page_version_history ADD COLUMN IF NOT EXISTS previous_rotation INT NOT NULL DEFAULT 0;
ALTER TABLE public.page_version_history ADD COLUMN IF NOT EXISTS new_rotation INT NOT NULL DEFAULT 0;
ALTER TABLE public.page_version_history ADD COLUMN IF NOT EXISTS action_type TEXT;
ALTER TABLE public.page_version_history ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
UPDATE public.page_version_history h
SET task_id = s.task_id, slot_number = s.slot_number
FROM public.notebook_page_selections s
WHERE h.selection_id = s.id AND (h.task_id IS NULL OR h.slot_number IS NULL);
UPDATE public.page_version_history SET task_id = (SELECT id FROM public.tasks ORDER BY created_at LIMIT 1) WHERE task_id IS NULL;
UPDATE public.page_version_history SET slot_number = 1 WHERE slot_number IS NULL;
UPDATE public.page_version_history SET action_type = 'replace' WHERE action_type IS NULL OR action_type = '';
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'page_version_history' AND column_name = 'changed_at'
  ) THEN
    EXECUTE 'UPDATE public.page_version_history SET created_at = changed_at WHERE created_at IS NULL';
  END IF;
END $$;
UPDATE public.page_version_history SET created_at = NOW() WHERE created_at IS NULL;
ALTER TABLE public.page_version_history ALTER COLUMN task_id SET NOT NULL;
ALTER TABLE public.page_version_history ALTER COLUMN slot_number SET NOT NULL;
ALTER TABLE public.page_version_history ALTER COLUMN action_type SET NOT NULL;
ALTER TABLE public.page_version_history ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.page_version_history ALTER COLUMN created_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_page_version_history_selection ON public.page_version_history (selection_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_page_version_history_task ON public.page_version_history (task_id, created_at DESC);

-- ------------------------------------------------------------------------------
-- 9. reports (student reports for unclear, incomplete, or incorrect pages)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  submission_id UUID NOT NULL REFERENCES public.submissions(id) ON DELETE CASCADE,
  submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  reported_by UUID NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  reason_category TEXT NOT NULL CHECK (reason_category IN ('unclear_photo', 'incomplete_work', 'wrong_subject_or_date', 'potential_error', 'inappropriate', 'other')),
  details TEXT NOT NULL CHECK (char_length(trim(details)) BETWEEN 3 AND 600),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'resolved', 'dismissed')),
  owner_note TEXT,
  reviewed_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS task_id UUID REFERENCES public.tasks(id) ON DELETE CASCADE;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS reported_by UUID REFERENCES public.students(id) ON DELETE RESTRICT;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS reason_category TEXT;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS details TEXT;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS owner_note TEXT;
ALTER TABLE public.reports ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'reports' AND column_name = 'reporter_id'
  ) THEN
    EXECUTE 'UPDATE public.reports SET reported_by = reporter_id WHERE reported_by IS NULL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'reports' AND column_name = 'reason'
  ) THEN
    EXECUTE 'UPDATE public.reports SET details = reason WHERE details IS NULL';
  END IF;
END $$;
UPDATE public.reports r SET task_id = s.task_id FROM public.submissions s WHERE r.submission_id = s.id AND r.task_id IS NULL;
UPDATE public.reports SET task_id = (SELECT id FROM public.tasks ORDER BY created_at LIMIT 1) WHERE task_id IS NULL;
UPDATE public.reports SET reason_category = 'other' WHERE reason_category IS NULL OR reason_category = '';
UPDATE public.reports SET details = 'Legacy report' WHERE details IS NULL OR char_length(trim(details)) < 3;
ALTER TABLE public.reports ALTER COLUMN task_id SET NOT NULL;
ALTER TABLE public.reports ALTER COLUMN reported_by SET NOT NULL;
ALTER TABLE public.reports ALTER COLUMN reason_category SET NOT NULL;
ALTER TABLE public.reports ALTER COLUMN details SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reports_status ON public.reports (status, created_at DESC);

-- ------------------------------------------------------------------------------
-- 10. daily_pdf_archives (versioned compiled PDFs: daily, subject, complete)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.daily_pdf_archives (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  pdf_type TEXT NOT NULL CHECK (pdf_type IN ('daily_combined', 'subject_notebook', 'complete_class_notebook')),
  subject_id UUID REFERENCES public.subjects(id) ON DELETE SET NULL,
  academic_date DATE,
  title TEXT NOT NULL,
  version_number INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'archived')),
  storage_bucket TEXT NOT NULL DEFAULT 'pdf-archives',
  storage_path TEXT NOT NULL UNIQUE,
  file_size_bytes INT NOT NULL DEFAULT 0,
  page_count INT NOT NULL DEFAULT 0,
  task_count INT NOT NULL DEFAULT 0,
  missing_pages_count INT NOT NULL DEFAULT 0,
  generation_warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  generated_by UUID NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS version_number INT;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published';
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS storage_bucket TEXT NOT NULL DEFAULT 'pdf-archives';
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS file_size_bytes INT NOT NULL DEFAULT 0;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS page_count INT NOT NULL DEFAULT 0;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS task_count INT NOT NULL DEFAULT 0;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS missing_pages_count INT NOT NULL DEFAULT 0;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS generation_warnings JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS generated_by UUID REFERENCES public.students(id) ON DELETE RESTRICT;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'daily_pdf_archives' AND column_name = 'version'
  ) THEN
    EXECUTE 'UPDATE public.daily_pdf_archives SET version_number = version WHERE version_number IS NULL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'daily_pdf_archives' AND column_name = 'published_by'
  ) THEN
    EXECUTE 'UPDATE public.daily_pdf_archives SET generated_by = published_by WHERE generated_by IS NULL';
  END IF;
END $$;
UPDATE public.daily_pdf_archives SET version_number = 1 WHERE version_number IS NULL OR version_number < 1;
UPDATE public.daily_pdf_archives SET title = 'Legacy archive' WHERE title IS NULL OR title = '';
UPDATE public.daily_pdf_archives SET generated_by = (SELECT id FROM public.students WHERE role = 'owner' LIMIT 1) WHERE generated_by IS NULL;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.daily_pdf_archives WHERE generated_by IS NULL) THEN
    RAISE EXCEPTION 'Cannot upgrade daily_pdf_archives without at least one owner student row.';
  END IF;
END $$;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN title SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN version_number SET DEFAULT 1;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN version_number SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN generated_by SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_pdf_archives_type_date ON public.daily_pdf_archives (pdf_type, academic_date DESC, version_number DESC);

-- ------------------------------------------------------------------------------
-- 11. audit_logs (immutable audit trail for owner actions, date edits, moderation)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  previous_value JSONB,
  new_value JSONB,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS previous_value JSONB;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS note TEXT;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'old_value'
  ) THEN
    EXECUTE 'UPDATE public.audit_logs SET previous_value = old_value WHERE previous_value IS NULL';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON public.audit_logs (entity_type, entity_id);

-- ------------------------------------------------------------------------------
-- Repair UUID primary-key defaults on existing Classwork tables. Older versions
-- may have UUID ids marked NOT NULL without a generator; inserts then fail with
-- "null value in column id" when the application correctly omits the id.
DO $$
DECLARE
  v_table_name TEXT;
BEGIN
  FOREACH v_table_name IN ARRAY ARRAY[
    'classes', 'students', 'subjects', 'tasks', 'submissions',
    'submission_pages', 'notebook_page_selections', 'page_version_history',
    'reports', 'daily_pdf_archives', 'audit_logs'
  ] LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public'
        AND information_schema.columns.table_name = v_table_name
        AND column_name = 'id'
        AND data_type = 'uuid'
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN id SET DEFAULT gen_random_uuid()', v_table_name);
    END IF;
  END LOOP;
END $$;

-- Seed: Class 5 & Exactly Six Subjects
-- ------------------------------------------------------------------------------
INSERT INTO public.classes (name, description, academic_year, timezone)
VALUES ('Class 5', 'Private Class 5 Digital Notebook and School Work Archive', '2026-27', 'Asia/Kolkata')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.subjects (class_id, name, short_name, code, sort_order)
SELECT c.id, s.name, s.short_name, s.code, s.sort_order
FROM public.classes c
CROSS JOIN (
  VALUES
    ('English', 'English', 'ENG', 1),
    ('EVS / TWAU — The World Around Us', 'EVS / TWAU', 'EVS', 2),
    ('Hindi', 'Hindi', 'HIN', 3),
    ('Mathematics', 'Mathematics', 'MAT', 4),
    ('Computer', 'Computer', 'CMP', 5),
    ('Music', 'Music', 'MUS', 6)
) AS s(name, short_name, code, sort_order)
WHERE c.name = 'Class 5'
ON CONFLICT (class_id, code) DO NOTHING;

-- ------------------------------------------------------------------------------
-- Helper Security Functions for RLS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_student_record()
RETURNS public.students
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT * FROM public.students WHERE auth_user_id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_approved_member()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students
    WHERE auth_user_id = auth.uid()
      AND status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_platform_owner()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students
    WHERE auth_user_id = auth.uid()
      AND role = 'owner'
      AND status = 'approved'
  );
$$;

-- Prevent students from escalating their own role or approval status
CREATE OR REPLACE FUNCTION public.enforce_student_role_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() <> 'service_role' AND NOT public.is_platform_owner() THEN
    IF NEW.role <> OLD.role OR NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'Only the platform owner may change role or approval status.';
    END IF;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_students_role_guard ON public.students;
CREATE TRIGGER trg_students_role_guard
  BEFORE UPDATE ON public.students
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_student_role_immutability();

-- ------------------------------------------------------------------------------
-- Row Level Security (RLS) on ALL 11 Tables
-- ------------------------------------------------------------------------------
ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submission_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notebook_page_selections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.page_version_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_pdf_archives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Replace policies owned by this application so rerunning the upgrade cannot fail
-- and old permissive rules do not continue granting access to the new schema.
DO $$
DECLARE policy_row RECORD;
BEGIN
  FOR policy_row IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = ANY (ARRAY[
        'classes', 'students', 'subjects', 'tasks', 'submissions', 'submission_pages',
        'notebook_page_selections', 'page_version_history', 'reports', 'daily_pdf_archives', 'audit_logs'
      ])
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', policy_row.policyname, policy_row.schemaname, policy_row.tablename);
  END LOOP;

  FOR policy_row IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND (
        COALESCE(qual, '') || COALESCE(with_check, '') LIKE '%notebook-pages%'
        OR COALESCE(qual, '') || COALESCE(with_check, '') LIKE '%pdf-archives%'
        OR COALESCE(qual, '') || COALESCE(with_check, '') LIKE '%student-avatars%'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', policy_row.policyname, policy_row.schemaname, policy_row.tablename);
  END LOOP;
END $$;

-- classes
CREATE POLICY "classes_read_approved" ON public.classes
  FOR SELECT USING (public.is_approved_member());
CREATE POLICY "classes_owner_manage" ON public.classes
  FOR ALL USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());

-- students
CREATE POLICY "students_read_own_or_owner" ON public.students
  FOR SELECT USING (auth_user_id = auth.uid() OR public.is_platform_owner());
CREATE POLICY "students_owner_manage" ON public.students
  FOR ALL USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());

-- subjects
CREATE POLICY "subjects_read_approved" ON public.subjects
  FOR SELECT USING (public.is_approved_member());
CREATE POLICY "subjects_owner_manage" ON public.subjects
  FOR ALL USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());

-- tasks
CREATE POLICY "tasks_read_approved" ON public.tasks
  FOR SELECT USING (public.is_approved_member());
CREATE POLICY "tasks_insert_approved" ON public.tasks
  FOR INSERT WITH CHECK (public.is_approved_member() AND created_by = (SELECT id FROM public.students WHERE auth_user_id = auth.uid()));
CREATE POLICY "tasks_owner_manage" ON public.tasks
  FOR UPDATE USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());
CREATE POLICY "tasks_owner_delete" ON public.tasks
  FOR DELETE USING (public.is_platform_owner());

-- submissions (students can read non-hidden submissions and insert their own; cannot edit others' submissions)
CREATE POLICY "submissions_read_approved" ON public.submissions
  FOR SELECT USING (public.is_platform_owner() OR (public.is_approved_member() AND is_hidden = FALSE));
CREATE POLICY "submissions_insert_own" ON public.submissions
  FOR INSERT WITH CHECK (
    public.is_approved_member()
    AND contributor_id = (SELECT id FROM public.students WHERE auth_user_id = auth.uid())
    AND confirmation_checked = TRUE
  );
CREATE POLICY "submissions_owner_manage" ON public.submissions
  FOR UPDATE USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());
CREATE POLICY "submissions_owner_delete" ON public.submissions
  FOR DELETE USING (public.is_platform_owner());

-- submission_pages (immutable original images)
CREATE POLICY "submission_pages_read_approved" ON public.submission_pages
  FOR SELECT USING (public.is_approved_member());
CREATE POLICY "submission_pages_insert_own" ON public.submission_pages
  FOR INSERT WITH CHECK (
    public.is_approved_member()
    AND EXISTS (
      SELECT 1 FROM public.submissions s
      WHERE s.id = submission_id
        AND s.contributor_id = (SELECT id FROM public.students WHERE auth_user_id = auth.uid())
    )
  );
CREATE POLICY "submission_pages_owner_delete" ON public.submission_pages
  FOR DELETE USING (public.is_platform_owner());

-- notebook_page_selections
CREATE POLICY "selections_read_approved" ON public.notebook_page_selections
  FOR SELECT USING (public.is_approved_member());
CREATE POLICY "selections_owner_manage" ON public.notebook_page_selections
  FOR ALL USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());

-- page_version_history
CREATE POLICY "version_history_read_approved" ON public.page_version_history
  FOR SELECT USING (public.is_approved_member());
CREATE POLICY "version_history_insert_approved" ON public.page_version_history
  FOR INSERT WITH CHECK (public.is_approved_member() AND changed_by = (SELECT id FROM public.students WHERE auth_user_id = auth.uid()));

-- reports
CREATE POLICY "reports_read_own_or_owner" ON public.reports
  FOR SELECT USING (
    public.is_platform_owner()
    OR reported_by = (SELECT id FROM public.students WHERE auth_user_id = auth.uid())
  );
CREATE POLICY "reports_insert_approved" ON public.reports
  FOR INSERT WITH CHECK (
    public.is_approved_member()
    AND reported_by = (SELECT id FROM public.students WHERE auth_user_id = auth.uid())
  );
CREATE POLICY "reports_owner_manage" ON public.reports
  FOR UPDATE USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());

-- daily_pdf_archives
CREATE POLICY "pdf_archives_read_approved" ON public.daily_pdf_archives
  FOR SELECT USING (public.is_platform_owner() OR (public.is_approved_member() AND status IN ('published', 'archived')));
CREATE POLICY "pdf_archives_owner_manage" ON public.daily_pdf_archives
  FOR ALL USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());

-- audit_logs (owner only)
CREATE POLICY "audit_logs_owner_read" ON public.audit_logs
  FOR SELECT USING (public.is_platform_owner());
CREATE POLICY "audit_logs_owner_insert" ON public.audit_logs
  FOR INSERT WITH CHECK (public.is_platform_owner());

-- ------------------------------------------------------------------------------
-- Private Supabase Storage Buckets & Policies
-- ------------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('notebook-pages', 'notebook-pages', FALSE, 15728640, ARRAY['image/jpeg', 'image/png', 'image/webp']),
  ('pdf-archives', 'pdf-archives', FALSE, 52428800, ARRAY['application/pdf']),
  ('student-avatars', 'student-avatars', FALSE, 3145728, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE POLICY "private_notebook_pages_select" ON storage.objects
  FOR SELECT USING (bucket_id = 'notebook-pages' AND public.is_approved_member());

CREATE POLICY "private_notebook_pages_insert" ON storage.objects
  FOR INSERT WITH CHECK (bucket_id = 'notebook-pages' AND public.is_approved_member());

CREATE POLICY "private_notebook_pages_delete_owner" ON storage.objects
  FOR DELETE USING (bucket_id = 'notebook-pages' AND public.is_platform_owner());

CREATE POLICY "private_pdf_archives_select" ON storage.objects
  FOR SELECT USING (bucket_id = 'pdf-archives' AND public.is_approved_member());

CREATE POLICY "private_pdf_archives_manage_owner" ON storage.objects
  FOR ALL USING (bucket_id = 'pdf-archives' AND public.is_platform_owner())
  WITH CHECK (bucket_id = 'pdf-archives' AND public.is_platform_owner());

CREATE POLICY "private_student_avatars_read_self_or_owner" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'student-avatars'
    AND (
      public.is_platform_owner()
      OR EXISTS (
        SELECT 1 FROM public.students s
        WHERE s.auth_user_id = auth.uid()
          AND s.id::text = split_part(name, '/', 1)
      )
    )
  );

CREATE POLICY "private_student_avatars_insert_self_or_owner" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'student-avatars'
    AND (
      public.is_platform_owner()
      OR EXISTS (
        SELECT 1 FROM public.students s
        WHERE s.auth_user_id = auth.uid()
          AND s.id::text = split_part(name, '/', 1)
      )
    )
  );
