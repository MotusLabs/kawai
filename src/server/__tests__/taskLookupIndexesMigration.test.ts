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

/** Every row of both indexed tables, as stored — the upgrade must not touch them. */
const rowsOf = (target: Database): string => JSON.stringify({
  results: target.prepare('SELECT * FROM team_task_results ORDER BY rowid').all(),
  findings: target.prepare('SELECT * FROM team_task_findings ORDER BY rowid').all(),
})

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

test('task-lookup-indexes is migration 34, registered right after process-workflow (33)', () => {
  expect(TASK_LOOKUP_INDEXES_MIGRATION_VERSION).toBe(34)
  expect(WORKFLOW_MIGRATION_VERSION).toBe(33)
  const at = MIGRATIONS.indexOf(taskLookupIndexesMigration)
  expect(MIGRATIONS[at]!.version).toBe(34)
  expect(MIGRATIONS[at - 1]!.version).toBe(33)
})

const THROUGH_34 = MIGRATIONS.filter(migration => migration.version <= 34)

test('a version-33 database gains both indexes, keeps its rows, and a second run applies nothing', () => {
  db = new Database(':memory:')
  migrateSchema(db, ':memory:', { backups: null, migrations: MIGRATIONS.filter(migration => migration.version <= 33) })
  expect(readSchemaVersion(db)).toBe(33)
  expect(indexNames(db)).toEqual([])
  db.exec(`INSERT INTO team_task_results (id, team_id, task_id, summary, tests, task_revision, submitted_by_kind, submitted_by_session, supersedes_result_id, created_at)
    VALUES ('r1', 't', 'task', 's', '[]', 1, 'agent', 'sess', NULL, '2026-01-01'), ('r2', 't', 'task', 's', '[]', 1, 'agent', 'sess', 'r1', '2026-01-02')`)
  // Preexisting v33 finding rows the ledger carries: a legacy unstructured
  // row (F1), a structured counted submission with its ledger order and
  // contract identity, and an older counted submission the newer one replaced.
  db.exec(`INSERT INTO team_task_findings (id, team_id, task_id, result_id, handoff_id, kind, verdict, findings, author_kind, author_session, created_at, structured, counted, contract_identity, ledger_seq, replaced_by)
    VALUES ('f1', 't', 'task', 'r1', NULL, 'review', 'pass', 'ok', 'agent', 'older', '2026-01-01', 0, 0, NULL, NULL, NULL),
      ('f2', 't', 'task', 'r1', 'handoff-1', 'review', 'fail', '[{"findingId":"F1","level":"P1"}]', 'agent', 'reviewer', '2026-01-02', 1, 1, 'r2#ab12cd34ef56', 1, 'f3'),
      ('f3', 't', 'task', 'r1', 'handoff-2', 'review', 'fail', '[{"findingId":"F2","level":"P2"}]', 'agent', 'reviewer', '2026-01-03', 1, 1, 'r2#ab12cd34ef56', 2, NULL)`)
  const before = rowsOf(db)

  migrateSchema(db, ':memory:', { backups: null, migrations: THROUGH_34 })
  expect(readSchemaVersion(db)).toBe(34)
  expect(indexNames(db)).toEqual(['team_task_findings_task', 'team_task_results_supersedes'])
  expect(rowsOf(db), 'the upgrade rewrote result or finding rows').toBe(before)

  const versions = JSON.stringify(db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all())
  migrateSchema(db, ':memory:', { backups: null, migrations: THROUGH_34 })
  expect(rowsOf(db), 'the repeat rewrote result or finding rows').toBe(before)
  expect(JSON.stringify(db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all())).toBe(versions)
})

test('the stores\' superseding-result and counted-findings reads search their index instead of scanning', () => {
  db = new Database(':memory:')
  migrateSchema(db, ':memory:', { backups: null, migrations: THROUGH_34 })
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
