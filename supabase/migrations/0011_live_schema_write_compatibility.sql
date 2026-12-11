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

-- Add the legacy write aliases present in the verified live schema. Populate
-- only missing aliases; existing non-null values, including the two rows with
-- conflicting notebook status values, remain unchanged.
ALTER TABLE public.notebook_page_selections
  ADD COLUMN IF NOT EXISTS page_number integer,
  ADD COLUMN IF NOT EXISTS submission_page_id uuid REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS status text;

UPDATE public.notebook_page_selections SET page_number = slot_number
WHERE page_number IS NULL AND slot_number IS NOT NULL;
UPDATE public.notebook_page_selections SET submission_page_id = selected_submission_page_id
WHERE submission_page_id IS NULL AND selected_submission_page_id IS NOT NULL;
UPDATE public.notebook_page_selections
SET status = CASE slot_status
  WHEN 'finalised' THEN 'finalised'
  WHEN 'selected' THEN 'selected'
  WHEN 'missing' THEN 'missing'
  ELSE 'awaiting_review'
END
WHERE status IS NULL AND slot_status IS NOT NULL;

ALTER TABLE public.notebook_page_selections
  ALTER COLUMN page_number SET NOT NULL,
  ALTER COLUMN status SET DEFAULT 'awaiting_review',
  ALTER COLUMN status SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notebook_page_selections'::regclass
      AND contype = 'f'
      AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (submission_page_id)%'
  ) THEN
    ALTER TABLE public.notebook_page_selections
      ADD CONSTRAINT notebook_page_selections_legacy_submission_page_id_fkey
      FOREIGN KEY (submission_page_id) REFERENCES public.submission_pages(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.notebook_page_selections'::regclass
      AND conname = 'notebook_page_selections_page_number_check'
  ) THEN
    ALTER TABLE public.notebook_page_selections
      ADD CONSTRAINT notebook_page_selections_page_number_check CHECK (page_number > 0);
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS notebook_page_selections_task_id_page_number_key
  ON public.notebook_page_selections(task_id, page_number);

-- Do not overwrite conflicting, already populated status aliases on unrelated
-- updates. New rows and intentional changes to either status stay synchronized.
CREATE OR REPLACE FUNCTION public.sync_notebook_page_selection_legacy_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_old jsonb;
  v_slot integer;
  v_slot_changed boolean;
  v_page_changed boolean;
  v_status_changed boolean;
  v_legacy_status_changed boolean;
  v_page_ref_changed boolean;
  v_legacy_page_ref_changed boolean;
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE' THEN v_old := to_jsonb(OLD); END IF;

  IF v_row ? 'slot_number' AND v_row ? 'page_number' THEN
    IF TG_OP = 'INSERT' THEN
      v_slot := COALESCE(NULLIF(v_row->>'slot_number', '')::integer,
                         NULLIF(v_row->>'page_number', '')::integer);
    ELSE
      v_slot_changed := v_row->'slot_number' IS DISTINCT FROM v_old->'slot_number';
      v_page_changed := v_row->'page_number' IS DISTINCT FROM v_old->'page_number';
      IF v_slot_changed AND v_page_changed
         AND v_row->>'slot_number' IS DISTINCT FROM v_row->>'page_number' THEN
        RAISE EXCEPTION 'Notebook slot and page numbers must match.' USING ERRCODE = 'check_violation';
      END IF;
      IF v_slot_changed THEN v_slot := NULLIF(v_row->>'slot_number', '')::integer;
      ELSIF v_page_changed THEN v_slot := NULLIF(v_row->>'page_number', '')::integer;
      END IF;
    END IF;
    IF v_slot IS NOT NULL THEN
      IF v_slot < 1 THEN RAISE EXCEPTION 'Notebook page number must be positive.' USING ERRCODE = 'check_violation'; END IF;
      v_row := jsonb_set(v_row, '{slot_number}', to_jsonb(v_slot), true);
      v_row := jsonb_set(v_row, '{page_number}', to_jsonb(v_slot), true);
    ELSIF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'Notebook slot requires a page/slot number.' USING ERRCODE = 'not_null_violation';
    END IF;
  END IF;

  IF v_row ? 'selected_submission_page_id' AND v_row ? 'submission_page_id' THEN
    IF TG_OP = 'INSERT' THEN
      v_row := jsonb_set(v_row, '{submission_page_id}', v_row->'selected_submission_page_id', true);
    ELSE
      v_page_ref_changed := v_row->'selected_submission_page_id' IS DISTINCT FROM v_old->'selected_submission_page_id';
      v_legacy_page_ref_changed := v_row->'submission_page_id' IS DISTINCT FROM v_old->'submission_page_id';
      IF v_page_ref_changed AND v_legacy_page_ref_changed
         AND v_row->'selected_submission_page_id' IS DISTINCT FROM v_row->'submission_page_id' THEN
        RAISE EXCEPTION 'Notebook submission page references must match.' USING ERRCODE = 'check_violation';
      ELSIF v_page_ref_changed THEN
        v_row := jsonb_set(v_row, '{submission_page_id}', v_row->'selected_submission_page_id', true);
      ELSIF v_legacy_page_ref_changed THEN
        v_row := jsonb_set(v_row, '{selected_submission_page_id}', v_row->'submission_page_id', true);
      END IF;
    END IF;
  END IF;

  IF v_row ? 'slot_status' AND v_row ? 'status' THEN
    IF TG_OP = 'INSERT' THEN
      v_status := CASE v_row->>'slot_status'
        WHEN 'finalised' THEN 'finalised' WHEN 'selected' THEN 'selected'
        WHEN 'missing' THEN 'missing' ELSE 'awaiting_review' END;
      v_row := jsonb_set(v_row, '{status}', to_jsonb(v_status), true);
    ELSE
      v_status_changed := v_row->'slot_status' IS DISTINCT FROM v_old->'slot_status';
      v_legacy_status_changed := v_row->'status' IS DISTINCT FROM v_old->'status';
      IF v_status_changed AND v_legacy_status_changed
         AND v_row->'slot_status' IS DISTINCT FROM v_row->'status' THEN
        RAISE EXCEPTION 'Notebook status aliases must be changed consistently.' USING ERRCODE = 'check_violation';
      ELSIF v_status_changed THEN
        v_status := CASE v_row->>'slot_status'
          WHEN 'finalised' THEN 'finalised' WHEN 'selected' THEN 'selected'
          WHEN 'missing' THEN 'missing' ELSE 'awaiting_review' END;
        v_row := jsonb_set(v_row, '{status}', to_jsonb(v_status), true);
      ELSIF v_legacy_status_changed THEN
        v_status := CASE v_row->>'status'
          WHEN 'finalised' THEN 'finalised' WHEN 'selected' THEN 'selected'
          WHEN 'missing' THEN 'missing' ELSE 'awaiting_review' END;
        v_row := jsonb_set(v_row, '{slot_status}', to_jsonb(v_status), true);
      END IF;
    END IF;
  END IF;

  NEW := jsonb_populate_record(NEW, v_row);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notebook_selections_sync_legacy_columns ON public.notebook_page_selections;
CREATE TRIGGER notebook_selections_sync_legacy_columns
BEFORE INSERT OR UPDATE ON public.notebook_page_selections
FOR EACH ROW EXECUTE FUNCTION public.sync_notebook_page_selection_legacy_columns();

-- Require a measured byte count. Existing values were verified positive/equal;
-- no stored page metadata is rewritten here.
ALTER TABLE public.submission_pages
  ALTER COLUMN file_size DROP DEFAULT,
  ALTER COLUMN file_size_bytes DROP DEFAULT;

CREATE OR REPLACE FUNCTION public.sync_submission_page_file_sizes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_size bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.file_size_bytes IS DISTINCT FROM OLD.file_size_bytes THEN v_size := NEW.file_size_bytes;
    ELSIF NEW.file_size IS DISTINCT FROM OLD.file_size THEN v_size := NEW.file_size;
    ELSE v_size := COALESCE(NEW.file_size_bytes, NEW.file_size);
    END IF;
  ELSE
    v_size := COALESCE(NEW.file_size_bytes, NEW.file_size);
  END IF;
  IF v_size IS NULL OR v_size < 1 OR v_size > 12582912 THEN
    RAISE EXCEPTION 'Submission page file size must be between 1 and 12582912 bytes.' USING ERRCODE = 'check_violation';
  END IF;
  NEW.file_size_bytes := v_size;
  NEW.file_size := v_size;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.submission_pages'::regclass
      AND conname = 'submission_pages_file_size_bytes_check') THEN
    ALTER TABLE public.submission_pages ADD CONSTRAINT submission_pages_file_size_bytes_check CHECK (file_size_bytes > 0);
  END IF;
END;
$$;

-- Retain required legacy report fields and source them from the actual report.
ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS reporter_id uuid,
  ADD COLUMN IF NOT EXISTS reason text;
UPDATE public.reports SET reporter_id = reported_by WHERE reporter_id IS NULL;
UPDATE public.reports SET reason = details WHERE reason IS NULL;
ALTER TABLE public.reports
  ALTER COLUMN reporter_id SET NOT NULL,
  ALTER COLUMN reason SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.reports'::regclass AND conname = 'reports_reporter_id_fkey') THEN
    ALTER TABLE public.reports ADD CONSTRAINT reports_reporter_id_fkey
      FOREIGN KEY (reporter_id) REFERENCES public.students(id) ON DELETE RESTRICT;
  END IF;
END;
$$;

-- Retain required legacy PDF fields and source them from the actual archive.
ALTER TABLE public.daily_pdf_archives
  ADD COLUMN IF NOT EXISTS version integer,
  ADD COLUMN IF NOT EXISTS published_by uuid;
UPDATE public.daily_pdf_archives SET version = version_number WHERE version IS NULL;
UPDATE public.daily_pdf_archives SET published_by = generated_by WHERE published_by IS NULL;
ALTER TABLE public.daily_pdf_archives
  ALTER COLUMN version SET NOT NULL,
  ALTER COLUMN published_by SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.daily_pdf_archives'::regclass AND conname = 'daily_pdf_archives_published_by_fkey') THEN
    ALTER TABLE public.daily_pdf_archives ADD CONSTRAINT daily_pdf_archives_published_by_fkey
      FOREIGN KEY (published_by) REFERENCES public.students(id);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_submission_page_file_sizes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_size bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.file_size_bytes IS DISTINCT FROM OLD.file_size_bytes THEN
      v_size := NEW.file_size_bytes;
    ELSIF NEW.file_size IS DISTINCT FROM OLD.file_size THEN
      v_size := NEW.file_size;
    ELSE
      v_size := COALESCE(NEW.file_size_bytes, NEW.file_size);
    END IF;
  ELSE
    v_size := COALESCE(NEW.file_size_bytes, NEW.file_size);
  END IF;

  IF v_size IS NULL OR v_size < 1 OR v_size > 12582912 THEN
    RAISE EXCEPTION 'Submission page file size must be between 1 and 12582912 bytes.'
      USING ERRCODE = 'check_violation';
  END IF;

  NEW.file_size_bytes := v_size;
  NEW.file_size := v_size;
  RETURN NEW;
END;
$$;


-- Owner approval selects the submitted photos into the live Digital Notebook.
-- The operation is transactional, owner-scoped, audited, and safe to retry.
CREATE OR REPLACE FUNCTION public.admin_approve_submission(
  p_actor_id uuid,
  p_submission_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_submission public.submissions%ROWTYPE;
  v_task public.tasks%ROWTYPE;
  v_page RECORD;
  v_selection public.notebook_page_selections%ROWTYPE;
  v_action text;
  v_expected integer;
  v_finalised boolean;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_submission FROM public.submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission not found'; END IF;
  IF v_submission.is_hidden THEN RAISE EXCEPTION 'Unhide this submission before approving it.'; END IF;

  SELECT * INTO v_task FROM public.tasks WHERE id = v_submission.task_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission task not found'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.students
    WHERE id = p_actor_id AND class_id = v_task.class_id
      AND role::text = 'owner' AND status::text = 'approved'
  ) THEN RAISE EXCEPTION 'Owner authorization required'; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.submission_pages WHERE submission_id = p_submission_id) THEN
    RAISE EXCEPTION 'This submission has no saved page records. Restore its uploaded photos before approving it.';
  END IF;

  FOR v_page IN
    SELECT * FROM public.submission_pages WHERE submission_id = p_submission_id ORDER BY page_number
  LOOP
    IF v_page.page_number > 100 THEN RAISE EXCEPTION 'Page number exceeds the supported notebook limit.'; END IF;
    INSERT INTO public.notebook_page_selections(task_id, slot_number, slot_status, include_in_compilation)
    VALUES (v_task.id, v_page.page_number, 'awaiting_review', true)
    ON CONFLICT (task_id, slot_number) DO NOTHING;

    SELECT * INTO v_selection FROM public.notebook_page_selections
    WHERE task_id = v_task.id AND slot_number = v_page.page_number FOR UPDATE;

    IF v_selection.selected_submission_page_id IS DISTINCT FROM v_page.id
       OR v_selection.slot_status <> 'finalised' OR NOT v_selection.include_in_compilation THEN
      v_action := CASE WHEN v_selection.selected_submission_page_id IS NULL THEN 'select' ELSE 'replace' END;
      INSERT INTO public.page_version_history(
        selection_id, task_id, slot_number, previous_submission_page_id,
        new_submission_page_id, previous_rotation, new_rotation,
        action_type, changed_by, reason
      ) VALUES (
        v_selection.id, v_task.id, v_page.page_number,
        v_selection.selected_submission_page_id, v_page.id,
        v_selection.rotation_override, v_page.rotation,
        v_action, p_actor_id, 'Owner approved submission ' || p_submission_id::text
      );

      UPDATE public.notebook_page_selections SET
        selected_submission_page_id = v_page.id,
        rotation_override = v_page.rotation,
        slot_status = 'selected',
        include_in_compilation = true,
        selected_by = p_actor_id,
        updated_at = v_now
      WHERE id = v_selection.id;
    END IF;
  END LOOP;

  SELECT GREATEST(v_task.expected_page_count, COALESCE(MAX(page_number), 1))
  INTO v_expected FROM public.submission_pages WHERE submission_id = p_submission_id;
  INSERT INTO public.notebook_page_selections(task_id, slot_number, slot_status, include_in_compilation)
  SELECT v_task.id, slot_number, 'awaiting_review', true
  FROM generate_series(1, v_expected) AS slots(slot_number)
  ON CONFLICT (task_id, slot_number) DO NOTHING;
  UPDATE public.tasks SET expected_page_count = v_expected, updated_at = v_now WHERE id = v_task.id;

  SELECT NOT EXISTS (
    SELECT 1 FROM public.notebook_page_selections
    WHERE task_id = v_task.id AND include_in_compilation
      AND (selected_submission_page_id IS NULL OR slot_status IN ('missing', 'needs_replacement'))
  ) INTO v_finalised;
  IF v_finalised THEN
    UPDATE public.notebook_page_selections SET slot_status = 'finalised', updated_at = v_now
    WHERE task_id = v_task.id AND include_in_compilation AND selected_submission_page_id IS NOT NULL;
  END IF;
  UPDATE public.tasks SET
    status = CASE WHEN v_finalised THEN 'finalised' ELSE 'awaiting_review' END,
    finalised_by = CASE WHEN v_finalised THEN p_actor_id ELSE NULL END,
    finalised_at = CASE WHEN v_finalised THEN v_now ELSE NULL END,
    updated_at = v_now
  WHERE id = v_task.id;

  INSERT INTO public.audit_logs(
    actor_id, class_id, action, entity_type, entity_id, previous_value, new_value, note
  ) VALUES (
    p_actor_id, v_task.class_id, 'submission_approved', 'submissions', p_submission_id,
    jsonb_build_object('task_status', v_task.status),
    jsonb_build_object('task_status', CASE WHEN v_finalised THEN 'finalised' ELSE 'awaiting_review' END,
      'page_count', (SELECT count(*) FROM public.submission_pages WHERE submission_id = p_submission_id)),
    'Selected the approved submission pages for the live Digital Notebook.'
  );

  RETURN jsonb_build_object('task_id', v_task.id, 'finalised', v_finalised);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_approve_submission(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_approve_submission(uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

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
  v_page_objects jsonb;
  v_page_count integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.students
    WHERE id = p_actor_id AND role::text = 'owner' AND status::text = 'approved'
  ) THEN
    RAISE EXCEPTION 'Owner authorization required';
  END IF;

  SELECT * INTO v_submission
  FROM public.submissions
  WHERE id = p_submission_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission not found'; END IF;

  SELECT class_id INTO v_class_id
  FROM public.tasks
  WHERE id = v_submission.task_id;
  IF v_class_id IS NULL THEN RAISE EXCEPTION 'Submission task has no class scope'; END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', storage_bucket, 'path', storage_path)), '[]'::jsonb), COUNT(*)
    INTO v_page_objects, v_page_count
  FROM public.submission_pages
  WHERE submission_id = p_submission_id;

  DELETE FROM public.reports WHERE submission_id = p_submission_id;
  DELETE FROM public.submissions WHERE id = p_submission_id;
  INSERT INTO public.audit_logs (actor_id, class_id, action, entity_type, entity_id, previous_value, new_value, note)
  VALUES (
    p_actor_id, v_class_id, 'submission_deleted', 'submissions', p_submission_id,
    jsonb_build_object('task_id', v_submission.task_id, 'contributor_id', v_submission.contributor_id),
    jsonb_build_object('pages_deleted', v_page_count),
    NULLIF(trim(p_reason), '')
  );

  RETURN jsonb_build_object('page_objects', v_page_objects, 'pages_deleted', v_page_count);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_submission(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_submission(uuid, uuid, text) TO service_role;
