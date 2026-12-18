// Schema migration `team-message-commands` (team-pending-feedback D5, task
// 2.1, row MG1): the registry stays dense with it at the next free version;
// a file database at the previous version gains the ledger table with its
// (team_id, command_id) primary key and nothing else; and a build of the
// base (the registry without it) refuses the migrated database before any
// write, naming the database version, the build version and the
// `pre-migration-<n>` backup — the Migration Plan's rollback consequence.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { initDatabase } from '../db'
import { checkMigrations, DatabaseStartupError, MIGRATIONS } from '../dbSafety/migrations'

const AT = MIGRATIONS.findIndex(migration => migration.name === 'team-message-commands')

let dir: string
let dbPath: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-team-message-commands-migration-'))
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

/** A stable read of every row of every table, for the "before any write" check. */
function contents(file: string): Record<string, unknown[]> {
  const db = new Database(file, { readonly: true })
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
      .map(row => row.name)
    return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM "${table}"`).all()]))
  } finally { db.close() }
}

test('team-message-commands is the dense registry entry at version 38', () => {
  expect(AT).toBeGreaterThan(0)
  expect(AT).toBe(MIGRATIONS.length - 1)
  expect(MIGRATIONS[AT]!.version).toBe(38)
  expect(MIGRATIONS[AT]!.version).toBe(MIGRATIONS[AT - 1]!.version + 1)
  expect(() => checkMigrations(MIGRATIONS)).not.toThrow()
})

test('a database at the previous version gains team_message_commands keyed by (team_id, command_id), and nothing else', () => {
  initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT) }).close()
  const before = schema(dbPath)
  expect(before['table:team_message_commands']).toBeUndefined()
  initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT + 1) }).close()
  const after = schema(dbPath)
  const { 'table:team_message_commands': created, ...rest } = after
  expect(rest).toEqual(before)
  expect(created).toBeDefined()
  const db = new Database(dbPath)
  try {
    const columns = db.prepare('PRAGMA table_info(team_message_commands)').all() as Array<{ name: string; notnull: number; pk: number }>
    expect(columns.map(column => [column.name, column.notnull, column.pk])).toEqual([
      ['team_id', 1, 1], ['command_id', 1, 2], ['payload', 1, 0], ['message_id', 1, 0], ['created_at', 1, 0],
    ])
    const insert = db.prepare('INSERT INTO team_message_commands (team_id, command_id, payload, message_id, created_at) VALUES (?, ?, ?, ?, ?)')
    insert.run('/a/.git', 'k', '{}', 'm1', 'now')
    // The same key in another team is a separate row; the same (team, key) is refused.
    insert.run('/b/.git', 'k', '{}', 'm2', 'now')
    expect(() => insert.run('/a/.git', 'k', '{}', 'm3', 'now')).toThrow(/UNIQUE constraint failed/)
    const recorded = db.prepare('SELECT name, backup_path FROM schema_migrations WHERE version = 38').get() as { name: string; backup_path: string }
    expect(recorded.name).toBe('team-message-commands')
    expect(path.basename(recorded.backup_path)).toMatch(/-pre-migration-38\.db$/)
  } finally { db.close() }
})

// Table MG (design.md "MG — migration rollback"), verbatim.
const MG = [
  {
    id: 'MG1',
    sequence: 'a database migrated by this build opened with the registry minus `team-message-commands`',
    result: 'startup refuses before any write, naming the database version, the build version and the `pre-migration-<n>` backup',
  },
] as const

test('MG1: a database migrated by this build, opened with the registry minus team-message-commands, is refused before any write, naming both versions and the pre-migration-38 backup', () => {
  const row = MG.find(entry => entry.id === 'MG1')!
  expect(row.sequence).toContain('registry minus `team-message-commands`')
  initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT) }).close()
  initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT + 1) }).close()
  const before = contents(dbPath)
  const bytes = fs.readFileSync(dbPath)
  let error: unknown
  try { initDatabase({ path: dbPath, migrations: MIGRATIONS.filter(migration => migration.name !== 'team-message-commands') }).close() } catch (caught) { error = caught }
  expect(error).toBeInstanceOf(DatabaseStartupError)
  const message = (error as Error).message
  expect(message).toContain('is at schema version 38')
  expect(message).toContain('knows only up to version 37')
  expect(message).toMatch(/-pre-migration-38\.db/)
  // Before any write: the file is byte-identical and every row is unchanged.
  expect(fs.readFileSync(dbPath).equals(bytes)).toBe(true)
  expect(contents(dbPath)).toEqual(before)
})
