-- Migration 0003: detach the student profile ID from legacy foreign keys.
-- The app links student profiles to Supabase Auth through auth_user_id, and
-- links profiles to a class through class_id. students.id is an independent
-- profile UUID and must not reference classes.id or auth.users.id.
-- Safe to run repeatedly after migrations 0001 and 0002.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

UPDATE public.students
SET id = gen_random_uuid()
WHERE id IS NULL;

ALTER TABLE public.students
  ALTER COLUMN id SET DEFAULT gen_random_uuid();

ALTER TABLE public.students
  ALTER COLUMN id SET NOT NULL;

DO $$
DECLARE
  v_constraint RECORD;
BEGIN
  FOR v_constraint IN
    SELECT DISTINCT c.conname
    FROM pg_constraint AS c
    JOIN pg_attribute AS a
      ON a.attrelid = c.conrelid
     AND a.attnum = ANY(c.conkey)
    WHERE c.conrelid = 'public.students'::regclass
      AND c.contype = 'f'
      AND a.attname = 'id'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.students DROP CONSTRAINT %I',
      v_constraint.conname
    );
  END LOOP;
END
$$;
