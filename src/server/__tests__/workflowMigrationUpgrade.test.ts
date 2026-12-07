// The process-workflow migration over a real version-32 file database
// (process-workflow-observability D3/D5/D6, I2; decision-64d5dd99): a database
// written by the build before this change — the Workspace change's rework
// settings and acknowledgement ledger, a stored report, turn usage — opens
// through `initDatabase` with the registered migrations. It takes migration 33
// after its own pre-migration backup, gains exactly the workflow tables, keeps
// every earlier row (the report snapshot byte for byte), and a second open
// applies nothing.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { initDatabase } from '../db'
import { MIGRATIONS } from '../dbSafety/migrations'
import { WORKFLOW_MIGRATION_VERSION, WORKFLOW_TABLES, processWorkflowMigration } from '../metrics/workflow/schema'
import { reworkSettingsMigration } from '../team/reworkStore'

let dir: string
let dbPath: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-workflow-upgrade-'))
  dbPath = path.join(dir, 'agentboard.db')
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

function tables(file: string): Record<string, unknown[]> {
  const db = new Database(file, { readonly: true })
  try {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name").all() as Array<{ name: string }>)
      .map(row => row.name)
    return Object.fromEntries(names.map(name => [name, db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]))
  } finally { db.close() }
}

function versions(file: string): Array<{ version: number; name: string; backup_path: string | null }> {
  const db = new Database(file, { readonly: true })
  try {
    return db.prepare('SELECT version, name, backup_path FROM schema_migrations ORDER BY version').all() as never
  } finally { db.close() }
}

test('process-workflow is migration 33, registered right after team-rework-settings (32)', () => {
  expect(WORKFLOW_MIGRATION_VERSION).toBe(33)
  expect(reworkSettingsMigration.version).toBe(32)
  expect(MIGRATIONS.indexOf(processWorkflowMigration)).toBe(MIGRATIONS.indexOf(reworkSettingsMigration) + 1)
})

const UP_TO_33 = MIGRATIONS.filter(migration => migration.version <= 33)

test('a real version-32 database upgrades to 33 after its backup, keeping every row, and a restart applies nothing', () => {
  const at32 = initDatabase({ path: dbPath, migrations: MIGRATIONS.filter(migration => migration.version <= 32) })
  const snapshot = JSON.stringify({ teamId: 't', metrics: [{ id: 'lead_time_p50', value: 3 }] })
  at32.db.prepare(`INSERT INTO team_settings (team_id, rework_alert_rounds, updated_at) VALUES ('t', 4, 'now')`).run()
  at32.db.prepare(`INSERT INTO rework_acks (team_id, command_id, task_id, rounds, note, created_at, response_json)
    VALUES ('t', 'cmd', 'task', 3, 'seen', 'now', '{}')`).run()
  at32.db.prepare(`INSERT INTO process_reports (id, team_id, author_session, window, period_start, period_end, summary, snapshot, created_at)
    VALUES ('rep', 't', 's', '7d', 'a', 'b', 'sum', ?, 'c')`).run(snapshot)
  at32.db.prepare(`INSERT INTO chat_turn_usage (session_id, turn_id, team_id, group_id, profile_id, model, task_id, start_id, ok, input_tokens,
    output_tokens, cache_read_tokens, cache_creation_tokens, num_turns, ended_at) VALUES ('s', 'turn', 't', 'g', 'p', 'm', 'task', NULL, 1, 1, 2, 3, 4, 5, 'now')`).run()
  at32.close()
  const before = tables(dbPath)
  expect(versions(dbPath).at(-1)).toMatchObject({ version: 32, name: 'team-rework-settings' })
  expect(WORKFLOW_TABLES.filter(table => table in before)).toEqual([])

  initDatabase({ path: dbPath, migrations: UP_TO_33 }).close()
  const after = tables(dbPath)
  for (const [table, rows] of Object.entries(before)) expect(after[table], table).toEqual(rows)
  expect((after.process_reports as Array<{ snapshot: string }>)[0]!.snapshot).toBe(snapshot)
  expect(Object.keys(after).filter(table => !(table in before)).sort()).toEqual([...WORKFLOW_TABLES].sort())
  const recorded = versions(dbPath)
  expect(recorded.slice(-2).map(row => [row.version, row.name])).toEqual([[32, 'team-rework-settings'], [33, 'process-workflow']])
  const backup = recorded.at(-1)!.backup_path!
  expect(path.basename(backup)).toMatch(/-pre-migration-33\.db$/)
  // The backup is the version-32 database: the rework rows, no workflow table.
  expect(Object.keys(tables(backup)).filter(table => (WORKFLOW_TABLES as readonly string[]).includes(table))).toEqual([])
  expect(tables(backup).rework_acks).toEqual(before.rework_acks!)

  initDatabase({ path: dbPath, migrations: UP_TO_33 }).close()
  expect(versions(dbPath)).toEqual(recorded)
  expect(tables(dbPath)).toEqual(after)
})
