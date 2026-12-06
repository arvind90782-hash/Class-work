-- Legacy installs retain required aliases alongside the canonical slot fields.
-- Keep those aliases synchronized without requiring legacy columns to exist in
-- clean installations. This runs before NOT NULL checks and never invents a
-- slot: a real slot number from either supported schema must be supplied.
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
    v_slot_status := CASE v_row ->> 'slot_status'
      WHEN 'finalised' THEN 'finalised'
      WHEN 'selected' THEN 'selected'
      WHEN 'missing' THEN 'missing'
      ELSE 'awaiting_review'
    END;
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

-- Backfill only from the equivalent canonical value when a legacy column exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'notebook_page_selections'
      AND column_name = 'page_number'
  ) THEN
    EXECUTE 'UPDATE public.notebook_page_selections
      SET page_number = slot_number
      WHERE page_number IS NULL AND slot_number IS NOT NULL';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'notebook_page_selections'
      AND column_name = 'submission_page_id'
  ) THEN
    EXECUTE 'UPDATE public.notebook_page_selections
      SET submission_page_id = selected_submission_page_id
      WHERE submission_page_id IS DISTINCT FROM selected_submission_page_id';
  END IF;
END;
$$;

-- Reassert owner delete RPCs in case a manually applied migration left functions stale or absent.
-- Ensure single-task deletion writes the required class scope to its audit row.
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

-- Owner-only, transactional bulk task deletion.
-- Reuses the single-task cleanup so every task also invalidates affected PDFs,
-- removes associated page records, and writes its own audit event.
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

-- Owner-only bulk removal for selected student submissions/uploads.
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
  v_submission public.submissions%ROWTYPE;
  v_page_objects jsonb := '[]'::jsonb;
  v_one_page_objects jsonb;
  v_page_count integer;
  v_deleted_count integer := 0;
  v_class_id uuid;
BEGIN
  IF p_submission_ids IS NULL OR cardinality(p_submission_ids) = 0 THEN
    RAISE EXCEPTION 'Select at least one submission to delete.';
  END IF;
  IF cardinality(p_submission_ids) > 100 THEN
    RAISE EXCEPTION 'Bulk deletion is limited to 100 submissions per request.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.students
    WHERE id = p_actor_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  FOR v_submission_id IN
    SELECT DISTINCT selected_id FROM unnest(p_submission_ids) AS selected(selected_id) ORDER BY selected_id
  LOOP
    SELECT * INTO v_submission FROM public.submissions WHERE id = v_submission_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Submission % not found', v_submission_id; END IF;
    SELECT class_id INTO v_class_id FROM public.tasks WHERE id = v_submission.task_id;
    IF v_class_id IS NULL THEN RAISE EXCEPTION 'Submission task has no class scope'; END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', storage_bucket, 'path', storage_path)), '[]'::jsonb), COUNT(*)
      INTO v_one_page_objects, v_page_count
    FROM public.submission_pages WHERE submission_id = v_submission_id;
    v_page_objects := v_page_objects || v_one_page_objects;

    DELETE FROM public.reports WHERE submission_id = v_submission_id;
    DELETE FROM public.submissions WHERE id = v_submission_id;
    INSERT INTO public.audit_logs (actor_id, class_id, action, entity_type, entity_id, previous_value, new_value, note)
    VALUES (
      p_actor_id, v_class_id, 'submission_deleted', 'submissions', v_submission_id,
      jsonb_build_object('task_id', v_submission.task_id, 'contributor_id', v_submission.contributor_id),
      jsonb_build_object('pages_deleted', v_page_count),
      COALESCE(NULLIF(trim(p_reason), ''), 'Submission and stored page files permanently deleted by owner.')
    );
    v_deleted_count := v_deleted_count + 1;
  END LOOP;

  RETURN jsonb_build_object('deleted_count', v_deleted_count, 'page_objects', v_page_objects);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_permanently_delete_submissions(uuid, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_permanently_delete_submissions(uuid, uuid[], text) TO service_role;

NOTIFY pgrst, 'reload schema';
