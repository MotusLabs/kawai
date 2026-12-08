// dataHomeApply.ts - The data-home migration's intent record, its moves and
// their undo, and the startup reconciliation of an interrupted run
// (rename-agentboard-to-kawai Decision 2 steps 4–6, rows H9–H15). The record
// (`~/.kawai/.data-home-migration.json`: the planned moves, the `pre-rename`
// backup path, and the legacy database's (dev, ino)) is written through a
// temp file, fsync, rename, and directory fsync before the first move, and
// removed after the last. A move counts as done once its rename took effect,
// even if a directory fsync after it then fails: the undo puts it back too.
// Nothing here deletes a data entry; the record is the only file removed.
// Imports no logger (the resolver runs before config.ts evaluates).
import fs from 'node:fs'
import path from 'node:path'
import type { PlannedMove } from '../dataHome'

export interface DataHomeRecord {
  version: 1
  moves: PlannedMove[]
  backup: string
  identity: { dev: number; ino: number }
}

/** The filesystem steps the migration takes; tests inject failures. */
export interface MoveOps {
  rename(from: string, to: string): void
  fsyncDir(dir: string): void
}

export const realMoveOps: MoveOps = {
  rename: (from, to) => fs.renameSync(from, to),
  fsyncDir: (dir) => {
    const fd = fs.openSync(dir, 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  },
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Write the record atomically: temp file, fsync, rename, directory fsync. */
export function writeRecord(file: string, record: DataHomeRecord, ops: MoveOps = realMoveOps): void {
  const temp = `${file}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const fd = fs.openSync(temp, 'w', 0o600)
  try {
    fs.writeSync(fd, JSON.stringify(record))
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  ops.rename(temp, file)
  ops.fsyncDir(path.dirname(file))
}

export type RecordRead = { kind: 'absent' } | { kind: 'valid'; record: DataHomeRecord } | { kind: 'unparseable'; why: string }

const isMove = (value: unknown): value is PlannedMove =>
  typeof value === 'object' && value !== null && typeof (value as PlannedMove).from === 'string' && typeof (value as PlannedMove).to === 'string'

export function readRecord(file: string): RecordRead {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' }
    return { kind: 'unparseable', why: errorText(error) }
  }
  try {
    const parsed = JSON.parse(text) as Partial<DataHomeRecord>
    const identity = parsed.identity
    if (
      parsed.version !== 1 || !Array.isArray(parsed.moves) || !parsed.moves.every(isMove) || typeof parsed.backup !== 'string' ||
      typeof identity !== 'object' || identity === null || !Number.isFinite(identity.dev) || !Number.isFinite(identity.ino)
    ) {
      return { kind: 'unparseable', why: 'not a migration record' }
    }
    return { kind: 'valid', record: parsed as DataHomeRecord }
  } catch (error) {
    return { kind: 'unparseable', why: errorText(error) }
  }
}

export function removeRecord(file: string, ops: MoveOps = realMoveOps): void {
  fs.rmSync(file, { force: true })
  ops.fsyncDir(path.dirname(file))
}

export interface Stray extends PlannedMove {
  error: string
}

export type ApplyResult =
  | { ok: true }
  | { ok: false; failed: PlannedMove; cause: string; strays: Stray[] }

/**
 * Rename in plan order; a move is done once its rename took effect and both
 * directories are fsynced. On a failure every move that took effect is put
 * back in reverse; a move whose undo fails is a stray, left where it is.
 */
export function applyMoves(moves: readonly PlannedMove[], ops: MoveOps = realMoveOps): ApplyResult {
  const done: PlannedMove[] = []
  for (const move of moves) {
    try {
      fs.mkdirSync(path.dirname(move.to), { recursive: true, mode: 0o700 })
      ops.rename(move.from, move.to)
    } catch (error) {
      return { ok: false, failed: move, cause: errorText(error), strays: undoMoves(done, ops) }
    }
    // The rename took effect: from here on the undo must cover it.
    done.push(move)
    try {
      ops.fsyncDir(path.dirname(move.from))
      ops.fsyncDir(path.dirname(move.to))
    } catch (error) {
      return { ok: false, failed: move, cause: `fsync after the rename: ${errorText(error)}`, strays: undoMoves(done, ops) }
    }
  }
  return { ok: true }
}

/** Put `done` back in reverse; the moves whose undo failed. */
export function undoMoves(done: readonly PlannedMove[], ops: MoveOps = realMoveOps): Stray[] {
  const strays: Stray[] = []
  for (const move of [...done].reverse()) {
    try {
      ops.rename(move.to, move.from)
    } catch (error) {
      strays.push({ ...move, error: errorText(error) })
      continue
    }
    try {
      ops.fsyncDir(path.dirname(move.to))
      ops.fsyncDir(path.dirname(move.from))
    } catch {
      // The entry is back at its source; a late fsync failure does not undo that.
    }
  }
  return strays
}

const exists = (file: string): boolean => fs.existsSync(file)

/**
 * Where the journal a plan moves with the database sits: `none-recorded`
 * when the plan moves none, else at its legacy path only (`legacy`), at its
 * destination only, at both, or at neither (`missing`).
 */
export type JournalPlace = 'none-recorded' | 'legacy' | 'destination' | 'both' | 'missing'

export function recordedJournalPlace(moves: readonly PlannedMove[], legacyDb: string): JournalPlace {
  const journal = moves.find((move) => move.from === `${legacyDb}-journal`)
  if (journal === undefined) return 'none-recorded'
  const atLegacy = exists(journal.from)
  const atDestination = exists(journal.to)
  if (atLegacy) return atDestination ? 'both' : 'legacy'
  return atDestination ? 'destination' : 'missing'
}

/**
 * Rule J (the 3.1 binding, note-ea8e2e6c): the legacy database may be served,
 * or backed up again, only with the journal the plan moves with it back at
 * its legacy path alone. A journal elsewhere, at both paths, or at neither
 * cannot be shown complete, and the caller refuses instead.
 */
export function journalAllowsLegacy(place: JournalPlace): boolean {
  return place === 'none-recorded' || place === 'legacy'
}

/**
 * The record without its journal move, once that journal is back at its
 * legacy path alone: nothing about it is left to undo, and the next open of
 * the legacy database replays and may remove it (note-1789ceba). Null when
 * the record moves no journal or the journal is not settled there.
 */
export function withoutSettledJournal(record: DataHomeRecord, legacyDb: string): DataHomeRecord | null {
  if (recordedJournalPlace(record.moves, legacyDb) !== 'legacy') return null
  return { ...record, moves: record.moves.filter((move) => move.from !== `${legacyDb}-journal`) }
}

/** Whether the legacy database, and the journal the plan moved with it, are back in place (H10 vs H11). */
export function legacyDatabaseInPlace(moves: readonly PlannedMove[], legacyDb: string): boolean {
  return exists(legacyDb) && journalAllowsLegacy(recordedJournalPlace(moves, legacyDb))
}

/** H12's proof that the interrupted run finished: identity, legacy gone, every move at its destination. */
export function placementComplete(record: DataHomeRecord, kawaiDb: string, legacyDb: string): boolean {
  let stat: fs.Stats
  try {
    stat = fs.statSync(kawaiDb)
  } catch {
    return false
  }
  if (stat.dev !== record.identity.dev || stat.ino !== record.identity.ino) return false
  if (exists(legacyDb)) return false
  return record.moves.every((move) => exists(move.to) && !exists(move.from))
}

/** The recorded moves whose destination exists. */
export function movedEntries(record: DataHomeRecord): PlannedMove[] {
  return record.moves.filter((move) => exists(move.to))
}

/**
 * H13's inverse moves: each recorded move whose destination exists and
 * source is absent goes back; an entry at both paths is left and reported.
 */
export function rollBackRecorded(record: DataHomeRecord, ops: MoveOps = realMoveOps): { strays: Stray[]; bothPaths: PlannedMove[] } {
  const bothPaths: PlannedMove[] = []
  const back: PlannedMove[] = []
  for (const move of record.moves) {
    if (!exists(move.to)) continue
    if (exists(move.from)) bothPaths.push(move)
    else back.push(move)
  }
  return { strays: undoMoves(back, ops), bothPaths }
}
