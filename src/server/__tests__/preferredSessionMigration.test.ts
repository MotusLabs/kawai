// Schema migration `preferred-session` (fix-round-session-affinity D1, task
// 1.2, A6): a file-backed database written at the previous version, with a
// marker message, upgrades through the real runner; the column is the
// schema's only difference, existing rows read as no preference, and the
// recorded pre-migration backup opens at the previous version holding the
// marker and lacking the column. Backups are disabled for `:memory:`, so the
// upgrade runs on a file.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { initDatabase } from '../db'
import { MIGRATIONS } from '../dbSafety/migrations'
import { mapRow } from '../team/messageRow'
import { PREFERRED_SESSION_MIGRATION_VERSION, preferredSessionMigration } from '../team/preferredSessionMigration'

const AT = MIGRATIONS.findIndex(migration => migration.name === 'preferred-session')

let dir: string
let dbPath: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-preferred-session-migration-'))
  dbPath = path.join(dir, 'kawai.db')
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** Every table's, index's, and trigger's SQL, by name. */
function schema(file: string): Record<string, string | null> {
  const db = new Database(file, { readonly: true })
  try {
    const rows = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as Array<{ type: string; name: string; sql: string | null }>
    return Object.fromEntries(rows.map(row => [`${row.type}:${row.name}`, row.sql]))
  } finally { db.close() }
}

function columns(file: string, table: string): string[] {
  const db = new Database(file, { readonly: true })
  try { return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(column => column.name) } finally { db.close() }
}

function atPreviousVersion(): void {
  const session = initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT) })
  session.db.prepare(`INSERT INTO team_messages (id, team_id, to_kind, to_id, from_kind, from_session, from_group, origin_path,
    priority, tags, thread_id, hop, body, state, created_at) VALUES ('marker', '/repo/.git', 'group', 'devs', 'system', NULL, NULL, '/repo',
    'normal', '[]', 'marker', 1, 'marker body', 'queued', '2026-12-09T00:00:00.000Z')`).run()
  session.close()
}

test('preferred-session is the registered, dense, newest migration at version 35', () => {
  expect(AT).toBeGreaterThan(0)
  expect(MIGRATIONS[AT]).toBe(preferredSessionMigration)
  expect(MIGRATIONS.at(-1)).toBe(preferredSessionMigration)
  expect(PREFERRED_SESSION_MIGRATION_VERSION).toBe(35)
  expect(MIGRATIONS[AT]!.version).toBe(MIGRATIONS[AT - 1]!.version + 1)
})

test('a file database at the previous version gains the column alone, with a usable pre-migration backup', () => {
  atPreviousVersion()
  const before = schema(dbPath)
  expect(columns(dbPath, 'team_messages')).not.toContain('preferred_session')

  // The real runner, the full registry: the production start path.
  initDatabase({ path: dbPath }).close()

  expect(columns(dbPath, 'team_messages')).toContain('preferred_session')
  const after = schema(dbPath)
  // Nothing but the one column differs: no table, index, or trigger added or changed.
  expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort())
  for (const [name, sql] of Object.entries(before)) {
    if (name === 'table:team_messages') continue
    expect(after[name]).toBe(sql)
  }
  expect(after['table:team_messages']).not.toBe(before['table:team_messages'])
  expect(after['table:team_messages']!.replace(/,\s*preferred_session TEXT\s*\)$/, ')')).toBe(before['table:team_messages']!)

  const db = new Database(dbPath, { readonly: true })
  const marker = db.prepare("SELECT * FROM team_messages WHERE id = 'marker'").get() as Record<string, unknown>
  const recorded = db.prepare('SELECT version, name, backup_path FROM schema_migrations WHERE version = ?').get(PREFERRED_SESSION_MIGRATION_VERSION) as
    { version: number; name: string; backup_path: string | null }
  db.close()
  // The existing row reads as no preference.
  expect(marker.preferred_session).toBeNull()
  expect('preferredSession' in mapRow(marker)).toBe(false)

  expect(recorded).toMatchObject({ version: 35, name: 'preferred-session' })
  expect(recorded.backup_path).not.toBeNull()
  expect(fs.existsSync(recorded.backup_path!)).toBe(true)
  expect(path.basename(recorded.backup_path!)).toMatch(/-pre-migration-35\.db$/)
  const backup = new Database(recorded.backup_path!, { readonly: true })
  try {
    expect((backup.prepare('SELECT max(version) AS version FROM schema_migrations').get() as { version: number }).version).toBe(MIGRATIONS[AT - 1]!.version)
    expect(backup.prepare("SELECT body FROM team_messages WHERE id = 'marker'").get()).toEqual({ body: 'marker body' })
  } finally { backup.close() }
  expect(columns(recorded.backup_path!, 'team_messages')).not.toContain('preferred_session')
})

test("rerunning the migration's up changes nothing", () => {
  initDatabase({ path: dbPath }).close()
  const before = schema(dbPath)
  const db = new Database(dbPath)
  preferredSessionMigration.up(db)
  db.close()
  expect(schema(dbPath)).toEqual(before)
})
