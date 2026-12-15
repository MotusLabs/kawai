// Schema migration `plan-lead-delegation` (rows M1–M3): the registry stays
// dense with it at the next free version; a file database written at the
// version before it upgrades through the real runner, its revisions reading
// as not inheriting and its decisions as the owner's with no session; and a
// build of the base (the registry without it) refuses the upgraded database
// naming the `pre-migration-<version>` backup — the documented rollback.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { initDatabase } from '../db'
import { checkMigrations, DatabaseStartupError, MIGRATIONS } from '../dbSafety/migrations'
import { PLAN_LEAD_DELEGATION_MIGRATION_VERSION, planLeadDelegationMigration } from '../dbSafety/planLeadDelegationMigration'
import { mapPlanRevision } from '../plans/planSchema'
import { mapDecision } from '../plans/validation/validationSchema'
import { ownerDecided } from '../../shared/planDelegation'

const AT = MIGRATIONS.findIndex(migration => migration.name === 'plan-lead-delegation')

let dir: string
let dbPath: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-plan-lead-delegation-migration-'))
  dbPath = path.join(dir, 'kawai.db')
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

function columns(file: string, table: string): string[] {
  const db = new Database(file, { readonly: true })
  try { return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(column => column.name) } finally { db.close() }
}

/** A database at the version before this migration, with one revision and one decision. */
function atPreviousVersion(): void {
  const session = initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT) })
  const at = '2026-12-01T00:00:00.000Z'
  session.db.prepare(`INSERT INTO plans (id, team_id, title, lifecycle, current_approved_revision, creator_kind, creator_session, created_at, updated_at)
    VALUES ('plan-1', '/repo/.git', 'Plan', 'open', NULL, 'human', NULL, ?, ?)`).run(at, at)
  session.db.prepare(`INSERT INTO plan_revisions (plan_id, revision, status, content_json, content_hash, author_kind, author_session, created_at)
    VALUES ('plan-1', 1, 'in_review', '{}', 'hash-1', 'human', NULL, ?)`).run(at)
  session.db.prepare(`INSERT INTO plan_validation_decisions (id, plan_id, revision, kind, target, text, scope, actor_kind, command_id, payload_json, created_at)
    VALUES ('pvd-1', 'plan-1', 1, 'answer', 'q1', 'yes', NULL, 'human', 'cmd-1', '{}', ?)`).run(at)
  session.close()
}

// M1
test('M1: plan-lead-delegation is the dense registry entry at version 37', () => {
  expect(AT).toBeGreaterThan(0)
  expect(MIGRATIONS[AT]).toBe(planLeadDelegationMigration)
  expect(PLAN_LEAD_DELEGATION_MIGRATION_VERSION).toBe(37)
  expect(MIGRATIONS[AT]!.version).toBe(MIGRATIONS[AT - 1]!.version + 1)
  expect(() => checkMigrations(MIGRATIONS)).not.toThrow()
})

// M2
test('M2: a database at version 36 upgrades; old revisions do not inherit and old decisions are the owner\'s', () => {
  atPreviousVersion()
  expect(columns(dbPath, 'plan_revisions')).not.toContain('inherits_from')
  initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT + 1) }).close()
  expect(columns(dbPath, 'plan_revisions')).toContain('inherits_from')
  expect(columns(dbPath, 'plan_validation_decisions')).toContain('actor_session')
  const db = new Database(dbPath, { readonly: true })
  try {
    const revision = mapPlanRevision(db.prepare("SELECT * FROM plan_revisions WHERE plan_id = 'plan-1'").get() as Record<string, unknown>)
    expect(revision).not.toHaveProperty('inheritsFrom')
    const row = db.prepare("SELECT * FROM plan_validation_decisions WHERE id = 'pvd-1'").get() as Record<string, unknown>
    // On its own revision the old decision keeps the base six fields (I1), which
    // the precedence rule reads as the owner's; read from a later revision's
    // view it carries the owner as its actor and its source revision.
    expect(Object.keys(mapDecision(row, 1)).sort()).toEqual(['createdAt', 'id', 'kind', 'scope', 'target', 'text'])
    expect(ownerDecided([mapDecision(row, 1)], 'q1')).toBe(true)
    expect(mapDecision(row, 2)).toMatchObject({ revision: 1, actor: { kind: 'human', sessionId: null } })
    const recorded = db.prepare('SELECT name, backup_path FROM schema_migrations WHERE version = 37').get() as { name: string; backup_path: string }
    expect(recorded.name).toBe('plan-lead-delegation')
    expect(path.basename(recorded.backup_path)).toMatch(/-pre-migration-37\.db$/)
    expect(columns(recorded.backup_path, 'plan_revisions')).not.toContain('inherits_from')
  } finally { db.close() }
})

// M3
test('M3: a base build refuses the upgraded database, naming the pre-migration-37 backup', () => {
  atPreviousVersion()
  initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT + 1) }).close()
  let error: unknown
  try { initDatabase({ path: dbPath, migrations: MIGRATIONS.slice(0, AT) }).close() } catch (caught) { error = caught }
  expect(error).toBeInstanceOf(DatabaseStartupError)
  expect((error as Error).message).toMatch(/pre-migration-37\.db/)
})

test("rerunning the migration's up changes nothing", () => {
  initDatabase({ path: dbPath }).close()
  const db = new Database(dbPath)
  expect(() => planLeadDelegationMigration.up(db)).not.toThrow()
  db.close()
  expect(columns(dbPath, 'plan_revisions').filter(name => name === 'inherits_from')).toHaveLength(1)
})
