// Migration 34 `task-lookup-indexes`: the superseding-result lookup and the
// counted-findings ledger reads search an index instead of scanning their
// table. The plans are taken from the statements the production stores
// actually prepare (recorded through a proxy), so a query edited away from
// its index fails here, not on a live database.
import { afterEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { MIGRATIONS, migrateSchema, readSchemaVersion } from '../dbSafety/migrations'
import { WORKFLOW_MIGRATION_VERSION } from '../metrics/workflow/schema'
import { FindingStore } from '../team/findingStore'
import { TaskResultStore } from '../team/taskResultStore'
import { TASK_LOOKUP_INDEXES_MIGRATION_VERSION, taskLookupIndexesMigration } from '../team/taskLookupIndexesMigration'

let db: Database | null = null
afterEach(() => { db?.close(); db = null })

const indexNames = (target: Database): string[] =>
  (target.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('team_task_results_supersedes', 'team_task_findings_task') ORDER BY name`)
    .all() as Array<{ name: string }>).map(row => row.name)

/** A view of `target` that records every statement text prepared through it. */
function recording(target: Database): { db: Database; prepared: string[] } {
  const prepared: string[] = []
  const proxy = new Proxy(target, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => {
        if (property === 'prepare' || property === 'query') prepared.push(String(args[0]))
        return value.apply(object, args)
      }
    },
  })
  return { db: proxy, prepared }
}

/** The query plan's detail lines for one statement, every parameter bound to null. */
function plan(target: Database, sql: string): string[] {
  const parameters = (sql.match(/\?/g) ?? []).map(() => null)
  return (target.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters) as Array<{ detail: string }>).map(row => row.detail)
}

test('task-lookup-indexes is migration 34, registered last, right after process-workflow (33)', () => {
  expect(TASK_LOOKUP_INDEXES_MIGRATION_VERSION).toBe(34)
  expect(WORKFLOW_MIGRATION_VERSION).toBe(33)
  expect(MIGRATIONS.at(-1)).toBe(taskLookupIndexesMigration)
  expect(MIGRATIONS.at(-2)!.version).toBe(33)
})

test('a version-33 database gains both indexes, keeps its rows, and a second run applies nothing', () => {
  db = new Database(':memory:')
  migrateSchema(db, ':memory:', { backups: null, migrations: MIGRATIONS.filter(migration => migration.version <= 33) })
  expect(readSchemaVersion(db)).toBe(33)
  expect(indexNames(db)).toEqual([])
  db.exec(`INSERT INTO team_task_results (id, team_id, task_id, summary, tests, task_revision, submitted_by_kind, submitted_by_session, supersedes_result_id, created_at)
    VALUES ('r1', 't', 'task', 's', '[]', 1, 'agent', 'sess', NULL, '2026-01-01'), ('r2', 't', 'task', 's', '[]', 1, 'agent', 'sess', 'r1', '2026-01-02')`)
  const before = JSON.stringify(db.prepare('SELECT * FROM team_task_results ORDER BY rowid').all())

  migrateSchema(db, ':memory:', { backups: null })
  expect(readSchemaVersion(db)).toBe(34)
  expect(indexNames(db)).toEqual(['team_task_findings_task', 'team_task_results_supersedes'])
  expect(JSON.stringify(db.prepare('SELECT * FROM team_task_results ORDER BY rowid').all())).toBe(before)

  const versions = JSON.stringify(db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all())
  migrateSchema(db, ':memory:', { backups: null })
  expect(JSON.stringify(db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all())).toBe(versions)
})

test('the stores\' superseding-result and counted-findings reads search their index instead of scanning', () => {
  db = new Database(':memory:')
  migrateSchema(db, ':memory:', { backups: null })
  db.exec(`INSERT INTO team_task_results (id, team_id, task_id, summary, tests, task_revision, submitted_by_kind, submitted_by_session, supersedes_result_id, created_at)
    VALUES ('r1', 't', 'task', 's', '[]', 1, 'agent', 'sess', NULL, '2026-01-01'), ('r2', 't', 'task', 's', '[]', 1, 'agent', 'sess', 'r1', '2026-01-02')`)
  const tap = recording(db)
  const results = new TaskResultStore(tap.db)
  const findings = new FindingStore(tap.db)

  // The production readers: every mapped result looks up its superseder; the ledger reads one task's counted submissions.
  expect(results.get('r1')?.id).toBe('r1')
  results.outstanding('task')
  findings.countedSubmissions('task')
  findings.countedSubmissionsEver('task')

  const superseding = tap.prepared.filter(sql => /supersedes_result_id\s*=\s*\?/.test(sql))
  const counted = tap.prepared.filter(sql => /structured = 1 AND counted = 1/.test(sql) && /task_id = \?/.test(sql))
  expect(superseding.length).toBeGreaterThan(0)
  expect(counted).toHaveLength(2)
  for (const sql of superseding) {
    const detail = plan(db, sql)
    expect(detail.join(' | '), sql).toContain('USING INDEX team_task_results_supersedes')
    expect(detail.some(line => /^SCAN team_task_results\b/.test(line)), sql).toBe(false)
  }
  for (const sql of counted) {
    const detail = plan(db, sql)
    expect(detail.join(' | '), sql).toContain('USING INDEX team_task_findings_task')
    expect(detail.some(line => /^SCAN team_task_findings\b/.test(line)), sql).toBe(false)
  }
})
