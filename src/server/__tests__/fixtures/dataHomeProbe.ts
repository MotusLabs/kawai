// dataHomeProbe.ts - One server start for the data-home composition tests
// (rename-agentboard-to-kawai Decision 2, tasks 3.5 and 3.7). A child process
// with the parent's disposable HOME and database-path variables runs the
// production order: `start` calls the real `startServer` (used only where it
// must refuse before any effect); `open` loads the startup module bootstrap
// imports first, then the real `config.ts` and `db.ts`, opens the database
// with `initDatabase` as `startServer` does, and prints one JSON line of what
// each chose. `PROBE_FAIL_MIGRATION=1` swaps in a migration that throws (W12).
// `PROBE_FAULTS` (a `faultyOps` JSON) resolves the home with failing moves
// first, as the startup module would (H10). `PROBE_LOG=1` then opens the real
// logger's file as `startServer` does after its refusal check, logs
// `probe_logged`, and reports whether the file opened (task 3.7).
import type { Migration } from '../../dbSafety/migrations'

const mode = process.argv[2] as 'open' | 'start'

if (mode === 'start') {
  const { startServer } = await import('../../bootstrap')
  startServer()
  console.log(`PROBE ${JSON.stringify({ started: true })}`)
  process.exit(0)
}

if (process.env.PROBE_FAULTS) {
  const { resolveDataHome } = await import('../../dbSafety/dataHomeResolve')
  const { faultyOps } = await import('../helpers/dataHomeFixture')
  resolveDataHome({ ops: faultyOps(JSON.parse(process.env.PROBE_FAULTS)) })
}
await import('../../dbSafety/dataHomeStartup')
const { currentDataHome } = await import('../../dbSafety/dataHomeResolve')
const home = currentDataHome()!
const out: Record<string, unknown> = {
  row: home.row, mode: home.mode, dir: home.dir, legacy: home.legacy, dbPath: home.dbPath,
  notes: home.notes, refusal: home.refusal, unknown: home.passive.unknown,
}
if (home.refusal === null) {
  const { config } = await import('../../config')
  const { initDatabase, resolveDataDir } = await import('../../db')
  out.logFile = config.logFile
  out.pidFile = config.tmuxServerPidFile
  out.dataDir = resolveDataDir()
  const failing: Migration[] = [{ version: 1, name: 'probe-fails', up: () => { throw new Error('probe migration fails') } }]
  try {
    const db = initDatabase(process.env.PROBE_FAIL_MIGRATION === '1' ? { migrations: failing } : {})
    out.opened = { ok: true }
    db.close()
  } catch (error) {
    out.opened = { ok: false, kind: (error as Error).constructor.name, message: (error as Error).message }
  }
  if (process.env.PROBE_LOG === '1') {
    const { logger, openLogFile, flushLogger, logFileOpen } = await import('../../logger')
    openLogFile()
    logger.info('probe_logged')
    flushLogger()
    out.logOpen = logFileOpen()
  }
}
// Marked: the logger shares stdout.
console.log(`PROBE ${JSON.stringify(out)}`)
