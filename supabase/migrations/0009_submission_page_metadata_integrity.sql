-- Repair metadata only where the corresponding private Storage object proves
-- its exact byte size. Missing objects/metadata are intentionally left alone.
WITH verified_objects AS (
  SELECT bucket_id, name,
    CASE WHEN metadata ->> 'size' ~ '^[0-9]{1,8}$'
      THEN (metadata ->> 'size')::bigint
      ELSE NULL
    END AS verified_size
  FROM storage.objects
)
UPDATE public.submission_pages AS page
SET file_size = object.verified_size,
    file_size_bytes = object.verified_size
FROM verified_objects AS object
WHERE object.bucket_id = page.storage_bucket
  AND object.name = page.storage_path
  AND object.verified_size BETWEEN 1 AND 12582912
  AND (page.file_size IS DISTINCT FROM object.verified_size
    OR page.file_size_bytes IS DISTINCT FROM object.verified_size);

-- A missing client/server size must fail visibly; do not fabricate a 1-byte size.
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

NOTIFY pgrst, 'reload schema';

-- Keep a single-submission deletion and its required tenant-scoped audit row atomic.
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
