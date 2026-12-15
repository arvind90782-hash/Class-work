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
