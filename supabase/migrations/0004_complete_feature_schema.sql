-- Migration 0004: complete the schema expected by every current app feature.
-- Run after 0001, 0002 and 0003. Safe to re-run; it only adds missing columns,
-- fills safe defaults for legacy rows, and preserves existing work and files.

BEGIN;
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Class and student profiles
ALTER TABLE public.classes
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS name TEXT DEFAULT 'Class 5E',
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS invite_code TEXT DEFAULT encode(gen_random_bytes(12), 'hex'),
  ADD COLUMN IF NOT EXISTS academic_year TEXT DEFAULT '2026-27',
  ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
UPDATE public.classes SET invite_code = encode(gen_random_bytes(12), 'hex') WHERE invite_code IS NULL OR invite_code = '';
UPDATE public.classes SET id = gen_random_uuid() WHERE id IS NULL;
UPDATE public.classes SET name = 'Class 5E' WHERE name IS NULL OR name = '';
UPDATE public.classes SET academic_year = '2026-27' WHERE academic_year IS NULL OR academic_year = '';
UPDATE public.classes SET timezone = 'Asia/Kolkata' WHERE timezone IS NULL OR timezone = '';
UPDATE public.classes SET created_at = NOW() WHERE created_at IS NULL;
UPDATE public.classes SET updated_at = NOW() WHERE updated_at IS NULL;
ALTER TABLE public.classes ALTER COLUMN invite_code SET DEFAULT encode(gen_random_bytes(12), 'hex');
ALTER TABLE public.classes ALTER COLUMN invite_code SET NOT NULL;
ALTER TABLE public.classes ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE public.classes ALTER COLUMN id SET NOT NULL;
ALTER TABLE public.classes ALTER COLUMN academic_year SET DEFAULT '2026-27';
ALTER TABLE public.classes ALTER COLUMN academic_year SET NOT NULL;
ALTER TABLE public.classes ALTER COLUMN timezone SET DEFAULT 'Asia/Kolkata';
ALTER TABLE public.classes ALTER COLUMN timezone SET NOT NULL;
ALTER TABLE public.classes ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.classes ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE public.classes ALTER COLUMN updated_at SET DEFAULT NOW();
ALTER TABLE public.classes ALTER COLUMN updated_at SET NOT NULL;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES public.classes(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS display_name TEXT DEFAULT 'Student',
  ADD COLUMN IF NOT EXISTS roll_number TEXT,
  ADD COLUMN IF NOT EXISTS auth_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS firebase_uid TEXT,
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS contact TEXT,
  ADD COLUMN IF NOT EXISTS profile_photo_path TEXT,
  ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'student',
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
UPDATE public.students SET id = gen_random_uuid() WHERE id IS NULL;
UPDATE public.students SET class_id=(SELECT id FROM public.classes ORDER BY created_at NULLS FIRST LIMIT 1) WHERE class_id IS NULL;
UPDATE public.students SET display_name='Student' WHERE display_name IS NULL OR trim(display_name)='';
UPDATE public.students SET roll_number='LEGACY-' || upper(substr(replace(id::text, '-', ''), 1, 8)) WHERE roll_number IS NULL OR trim(roll_number)='';
UPDATE public.students SET created_at = NOW() WHERE created_at IS NULL;
UPDATE public.students SET updated_at = NOW() WHERE updated_at IS NULL;
ALTER TABLE public.students ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE public.students ALTER COLUMN id SET NOT NULL;
ALTER TABLE public.students ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.students ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE public.students ALTER COLUMN updated_at SET DEFAULT NOW();
ALTER TABLE public.students ALTER COLUMN updated_at SET NOT NULL;
-- Keep the profile UUID independent. Auth and class relationships are stored
-- in auth_user_id and class_id, respectively.
DO $$
DECLARE v_constraint RECORD;
BEGIN
  FOR v_constraint IN
    SELECT DISTINCT c.conname
    FROM pg_constraint AS c
    JOIN pg_attribute AS a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.conrelid='public.students'::regclass
      AND c.contype='f'
      AND a.attname='id'
  LOOP
    EXECUTE format('ALTER TABLE public.students DROP CONSTRAINT %I', v_constraint.conname);
  END LOOP;
END $$;

ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES public.classes(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS name TEXT DEFAULT 'Subject',
  ADD COLUMN IF NOT EXISTS short_name TEXT,
  ADD COLUMN IF NOT EXISTS code TEXT,
  ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
UPDATE public.subjects SET short_name = COALESCE(NULLIF(name, ''), 'Subject') WHERE short_name IS NULL OR short_name = '';
UPDATE public.subjects SET id=gen_random_uuid() WHERE id IS NULL;
UPDATE public.subjects SET class_id=(SELECT id FROM public.classes ORDER BY created_at NULLS FIRST LIMIT 1) WHERE class_id IS NULL;
UPDATE public.subjects SET name='Subject' WHERE name IS NULL OR trim(name)='';
UPDATE public.subjects SET code = 'SUBJ' || upper(substr(replace(id::text, '-', ''), 1, 8)) WHERE code IS NULL OR code = '';
UPDATE public.subjects SET sort_order = 0 WHERE sort_order IS NULL;
UPDATE public.subjects SET is_active = TRUE WHERE is_active IS NULL;
UPDATE public.subjects SET created_at = NOW() WHERE created_at IS NULL;
ALTER TABLE public.subjects ALTER COLUMN short_name SET NOT NULL;
ALTER TABLE public.subjects ALTER COLUMN code SET NOT NULL;
ALTER TABLE public.subjects ALTER COLUMN sort_order SET DEFAULT 0;
ALTER TABLE public.subjects ALTER COLUMN sort_order SET NOT NULL;
ALTER TABLE public.subjects ALTER COLUMN is_active SET DEFAULT TRUE;
ALTER TABLE public.subjects ALTER COLUMN is_active SET NOT NULL;
ALTER TABLE public.subjects ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.subjects ALTER COLUMN created_at SET NOT NULL;

-- Tasks and student submissions
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES public.classes(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS subject_id UUID REFERENCES public.subjects(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS academic_date DATE DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS title TEXT DEFAULT 'Classwork',
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.students(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS chapter TEXT,
  ADD COLUMN IF NOT EXISTS exercise TEXT,
  ADD COLUMN IF NOT EXISTS page_numbers TEXT,
  ADD COLUMN IF NOT EXISTS question_numbers TEXT,
  ADD COLUMN IF NOT EXISTS instructions TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'awaiting_review',
  ADD COLUMN IF NOT EXISTS expected_page_count INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS finalised_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS finalised_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS merged_into_task_id UUID REFERENCES public.tasks(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='tasks' AND column_name='merged_into') THEN
    EXECUTE 'UPDATE public.tasks SET merged_into_task_id = merged_into WHERE merged_into_task_id IS NULL';
  END IF;
END $$;
UPDATE public.tasks t SET class_id=s.class_id FROM public.subjects s WHERE t.subject_id=s.id AND t.class_id IS NULL;
UPDATE public.tasks SET class_id=(SELECT id FROM public.classes ORDER BY created_at NULLS FIRST LIMIT 1) WHERE class_id IS NULL;
UPDATE public.tasks SET subject_id=(SELECT id FROM public.subjects WHERE class_id=tasks.class_id ORDER BY sort_order LIMIT 1) WHERE subject_id IS NULL;
UPDATE public.tasks SET created_by=(SELECT id FROM public.students WHERE role::text='owner' ORDER BY created_at LIMIT 1) WHERE created_by IS NULL;
UPDATE public.tasks SET academic_date=CURRENT_DATE WHERE academic_date IS NULL;
UPDATE public.tasks SET title='Classwork' WHERE title IS NULL OR trim(title)='';
UPDATE public.tasks SET expected_page_count = 1 WHERE expected_page_count IS NULL OR expected_page_count < 1;
UPDATE public.tasks SET created_at = NOW() WHERE created_at IS NULL;
UPDATE public.tasks SET updated_at = NOW() WHERE updated_at IS NULL;
ALTER TABLE public.tasks ALTER COLUMN expected_page_count SET DEFAULT 1;
ALTER TABLE public.tasks ALTER COLUMN expected_page_count SET NOT NULL;
ALTER TABLE public.tasks ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.tasks ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE public.tasks ALTER COLUMN updated_at SET DEFAULT NOW();
ALTER TABLE public.tasks ALTER COLUMN updated_at SET NOT NULL;

ALTER TABLE public.submissions
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS task_id UUID REFERENCES public.tasks(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS contributor_id UUID REFERENCES public.students(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS academic_date DATE DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS confirmation_checked BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS hidden_reason TEXT,
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='submissions' AND column_name='uploaded_at') THEN
    EXECUTE 'UPDATE public.submissions SET submitted_at = uploaded_at WHERE submitted_at IS NULL';
  END IF;
END $$;
UPDATE public.submissions SET id=gen_random_uuid() WHERE id IS NULL;
UPDATE public.submissions SET task_id=(SELECT id FROM public.tasks ORDER BY created_at LIMIT 1) WHERE task_id IS NULL;
UPDATE public.submissions SET contributor_id=(SELECT id FROM public.students WHERE role::text='owner' ORDER BY created_at LIMIT 1) WHERE contributor_id IS NULL;
UPDATE public.submissions s SET academic_date = t.academic_date FROM public.tasks t WHERE s.task_id=t.id AND s.academic_date IS NULL;
UPDATE public.submissions SET academic_date = CURRENT_DATE WHERE academic_date IS NULL;
UPDATE public.submissions SET confirmation_checked = TRUE WHERE confirmation_checked IS NULL;
UPDATE public.submissions SET is_hidden = FALSE WHERE is_hidden IS NULL;
UPDATE public.submissions SET submitted_at = NOW() WHERE submitted_at IS NULL;
ALTER TABLE public.submissions ALTER COLUMN academic_date SET DEFAULT CURRENT_DATE;
ALTER TABLE public.submissions ALTER COLUMN academic_date SET NOT NULL;
ALTER TABLE public.submissions ALTER COLUMN confirmation_checked SET DEFAULT TRUE;
ALTER TABLE public.submissions ALTER COLUMN confirmation_checked SET NOT NULL;
ALTER TABLE public.submissions ALTER COLUMN is_hidden SET DEFAULT FALSE;
ALTER TABLE public.submissions ALTER COLUMN is_hidden SET NOT NULL;
ALTER TABLE public.submissions ALTER COLUMN submitted_at SET DEFAULT NOW();
ALTER TABLE public.submissions ALTER COLUMN submitted_at SET NOT NULL;

-- Page image metadata used for uploads, previews, rotations and secure storage
ALTER TABLE public.submission_pages
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS submission_id UUID REFERENCES public.submissions(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS page_number INTEGER,
  ADD COLUMN IF NOT EXISTS storage_path TEXT,
  ADD COLUMN IF NOT EXISTS storage_bucket TEXT DEFAULT 'notebook-pages',
  ADD COLUMN IF NOT EXISTS original_filename TEXT,
  ADD COLUMN IF NOT EXISTS mime_type TEXT DEFAULT 'image/jpeg',
  ADD COLUMN IF NOT EXISTS file_size_bytes BIGINT DEFAULT 1,
  ADD COLUMN IF NOT EXISTS width INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS height INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rotation INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='submission_pages' AND column_name='file_size') THEN
    EXECUTE 'UPDATE public.submission_pages SET file_size_bytes = file_size WHERE file_size_bytes IS NULL OR file_size_bytes < 1';
  END IF;
END $$;
UPDATE public.submission_pages SET id=gen_random_uuid() WHERE id IS NULL;
UPDATE public.submission_pages SET submission_id=(SELECT id FROM public.submissions ORDER BY submitted_at LIMIT 1) WHERE submission_id IS NULL;
WITH numbered_pages AS (
  SELECT p.id,
    COALESCE((
      SELECT MAX(existing.page_number)
      FROM public.submission_pages existing
      WHERE existing.submission_id=p.submission_id AND existing.page_number > 0
    ), 0) + row_number() OVER (PARTITION BY p.submission_id ORDER BY p.created_at NULLS FIRST, p.id) AS next_page_number
  FROM public.submission_pages p
  WHERE p.page_number IS NULL OR p.page_number < 1
)
UPDATE public.submission_pages p SET page_number=n.next_page_number
FROM numbered_pages n WHERE p.id=n.id;
UPDATE public.submission_pages SET storage_path='legacy/unavailable/' || id::text WHERE storage_path IS NULL OR storage_path='';
UPDATE public.submission_pages
SET mime_type = CASE
  WHEN lower(COALESCE(original_filename, storage_path, '')) LIKE '%.png' THEN 'image/png'
  WHEN lower(COALESCE(original_filename, storage_path, '')) LIKE '%.webp' THEN 'image/webp'
  ELSE 'image/jpeg'
END
WHERE mime_type IS NULL OR mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp');
UPDATE public.submission_pages SET storage_bucket = 'notebook-pages' WHERE storage_bucket IS NULL OR storage_bucket = '';
UPDATE public.submission_pages SET original_filename = COALESCE(NULLIF(regexp_replace(storage_path, '^.*/', ''), ''), 'legacy-page-' || id::text) WHERE original_filename IS NULL OR original_filename = '';
UPDATE public.submission_pages SET file_size_bytes = 1 WHERE file_size_bytes IS NULL OR file_size_bytes < 1;
UPDATE public.submission_pages SET width = 0 WHERE width IS NULL;
UPDATE public.submission_pages SET height = 0 WHERE height IS NULL;
UPDATE public.submission_pages SET rotation = 0 WHERE rotation IS NULL OR rotation NOT IN (0, 90, 180, 270);
UPDATE public.submission_pages SET created_at = NOW() WHERE created_at IS NULL;
ALTER TABLE public.submission_pages ALTER COLUMN storage_bucket SET DEFAULT 'notebook-pages';
ALTER TABLE public.submission_pages ALTER COLUMN storage_bucket SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN page_number SET DEFAULT 1;
ALTER TABLE public.submission_pages ALTER COLUMN page_number SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN original_filename SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN mime_type SET DEFAULT 'image/jpeg';
ALTER TABLE public.submission_pages ALTER COLUMN mime_type SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN file_size_bytes SET DEFAULT 1;
ALTER TABLE public.submission_pages ALTER COLUMN file_size_bytes SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN width SET DEFAULT 0;
ALTER TABLE public.submission_pages ALTER COLUMN width SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN height SET DEFAULT 0;
ALTER TABLE public.submission_pages ALTER COLUMN height SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN rotation SET DEFAULT 0;
ALTER TABLE public.submission_pages ALTER COLUMN rotation SET NOT NULL;
ALTER TABLE public.submission_pages ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.submission_pages ALTER COLUMN created_at SET NOT NULL;

-- Curated notebook page slots, version history and reports
ALTER TABLE public.notebook_page_selections
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS task_id UUID REFERENCES public.tasks(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS slot_number INTEGER,
  ADD COLUMN IF NOT EXISTS selected_submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rotation_override INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS slot_status TEXT DEFAULT 'awaiting_review',
  ADD COLUMN IF NOT EXISTS include_in_compilation BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS selected_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS note TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='notebook_page_selections' AND column_name='page_number') THEN
    EXECUTE 'UPDATE public.notebook_page_selections SET slot_number = page_number WHERE slot_number IS NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='notebook_page_selections' AND column_name='submission_page_id') THEN
    EXECUTE 'UPDATE public.notebook_page_selections SET selected_submission_page_id = submission_page_id WHERE selected_submission_page_id IS NULL';
  END IF;
END $$;
UPDATE public.notebook_page_selections SET id=gen_random_uuid() WHERE id IS NULL;
UPDATE public.notebook_page_selections SET task_id=(SELECT id FROM public.tasks ORDER BY created_at LIMIT 1) WHERE task_id IS NULL;
WITH numbered_slots AS (
  SELECT p.id,
    COALESCE((
      SELECT MAX(existing.slot_number)
      FROM public.notebook_page_selections existing
      WHERE existing.task_id=p.task_id AND existing.slot_number > 0
    ), 0) + row_number() OVER (PARTITION BY p.task_id ORDER BY p.updated_at NULLS FIRST, p.id) AS next_slot_number
  FROM public.notebook_page_selections p
  WHERE p.slot_number IS NULL OR p.slot_number < 1
)
UPDATE public.notebook_page_selections p SET slot_number=n.next_slot_number
FROM numbered_slots n WHERE p.id=n.id;
UPDATE public.notebook_page_selections SET rotation_override = 0 WHERE rotation_override IS NULL OR rotation_override NOT IN (0,90,180,270);
UPDATE public.notebook_page_selections SET include_in_compilation = TRUE WHERE include_in_compilation IS NULL;
UPDATE public.notebook_page_selections SET updated_at = NOW() WHERE updated_at IS NULL;
ALTER TABLE public.notebook_page_selections ALTER COLUMN slot_number SET NOT NULL;
ALTER TABLE public.notebook_page_selections ALTER COLUMN slot_number SET DEFAULT 1;
ALTER TABLE public.notebook_page_selections ALTER COLUMN rotation_override SET DEFAULT 0;
ALTER TABLE public.notebook_page_selections ALTER COLUMN rotation_override SET NOT NULL;
ALTER TABLE public.notebook_page_selections ALTER COLUMN include_in_compilation SET DEFAULT TRUE;
ALTER TABLE public.notebook_page_selections ALTER COLUMN include_in_compilation SET NOT NULL;
ALTER TABLE public.notebook_page_selections ALTER COLUMN updated_at SET DEFAULT NOW();
ALTER TABLE public.notebook_page_selections ALTER COLUMN updated_at SET NOT NULL;

ALTER TABLE public.page_version_history
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS selection_id UUID REFERENCES public.notebook_page_selections(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS task_id UUID REFERENCES public.tasks(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS slot_number INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS previous_submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS new_submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS previous_rotation INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS new_rotation INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS action_type TEXT DEFAULT 'replace',
  ADD COLUMN IF NOT EXISTS changed_by UUID REFERENCES public.students(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reason TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='page_version_history' AND column_name='actor_id') THEN
    EXECUTE 'UPDATE public.page_version_history SET changed_by = actor_id WHERE changed_by IS NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='page_version_history' AND column_name='changed_at') THEN
    EXECUTE 'UPDATE public.page_version_history SET created_at = changed_at WHERE created_at IS NULL';
  END IF;
END $$;
UPDATE public.page_version_history SET id=gen_random_uuid() WHERE id IS NULL;
UPDATE public.page_version_history SET selection_id=(SELECT id FROM public.notebook_page_selections WHERE task_id=page_version_history.task_id ORDER BY slot_number LIMIT 1) WHERE selection_id IS NULL;
UPDATE public.page_version_history SET changed_by=(SELECT id FROM public.students WHERE role::text='owner' ORDER BY created_at LIMIT 1) WHERE changed_by IS NULL;
UPDATE public.page_version_history h SET task_id=s.task_id, slot_number=s.slot_number FROM public.notebook_page_selections s WHERE h.selection_id=s.id AND (h.task_id IS NULL OR h.slot_number IS NULL);
UPDATE public.page_version_history SET task_id=(SELECT id FROM public.tasks ORDER BY created_at LIMIT 1) WHERE task_id IS NULL;
UPDATE public.page_version_history SET slot_number=1 WHERE slot_number IS NULL OR slot_number < 1;
UPDATE public.page_version_history SET previous_rotation=0 WHERE previous_rotation IS NULL OR previous_rotation NOT IN (0,90,180,270);
UPDATE public.page_version_history SET new_rotation=0 WHERE new_rotation IS NULL OR new_rotation NOT IN (0,90,180,270);
UPDATE public.page_version_history SET created_at=NOW() WHERE created_at IS NULL;
ALTER TABLE public.page_version_history ALTER COLUMN slot_number SET NOT NULL;
ALTER TABLE public.page_version_history ALTER COLUMN previous_rotation SET DEFAULT 0;
ALTER TABLE public.page_version_history ALTER COLUMN previous_rotation SET NOT NULL;
ALTER TABLE public.page_version_history ALTER COLUMN new_rotation SET DEFAULT 0;
ALTER TABLE public.page_version_history ALTER COLUMN new_rotation SET NOT NULL;
ALTER TABLE public.page_version_history ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.page_version_history ALTER COLUMN created_at SET NOT NULL;

ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS task_id UUID REFERENCES public.tasks(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS submission_id UUID REFERENCES public.submissions(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS submission_page_id UUID REFERENCES public.submission_pages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reported_by UUID REFERENCES public.students(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reason_category TEXT DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS details TEXT DEFAULT 'Legacy report',
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS owner_note TEXT,
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES public.students(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='reports' AND column_name='reporter_id') THEN
    EXECUTE 'UPDATE public.reports SET reported_by = reporter_id WHERE reported_by IS NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='reports' AND column_name='reason') THEN
    EXECUTE 'UPDATE public.reports SET details = reason WHERE details IS NULL OR details = ''Legacy report''';
  END IF;
END $$;
UPDATE public.reports r SET task_id=s.task_id FROM public.submissions s WHERE r.submission_id=s.id AND r.task_id IS NULL;
UPDATE public.reports SET id=gen_random_uuid() WHERE id IS NULL;
UPDATE public.reports SET task_id=(SELECT id FROM public.tasks ORDER BY created_at LIMIT 1) WHERE task_id IS NULL;
UPDATE public.reports SET reported_by=(SELECT id FROM public.students WHERE role::text='owner' LIMIT 1) WHERE reported_by IS NULL;
UPDATE public.reports SET details='Legacy report' WHERE details IS NULL OR char_length(trim(details)) < 3;
UPDATE public.reports SET created_at=NOW() WHERE created_at IS NULL;
ALTER TABLE public.reports ALTER COLUMN details SET DEFAULT 'Legacy report';
ALTER TABLE public.reports ALTER COLUMN details SET NOT NULL;
ALTER TABLE public.reports ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.reports ALTER COLUMN created_at SET NOT NULL;

-- Published notebook archives and full audit trail
ALTER TABLE public.daily_pdf_archives
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES public.classes(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS pdf_type TEXT DEFAULT 'daily_combined',
  ADD COLUMN IF NOT EXISTS subject_id UUID REFERENCES public.subjects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_date DATE,
  ADD COLUMN IF NOT EXISTS storage_path TEXT,
  ADD COLUMN IF NOT EXISTS title TEXT DEFAULT 'Legacy archive',
  ADD COLUMN IF NOT EXISTS version_number INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS storage_bucket TEXT DEFAULT 'pdf-archives',
  ADD COLUMN IF NOT EXISTS file_size_bytes BIGINT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS page_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS task_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS missing_pages_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS generation_warnings JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS generated_by UUID REFERENCES public.students(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='daily_pdf_archives' AND column_name='version') THEN
    EXECUTE 'UPDATE public.daily_pdf_archives SET version_number=version WHERE version_number IS NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='daily_pdf_archives' AND column_name='published_by') THEN
    EXECUTE 'UPDATE public.daily_pdf_archives SET generated_by=published_by WHERE generated_by IS NULL';
  END IF;
END $$;
UPDATE public.daily_pdf_archives SET id=gen_random_uuid() WHERE id IS NULL;
UPDATE public.daily_pdf_archives SET class_id=(SELECT id FROM public.classes ORDER BY created_at NULLS FIRST LIMIT 1) WHERE class_id IS NULL;
UPDATE public.daily_pdf_archives SET storage_path='legacy/unavailable/' || id::text || '.pdf' WHERE storage_path IS NULL OR storage_path='';
UPDATE public.daily_pdf_archives SET title='Legacy archive' WHERE title IS NULL OR title='';
UPDATE public.daily_pdf_archives SET version_number=1 WHERE version_number IS NULL OR version_number < 1;
UPDATE public.daily_pdf_archives SET storage_bucket='pdf-archives' WHERE storage_bucket IS NULL OR storage_bucket='';
UPDATE public.daily_pdf_archives SET file_size_bytes=0 WHERE file_size_bytes IS NULL;
UPDATE public.daily_pdf_archives SET page_count=0 WHERE page_count IS NULL;
UPDATE public.daily_pdf_archives SET task_count=0 WHERE task_count IS NULL;
UPDATE public.daily_pdf_archives SET missing_pages_count=0 WHERE missing_pages_count IS NULL;
UPDATE public.daily_pdf_archives SET generation_warnings='[]'::jsonb WHERE generation_warnings IS NULL;
UPDATE public.daily_pdf_archives SET generated_by=(SELECT id FROM public.students WHERE role::text='owner' LIMIT 1) WHERE generated_by IS NULL;
UPDATE public.daily_pdf_archives SET published_at=NOW() WHERE published_at IS NULL;
UPDATE public.daily_pdf_archives SET created_at=NOW() WHERE created_at IS NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN title SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN version_number SET DEFAULT 1;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN version_number SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN storage_bucket SET DEFAULT 'pdf-archives';
ALTER TABLE public.daily_pdf_archives ALTER COLUMN storage_bucket SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN file_size_bytes SET DEFAULT 0;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN file_size_bytes SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN page_count SET DEFAULT 0;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN page_count SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN task_count SET DEFAULT 0;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN task_count SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN missing_pages_count SET DEFAULT 0;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN missing_pages_count SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN generation_warnings SET DEFAULT '[]'::jsonb;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN generation_warnings SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN generated_by SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN published_at SET DEFAULT NOW();
ALTER TABLE public.daily_pdf_archives ALTER COLUMN published_at SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.daily_pdf_archives ALTER COLUMN created_at SET NOT NULL;

ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS actor_id UUID REFERENCES public.students(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS action TEXT DEFAULT 'legacy_event',
  ADD COLUMN IF NOT EXISTS entity_type TEXT DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS entity_id UUID,
  ADD COLUMN IF NOT EXISTS previous_value JSONB,
  ADD COLUMN IF NOT EXISTS new_value JSONB,
  ADD COLUMN IF NOT EXISTS note TEXT,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='audit_logs' AND column_name='old_value') THEN
    EXECUTE 'UPDATE public.audit_logs SET previous_value=old_value WHERE previous_value IS NULL';
  END IF;
END $$;
UPDATE public.audit_logs SET id=gen_random_uuid() WHERE id IS NULL;
UPDATE public.audit_logs SET actor_id=(SELECT id FROM public.students WHERE role::text='owner' ORDER BY created_at LIMIT 1) WHERE actor_id IS NULL;
UPDATE public.audit_logs SET action='legacy_event' WHERE action IS NULL OR action='';
UPDATE public.audit_logs SET entity_type='legacy' WHERE entity_type IS NULL OR entity_type='';
UPDATE public.audit_logs SET created_at=NOW() WHERE created_at IS NULL;
ALTER TABLE public.audit_logs ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE public.audit_logs ALTER COLUMN created_at SET NOT NULL;

-- Older installs used PostgreSQL enums for these statuses. Normalize them to
-- text so current app states work even if an old enum lacks newer values.
DROP INDEX IF EXISTS public.idx_students_single_owner;
DO $$
DECLARE
  v_target RECORD;
  v_attnum SMALLINT;
  v_constraint RECORD;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('students', 'role'), ('students', 'status'), ('tasks', 'status'),
      ('notebook_page_selections', 'slot_status'), ('page_version_history', 'action_type'),
      ('reports', 'reason_category'), ('reports', 'status'),
      ('daily_pdf_archives', 'pdf_type'), ('daily_pdf_archives', 'status')
    ) AS targets(table_name, column_name)
  LOOP
    v_attnum := NULL;
    SELECT a.attnum INTO v_attnum
    FROM pg_attribute a
    JOIN pg_class t ON t.oid=a.attrelid
    JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname=v_target.table_name
      AND a.attname=v_target.column_name AND NOT a.attisdropped;
    IF v_attnum IS NOT NULL THEN
      FOR v_constraint IN
        SELECT c.conname FROM pg_constraint c
        WHERE c.conrelid=format('public.%I', v_target.table_name)::regclass
          AND c.contype='c' AND c.conkey @> ARRAY[v_attnum]::SMALLINT[]
      LOOP
        EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', v_target.table_name, v_constraint.conname);
      END LOOP;
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP DEFAULT', v_target.table_name, v_target.column_name);
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE TEXT USING %I::text', v_target.table_name, v_target.column_name, v_target.column_name);
    END IF;
  END LOOP;
END $$;

UPDATE public.students SET role=CASE lower(COALESCE(role::text,'')) WHEN 'owner' THEN 'owner' ELSE 'student' END;
UPDATE public.students SET status=CASE lower(COALESCE(status::text,'')) WHEN 'approved' THEN 'approved' WHEN 'suspended' THEN 'suspended' ELSE 'pending' END;
UPDATE public.tasks SET status=CASE lower(COALESCE(status::text,''))
  WHEN 'in_progress' THEN 'in_progress'
  WHEN 'needs_attention' THEN 'needs_attention'
  WHEN 'finalised' THEN 'finalised'
  WHEN 'finalized' THEN 'finalised'
  ELSE 'awaiting_review' END;
UPDATE public.notebook_page_selections SET slot_status=CASE lower(COALESCE(slot_status::text,''))
  WHEN 'available_alternatives' THEN 'available_alternatives'
  WHEN 'selected' THEN 'selected'
  WHEN 'needs_replacement' THEN 'needs_replacement'
  WHEN 'missing' THEN 'missing'
  WHEN 'finalised' THEN 'finalised'
  ELSE 'awaiting_review' END;
UPDATE public.page_version_history SET action_type=CASE lower(COALESCE(action_type::text,''))
  WHEN 'select' THEN 'select' WHEN 'restore' THEN 'restore' WHEN 'rotate' THEN 'rotate'
  WHEN 'remove_from_compilation' THEN 'remove_from_compilation' WHEN 'mark_missing' THEN 'mark_missing'
  WHEN 'mark_needs_replacement' THEN 'mark_needs_replacement' WHEN 'student_suggestion' THEN 'student_suggestion'
  ELSE 'replace' END;
UPDATE public.reports SET reason_category=CASE lower(COALESCE(reason_category::text,''))
  WHEN 'unclear_photo' THEN 'unclear_photo' WHEN 'incomplete_work' THEN 'incomplete_work'
  WHEN 'wrong_subject_or_date' THEN 'wrong_subject_or_date' WHEN 'potential_error' THEN 'potential_error'
  WHEN 'inappropriate' THEN 'inappropriate' ELSE 'other' END;
UPDATE public.reports SET status=CASE lower(COALESCE(status::text,''))
  WHEN 'reviewed' THEN 'reviewed' WHEN 'resolved' THEN 'resolved' WHEN 'dismissed' THEN 'dismissed' ELSE 'open' END;
UPDATE public.daily_pdf_archives SET pdf_type=CASE lower(COALESCE(pdf_type::text,''))
  WHEN 'subject_notebook' THEN 'subject_notebook'
  WHEN 'complete_class_notebook' THEN 'complete_class_notebook'
  ELSE 'daily_combined' END;
UPDATE public.daily_pdf_archives SET status=CASE lower(COALESCE(status::text,''))
  WHEN 'draft' THEN 'draft' WHEN 'archived' THEN 'archived' ELSE 'published' END;

ALTER TABLE public.students ALTER COLUMN role SET DEFAULT 'student';
ALTER TABLE public.students ALTER COLUMN role SET NOT NULL;
ALTER TABLE public.students ALTER COLUMN status SET DEFAULT 'pending';
ALTER TABLE public.students ALTER COLUMN status SET NOT NULL;
ALTER TABLE public.tasks ALTER COLUMN status SET DEFAULT 'awaiting_review';
ALTER TABLE public.tasks ALTER COLUMN status SET NOT NULL;
ALTER TABLE public.reports ALTER COLUMN status SET DEFAULT 'open';
ALTER TABLE public.reports ALTER COLUMN reason_category SET DEFAULT 'other';
ALTER TABLE public.reports ALTER COLUMN reason_category SET NOT NULL;
ALTER TABLE public.reports ALTER COLUMN status SET NOT NULL;
ALTER TABLE public.notebook_page_selections ALTER COLUMN slot_status SET DEFAULT 'awaiting_review';
ALTER TABLE public.notebook_page_selections ALTER COLUMN slot_status SET NOT NULL;
ALTER TABLE public.page_version_history ALTER COLUMN action_type SET DEFAULT 'replace';
ALTER TABLE public.page_version_history ALTER COLUMN action_type SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN pdf_type SET DEFAULT 'daily_combined';
ALTER TABLE public.daily_pdf_archives ALTER COLUMN pdf_type SET NOT NULL;
ALTER TABLE public.daily_pdf_archives ALTER COLUMN status SET DEFAULT 'published';
ALTER TABLE public.daily_pdf_archives ALTER COLUMN status SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.students'::regclass AND conname='students_role_supported_values') THEN
    ALTER TABLE public.students ADD CONSTRAINT students_role_supported_values CHECK (role IN ('owner','student'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.students'::regclass AND conname='students_status_supported_values') THEN
    ALTER TABLE public.students ADD CONSTRAINT students_status_supported_values CHECK (status IN ('pending','approved','suspended'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.tasks'::regclass AND conname='tasks_status_supported_values') THEN
    ALTER TABLE public.tasks ADD CONSTRAINT tasks_status_supported_values CHECK (status IN ('awaiting_review','in_progress','needs_attention','finalised'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.notebook_page_selections'::regclass AND conname='notebook_page_selections_slot_status_supported_values') THEN
    ALTER TABLE public.notebook_page_selections ADD CONSTRAINT notebook_page_selections_slot_status_supported_values CHECK (slot_status IN ('awaiting_review','available_alternatives','selected','needs_replacement','missing','finalised'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.page_version_history'::regclass AND conname='page_version_history_action_type_supported_values') THEN
    ALTER TABLE public.page_version_history ADD CONSTRAINT page_version_history_action_type_supported_values CHECK (action_type IN ('select','replace','restore','rotate','remove_from_compilation','mark_missing','mark_needs_replacement','student_suggestion'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.reports'::regclass AND conname='reports_reason_category_supported_values') THEN
    ALTER TABLE public.reports ADD CONSTRAINT reports_reason_category_supported_values CHECK (reason_category IN ('unclear_photo','incomplete_work','wrong_subject_or_date','potential_error','inappropriate','other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.reports'::regclass AND conname='reports_status_supported_values') THEN
    ALTER TABLE public.reports ADD CONSTRAINT reports_status_supported_values CHECK (status IN ('open','reviewed','resolved','dismissed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.daily_pdf_archives'::regclass AND conname='daily_pdf_archives_status_supported_values') THEN
    ALTER TABLE public.daily_pdf_archives ADD CONSTRAINT daily_pdf_archives_status_supported_values CHECK (status IN ('draft','published','archived'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.daily_pdf_archives'::regclass AND conname='daily_pdf_archives_pdf_type_supported_values') THEN
    ALTER TABLE public.daily_pdf_archives ADD CONSTRAINT daily_pdf_archives_pdf_type_supported_values CHECK (pdf_type IN ('daily_combined','subject_notebook','complete_class_notebook'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_students_single_owner
  ON public.students (role)
  WHERE role = 'owner';

-- Every current Supabase insert that omits a primary key relies on this default.
DO $$
DECLARE v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'classes','students','subjects','tasks','submissions','submission_pages',
    'notebook_page_selections','page_version_history','reports','daily_pdf_archives','audit_logs'
  ] LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name=v_table AND column_name='id' AND data_type='uuid'
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN id SET DEFAULT gen_random_uuid()', v_table);
    END IF;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_submission_pages_submission ON public.submission_pages (submission_id, page_number);
CREATE INDEX IF NOT EXISTS idx_submissions_task ON public.submissions (task_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_notebook_selections_task_slot ON public.notebook_page_selections (task_id, slot_number);
CREATE INDEX IF NOT EXISTS idx_page_version_history_task ON public.page_version_history (task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_status ON public.reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);

COMMIT;
