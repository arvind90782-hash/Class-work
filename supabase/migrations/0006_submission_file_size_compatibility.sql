-- Keep the current file_size_bytes column and legacy file_size column in sync.
-- Some upgraded projects still have file_size NOT NULL, so inserts which only
-- provide file_size_bytes fail unless both values are maintained.

ALTER TABLE public.submission_pages
  ADD COLUMN IF NOT EXISTS file_size_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS file_size BIGINT;

UPDATE public.submission_pages
SET file_size_bytes = GREATEST(COALESCE(file_size_bytes, 0), COALESCE(file_size, 0), 1),
    file_size = GREATEST(COALESCE(file_size_bytes, 0), COALESCE(file_size, 0), 1);

ALTER TABLE public.submission_pages
  ALTER COLUMN file_size_bytes SET DEFAULT 1,
  ALTER COLUMN file_size_bytes SET NOT NULL,
  ALTER COLUMN file_size SET DEFAULT 1,
  ALTER COLUMN file_size SET NOT NULL;

CREATE OR REPLACE FUNCTION public.sync_submission_page_file_sizes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_size BIGINT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.file_size_bytes IS DISTINCT FROM OLD.file_size_bytes THEN
      v_size := NEW.file_size_bytes;
    ELSIF NEW.file_size IS DISTINCT FROM OLD.file_size THEN
      v_size := NEW.file_size;
    ELSE
      v_size := COALESCE(NEW.file_size_bytes, NEW.file_size, 1);
    END IF;
  ELSE
    v_size := COALESCE(NEW.file_size_bytes, NEW.file_size, 1);
  END IF;

  v_size := GREATEST(v_size, 1);
  NEW.file_size_bytes := v_size;
  NEW.file_size := v_size;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS submission_pages_sync_file_sizes ON public.submission_pages;
CREATE TRIGGER submission_pages_sync_file_sizes
BEFORE INSERT OR UPDATE OF file_size, file_size_bytes
ON public.submission_pages
FOR EACH ROW
EXECUTE FUNCTION public.sync_submission_page_file_sizes();

NOTIFY pgrst, 'reload schema';
