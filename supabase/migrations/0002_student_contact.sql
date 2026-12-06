-- Migration 0002: student contact details and legacy UUID default repair.
-- Safe to run repeatedly after 0001_initial_schema.sql.
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS contact TEXT;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS profile_photo_path TEXT;

-- Older students tables may have a NOT NULL UUID primary key but no default.
ALTER TABLE public.students
  ALTER COLUMN id SET DEFAULT gen_random_uuid();
