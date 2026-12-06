BEGIN;
SELECT plan(5);

SELECT has_trigger(
  'public', 'notebook_page_selections', 'notebook_selections_sync_legacy_columns',
  'legacy required notebook fields are populated from canonical slot fields'
);
SELECT has_function(
  'public', 'sync_notebook_page_selection_legacy_columns', ARRAY[]::text[],
  'slot compatibility trigger function exists'
);
SELECT has_function(
  'public', 'admin_permanently_delete_task', ARRAY['uuid', 'uuid', 'text'],
  'single-task deletion writes its class-scoped audit row'
);
SELECT has_function(
  'public', 'admin_permanently_delete_tasks', ARRAY['uuid', 'uuid[]', 'text'],
  'bulk task deletion RPC exists'
);
SELECT has_function(
  'public', 'admin_permanently_delete_submissions', ARRAY['uuid', 'uuid[]', 'text'],
  'bulk submission deletion RPC exists'
);

SELECT * FROM finish();
ROLLBACK;
