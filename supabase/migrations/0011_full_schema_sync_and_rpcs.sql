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
