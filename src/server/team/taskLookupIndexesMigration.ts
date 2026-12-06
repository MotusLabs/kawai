// Migration `task-lookup-indexes`: two indexes for lookups that scanned their
// whole table on every call. Measured on a live database (839 results), each
// scan read about 1,000 pages, and the executor's snapshot and re-gate pass
// ran them hundreds of times per pass, blocking the event loop for seconds.
// - `team_task_results (supersedes_result_id, created_at)`: the superseding
//   result lookup in `TaskResultStore.map` (every result read) and the
//   `NOT EXISTS` / scalar subqueries over the same column.
// - `team_task_findings (task_id, ledger_seq)`: the ledger's counted
//   submissions of one task, read in ledger order (`FindingStore`).
// Index-only and idempotent: no row changes, no backfill.
import type { Database } from 'bun:sqlite'
import type { Migration } from '../dbSafety/migrations'

// After process-workflow-observability's migration 33 (`process-workflow`).
export const TASK_LOOKUP_INDEXES_MIGRATION_VERSION = 34

export const CREATE_TASK_LOOKUP_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS team_task_results_supersedes ON team_task_results (supersedes_result_id, created_at);
CREATE INDEX IF NOT EXISTS team_task_findings_task ON team_task_findings (task_id, ledger_seq);
`

export const taskLookupIndexesMigration: Migration = {
  version: TASK_LOOKUP_INDEXES_MIGRATION_VERSION,
  name: 'task-lookup-indexes',
  up: (db: Database) => db.exec(CREATE_TASK_LOOKUP_INDEXES_SQL),
}
