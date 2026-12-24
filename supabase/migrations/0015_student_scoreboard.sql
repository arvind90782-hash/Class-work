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
