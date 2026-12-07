// dataHomeFixture.ts - Disposable homes for the data-home resolver tests
// (rename-agentboard-to-kawai Decision 2): a legacy home seeded with real
// rows and sibling stores, a content tree for before/after comparisons,
// injected move faults, and a crash after any number of applied moves (the
// record written, the first `k` planned renames taken, the process gone).
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { KAWAI_DIR_NAME, planDataHomeMigration, RECORD_NAME } from '../../dataHome'
import { realMoveOps, writeRecord, type DataHomeRecord, type MoveOps } from '../../dbSafety/dataHomeApply'
import { writePreRenameBackup } from '../../dbSafety/dataHomeResolve'
import type { PlannedMove } from '../../dataHome'
import { TEMPLATE_ENV } from './testDatabase'

/**
 * A path relative to a home under `~/.kawai`, built from the constant so a test
 * names no literal under the repository's own watched `.kawai/` directory.
 */
export const kawaiRel = (...parts: string[]): string => path.join(KAWAI_DIR_NAME, ...parts)

export const SEEDED_TABLES = ['chat_sessions', 'team_tasks', 'team_messages', 'plans', 'product_strategies', 'strategy_revisions'] as const

export function tempHome(homes: string[]): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-data-home-'))
  homes.push(home)
  return home
}

/** One row per seeded table, every column filled by type, so the read-back compares real rows. */
export function seedRows(dbPath: string): void {
  const db = new Database(dbPath)
  db.exec('PRAGMA foreign_keys = OFF')
  for (const table of SEEDED_TABLES) {
    const columns = all(db, `PRAGMA table_info(${table})`) as Array<{ name: string; type: string }>
    const values = columns.map((column) => (/INT/i.test(column.type) ? 1 : `seed-${table}-${column.name}`))
    const insert = db.prepare(`INSERT INTO ${table} (${columns.map((column) => column.name).join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
    insert.run(...values)
    insert.finalize()
  }
  db.close(true)
}

/**
 * Run one query and finalize it: `close()` defers while a statement is
 * unfinalized, leaving the file open in this process, which the in-use guard
 * of a child process would then see as a holder.
 */
function all(db: Database, sql: string): unknown[] {
  const statement = db.prepare(sql)
  try {
    return statement.all()
  } finally {
    statement.finalize()
  }
}

export function readRows(dbPath: string): Record<string, unknown[]> {
  const db = new Database(dbPath, { readonly: true })
  try {
    return Object.fromEntries(SEEDED_TABLES.map((table) => [table, all(db, `SELECT * FROM ${table}`)]))
  } finally {
    db.close(true)
  }
}

/**
 * A database with the current schema, opened nowhere in this process: the run's
 * migrated template when there is one, else `initDatabase` in a child (an
 * in-process `SessionDatabase.close()` leaves the file open here, which a
 * child's in-use guard would see as a holder).
 */
function createSchema(dbPath: string): void {
  const template = process.env[TEMPLATE_ENV]
  if (template) {
    fs.copyFileSync(template, dbPath)
    return
  }
  const db = path.join(import.meta.dir, '..', '..', 'db.ts')
  const run = Bun.spawnSync([process.execPath, '-e', `const { initDatabase } = await import(${JSON.stringify(db)}); initDatabase({ path: ${JSON.stringify(dbPath)} }).close()`], {
    env: { HOME: path.dirname(path.dirname(dbPath)), PATH: process.env.PATH ?? '' }, stdout: 'ignore', stderr: 'pipe',
  })
  if (run.exitCode !== 0) throw new Error(`createSchema failed: ${run.stderr.toString()}`)
}

/** A legacy home as an older build leaves it, beside an existing Kawai team directory. */
export function seedLegacyHome(home: string): void {
  const legacy = path.join(home, '.agentboard')
  // Private to its owner, as ensureDataDir leaves it (the guard's precondition).
  fs.mkdirSync(legacy, { recursive: true, mode: 0o700 })
  createSchema(path.join(legacy, 'agentboard.db'))
  seedRows(path.join(legacy, 'agentboard.db'))
  fs.writeFileSync(path.join(legacy, 'agentboard.log'), 'log line\n')
  fs.writeFileSync(path.join(legacy, 'agentboard.log.1'), 'older log\n')
  for (const [dir, file, text] of [['chat-wire', 's1.jsonl', '{"frame":1}\n'], ['chat-tasks', 's1.json', '{"outcome":"done"}'], ['chat-workers', 'w.json', '{}']] as const) {
    fs.mkdirSync(path.join(legacy, dir), { recursive: true })
    fs.writeFileSync(path.join(legacy, dir, file), text)
  }
  fs.mkdirSync(path.join(legacy, 'backups'), { recursive: true })
  fs.writeFileSync(path.join(legacy, 'backups', 'my-own-copy.db'), 'owner bytes')
  fs.mkdirSync(path.join(legacy, 'app', 'bin'), { recursive: true })
  fs.writeFileSync(path.join(legacy, 'app', 'bin', 'agentboard'), 'binary')
  fs.writeFileSync(path.join(legacy, 'launchd.out.log'), 'launchd')
  const kawai = path.join(home, '.kawai')
  fs.mkdirSync(path.join(kawai, 'groups'), { recursive: true })
  fs.writeFileSync(path.join(kawai, 'groups', 'lead.md'), 'group')
  fs.writeFileSync(path.join(kawai, 'teams.json'), '{}')
}

/** Every file under `home`: relative path → content hash. */
export function tree(home: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of fs.readdirSync(home, { recursive: true })) {
    const full = path.join(home, String(entry))
    if (fs.statSync(full).isFile()) out[String(entry)] = createHash('sha256').update(fs.readFileSync(full)).digest('hex')
  }
  return out
}

/** Move ops failing the rename (or the fsync after it) at the given call; `undo` fails renames back to these sources. */
export function faultyOps(fault: { renameTo?: string; fsyncAfterRenameTo?: string; undoTo?: string[] }): MoveOps {
  let lastRenamed = ''
  return {
    rename(from, to) {
      if (to === fault.renameTo) throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
      if (fault.undoTo?.includes(to)) throw new Error(`EIO: undo of ${path.basename(to)} failed`)
      realMoveOps.rename(from, to)
      lastRenamed = to
    },
    fsyncDir(dir) {
      if (fault.fsyncAfterRenameTo !== undefined && lastRenamed === fault.fsyncAfterRenameTo) {
        lastRenamed = ''
        throw new Error('EIO: fsync failed')
      }
      realMoveOps.fsyncDir(dir)
    },
  }
}

export interface Crashed {
  moves: PlannedMove[]
  record: string
  backup: string
}

/**
 * Leave `home` as a process killed after `k` planned renames leaves it: the
 * verified pre-rename backup, the intent record, and the first `k` moves
 * taken (the database, planned last, moves only when `k` covers every move;
 * a negative `k` stops that many moves short of the end, as `slice` does).
 * `beforePlan` runs after the backup and before the plan lists the home.
 */
export function crashAfter(home: string, k: number, beforePlan?: () => void): Crashed {
  const legacyDir = path.join(home, '.agentboard')
  const kawaiDir = path.join(home, '.kawai')
  const legacyDb = path.join(legacyDir, 'agentboard.db')
  const db = new Database(legacyDb)
  const backup = writePreRenameBackup(db, legacyDir)
  db.close(true)
  beforePlan?.()
  const plan = planDataHomeMigration({
    legacyDir, kawaiDir, legacyEntries: fs.readdirSync(legacyDir),
    legacyBackups: fs.readdirSync(path.join(legacyDir, 'backups')), kawaiEntries: fs.readdirSync(kawaiDir),
  })
  if (!plan.ok) throw new Error(`fixture plan conflict: ${plan.conflict}`)
  const stat = fs.statSync(legacyDb)
  const record: DataHomeRecord = { version: 1, moves: plan.moves, backup, identity: { dev: stat.dev, ino: stat.ino } }
  writeRecord(path.join(kawaiDir, RECORD_NAME), record)
  for (const move of plan.moves.slice(0, k)) {
    fs.mkdirSync(path.dirname(move.to), { recursive: true })
    fs.renameSync(move.from, move.to)
  }
  return { moves: plan.moves, record: path.join(kawaiDir, RECORD_NAME), backup }
}
