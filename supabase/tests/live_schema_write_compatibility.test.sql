BEGIN;
SELECT plan(42);

SELECT has_column('public', 'notebook_page_selections', 'page_number', 'legacy page number is retained');
SELECT has_column('public', 'notebook_page_selections', 'submission_page_id', 'legacy selected page reference is retained');
SELECT has_column('public', 'notebook_page_selections', 'status', 'legacy selection status is retained');
SELECT has_column('public', 'reports', 'reporter_id', 'legacy report actor is retained');
SELECT has_column('public', 'reports', 'reason', 'legacy report reason is retained');
SELECT has_column('public', 'daily_pdf_archives', 'version', 'legacy PDF version is retained');
SELECT has_column('public', 'daily_pdf_archives', 'published_by', 'legacy PDF actor is retained');
SELECT col_not_null('public', 'notebook_page_selections', 'page_number', 'notebook page number remains required');
SELECT col_not_null('public', 'reports', 'reporter_id', 'reporter remains required');
SELECT col_not_null('public', 'reports', 'reason', 'report reason remains required');
SELECT col_not_null('public', 'daily_pdf_archives', 'version', 'PDF version remains required');
SELECT col_not_null('public', 'daily_pdf_archives', 'published_by', 'PDF publisher remains required');
SELECT col_hasnt_default('public', 'submission_pages', 'file_size', 'legacy file size has no placeholder default');
SELECT col_hasnt_default('public', 'submission_pages', 'file_size_bytes', 'canonical file size has no placeholder default');
SELECT has_trigger('public', 'notebook_page_selections', 'notebook_selections_sync_legacy_columns', 'notebook aliases are synchronized');
SELECT has_function('public', 'admin_approve_submission', ARRAY['uuid', 'uuid'], 'approval RPC is installed');
SELECT has_function('public', 'admin_delete_submission', ARRAY['uuid', 'uuid', 'text'], 'single submission delete RPC is installed');
SELECT has_function('public', 'admin_permanently_delete_task', ARRAY['uuid', 'uuid', 'text'], 'single task delete RPC is installed');
SELECT has_function('public', 'admin_permanently_delete_tasks', ARRAY['uuid', 'uuid[]', 'text'], 'bulk task delete RPC is installed');
SELECT has_function('public', 'admin_permanently_delete_submissions', ARRAY['uuid', 'uuid[]', 'text'], 'bulk submission delete RPC is installed');

INSERT INTO public.classes(id, name) VALUES
  ('11000000-0000-4000-8000-000000000001', '0011 compatibility regression class');
INSERT INTO public.students(id, class_id, display_name, roll_number, role, status)
VALUES ('11000000-0000-4000-8000-000000000002', '11000000-0000-4000-8000-000000000001', 'Regression Owner', 'R-0011', 'owner', 'approved');
INSERT INTO public.subjects(id, class_id, name, short_name, code)
VALUES ('11000000-0000-4000-8000-000000000003', '11000000-0000-4000-8000-000000000001', 'Regression Subject', 'REG', 'REG-0011');
INSERT INTO public.tasks(id, class_id, subject_id, academic_date, title, created_by)
VALUES
  ('11000000-0000-4000-8000-000000000004', '11000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000003', DATE '2026-12-11', 'Approval regression task', '11000000-0000-4000-8000-000000000002'),
  ('11000000-0000-4000-8000-000000000005', '11000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000003', DATE '2026-12-11', 'Single delete regression task', '11000000-0000-4000-8000-000000000002'),
  ('11000000-0000-4000-8000-000000000006', '11000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000003', DATE '2026-12-11', 'Bulk task regression task', '11000000-0000-4000-8000-000000000002'),
  ('11000000-0000-4000-8000-000000000007', '11000000-0000-4000-8000-000000000001', '11000000-0000-4000-8000-000000000003', DATE '2026-12-11', 'Bulk submission regression task', '11000000-0000-4000-8000-000000000002');
INSERT INTO public.submissions(id, task_id, contributor_id, academic_date)
VALUES
  ('11000000-0000-4000-8000-000000000008', '11000000-0000-4000-8000-000000000004', '11000000-0000-4000-8000-000000000002', DATE '2026-12-11'),
  ('11000000-0000-4000-8000-000000000009', '11000000-0000-4000-8000-000000000005', '11000000-0000-4000-8000-000000000002', DATE '2026-12-11'),
  ('11000000-0000-4000-8000-000000000010', '11000000-0000-4000-8000-000000000007', '11000000-0000-4000-8000-000000000002', DATE '2026-12-11');

SELECT lives_ok($$INSERT INTO public.submission_pages(
  id, submission_id, page_number, storage_bucket, storage_path, original_filename,
  mime_type, file_size, file_size_bytes, width, height, rotation
) VALUES (
  '11000000-0000-4000-8000-000000000011', '11000000-0000-4000-8000-000000000008',
  1, 'notebook-pages', 'ci/0011/approval.jpg', 'approval.jpg', 'image/jpeg', 2048, 2048, 100, 100, 0
)$$, 'actual uploaded size inserts and synchronizes both columns');
SELECT is((SELECT file_size FROM public.submission_pages WHERE id='11000000-0000-4000-8000-000000000011'), 2048::bigint, 'file_size retains measured bytes');
SELECT is((SELECT file_size_bytes FROM public.submission_pages WHERE id='11000000-0000-4000-8000-000000000011'), 2048, 'file_size_bytes retains measured bytes');
SELECT throws_ok($$INSERT INTO public.submission_pages(
  id, submission_id, page_number, storage_bucket, storage_path, original_filename,
  mime_type, width, height, rotation
) VALUES (
  '11000000-0000-4000-8000-000000000012', '11000000-0000-4000-8000-000000000008',
  2, 'notebook-pages', 'ci/0011/no-size.jpg', 'no-size.jpg', 'image/jpeg', 100, 100, 0
)$$, '23514', 'Submission page file size must be between 1 and 12582912 bytes.', 'missing file-size metadata is rejected instead of becoming one byte');

SELECT lives_ok($$INSERT INTO public.reports(
  task_id, submission_id, reporter_id, reported_by, reason, reason_category, details
) VALUES (
  '11000000-0000-4000-8000-000000000005', '11000000-0000-4000-8000-000000000009',
  '11000000-0000-4000-8000-000000000002', '11000000-0000-4000-8000-000000000002',
  'Photo is unclear', 'unclear_photo', 'Photo is unclear'
)$$, 'report write satisfies legacy and canonical required fields');
SELECT is((SELECT reporter_id FROM public.reports WHERE submission_id='11000000-0000-4000-8000-000000000009'), '11000000-0000-4000-8000-000000000002'::uuid, 'legacy reporter matches canonical reporter');
SELECT is((SELECT reason FROM public.reports WHERE submission_id='11000000-0000-4000-8000-000000000009'), 'Photo is unclear', 'legacy reason matches supplied report details');

SELECT lives_ok($$INSERT INTO public.daily_pdf_archives(
  class_id, pdf_type, storage_path, version, published_by, title, version_number,
  status, storage_bucket, file_size_bytes, page_count, task_count,
  missing_pages_count, generation_warnings, generated_by
) VALUES (
  '11000000-0000-4000-8000-000000000001', 'daily_combined', 'ci/0011/archive.pdf',
  1, '11000000-0000-4000-8000-000000000002', 'Regression PDF', 1, 'published',
  'pdf-archives', 4096, 1, 1, 0, '[]'::jsonb, '11000000-0000-4000-8000-000000000002'
)$$, 'PDF write satisfies legacy and canonical required fields');
SELECT is((SELECT version FROM public.daily_pdf_archives WHERE storage_path='ci/0011/archive.pdf'), 1, 'legacy PDF version matches canonical version');
SELECT is((SELECT published_by FROM public.daily_pdf_archives WHERE storage_path='ci/0011/archive.pdf'), '11000000-0000-4000-8000-000000000002'::uuid, 'legacy PDF publisher matches canonical generator');

SELECT lives_ok($$SELECT public.admin_approve_submission(
  '11000000-0000-4000-8000-000000000002', '11000000-0000-4000-8000-000000000008'
)$$, 'submission approval succeeds with required legacy page number');
SELECT is((SELECT page_number FROM public.notebook_page_selections WHERE task_id='11000000-0000-4000-8000-000000000004' AND slot_number=1), 1, 'approval populates legacy page number');
SELECT is((SELECT submission_page_id FROM public.notebook_page_selections WHERE task_id='11000000-0000-4000-8000-000000000004' AND slot_number=1), '11000000-0000-4000-8000-000000000011'::uuid, 'approval populates legacy page reference');
SELECT is((SELECT count(*)::integer FROM public.audit_logs WHERE entity_id='11000000-0000-4000-8000-000000000008' AND class_id='11000000-0000-4000-8000-000000000001'), 1, 'approval audit event has class scope');

SELECT lives_ok($$SELECT public.admin_delete_submission(
  '11000000-0000-4000-8000-000000000002', '11000000-0000-4000-8000-000000000009', 'regression test'
)$$, 'single submission deletion succeeds');
SELECT is((SELECT count(*)::integer FROM public.audit_logs WHERE entity_id='11000000-0000-4000-8000-000000000009' AND class_id='11000000-0000-4000-8000-000000000001'), 1, 'submission delete audit event has class scope');
SELECT lives_ok($$SELECT public.admin_permanently_delete_task(
  '11000000-0000-4000-8000-000000000002', '11000000-0000-4000-8000-000000000004', 'regression test'
)$$, 'single task deletion succeeds');
SELECT is((SELECT count(*)::integer FROM public.audit_logs WHERE entity_id='11000000-0000-4000-8000-000000000004' AND class_id='11000000-0000-4000-8000-000000000001'), 1, 'task delete audit event has class scope');
SELECT lives_ok($$SELECT public.admin_permanently_delete_tasks(
  '11000000-0000-4000-8000-000000000002', ARRAY['11000000-0000-4000-8000-000000000006'::uuid], 'regression test'
)$$, 'bulk task deletion succeeds');
SELECT is((SELECT count(*)::integer FROM public.audit_logs WHERE entity_id='11000000-0000-4000-8000-000000000006' AND class_id='11000000-0000-4000-8000-000000000001'), 1, 'bulk task delete audit event has class scope');
SELECT lives_ok($$SELECT public.admin_permanently_delete_submissions(
  '11000000-0000-4000-8000-000000000002', ARRAY['11000000-0000-4000-8000-000000000010'::uuid], 'regression test'
)$$, 'bulk submission deletion succeeds');
SELECT is((SELECT count(*)::integer FROM public.audit_logs WHERE entity_id='11000000-0000-4000-8000-000000000010' AND class_id='11000000-0000-4000-8000-000000000001'), 1, 'bulk submission delete audit event has class scope');

SELECT * FROM finish();
ROLLBACK;
