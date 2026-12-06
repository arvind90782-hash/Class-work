# Supabase migration and type workflow

## Local / CI checks

The GitHub CI workflow starts an isolated Supabase stack, applies the ordered migration files without seed data, runs pgTAP, then runs the TypeScript tests and build. It only uses ephemeral runner data.

## Before enabling remote deployment

The existing production schema was changed manually in the SQL Editor in the past. Supabase's migration ledger was not available during this audit, so the repo migrations cannot safely be assumed to match production history. Do not set `MIGRATION_BASELINE_VERIFIED=true` until a database administrator has compared `supabase migration list --remote` and the live catalog with migrations `0001` through `0009`, then reconciled the ledger without replaying already-applied DDL. No production reset, schema drop, or destructive baseline shortcut is part of this process.

Configure GitHub `staging` and `production` Environments with `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, and `SUPABASE_PROJECT_REF`. Add required reviewers to `production`, restrict its deployment branches to `main`, and leave `MIGRATION_BASELINE_VERIFIED` unset until the comparison is complete. The deploy workflow requires a manual `APPLY` confirmation, lists the remote history, and previews the pending migrations before applying them. The staging environment should be used first with synthetic accounts and uploads.

## Generated database types

The manual **Generate Supabase types from staging** workflow reads the configured staging database and publishes `database.types.ts` as a short-lived artifact. Review and commit that artifact after confirming it reflects the intended staging schema. This type generation was not run in this environment because staging credentials are unavailable; no handwritten types are presented as generated output.
