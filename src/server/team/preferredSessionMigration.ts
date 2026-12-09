// Migration `preferred-session` (fix-round-session-affinity D1): the session
// one of Kawai's execution handoffs to a group prefers
// (`team_messages.preferred_session`). Set once at enqueue by a system
// caller only, set to NULL once by the transaction that spends it (the first
// claim, or a permanent clear, D4). Nullable; rows queued before the upgrade
// read as no preference. Additive, no backfill, no other schema change.
// Going back means restoring the `pre-migration-<n>` backup the runner takes
// before this migration (docs/operations/database-backups.md).
import type { Database } from 'bun:sqlite'
import type { Migration } from '../dbSafety/migrations'

// After the task-lookup-indexes migration 34.
export const PREFERRED_SESSION_MIGRATION_VERSION = 35

export function applyPreferredSessionColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(team_messages)').all() as Array<{ name: string }>
  if (!columns.some(column => column.name === 'preferred_session')) db.exec('ALTER TABLE team_messages ADD COLUMN preferred_session TEXT')
}

export const preferredSessionMigration: Migration = {
  version: PREFERRED_SESSION_MIGRATION_VERSION,
  name: 'preferred-session',
  up: applyPreferredSessionColumn,
}
