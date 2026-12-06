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
  invite_code TEXT NOT NULL DEFAULT 'KVS5E-NX26',
  academic_year TEXT NOT NULL DEFAULT '2026-27',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Upgrade-safe column additions if an older classes table already existed
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS invite_code TEXT NOT NULL DEFAULT 'KVS5E-NX26';
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS academic_year TEXT NOT NULL DEFAULT '2026-27';
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata';
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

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
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student';
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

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

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON public.audit_logs (entity_type, entity_id);

-- ------------------------------------------------------------------------------
-- Seed: Class 5 & Exactly Six Subjects
-- ------------------------------------------------------------------------------
INSERT INTO public.classes (name, description, invite_code, academic_year, timezone)
VALUES ('Class 5', 'Private Class 5 Digital Notebook and School Work Archive', 'CLASS5-ARCHIVE', '2026-27', 'Asia/Kolkata')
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
  IF NOT public.is_platform_owner() THEN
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

-- classes
CREATE POLICY "classes_read_approved" ON public.classes
  FOR SELECT USING (public.is_approved_member());
CREATE POLICY "classes_owner_manage" ON public.classes
  FOR ALL USING (public.is_platform_owner()) WITH CHECK (public.is_platform_owner());

-- students
CREATE POLICY "students_read_own_or_approved" ON public.students
  FOR SELECT USING (auth_user_id = auth.uid() OR public.is_approved_member());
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
  ('pdf-archives', 'pdf-archives', FALSE, 52428800, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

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
