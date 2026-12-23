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
