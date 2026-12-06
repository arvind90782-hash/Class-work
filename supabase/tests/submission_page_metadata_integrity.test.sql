BEGIN;
SELECT plan(10);

SELECT has_column('public', 'submission_pages', 'file_size', 'legacy file size remains available');
SELECT has_column('public', 'submission_pages', 'file_size_bytes', 'canonical file size remains available');
SELECT col_not_null('public', 'submission_pages', 'file_size', 'legacy file size remains required');
SELECT col_not_null('public', 'submission_pages', 'file_size_bytes', 'canonical file size remains required');
SELECT col_default_is('public', 'submission_pages', 'file_size', NULL, 'legacy size has no fabricated default');
SELECT col_default_is('public', 'submission_pages', 'file_size_bytes', NULL, 'canonical size has no fabricated default');
SELECT has_trigger('public', 'submission_pages', 'submission_pages_sync_file_sizes', 'both size fields stay synchronized');
SELECT has_function('public', 'admin_delete_submission', ARRAY['uuid', 'uuid', 'text'], 'single submission delete records scoped audit atomically');
SELECT has_function('public', 'admin_permanently_delete_tasks', ARRAY['uuid', 'uuid[]', 'text'], 'bulk task deletion RPC exists');
SELECT has_function('public', 'admin_permanently_delete_submissions', ARRAY['uuid', 'uuid[]', 'text'], 'bulk submission deletion RPC exists');

SELECT * FROM finish();
ROLLBACK;
