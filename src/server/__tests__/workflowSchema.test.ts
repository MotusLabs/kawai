// The process-workflow migration (process-workflow-observability D3/D5/D6,
// I2): a database at the previous version upgrades keeping its rows and a
// stored report snapshot byte for byte, a restart applies nothing, and every
// append-only workflow table refuses UPDATE, DELETE and an INSERT OR REPLACE
// at an existing key — SQLite's REPLACE deletes the old row without firing
// delete triggers, so the insert guard is what keeps it.
import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { MIGRATIONS, migrateSchema, readSchemaVersion } from '../dbSafety/migrations'
import { WORKFLOW_MIGRATION_VERSION } from '../metrics/workflow/schema'
import { schemaCopy } from './schemaDb'

let db: Database
afterEach(() => db?.close())

const ROWS: Record<string, { insert: string; update: string }> = {
  process_advice_decisions: {
    insert: `INSERT INTO process_advice_decisions VALUES ('d1','t','r','a',1,'k','accepted',NULL,'2026-01-01','c1')`,
    update: `UPDATE process_advice_decisions SET decision = 'rejected'`,
  },
  process_interventions: {
    insert: `INSERT INTO process_interventions VALUES ('i1','t','r',NULL,'assignment','x',NULL,'2026-01-01','c2')`,
    update: `UPDATE process_interventions SET target_id = 'y'`,
  },
  process_report_references: {
    insert: `INSERT INTO process_report_references VALUES ('rep',1,'assessment','a',  'r',1)`,
    update: `UPDATE process_report_references SET ref_id = 'b'`,
  },
  process_digests: {
    insert: `INSERT INTO process_digests VALUES ('g1','t','2026-01-01','scheduled','2026-01-01T09:00:00Z','2026-01-01T09:00:00Z','UTC','09:00','h',0,'{}')`,
    update: `UPDATE process_digests SET content_json = '{"x":1}'`,
  },
  process_digest_misses: {
    insert: `INSERT INTO process_digest_misses VALUES ('m1','t','a','b','[]',NULL,'c')`,
    update: `UPDATE process_digest_misses SET skipped_dates_json = '["x"]'`,
  },
  process_experiments: {
    insert: `INSERT INTO process_experiments VALUES ('e1',1,'t','model','recorded','{}',NULL,'2026-01-01','c3')`,
    update: `UPDATE process_experiments SET state = 'stopped'`,
  },
  process_experiment_members: {
    insert: `INSERT INTO process_experiment_members VALUES ('e1','t','baseline','assignment','x','2026-01-01','c4')`,
    update: `UPDATE process_experiment_members SET arm = 'treatment'`,
  },
}

test('every append-only workflow table refuses UPDATE, DELETE, and INSERT OR REPLACE at an existing key', () => {
  db = schemaCopy()
  for (const [table, sql] of Object.entries(ROWS)) {
    db.exec(sql.insert)
    const before = JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())
    expect(() => db.exec(sql.update), table).toThrow('immutable')
    expect(() => db.exec(`DELETE FROM ${table}`), table).toThrow('immutable')
    const replace = sql.insert.replace('INSERT INTO', 'INSERT OR REPLACE INTO').replace(`'2026-01-01'`, `'2027-02-02'`)
    try { db.exec(replace) } catch (error) { expect(String(error), table).toContain('immutable') }
    expect(JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()), table).toBe(before)
  }
})

test('a database at the previous version upgrades keeping its rows, then a restart applies nothing', () => {
  db = new Database(':memory:')
  migrateSchema(db, ':memory:', { backups: null, migrations: MIGRATIONS.filter(m => m.version < WORKFLOW_MIGRATION_VERSION) })
  expect(readSchemaVersion(db)).toBe(WORKFLOW_MIGRATION_VERSION - 1)
  const snapshot = JSON.stringify({ teamId: 't', metrics: [{ id: 'lead_time_p50', value: 3 }] })
  db.prepare(`INSERT INTO process_reports (id, team_id, author_session, window, period_start, period_end, summary, snapshot, created_at)
    VALUES ('rep', 't', 's', '7d', 'a', 'b', 'sum', ?, 'c')`).run(snapshot)
  migrateSchema(db, ':memory:', { backups: null })
  expect(readSchemaVersion(db)).toBe(MIGRATIONS.at(-1)!.version)
  expect((db.prepare(`SELECT snapshot FROM process_reports WHERE id = 'rep'`).get() as { snapshot: string }).snapshot).toBe(snapshot)
  const triggers = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'process_digests_%'`).all() as Array<{ name: string }>).map(r => r.name).sort()
  expect(triggers).toEqual(['process_digests_immutable', 'process_digests_kept', 'process_digests_unreplaced'])
  const names = (db.prepare('SELECT version, name FROM schema_migrations WHERE version >= ? ORDER BY version').all(WORKFLOW_MIGRATION_VERSION - 1) as Array<{ version: number; name: string }>)
  expect(names.find(row => row.version === WORKFLOW_MIGRATION_VERSION)).toEqual({ version: WORKFLOW_MIGRATION_VERSION, name: 'process-workflow' })
  migrateSchema(db, ':memory:', { backups: null })
  expect((db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get() as { c: number }).c).toBe(MIGRATIONS.at(-1)!.version)
})
