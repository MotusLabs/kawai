// dataHome.ts - Where Kawai keeps its data (rename-agentboard-to-kawai
// Decision 2). The mode comes first: a non-blank `KAWAI_DB_PATH` (or its
// legacy name, read through env.ts and then trimmed, the database
// setting alone) is explicit mode, which keeps today's `initDatabase`
// behaviour at that target and runs no migration step. Anything else is
// default mode: `~/.kawai/kawai.db`, after a one-time move of a legacy
// `~/.agentboard` home (dbSafety/dataHomeApply.ts, under the guard and lock
// of dbSafety/dataHomeGuard.ts). This file holds the pure parts — the mode,
// the read-only passive home `P`, the migration plan — and the memoized
// resolver that composes them. Nothing it imports reaches the logger or
// config.ts: the resolver settles the home before config.ts evaluates
// (dbSafety/dataHomeStartup.ts is bootstrap's first import).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readEnv } from './env'
import { parseBackupFile } from './dbSafety/backupFiles'

export const KAWAI_DIR_NAME = '.kawai'
export const LEGACY_DIR_NAME = '.agentboard'
export const KAWAI_STEM = 'kawai'
export const LEGACY_STEM = 'agentboard'
/** The intent record of a migration in progress, under `~/.kawai`. */
export const RECORD_NAME = '.data-home-migration.json'

type Env = Record<string, string | undefined>

/** The database setting's mode: explicit when `readEnv('DB_PATH')` is non-blank after trimming. */
export type DataHomeMode =
  | { kind: 'explicit'; /** The trimmed setting: `:memory:` or a path as given. */ value: string }
  | { kind: 'default' }

export function selectDataHomeMode(env: Env = process.env): DataHomeMode {
  // readEnv keeps its raw first-non-empty semantics (E6/E7); only this
  // setting is trimmed afterwards, so a whitespace-only new value is default
  // mode and never falls through to the legacy name (W10, W10b).
  const value = readEnv('DB_PATH', env)?.trim() ?? ''
  return value ? { kind: 'explicit', value } : { kind: 'default' }
}

/** The two home directories under `homeDir`. */
export function homeDirs(homeDir: string): { kawai: string; legacy: string } {
  return { kawai: path.join(homeDir, KAWAI_DIR_NAME), legacy: path.join(homeDir, LEGACY_DIR_NAME) }
}

export function defaultHomeDir(env: Env = process.env): string {
  return env.HOME || env.USERPROFILE || os.homedir()
}

/** The read-only passive home `P`: names the log, the pid file, and `:memory:`'s sibling stores. */
export interface PassiveHome {
  dir: string
  /** True when `P` is the legacy home, which keeps its legacy file names. */
  legacy: boolean
  /** The presence checks could not be read; `P` fell back to `~/.kawai`. */
  unknown: boolean
}

type Exists = (file: string) => boolean

/** Presence that throws on anything but "not there", so an unreadable check is told apart. */
function strictExists(file: string): boolean {
  try {
    fs.statSync(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return false
    throw error
  }
}

/**
 * `P`: `~/.kawai` when `~/.kawai/kawai.db` exists; else `~/.agentboard` when
 * `~/.agentboard/agentboard.db` exists; else `~/.kawai`. Unreadable presence
 * checks give `~/.kawai`, reported as unknown. Read-only: it never migrates.
 */
export function passiveHome(homeDir: string, exists: Exists = strictExists): PassiveHome {
  const { kawai, legacy } = homeDirs(homeDir)
  try {
    if (exists(path.join(kawai, `${KAWAI_STEM}.db`))) return { dir: kawai, legacy: false, unknown: false }
    if (exists(path.join(legacy, `${LEGACY_STEM}.db`))) return { dir: legacy, legacy: true, unknown: false }
    return { dir: kawai, legacy: false, unknown: false }
  } catch {
    return { dir: kawai, legacy: false, unknown: true }
  }
}

/** The file names a home directory uses: the legacy home keeps its legacy names. */
export function homeFileNames(legacy: boolean): { db: string; log: string } {
  const stem = legacy ? LEGACY_STEM : KAWAI_STEM
  return { db: `${stem}.db`, log: `${stem}.log` }
}

/** What the planner reads: entry names, never contents. */
export interface MigrationListing {
  legacyDir: string
  kawaiDir: string
  /** Top-level names in `~/.agentboard`. */
  legacyEntries: readonly string[]
  /** Names inside `~/.agentboard/backups` (empty when absent). */
  legacyBackups: readonly string[]
  /** Top-level names already in `~/.kawai`. */
  kawaiEntries: readonly string[]
}

export interface PlannedMove {
  from: string
  to: string
}

export type MigrationPlan =
  | { ok: true; moves: PlannedMove[] }
  | { ok: false; /** The destination that already exists (H7). */ conflict: string }

/** Entries that move as they are named. */
const SIBLINGS = ['chat-wire', 'chat-workers', 'chat-tasks', 'chat-images', 'tmux-server.pid', 'tls-cert.pem', 'tls-key.pem'] as const

/**
 * The migration's moves, from a fixed allowlist (Decision 2 step 3): the log
 * and its rotations, the sibling stores and files, `backups/` as a directory
 * and then each backup under the `agentboard` stem renamed to the `kawai`
 * stem, and last the journal then the database. `app/`, `bin/`,
 * `launchd.*.log`, unrecognized backups and unknown entries stay. A
 * destination that already exists aborts the plan (H7).
 */
export function planDataHomeMigration(listing: MigrationListing): MigrationPlan {
  const { legacyDir, kawaiDir } = listing
  const legacy = new Set(listing.legacyEntries)
  const moves: PlannedMove[] = []
  const add = (fromName: string, toName: string) => {
    moves.push({ from: path.join(legacyDir, fromName), to: path.join(kawaiDir, toName) })
  }

  const logs = [...legacy].filter((name) => name === `${LEGACY_STEM}.log` || name.startsWith(`${LEGACY_STEM}.log.`)).sort()
  for (const name of logs) add(name, `${KAWAI_STEM}${name.slice(LEGACY_STEM.length)}`)
  for (const name of SIBLINGS) if (legacy.has(name)) add(name, name)

  const topLevel = new Set(moves.map((move) => path.basename(move.to)))
  const backupRenames: PlannedMove[] = []
  if (legacy.has('backups')) {
    add('backups', 'backups')
    topLevel.add('backups')
    const inside = new Set(listing.legacyBackups)
    const movedDir = path.join(kawaiDir, 'backups')
    for (const name of [...inside].sort()) {
      if (parseBackupFile(LEGACY_STEM, name) === null) continue
      const renamed = `${KAWAI_STEM}${name.slice(LEGACY_STEM.length)}`
      if (inside.has(renamed)) return { ok: false, conflict: path.join(movedDir, renamed) }
      backupRenames.push({ from: path.join(movedDir, name), to: path.join(movedDir, renamed) })
    }
  }
  moves.push(...backupRenames)

  for (const [from, to] of [[`${LEGACY_STEM}.db-journal`, `${KAWAI_STEM}.db-journal`], [`${LEGACY_STEM}.db`, `${KAWAI_STEM}.db`]] as const) {
    if (legacy.has(from)) {
      add(from, to)
      topLevel.add(to)
    }
  }

  const existing = new Set(listing.kawaiEntries)
  for (const name of topLevel) {
    if (existing.has(name)) return { ok: false, conflict: path.join(kawaiDir, name) }
  }
  return { ok: true, moves }
}
