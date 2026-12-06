// snapshotWrite.ts - The synchronous write and check of one database snapshot,
// shared by `DatabaseBackups.snapshotSync` and the data-home migration's
// `pre-rename` backup (rename-agentboard-to-kawai Decision 2 step 2): the
// serialized bytes go to `<name>.partial`, are fsynced, and are renamed into
// place; the copy is then integrity-checked over a separate read-only
// connection. It imports no logger (and so no config): the migration runs
// before config.ts evaluates.
import fs from 'node:fs'
import { Database } from 'bun:sqlite'

/** Write `bytes` to `<final>.partial`, fsync, and rename to `final`. Throws on failure. */
export function writeSnapshotFileSync(final: string, bytes: Uint8Array): void {
  const partial = `${final}.partial`
  const fd = fs.openSync(partial, 'w', 0o600)
  try {
    fs.writeSync(fd, bytes)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(partial, final)
}

/** `PRAGMA integrity_check` over a separate read-only connection: null when ok, else the first problem. */
export function integrityCheck(file: string): string | null {
  let copy: Database | null = null
  try {
    copy = new Database(file, { readonly: true })
    const rows = copy.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>
    const problems = rows.map(row => row.integrity_check).filter(value => value !== 'ok')
    return rows.length === 0 ? 'no result' : problems.length > 0 ? problems.slice(0, 3).join('; ') : null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  } finally {
    copy?.close()
  }
}
