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
