BEGIN;
SELECT plan(12);

CREATE TEMP TABLE notebook_slot_compatibility_fixture (
  slot_number integer NOT NULL,
  page_number integer NOT NULL,
  selected_submission_page_id uuid,
  submission_page_id uuid,
  slot_status text NOT NULL,
  status text NOT NULL,
  note text
);
CREATE TRIGGER notebook_slot_fixture_compatibility
BEFORE INSERT OR UPDATE ON pg_temp.notebook_slot_compatibility_fixture
FOR EACH ROW
EXECUTE FUNCTION public.sync_notebook_page_selection_legacy_columns();

SELECT has_trigger(
  'public', 'notebook_page_selections', 'notebook_selections_sync_legacy_columns',
  'legacy required notebook fields are populated from canonical slot fields'
);
SELECT has_function(
  'public', 'sync_notebook_page_selection_legacy_columns', ARRAY[]::name[],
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
SELECT lives_ok(
  $$INSERT INTO pg_temp.notebook_slot_compatibility_fixture(slot_number, slot_status)
    VALUES (7, 'awaiting_review')$$,
  'canonical slot insert satisfies a required legacy page_number'
);
SELECT lives_ok(
  $$INSERT INTO pg_temp.notebook_slot_compatibility_fixture(
      slot_number, selected_submission_page_id, slot_status
    ) VALUES (8, '00000000-0000-0000-0000-000000000008', 'selected')$$,
  'canonical selected page insert satisfies legacy aliases'
);
SELECT is(
  (SELECT page_number FROM pg_temp.notebook_slot_compatibility_fixture WHERE slot_number = 7),
  7,
  'legacy page_number mirrors slot_number'
);
SELECT is(
  (SELECT status FROM pg_temp.notebook_slot_compatibility_fixture WHERE slot_number = 7),
  'awaiting_review',
  'legacy status is populated from canonical slot status'
);
SELECT is(
  (SELECT submission_page_id FROM pg_temp.notebook_slot_compatibility_fixture WHERE slot_number = 8),
  '00000000-0000-0000-0000-000000000008'::uuid,
  'legacy submission page reference mirrors canonical reference'
);

ALTER TABLE pg_temp.notebook_slot_compatibility_fixture DISABLE TRIGGER notebook_slot_fixture_compatibility;
INSERT INTO pg_temp.notebook_slot_compatibility_fixture(
  slot_number, page_number, slot_status, status, note
) VALUES (9, 9, 'awaiting_review', 'finalised', 'preserve this discrepancy');
ALTER TABLE pg_temp.notebook_slot_compatibility_fixture ENABLE TRIGGER notebook_slot_fixture_compatibility;
UPDATE pg_temp.notebook_slot_compatibility_fixture SET note = 'unrelated edit'
WHERE slot_number = 9;
SELECT is(
  (SELECT status FROM pg_temp.notebook_slot_compatibility_fixture WHERE slot_number = 9),
  'finalised',
  'unrelated edits preserve an existing conflicting legacy status'
);
SELECT is(
  (SELECT slot_status FROM pg_temp.notebook_slot_compatibility_fixture WHERE slot_number = 9),
  'awaiting_review',
  'unrelated edits preserve an existing conflicting canonical status'
);

SELECT * FROM finish();
ROLLBACK;
