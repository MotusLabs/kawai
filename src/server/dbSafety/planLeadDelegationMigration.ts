// plan-lead-delegation Migration Plan: the revision a submission inherits
// from (D4) and the session of a Lead decision (D6, D9). Additive, no
// backfill: existing revisions read as not inheriting and existing decisions
// as the owner's with no session. Rolling back is restoring the
// `pre-migration-37` backup the runner takes first; an older build refuses
// the upgraded database (M3).
import type { Migration } from './migrations'

export const PLAN_LEAD_DELEGATION_MIGRATION_VERSION = 37

export const planLeadDelegationMigration: Migration = {
  version: PLAN_LEAD_DELEGATION_MIGRATION_VERSION,
  name: 'plan-lead-delegation',
  up(db) {
    const has = (table: string, column: string) =>
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === column)
    if (!has('plan_revisions', 'inherits_from')) db.exec('ALTER TABLE plan_revisions ADD COLUMN inherits_from INTEGER')
    if (!has('plan_validation_decisions', 'actor_session')) db.exec('ALTER TABLE plan_validation_decisions ADD COLUMN actor_session TEXT')
  },
}
