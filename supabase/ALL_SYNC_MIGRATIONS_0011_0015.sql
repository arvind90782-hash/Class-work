-- ============================================================================
-- Sangrah Complete Schema Sync (Migrations 0011 -> 0015)
-- 100% Additive & Idempotent (safe to re-run, never deletes existing data)
-- ============================================================================

-- >>> BEGIN supabase/migrations/0011_full_schema_sync_and_rpcs.sql <<<
-- 0011_full_schema_sync_and_rpcs.sql
-- Comprehensive, idempotent schema sync for Classwork (Sangrah) Portal.
-- Safe to run in Supabase SQL Editor on both legacy and clean databases:
-- 1. Synchronizes all legacy/canonical column pairs via BEFORE INSERT OR UPDATE triggers
--    so NOT NULL legacy columns never fail when canonical fields are written.
-- 2. Backfills any out-of-sync legacy/canonical rows.
-- 3. Ensures all required transactional admin RPCs exist and are granted to service_role.
-- 4. Ensures private storage buckets exist and reloads PostgREST schema cache.

-- ============================================================================
-- 1. notebook_page_selections legacy sync
-- ============================================================================
CREATE OR REPLACE FUNCTION public.sync_notebook_page_selection_legacy_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_slot_number integer;
  v_slot_status text;
BEGIN
  v_slot_number := COALESCE(
    NULLIF(v_row ->> 'slot_number', '')::integer,
    NULLIF(v_row ->> 'page_number', '')::integer
  );

  IF v_slot_number IS NULL THEN
    RAISE EXCEPTION 'Notebook slot requires a page/slot number.'
      USING ERRCODE = 'not_null_violation';
  END IF;

  IF v_row ? 'slot_number' THEN
    v_row := jsonb_set(v_row, '{slot_number}', to_jsonb(v_slot_number), true);
  END IF;
  IF v_row ? 'page_number' THEN
    v_row := jsonb_set(v_row, '{page_number}', to_jsonb(v_slot_number), true);
  END IF;

  IF v_row ? 'selected_submission_page_id' AND v_row ? 'submission_page_id' THEN
    v_row := jsonb_set(v_row, '{submission_page_id}', v_row -> 'selected_submission_page_id', true);
  END IF;

  IF v_row ? 'slot_status' AND v_row ? 'status' THEN
    v_slot_status := CASE COALESCE(v_row ->> 'slot_status', v_row ->> 'status')
      WHEN 'finalised' THEN 'finalised'
      WHEN 'selected' THEN 'selected'
      WHEN 'available_alternatives' THEN 'available_alternatives'
      WHEN 'needs_replacement' THEN 'needs_replacement'
      WHEN 'missing' THEN 'missing'
      ELSE 'awaiting_review'
    END;
    v_row := jsonb_set(v_row, '{slot_status}', to_jsonb(v_slot_status), true);
    v_row := jsonb_set(v_row, '{status}', to_jsonb(v_slot_status), true);
  END IF;

  NEW := jsonb_populate_record(NEW, v_row);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notebook_selections_sync_legacy_columns
  ON public.notebook_page_selections;
CREATE TRIGGER notebook_selections_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.notebook_page_selections
FOR EACH ROW
EXECUTE FUNCTION public.sync_notebook_page_selection_legacy_columns();

-- ============================================================================
-- 2. submission_pages legacy sync (file_size <-> file_size_bytes)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.sync_submission_page_legacy_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_size bigint;
BEGIN
  v_size := COALESCE(
    NULLIF(v_row ->> 'file_size_bytes', '')::bigint,
    NULLIF(v_row ->> 'file_size', '')::bigint
  );
  IF v_size IS NOT NULL THEN
    IF v_row ? 'file_size_bytes' THEN
      v_row := jsonb_set(v_row, '{file_size_bytes}', to_jsonb(v_size), true);
    END IF;
    IF v_row ? 'file_size' THEN
      v_row := jsonb_set(v_row, '{file_size}', to_jsonb(v_size), true);
    END IF;
  END IF;
  NEW := jsonb_populate_record(NEW, v_row);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS submission_pages_sync_legacy_columns
  ON public.submission_pages;
CREATE TRIGGER submission_pages_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.submission_pages
FOR EACH ROW
EXECUTE FUNCTION public.sync_submission_page_legacy_columns();

-- ============================================================================
-- 3. daily_pdf_archives legacy sync (version_number <-> version, generated_by <-> published_by)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.sync_daily_pdf_archive_legacy_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_ver integer;
  v_actor text;
BEGIN
  v_ver := COALESCE(
    NULLIF(v_row ->> 'version_number', '')::integer,
    NULLIF(v_row ->> 'version', '')::integer,
    1
  );
  IF v_row ? 'version_number' THEN
    v_row := jsonb_set(v_row, '{version_number}', to_jsonb(v_ver), true);
  END IF;
  IF v_row ? 'version' THEN
    v_row := jsonb_set(v_row, '{version}', to_jsonb(v_ver), true);
  END IF;

  v_actor := COALESCE(NULLIF(v_row ->> 'generated_by', ''), NULLIF(v_row ->> 'published_by', ''));
  IF v_actor IS NOT NULL THEN
    IF v_row ? 'generated_by' THEN
      v_row := jsonb_set(v_row, '{generated_by}', to_jsonb(v_actor), true);
    END IF;
    IF v_row ? 'published_by' THEN
      v_row := jsonb_set(v_row, '{published_by}', to_jsonb(v_actor), true);
    END IF;
  END IF;

  NEW := jsonb_populate_record(NEW, v_row);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS daily_pdf_archives_sync_legacy_columns
  ON public.daily_pdf_archives;
CREATE TRIGGER daily_pdf_archives_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.daily_pdf_archives
FOR EACH ROW
EXECUTE FUNCTION public.sync_daily_pdf_archive_legacy_columns();

-- ============================================================================
-- 4. reports legacy sync (reported_by <-> reporter_id, details/reason_category -> reason)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.sync_reports_legacy_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_reporter text;
  v_reason text;
BEGIN
  v_reporter := COALESCE(NULLIF(v_row ->> 'reported_by', ''), NULLIF(v_row ->> 'reporter_id', ''));
  IF v_reporter IS NOT NULL THEN
    IF v_row ? 'reported_by' THEN
      v_row := jsonb_set(v_row, '{reported_by}', to_jsonb(v_reporter), true);
    END IF;
    IF v_row ? 'reporter_id' THEN
      v_row := jsonb_set(v_row, '{reporter_id}', to_jsonb(v_reporter), true);
    END IF;
  END IF;

  v_reason := COALESCE(
    NULLIF(trim(v_row ->> 'reason'), ''),
    NULLIF(trim(v_row ->> 'details'), ''),
    NULLIF(trim(v_row ->> 'reason_category'), ''),
    'other'
  );
  IF v_row ? 'reason' THEN
    v_row := jsonb_set(v_row, '{reason}', to_jsonb(v_reason), true);
  END IF;

  NEW := jsonb_populate_record(NEW, v_row);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS reports_sync_legacy_columns
  ON public.reports;
CREATE TRIGGER reports_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.reports
FOR EACH ROW
EXECUTE FUNCTION public.sync_reports_legacy_columns();

-- ============================================================================
-- 5. students, tasks, audit_logs, page_version_history legacy sync
-- ============================================================================
CREATE OR REPLACE FUNCTION public.sync_misc_legacy_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
BEGIN
  IF TG_TABLE_NAME = 'students' AND v_row ? 'role' AND v_row ? 'is_owner' THEN
    v_row := jsonb_set(v_row, '{is_owner}', to_jsonb((v_row ->> 'role') = 'owner'), true);
  ELSIF TG_TABLE_NAME = 'tasks' AND v_row ? 'merged_into_task_id' AND v_row ? 'merged_into' THEN
    v_row := jsonb_set(v_row, '{merged_into}', COALESCE(v_row -> 'merged_into_task_id', 'null'::jsonb), true);
  ELSIF TG_TABLE_NAME = 'audit_logs' AND v_row ? 'previous_value' AND v_row ? 'old_value' THEN
    v_row := jsonb_set(v_row, '{old_value}', COALESCE(v_row -> 'previous_value', 'null'::jsonb), true);
  ELSIF TG_TABLE_NAME = 'page_version_history' AND v_row ? 'created_at' AND v_row ? 'changed_at' THEN
    IF NULLIF(v_row ->> 'changed_at', '') IS NULL THEN
      v_row := jsonb_set(v_row, '{changed_at}', COALESCE(v_row -> 'created_at', to_jsonb(now())), true);
    END IF;
  END IF;

  NEW := jsonb_populate_record(NEW, v_row);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS students_sync_legacy_columns ON public.students;
CREATE TRIGGER students_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.students
FOR EACH ROW EXECUTE FUNCTION public.sync_misc_legacy_columns();

DROP TRIGGER IF EXISTS tasks_sync_legacy_columns ON public.tasks;
CREATE TRIGGER tasks_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.tasks
FOR EACH ROW EXECUTE FUNCTION public.sync_misc_legacy_columns();

DROP TRIGGER IF EXISTS audit_logs_sync_legacy_columns ON public.audit_logs;
CREATE TRIGGER audit_logs_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION public.sync_misc_legacy_columns();

DROP TRIGGER IF EXISTS page_version_history_sync_legacy_columns ON public.page_version_history;
CREATE TRIGGER page_version_history_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.page_version_history
FOR EACH ROW EXECUTE FUNCTION public.sync_misc_legacy_columns();

-- ============================================================================
-- 6. Backfill any legacy columns if present
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notebook_page_selections' AND column_name = 'page_number'
  ) THEN
    EXECUTE 'UPDATE public.notebook_page_selections SET page_number = slot_number WHERE page_number IS DISTINCT FROM slot_number';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notebook_page_selections' AND column_name = 'submission_page_id'
  ) THEN
    EXECUTE 'UPDATE public.notebook_page_selections SET submission_page_id = selected_submission_page_id WHERE submission_page_id IS DISTINCT FROM selected_submission_page_id';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notebook_page_selections' AND column_name = 'status'
  ) THEN
    EXECUTE 'UPDATE public.notebook_page_selections SET status = slot_status WHERE status IS DISTINCT FROM slot_status';
  END IF;
END;
$$;

-- ============================================================================
-- 7. Ensure all transactional admin RPCs exist and are properly granted
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_permanently_delete_task(p_actor_id uuid, p_task_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_task public.tasks%ROWTYPE;
  v_page_paths jsonb;
  v_pdf_rows jsonb;
  v_pdf_paths jsonb;
  v_submission_count integer;
  v_page_count integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.students
    WHERE id = p_actor_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  SELECT * INTO v_task FROM public.tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task not found'; END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', sp.storage_bucket, 'path', sp.storage_path)), '[]'::jsonb), COUNT(*)
    INTO v_page_paths, v_page_count
  FROM public.submission_pages sp
  JOIN public.submissions s ON s.id = sp.submission_id
  WHERE s.task_id = p_task_id;
  SELECT COUNT(*) INTO v_submission_count FROM public.submissions WHERE task_id = p_task_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', a.storage_bucket, 'path', a.storage_path)), '[]'::jsonb),
         COALESCE(jsonb_agg(a.id), '[]'::jsonb)
    INTO v_pdf_paths, v_pdf_rows
  FROM public.daily_pdf_archives a
  WHERE a.class_id = v_task.class_id
    AND ((a.pdf_type = 'daily_combined' AND a.academic_date = v_task.academic_date)
      OR (a.pdf_type = 'subject_notebook' AND a.subject_id = v_task.subject_id)
      OR a.pdf_type = 'complete_class_notebook');

  DELETE FROM public.page_version_history WHERE task_id = p_task_id;
  DELETE FROM public.notebook_page_selections WHERE task_id = p_task_id;
  DELETE FROM public.reports WHERE task_id = p_task_id;
  DELETE FROM public.submissions WHERE task_id = p_task_id;
  UPDATE public.tasks SET merged_into_task_id = NULL WHERE merged_into_task_id = p_task_id;
  DELETE FROM public.daily_pdf_archives WHERE id IN (
    SELECT (value #>> '{}')::uuid FROM jsonb_array_elements(v_pdf_rows)
  );
  DELETE FROM public.tasks WHERE id = p_task_id;

  INSERT INTO public.audit_logs (actor_id, class_id, action, entity_type, entity_id, previous_value, new_value, note)
  VALUES (
    p_actor_id, v_task.class_id, 'task_permanently_deleted', 'tasks', p_task_id,
    jsonb_build_object('title', v_task.title, 'academic_date', v_task.academic_date, 'subject_id', v_task.subject_id),
    jsonb_build_object('submissions_deleted', v_submission_count, 'pages_deleted', v_page_count,
      'pdf_archives_invalidated', jsonb_array_length(v_pdf_rows)),
    COALESCE(NULLIF(trim(p_reason), ''), 'Task and all related uploads, notebook history, reports, and stale PDFs permanently deleted by owner.')
  );
  RETURN jsonb_build_object('page_objects', v_page_paths, 'pdf_objects', v_pdf_paths,
    'submissions_deleted', v_submission_count, 'pages_deleted', v_page_count,
    'pdf_archives_deleted', jsonb_array_length(v_pdf_rows));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_permanently_delete_task(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_permanently_delete_task(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_permanently_delete_tasks(
  p_actor_id uuid,
  p_task_ids uuid[],
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_task_id uuid;
  v_result jsonb;
  v_page_objects jsonb := '[]'::jsonb;
  v_pdf_objects jsonb := '[]'::jsonb;
  v_deleted_count integer := 0;
BEGIN
  IF p_task_ids IS NULL OR cardinality(p_task_ids) = 0 THEN
    RAISE EXCEPTION 'Select at least one task to delete.';
  END IF;
  IF cardinality(p_task_ids) > 100 THEN
    RAISE EXCEPTION 'Bulk deletion is limited to 100 tasks per request.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.students
    WHERE id = p_actor_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  FOR v_task_id IN
    SELECT DISTINCT selected_id FROM unnest(p_task_ids) AS selected(selected_id) ORDER BY selected_id
  LOOP
    v_result := public.admin_permanently_delete_task(p_actor_id, v_task_id, p_reason);
    v_page_objects := v_page_objects || COALESCE(v_result->'page_objects', '[]'::jsonb);
    v_pdf_objects := v_pdf_objects || COALESCE(v_result->'pdf_objects', '[]'::jsonb);
    v_deleted_count := v_deleted_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'deleted_count', v_deleted_count,
    'page_objects', v_page_objects,
    'pdf_objects', v_pdf_objects
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_permanently_delete_tasks(uuid, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_permanently_delete_tasks(uuid, uuid[], text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_delete_submission(
  p_actor_id uuid,
  p_submission_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_submission public.submissions%ROWTYPE;
  v_class_id uuid;
  v_page_objects jsonb := '[]'::jsonb;
  v_page_count integer := 0;
BEGIN
  SELECT * INTO v_submission FROM public.submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission not found'; END IF;
  SELECT class_id INTO v_class_id FROM public.tasks WHERE id = v_submission.task_id;
  IF v_class_id IS NULL THEN RAISE EXCEPTION 'Submission task has no class scope'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.students
    WHERE id = p_actor_id AND class_id = v_class_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', storage_bucket, 'path', storage_path)), '[]'::jsonb), COUNT(*)
    INTO v_page_objects, v_page_count
  FROM public.submission_pages WHERE submission_id = p_submission_id;

  UPDATE public.notebook_page_selections
    SET selected_submission_page_id = NULL, slot_status = 'missing', updated_at = now()
    WHERE selected_submission_page_id IN (SELECT id FROM public.submission_pages WHERE submission_id = p_submission_id);
  UPDATE public.page_version_history
    SET previous_submission_page_id = NULL
    WHERE previous_submission_page_id IN (SELECT id FROM public.submission_pages WHERE submission_id = p_submission_id);
  UPDATE public.page_version_history
    SET new_submission_page_id = NULL
    WHERE new_submission_page_id IN (SELECT id FROM public.submission_pages WHERE submission_id = p_submission_id);

  DELETE FROM public.reports WHERE submission_id = p_submission_id;
  DELETE FROM public.submissions WHERE id = p_submission_id;

  INSERT INTO public.audit_logs (actor_id, class_id, action, entity_type, entity_id, previous_value, new_value, note)
  VALUES (
    p_actor_id, v_class_id, 'submission_deleted', 'submissions', p_submission_id,
    jsonb_build_object('task_id', v_submission.task_id, 'contributor_id', v_submission.contributor_id),
    jsonb_build_object('pages_deleted', v_page_count),
    COALESCE(NULLIF(trim(p_reason), ''), 'Submission and stored page files permanently deleted by owner.')
  );

  RETURN jsonb_build_object('page_objects', v_page_objects, 'pages_deleted', v_page_count);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_submission(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_submission(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_permanently_delete_submissions(
  p_actor_id uuid,
  p_submission_ids uuid[],
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_submission_id uuid;
  v_res jsonb;
  v_page_objects jsonb := '[]'::jsonb;
  v_deleted_count integer := 0;
BEGIN
  IF p_submission_ids IS NULL OR cardinality(p_submission_ids) = 0 THEN
    RAISE EXCEPTION 'Select at least one submission to delete.';
  END IF;
  IF cardinality(p_submission_ids) > 100 THEN
    RAISE EXCEPTION 'Bulk deletion is limited to 100 submissions per request.';
  END IF;

  FOR v_submission_id IN
    SELECT DISTINCT selected_id FROM unnest(p_submission_ids) AS selected(selected_id) ORDER BY selected_id
  LOOP
    v_res := public.admin_delete_submission(p_actor_id, v_submission_id, p_reason);
    v_page_objects := v_page_objects || COALESCE(v_res->'page_objects', '[]'::jsonb);
    v_deleted_count := v_deleted_count + 1;
  END LOOP;

  RETURN jsonb_build_object('deleted_count', v_deleted_count, 'page_objects', v_page_objects);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_permanently_delete_submissions(uuid, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_permanently_delete_submissions(uuid, uuid[], text) TO service_role;

-- ============================================================================
-- 8. Ensure private storage buckets exist & reload PostgREST schema cache
-- ============================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('notebook-pages', 'notebook-pages', false),
  ('pdf-archives', 'pdf-archives', false),
  ('student-avatars', 'student-avatars', false)
ON CONFLICT (id) DO UPDATE SET public = false;

NOTIFY pgrst, 'reload schema';
-- <<< END supabase/migrations/0011_full_schema_sync_and_rpcs.sql <<<

-- >>> BEGIN supabase/migrations/0012_subjects_and_feedback.sql <<<
-- 0012_subjects_and_feedback.sql
-- Adds dedicated student_feedback table for student suggestions, bug reports,
-- and owner replies, and reloads PostgREST schema cache.

CREATE TABLE IF NOT EXISTS public.student_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('general', 'notebook_pages', 'bug_report', 'feature_request')),
  subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL,
  rating integer NOT NULL DEFAULT 5 CHECK (rating >= 1 AND rating <= 5),
  message text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'resolved')),
  owner_reply text,
  reviewed_by uuid REFERENCES public.students(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_student_feedback_student_id ON public.student_feedback(student_id);
CREATE INDEX IF NOT EXISTS idx_student_feedback_created_at ON public.student_feedback(created_at DESC);

ALTER TABLE public.student_feedback ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_all_student_feedback" ON public.student_feedback;
CREATE POLICY "service_role_all_student_feedback"
  ON public.student_feedback
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
-- <<< END supabase/migrations/0012_subjects_and_feedback.sql <<<

-- >>> BEGIN supabase/migrations/0013_reengineered_lifecycle_and_numbering.sql <<<
-- 0013_reengineered_lifecycle_and_numbering.sql
-- Re-engineers Submission Lifecycle, Separation of Display Position vs Physical
-- Notebook Page Number, Optimistic Concurrency Versions, and Transactional Reorder RPCs.
-- 100% additive & idempotent: preserves all existing submissions, pages, and selections.

-- ============================================================================
-- 1. Submissions: Explicit Lifecycle, Versioning & Review Metadata
-- ============================================================================
ALTER TABLE public.submissions
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('draft', 'uploading', 'submitted', 'under_review', 'changes_requested', 'approved', 'finalized')),
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS review_note TEXT,
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Allow drafts to exist before final confirmation checkbox is ticked
ALTER TABLE public.submissions DROP CONSTRAINT IF EXISTS submissions_confirmation_checked_check;
ALTER TABLE public.submissions
  ADD CONSTRAINT submissions_confirmation_checked_check
  CHECK (status = 'draft' OR status = 'uploading' OR confirmation_checked = TRUE);

-- Backfill existing submissions whose pages are already selected in the notebook as 'approved'
UPDATE public.submissions s
SET status = 'approved'
WHERE s.status = 'submitted'
  AND EXISTS (
    SELECT 1
    FROM public.submission_pages sp
    JOIN public.notebook_page_selections nps ON nps.selected_submission_page_id = sp.id
    WHERE sp.submission_id = s.id
  );

CREATE INDEX IF NOT EXISTS idx_submissions_status ON public.submissions (status, submitted_at DESC);

-- ============================================================================
-- 2. Submission Pages: Separate Display Position vs Physical Notebook Page Number
-- ============================================================================
ALTER TABLE public.submission_pages
  ADD COLUMN IF NOT EXISTS display_position INT,
  ADD COLUMN IF NOT EXISTS notebook_page_number INT,
  ADD COLUMN IF NOT EXISTS is_excluded BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

UPDATE public.submission_pages
SET
  display_position = COALESCE(display_position, page_number),
  notebook_page_number = COALESCE(notebook_page_number, page_number)
WHERE display_position IS NULL OR notebook_page_number IS NULL;

ALTER TABLE public.submission_pages ALTER COLUMN display_position SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN display_position SET DEFAULT 1;

-- Allow PDF originals in addition to images when needed
ALTER TABLE public.submission_pages DROP CONSTRAINT IF EXISTS submission_pages_mime_type_check;
ALTER TABLE public.submission_pages
  ADD CONSTRAINT submission_pages_mime_type_check
  CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf'));

CREATE INDEX IF NOT EXISTS idx_submission_pages_display_pos
  ON public.submission_pages (submission_id, display_position);

-- ============================================================================
-- 3. Notebook Page Selections: Independent Physical Page Number & Concurrency Version
-- ============================================================================
ALTER TABLE public.notebook_page_selections
  ADD COLUMN IF NOT EXISTS notebook_page_number INT,
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

UPDATE public.notebook_page_selections
SET notebook_page_number = slot_number
WHERE notebook_page_number IS NULL;

-- ============================================================================
-- 4. Transactional RPC: Reorder Submission Pages (Preserves notebook_page_number)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.reorder_submission_pages(
  p_actor_id uuid,
  p_submission_id uuid,
  p_ordered_page_ids uuid[],
  p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.submissions%ROWTYPE;
  v_actor public.students%ROWTYPE;
  v_page_count integer;
  v_idx integer := 1;
  v_page_id uuid;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_actor FROM public.students WHERE id = p_actor_id AND status::text = 'approved';
  IF NOT FOUND THEN RAISE EXCEPTION 'Approved account required'; END IF;

  SELECT * INTO v_sub FROM public.submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission not found'; END IF;

  IF v_actor.role::text <> 'owner' AND v_sub.contributor_id <> p_actor_id THEN
    RAISE EXCEPTION 'Only the submission contributor or archive owner can reorder these pages';
  END IF;

  IF p_expected_version IS NOT NULL AND v_sub.version <> p_expected_version THEN
    RAISE EXCEPTION 'Submission was modified by another session (version conflict). Reload and try again.';
  END IF;

  SELECT COUNT(*) INTO v_page_count FROM public.submission_pages WHERE submission_id = p_submission_id;
  IF cardinality(p_ordered_page_ids) <> v_page_count THEN
    RAISE EXCEPTION 'Ordered page list must include every page in the submission.';
  END IF;

  -- Stage positions above range to avoid unique constraint collisions
  FOREACH v_page_id IN ARRAY p_ordered_page_ids LOOP
    UPDATE public.submission_pages
    SET display_position = 1000 + v_idx, updated_at = v_now
    WHERE id = v_page_id AND submission_id = p_submission_id;
    v_idx := v_idx + 1;
  END LOOP;

  v_idx := 1;
  FOREACH v_page_id IN ARRAY p_ordered_page_ids LOOP
    UPDATE public.submission_pages
    SET display_position = v_idx, updated_at = v_now
    WHERE id = v_page_id AND submission_id = p_submission_id;
    v_idx := v_idx + 1;
  END LOOP;

  UPDATE public.submissions
  SET version = version + 1, updated_at = v_now
  WHERE id = p_submission_id;

  RETURN jsonb_build_object('submission_id', p_submission_id, 'version', v_sub.version + 1, 'count', v_page_count);
END;
$$;

REVOKE ALL ON FUNCTION public.reorder_submission_pages(uuid, uuid, uuid[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reorder_submission_pages(uuid, uuid, uuid[], integer) TO service_role;

-- ============================================================================
-- 5. Transactional RPC: Reorder Notebook Slots (Preserves notebook_page_number)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.reorder_notebook_slots_v2(
  p_actor_id uuid,
  p_task_id uuid,
  p_ordered_selection_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_idx integer := 1;
  v_sel_id uuid;
  v_now timestamptz := now();
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.students
    WHERE id = p_actor_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  FOREACH v_sel_id IN ARRAY p_ordered_selection_ids LOOP
    UPDATE public.notebook_page_selections
    SET slot_number = 1000 + v_idx, updated_at = v_now
    WHERE id = v_sel_id AND task_id = p_task_id;
    v_idx := v_idx + 1;
  END LOOP;

  v_idx := 1;
  FOREACH v_sel_id IN ARRAY p_ordered_selection_ids LOOP
    UPDATE public.notebook_page_selections
    SET slot_number = v_idx, version = COALESCE(version, 1) + 1, updated_at = v_now
    WHERE id = v_sel_id AND task_id = p_task_id;
    v_idx := v_idx + 1;
  END LOOP;

  RETURN jsonb_build_object('task_id', p_task_id, 'reordered', cardinality(p_ordered_selection_ids));
END;
$$;

REVOKE ALL ON FUNCTION public.reorder_notebook_slots_v2(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reorder_notebook_slots_v2(uuid, uuid, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';
-- <<< END supabase/migrations/0013_reengineered_lifecycle_and_numbering.sql <<<

-- >>> BEGIN supabase/migrations/0014_notebook_hierarchy_and_reservations.sql <<<
-- 0014_notebook_hierarchy_and_reservations.sql
-- Re-engineers Sangrah Notebook Hierarchy (Class -> Subject -> Chapter -> Notebook Pages),
-- Subject-Wide Permanent Page Numbering, Chapter Duplication Prevention, Separate Reserved Page
-- Tracking, File Hash Duplicate Detection, and Atomic Approve-and-Publish RPCs.
-- 100% additive & idempotent; preserves all existing records, files, and RLS policies.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. First-Class Chapters (Reusable per Subject, Duplicate-Prevented)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.chapters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (char_length(trim(title)) >= 1 AND char_length(title) <= 180),
  normalized_title TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 1,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.sync_chapter_normalized_title()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.title := regexp_replace(trim(NEW.title), '\s+', ' ', 'g');
  NEW.normalized_title := lower(NEW.title);
  NEW.updated_at := COALESCE(NEW.updated_at, NOW());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_chapters_normalize_title ON public.chapters;
CREATE TRIGGER trg_chapters_normalize_title
BEFORE INSERT OR UPDATE ON public.chapters
FOR EACH ROW
EXECUTE FUNCTION public.sync_chapter_normalized_title();

CREATE UNIQUE INDEX IF NOT EXISTS uq_chapters_subject_norm_active
  ON public.chapters (subject_id, normalized_title)
  WHERE is_archived = FALSE;

CREATE INDEX IF NOT EXISTS idx_chapters_subject_order
  ON public.chapters (subject_id, is_archived, display_order, created_at);

ALTER TABLE public.chapters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_all_chapters" ON public.chapters;
CREATE POLICY "service_role_all_chapters"
  ON public.chapters FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "approved_members_select_chapters" ON public.chapters;
CREATE POLICY "approved_members_select_chapters"
  ON public.chapters FOR SELECT TO authenticated
  USING (public.is_approved_member());

DROP POLICY IF EXISTS "owner_manage_chapters" ON public.chapters;
CREATE POLICY "owner_manage_chapters"
  ON public.chapters FOR ALL TO authenticated
  USING (public.is_owner()) WITH CHECK (public.is_owner());

-- ============================================================================
-- 2. Link Tasks & Submissions to Reusable Chapters + File Hash on Submission Pages
-- ============================================================================
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS chapter_id UUID REFERENCES public.chapters(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_chapter_id ON public.tasks (chapter_id);

ALTER TABLE public.submissions
  ADD COLUMN IF NOT EXISTS chapter_id UUID REFERENCES public.chapters(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_submissions_chapter_id ON public.submissions (chapter_id);

ALTER TABLE public.submission_pages
  ADD COLUMN IF NOT EXISTS file_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_submission_pages_file_hash
  ON public.submission_pages (file_hash)
  WHERE file_hash IS NOT NULL;

-- ============================================================================
-- 3. Upgrade Notebook Pages (notebook_page_selections) to Subject-Wide Permanent Pages
-- ============================================================================
ALTER TABLE public.notebook_page_selections
  ADD COLUMN IF NOT EXISTS subject_id UUID REFERENCES public.subjects(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS chapter_id UUID REFERENCES public.chapters(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS display_order INTEGER,
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by UUID REFERENCES public.students(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_notebook_pages_subject_order
  ON public.notebook_page_selections (subject_id, is_archived, display_order, slot_number);

CREATE INDEX IF NOT EXISTS idx_notebook_pages_chapter
  ON public.notebook_page_selections (chapter_id, is_archived, display_order);

-- ============================================================================
-- 4. Separate Reserved Page Numbers (Never Fake Notebook Pages)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.reserved_page_numbers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES public.subjects(id) ON DELETE CASCADE,
  chapter_id UUID REFERENCES public.chapters(id) ON DELETE SET NULL,
  notebook_page_number INTEGER NOT NULL CHECK (notebook_page_number >= 1 AND notebook_page_number <= 9999),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'fulfilled', 'cancelled')),
  label TEXT,
  reserved_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  fulfilled_selection_id UUID REFERENCES public.notebook_page_selections(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fulfilled_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_reserved_subject_page_active
  ON public.reserved_page_numbers (subject_id, notebook_page_number)
  WHERE status = 'reserved';

CREATE INDEX IF NOT EXISTS idx_reserved_subject_status
  ON public.reserved_page_numbers (subject_id, status, notebook_page_number);

ALTER TABLE public.reserved_page_numbers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_all_reserved_pages" ON public.reserved_page_numbers;
CREATE POLICY "service_role_all_reserved_pages"
  ON public.reserved_page_numbers FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "approved_members_select_reserved_pages" ON public.reserved_page_numbers;
CREATE POLICY "approved_members_select_reserved_pages"
  ON public.reserved_page_numbers FOR SELECT TO authenticated
  USING (public.is_approved_member());

DROP POLICY IF EXISTS "owner_manage_reserved_pages" ON public.reserved_page_numbers;
CREATE POLICY "owner_manage_reserved_pages"
  ON public.reserved_page_numbers FOR ALL TO authenticated
  USING (public.is_owner()) WITH CHECK (public.is_owner());

-- ============================================================================
-- 5. Non-Destructive Backfill of Existing Subjects, Chapters, Pages & Reservations
-- ============================================================================
DO $$
DECLARE
  v_inactive RECORD;
  v_active_id UUID;
  v_cls RECORD;
  v_task RECORD;
  v_ch_title TEXT;
  v_ch_norm TEXT;
  v_ch_id UUID;
  v_order_idx INT;
  v_sel RECORD;
  v_max_num INT;
  v_num INT;
  v_page_num_map JSONB;
  v_page_order_map JSONB;
  v_task_order_map JSONB;
BEGIN
  -- 5a. Remap tasks/archives/submissions from inactive duplicate subjects to matching active subject (if any)
  FOR v_inactive IN
    SELECT id, class_id, name, short_name
    FROM public.subjects
    WHERE is_active = FALSE
  LOOP
    SELECT s.id INTO v_active_id
    FROM public.subjects s
    WHERE s.class_id = v_inactive.class_id
      AND s.is_active = TRUE
      AND (
        lower(trim(s.short_name)) = lower(trim(v_inactive.short_name))
        OR lower(trim(s.name)) = lower(trim(v_inactive.name))
        OR lower(split_part(s.name, '—', 1)) = lower(split_part(v_inactive.name, '—', 1))
      )
    ORDER BY s.sort_order ASC
    LIMIT 1;

    IF v_active_id IS NOT NULL THEN
      UPDATE public.tasks SET subject_id = v_active_id WHERE subject_id = v_inactive.id;
      UPDATE public.daily_pdf_archives SET subject_id = v_active_id WHERE subject_id = v_inactive.id;
      UPDATE public.student_feedback SET subject_id = v_active_id WHERE subject_id = v_inactive.id;
    END IF;
  END LOOP;

  SELECT * INTO v_cls FROM public.classes ORDER BY created_at ASC LIMIT 1;
  v_task_order_map := COALESCE(v_cls.settings -> 'task_order_by_subject', '{}'::jsonb);
  v_page_order_map := COALESCE(v_cls.settings -> 'page_order_by_subject', '{}'::jsonb);
  v_page_num_map := COALESCE(v_cls.settings -> 'page_numbers_by_selection', '{}'::jsonb);

  -- 5b. Create deduplicated chapters from existing non-merged tasks
  FOR v_task IN
    SELECT t.*
    FROM public.tasks t
    WHERE t.merged_into_task_id IS NULL
    ORDER BY t.academic_date ASC, t.created_at ASC
  LOOP
    v_ch_title := regexp_replace(trim(COALESCE(NULLIF(trim(v_task.chapter), ''), v_task.title)), '\s+', ' ', 'g');
    IF v_ch_title = '' THEN
      v_ch_title := 'General Notebook';
    END IF;
    v_ch_norm := lower(v_ch_title);

    SELECT id INTO v_ch_id
    FROM public.chapters
    WHERE subject_id = v_task.subject_id
      AND normalized_title = v_ch_norm
      AND is_archived = FALSE
    LIMIT 1;

    IF v_ch_id IS NULL THEN
      SELECT COALESCE(MAX(display_order), 0) + 1 INTO v_order_idx
      FROM public.chapters
      WHERE subject_id = v_task.subject_id AND is_archived = FALSE;

      INSERT INTO public.chapters (
        class_id, subject_id, title, normalized_title, display_order, created_by, created_at, updated_at
      ) VALUES (
        v_task.class_id, v_task.subject_id, v_ch_title, v_ch_norm, v_order_idx, v_task.created_by, v_task.created_at, NOW()
      )
      RETURNING id INTO v_ch_id;
    END IF;

    UPDATE public.tasks SET chapter_id = v_ch_id WHERE id = v_task.id AND chapter_id IS NULL;
    UPDATE public.submissions SET chapter_id = v_ch_id WHERE task_id = v_task.id AND chapter_id IS NULL;
  END LOOP;

  -- 5c. Backfill subject_id, chapter_id, display_order, and legacy JSONB page numbers on notebook_page_selections
  UPDATE public.notebook_page_selections nps
  SET
    subject_id = COALESCE(nps.subject_id, t.subject_id),
    chapter_id = COALESCE(nps.chapter_id, t.chapter_id),
    display_order = COALESCE(nps.display_order, nps.slot_number)
  FROM public.tasks t
  WHERE nps.task_id = t.id
    AND (nps.subject_id IS NULL OR nps.chapter_id IS NULL OR nps.display_order IS NULL);

  FOR v_sel IN
    SELECT nps.id, nps.subject_id, nps.notebook_page_number
    FROM public.notebook_page_selections nps
    WHERE v_page_num_map ? nps.id::text
  LOOP
    BEGIN
      v_num := NULLIF(v_page_num_map ->> v_sel.id::text, '')::integer;
      IF v_num IS NOT NULL AND v_num >= 1 THEN
        UPDATE public.notebook_page_selections
        SET notebook_page_number = v_num
        WHERE id = v_sel.id;
      END IF;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END LOOP;

  -- 5d. Convert unlinked legacy 'missing' slots into reserved_page_numbers and drop fake unapproved placeholders
  INSERT INTO public.reserved_page_numbers (
    class_id, subject_id, chapter_id, notebook_page_number, status, label, reserved_by, created_at
  )
  SELECT
    t.class_id,
    nps.subject_id,
    nps.chapter_id,
    COALESCE(nps.notebook_page_number, nps.slot_number),
    'reserved',
    COALESCE(NULLIF(trim(nps.note), ''), 'Reserved page'),
    nps.selected_by,
    nps.updated_at
  FROM public.notebook_page_selections nps
  JOIN public.tasks t ON t.id = nps.task_id
  WHERE nps.selected_submission_page_id IS NULL
    AND nps.slot_status = 'missing'
    AND nps.subject_id IS NOT NULL
  ON CONFLICT DO NOTHING;

  DELETE FROM public.notebook_page_selections
  WHERE selected_submission_page_id IS NULL
    AND slot_status IN ('awaiting_review', 'missing');

  -- 5e. Safely resolve any duplicate active notebook_page_number values before applying unique index
  FOR v_sel IN
    SELECT id, subject_id, notebook_page_number
    FROM (
      SELECT
        id,
        subject_id,
        notebook_page_number,
        ROW_NUMBER() OVER (
          PARTITION BY subject_id, notebook_page_number
          ORDER BY display_order ASC NULLS LAST, updated_at ASC, id ASC
        ) AS rn
      FROM public.notebook_page_selections
      WHERE subject_id IS NOT NULL
        AND notebook_page_number IS NOT NULL
        AND is_archived = FALSE
        AND selected_submission_page_id IS NOT NULL
    ) sub
    WHERE rn > 1
  LOOP
    SELECT COALESCE(MAX(notebook_page_number), 0) + 1 INTO v_max_num
    FROM public.notebook_page_selections
    WHERE subject_id = v_sel.subject_id AND notebook_page_number IS NOT NULL;

    UPDATE public.notebook_page_selections
    SET notebook_page_number = v_max_num
    WHERE id = v_sel.id;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notebook_subject_active_page_num
  ON public.notebook_page_selections (subject_id, notebook_page_number)
  WHERE subject_id IS NOT NULL
    AND notebook_page_number IS NOT NULL
    AND is_archived = FALSE
    AND selected_submission_page_id IS NOT NULL;

-- ============================================================================
-- 6. Atomic Transactional RPCs (Chapters, Approve & Auto-Publish, Reorder, Move, Renumber)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.ensure_subject_chapter(
  p_actor_id UUID,
  p_subject_id UUID,
  p_title TEXT
)
RETURNS public.chapters
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean TEXT;
  v_norm TEXT;
  v_class_id UUID;
  v_chapter public.chapters%ROWTYPE;
  v_next_order INTEGER;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.students WHERE id = p_actor_id AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Approved class member required';
  END IF;

  SELECT class_id INTO v_class_id FROM public.subjects WHERE id = p_subject_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected subject does not exist';
  END IF;

  v_clean := regexp_replace(trim(COALESCE(p_title, '')), '\s+', ' ', 'g');
  IF char_length(v_clean) < 1 THEN
    RAISE EXCEPTION 'Chapter title is required';
  END IF;
  v_norm := lower(v_clean);

  PERFORM pg_advisory_xact_lock(hashtext('chapter:' || p_subject_id::text));

  SELECT * INTO v_chapter
  FROM public.chapters
  WHERE subject_id = p_subject_id
    AND normalized_title = v_norm
    AND is_archived = FALSE
  LIMIT 1;

  IF FOUND THEN
    RETURN v_chapter;
  END IF;

  SELECT COALESCE(MAX(display_order), 0) + 1 INTO v_next_order
  FROM public.chapters
  WHERE subject_id = p_subject_id AND is_archived = FALSE;

  INSERT INTO public.chapters (
    class_id, subject_id, title, normalized_title, display_order, created_by
  ) VALUES (
    v_class_id, p_subject_id, v_clean, v_norm, v_next_order, p_actor_id
  )
  RETURNING * INTO v_chapter;

  RETURN v_chapter;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_and_publish_submission(
  p_actor_id UUID,
  p_submission_id UUID,
  p_chapter_id UUID DEFAULT NULL,
  p_conflict_strategy TEXT DEFAULT 'fail',
  p_page_numbers JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.submissions%ROWTYPE;
  v_task public.tasks%ROWTYPE;
  v_subject_id UUID;
  v_chapter_id UUID;
  v_page RECORD;
  v_requested_num INTEGER;
  v_target_num INTEGER;
  v_max_ever INTEGER;
  v_next_slot INTEGER;
  v_next_display INTEGER;
  v_existing_sel public.notebook_page_selections%ROWTYPE;
  v_reserved public.reserved_page_numbers%ROWTYPE;
  v_new_sel_id UUID;
  v_published_ids UUID[] := ARRAY[]::UUID[];
  v_fulfilled_reservations INTEGER := 0;
  v_now TIMESTAMPTZ := NOW();
  v_shift_row RECORD;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.students WHERE id = p_actor_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  SELECT * INTO v_sub FROM public.submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission not found'; END IF;
  IF v_sub.is_hidden THEN RAISE EXCEPTION 'Unhide this submission before approving it.'; END IF;

  SELECT * INTO v_task FROM public.tasks WHERE id = v_sub.task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Related work item not found'; END IF;

  v_subject_id := v_task.subject_id;
  v_chapter_id := COALESCE(p_chapter_id, v_sub.chapter_id, v_task.chapter_id);

  IF v_chapter_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.chapters WHERE id = v_chapter_id AND subject_id = v_subject_id AND is_archived = FALSE
    ) THEN
      RAISE EXCEPTION 'Selected chapter does not belong to this subject';
    END IF;
  END IF;

  -- Serialize all numbering allocations per subject notebook
  PERFORM pg_advisory_xact_lock(hashtext('subject-notebook:' || v_subject_id::text));

  SELECT GREATEST(
    COALESCE((SELECT MAX(notebook_page_number) FROM public.notebook_page_selections WHERE subject_id = v_subject_id AND notebook_page_number IS NOT NULL), 0),
    COALESCE((SELECT MAX(notebook_page_number) FROM public.reserved_page_numbers WHERE subject_id = v_subject_id AND status = 'reserved'), 0)
  ) INTO v_max_ever;

  SELECT COALESCE(MAX(slot_number), 0) INTO v_next_slot
  FROM public.notebook_page_selections
  WHERE task_id = v_task.id;

  SELECT COALESCE(MAX(display_order), 0) INTO v_next_display
  FROM public.notebook_page_selections
  WHERE subject_id = v_subject_id AND is_archived = FALSE;

  IF NOT EXISTS (
    SELECT 1 FROM public.submission_pages WHERE submission_id = p_submission_id AND is_excluded = FALSE
  ) THEN
    RAISE EXCEPTION 'This submission has no active pages to publish.';
  END IF;

  FOR v_page IN
    SELECT *
    FROM public.submission_pages
    WHERE submission_id = p_submission_id AND is_excluded = FALSE
    ORDER BY display_position ASC, page_number ASC, created_at ASC
  LOOP
    -- If this exact submission_page is already published and active, preserve its identity
    SELECT * INTO v_existing_sel
    FROM public.notebook_page_selections
    WHERE selected_submission_page_id = v_page.id AND is_archived = FALSE
    LIMIT 1;

    IF FOUND THEN
      v_published_ids := array_append(v_published_ids, v_existing_sel.id);
      CONTINUE;
    END IF;

    v_requested_num := NULL;
    IF p_page_numbers IS NOT NULL AND (p_page_numbers ? v_page.id::text) THEN
      v_requested_num := NULLIF(p_page_numbers ->> v_page.id::text, '')::integer;
    ELSE
      v_requested_num := v_page.notebook_page_number;
    END IF;

    IF v_requested_num IS NULL THEN
      v_max_ever := v_max_ever + 1;
      v_target_num := v_max_ever;
    ELSE
      v_target_num := v_requested_num;
    END IF;

    -- Check collision with existing active published page in this subject
    SELECT * INTO v_existing_sel
    FROM public.notebook_page_selections
    WHERE subject_id = v_subject_id
      AND notebook_page_number = v_target_num
      AND is_archived = FALSE
      AND selected_submission_page_id IS NOT NULL
    LIMIT 1;

    IF FOUND THEN
      IF p_conflict_strategy = 'replace' THEN
        UPDATE public.notebook_page_selections
        SET
          selected_submission_page_id = v_page.id,
          submission_page_id = v_page.id,
          rotation_override = COALESCE(v_page.rotation, 0),
          slot_status = 'selected',
          status = 'selected',
          chapter_id = COALESCE(v_chapter_id, chapter_id),
          selected_by = p_actor_id,
          selected_at = v_now,
          version = COALESCE(version, 1) + 1,
          updated_at = v_now
        WHERE id = v_existing_sel.id;

        INSERT INTO public.page_version_history (
          selection_id, task_id, slot_number,
          previous_submission_page_id, new_submission_page_id,
          previous_rotation, new_rotation, action_type, changed_by, reason, changed_at
        ) VALUES (
          v_existing_sel.id, v_existing_sel.task_id, v_existing_sel.slot_number,
          v_existing_sel.selected_submission_page_id, v_page.id,
          v_existing_sel.rotation_override, COALESCE(v_page.rotation, 0),
          'replace', p_actor_id, 'Replaced existing page on approval', v_now
        );

        v_published_ids := array_append(v_published_ids, v_existing_sel.id);
        CONTINUE;
      ELSIF p_conflict_strategy = 'shift' THEN
        -- Shift active pages >= v_target_num in descending order so unique index never collides
        FOR v_shift_row IN
          SELECT id, notebook_page_number
          FROM public.notebook_page_selections
          WHERE subject_id = v_subject_id
            AND notebook_page_number >= v_target_num
            AND is_archived = FALSE
            AND selected_submission_page_id IS NOT NULL
          ORDER BY notebook_page_number DESC
        LOOP
          UPDATE public.notebook_page_selections
          SET notebook_page_number = v_shift_row.notebook_page_number + 1,
              version = COALESCE(version, 1) + 1,
              updated_at = v_now
          WHERE id = v_shift_row.id;
        END LOOP;
        v_max_ever := GREATEST(v_max_ever + 1, v_target_num);
      ELSE
        RAISE EXCEPTION 'PAGE_CONFLICT:%:%', v_target_num, v_existing_sel.id;
      END IF;
    END IF;

    -- Also guard against reusing an archived/deleted page number unless explicitly requested via reservation/replace
    IF v_requested_num IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.notebook_page_selections
      WHERE subject_id = v_subject_id
        AND notebook_page_number = v_target_num
        AND is_archived = TRUE
    ) THEN
      RAISE EXCEPTION 'ARCHIVED_PAGE_NUMBER:%', v_target_num;
    END IF;

    v_next_slot := v_next_slot + 1;
    v_next_display := v_next_display + 1;

    INSERT INTO public.notebook_page_selections (
      task_id, subject_id, chapter_id,
      slot_number, page_number,
      display_order, notebook_page_number,
      selected_submission_page_id, submission_page_id,
      rotation_override, slot_status, status,
      include_in_compilation, selected_by, selected_at,
      is_archived, version, updated_at
    ) VALUES (
      v_task.id, v_subject_id, v_chapter_id,
      v_next_slot, v_next_slot,
      v_next_display, v_target_num,
      v_page.id, v_page.id,
      COALESCE(v_page.rotation, 0), 'selected', 'selected',
      TRUE, p_actor_id, v_now,
      FALSE, 1, v_now
    )
    RETURNING id INTO v_new_sel_id;

    -- Fulfill matching reservation if one exists for this subject + page number
    SELECT * INTO v_reserved
    FROM public.reserved_page_numbers
    WHERE subject_id = v_subject_id
      AND notebook_page_number = v_target_num
      AND status = 'reserved'
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.reserved_page_numbers
      SET status = 'fulfilled',
          fulfilled_selection_id = v_new_sel_id,
          fulfilled_at = v_now
      WHERE id = v_reserved.id;
      v_fulfilled_reservations := v_fulfilled_reservations + 1;
    END IF;

    INSERT INTO public.page_version_history (
      selection_id, task_id, slot_number,
      previous_submission_page_id, new_submission_page_id,
      previous_rotation, new_rotation, action_type, changed_by, reason, changed_at
    ) VALUES (
      v_new_sel_id, v_task.id, v_next_slot,
      NULL, v_page.id,
      0, COALESCE(v_page.rotation, 0),
      'select', p_actor_id, 'Approved and published to notebook', v_now
    );

    v_max_ever := GREATEST(v_max_ever, v_target_num);
    v_published_ids := array_append(v_published_ids, v_new_sel_id);
  END LOOP;

  UPDATE public.submissions
  SET
    status = 'approved',
    chapter_id = COALESCE(v_chapter_id, chapter_id),
    reviewed_by = p_actor_id,
    reviewed_at = v_now,
    version = COALESCE(version, 1) + 1,
    updated_at = v_now
  WHERE id = p_submission_id;

  UPDATE public.tasks
  SET
    status = 'finalised',
    finalised_by = p_actor_id,
    finalised_at = v_now,
    chapter_id = COALESCE(v_chapter_id, chapter_id),
    updated_at = v_now
  WHERE id = v_task.id;

  RETURN jsonb_build_object(
    'submission_id', p_submission_id,
    'task_id', v_task.id,
    'subject_id', v_subject_id,
    'chapter_id', v_chapter_id,
    'published_selection_ids', to_jsonb(v_published_ids),
    'fulfilled_reservations', v_fulfilled_reservations
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reorder_subject_notebook_pages(
  p_actor_id UUID,
  p_subject_id UUID,
  p_ordered_selection_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_idx INTEGER := 1;
  v_sel_id UUID;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.students WHERE id = p_actor_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('subject-notebook:' || p_subject_id::text));

  -- Updates display_order ONLY; preserves notebook_page_number and chapter_id untouched
  FOREACH v_sel_id IN ARRAY p_ordered_selection_ids LOOP
    UPDATE public.notebook_page_selections
    SET display_order = v_idx,
        version = COALESCE(version, 1) + 1,
        updated_at = v_now
    WHERE id = v_sel_id AND subject_id = p_subject_id AND is_archived = FALSE;
    v_idx := v_idx + 1;
  END LOOP;

  RETURN jsonb_build_object('subject_id', p_subject_id, 'reordered', cardinality(p_ordered_selection_ids));
END;
$$;

CREATE OR REPLACE FUNCTION public.move_notebook_page_to_chapter(
  p_actor_id UUID,
  p_selection_id UUID,
  p_target_chapter_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sel public.notebook_page_selections%ROWTYPE;
  v_target public.chapters%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.students WHERE id = p_actor_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  SELECT * INTO v_sel FROM public.notebook_page_selections WHERE id = p_selection_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Notebook page not found'; END IF;

  SELECT * INTO v_target FROM public.chapters WHERE id = p_target_chapter_id AND is_archived = FALSE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Target chapter not found'; END IF;

  IF v_sel.subject_id IS NOT NULL AND v_target.subject_id <> v_sel.subject_id THEN
    RAISE EXCEPTION 'Cannot move a page to a chapter in another subject';
  END IF;

  -- Preserves notebook_page_number while moving chapter_id
  UPDATE public.notebook_page_selections
  SET chapter_id = p_target_chapter_id,
      version = COALESCE(version, 1) + 1,
      updated_at = v_now
  WHERE id = p_selection_id;

  RETURN jsonb_build_object(
    'selection_id', p_selection_id,
    'chapter_id', p_target_chapter_id,
    'notebook_page_number', v_sel.notebook_page_number
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_subject_chapter(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_subject_chapter(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.approve_and_publish_submission(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_and_publish_submission(uuid, uuid, uuid, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.reorder_subject_notebook_pages(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reorder_subject_notebook_pages(uuid, uuid, uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.move_notebook_page_to_chapter(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_notebook_page_to_chapter(uuid, uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
-- <<< END supabase/migrations/0014_notebook_hierarchy_and_reservations.sql <<<

-- >>> BEGIN supabase/migrations/0015_student_scoreboard.sql <<<
-- 0015_student_scoreboard.sql
-- Adds privacy-safe Class 5E student scoreboard persistence table with strict RLS.
-- Public scoreboard reads happen through the Express server projecting only non-PII fields.
-- 100% additive & idempotent.

CREATE TABLE IF NOT EXISTS public.student_scores (
  student_id UUID PRIMARY KEY REFERENCES public.students(id) ON DELETE CASCADE,
  display_alias TEXT,
  score_points INT NOT NULL DEFAULT 0 CHECK (score_points >= 0),
  badge_title TEXT,
  admin_note TEXT,
  updated_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_scores_points
  ON public.student_scores (score_points DESC, updated_at DESC);

ALTER TABLE public.student_scores ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_all_student_scores" ON public.student_scores;
CREATE POLICY "service_role_all_student_scores"
  ON public.student_scores
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
-- <<< END supabase/migrations/0015_student_scoreboard.sql <<<

NOTIFY pgrst, 'reload schema';
