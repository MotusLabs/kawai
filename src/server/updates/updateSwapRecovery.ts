// updateSwapRecovery.ts - The swap's intent record and the settling of a
// previous run's leftovers (rename-agentboard-to-kawai invariant I5,
// note-60201bc3). Before moving anything, a swap writes `.update-pending` in
// the install root, naming its live paths and the ones that did not exist
// yet; once every path is placed it renames the record to `.update-swapped`,
// deletes the aside copies, then the record. So at the start of the next run:
//
// - `.update-swapped`: the swap completed; leftover asides are stale copies of
//   the old install and are deleted with the record. An unreadable record
//   refuses the run with the asides, live paths, and record kept.
// - `.update-pending`: the swap was interrupted, or its rollback could not put
//   every original back. Each kept original returns to its live path and each
//   fresh placement is removed, so the old install is back before anything
//   changes. An unreadable record, or any undo that fails, refuses the run
//   with nothing deleted.
// - no record (an aside left by an older updater): an aside whose live path is
//   missing is put back; an aside beside a live path is kept and the run is
//   refused, naming it, since nothing says which copy is the original.
//
// No aside is ever deleted unless the record says the swap completed.

import fs from 'node:fs'
import path from 'node:path'
import { UpdateError } from './updateErrors'

export const SWAP_PENDING = '.update-pending'
export const SWAP_DONE = '.update-swapped'

export interface SwapRecord {
  livePaths: string[]
  /** Live paths that did not exist before the swap: their undo is removal. */
  fresh: string[]
}

/** Where a live path's original waits while the swap runs. */
export function asidePath(live: string): string {
  return `${live}.update-aside`
}

/** Write the record atomically (temp file, then rename). */
export function writeSwapRecord(root: string, name: string, record: SwapRecord): void {
  const target = path.join(root, name)
  const temp = `${target}.tmp`
  fs.mkdirSync(root, { recursive: true })
  try {
    fs.writeFileSync(temp, JSON.stringify(record))
    fs.renameSync(temp, target)
  } catch (cause) {
    fs.rmSync(temp, { force: true })
    throw cause
  }
}

function readSwapRecord(file: string): SwapRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SwapRecord>
    const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string')
    return strings(parsed.livePaths) && strings(parsed.fresh) ? { livePaths: parsed.livePaths, fresh: parsed.fresh } : null
  } catch {
    return null
  }
}

function refuse(root: string, why: string): UpdateError {
  return new UpdateError(
    'ERR_UPDATE_SWAP_FAILED',
    `A previous update of ${root} left its install unsettled and it could not be settled (${why}). Nothing was changed; the kept originals are still in place.`,
  )
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Settle a previous run's leftovers before a new swap touches `livePaths`. */
export function recoverInterruptedSwap(root: string, livePaths: readonly string[]): void {
  const done = path.join(root, SWAP_DONE)
  const pending = path.join(root, SWAP_PENDING)
  fs.rmSync(`${pending}.tmp`, { force: true })

  if (fs.existsSync(done)) {
    const record = readSwapRecord(done)
    if (record === null) throw refuse(root, `the record ${done} is unreadable`)
    for (const relative of new Set([...record.livePaths, ...livePaths])) {
      fs.rmSync(asidePath(path.join(root, relative)), { recursive: true, force: true })
    }
    fs.rmSync(done, { force: true })
    return
  }

  if (fs.existsSync(pending)) {
    const record = readSwapRecord(pending)
    if (record === null) throw refuse(root, `the record ${pending} is unreadable`)
    const problems: string[] = []
    for (const relative of [...record.livePaths].reverse()) {
      const live = path.join(root, relative)
      const aside = asidePath(live)
      try {
        if (fs.existsSync(aside)) {
          fs.rmSync(live, { recursive: true, force: true })
          fs.renameSync(aside, live)
        } else if (record.fresh.includes(relative)) {
          fs.rmSync(live, { recursive: true, force: true })
        }
      } catch (cause) {
        problems.push(`${live}: ${message(cause)}${fs.existsSync(aside) ? ` (the original is kept at ${aside})` : ''}`)
      }
    }
    if (problems.length > 0) throw refuse(root, problems.join('; '))
    fs.rmSync(pending, { force: true })
    return
  }

  const ambiguous: string[] = []
  for (const relative of livePaths) {
    const live = path.join(root, relative)
    const aside = asidePath(live)
    if (!fs.existsSync(aside)) continue
    if (fs.existsSync(live)) {
      ambiguous.push(aside)
      continue
    }
    try {
      fs.renameSync(aside, live)
    } catch (cause) {
      throw refuse(root, `${live}: ${message(cause)} (the original is kept at ${aside})`)
    }
  }
  if (ambiguous.length > 0) {
    throw refuse(root, `${ambiguous.join(', ')} sit beside their live paths with no record of which is the original; inspect and remove them`)
  }
}
