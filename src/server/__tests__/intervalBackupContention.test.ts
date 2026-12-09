// Interval backups under write contention (background-interval-backups r4,
// design oracles C1 and C8). The copier waits at most `acquireBusyMs` (500 ms)
// for the read lock. A busy database fails that attempt at `acquire`, visibly
// and without moving the marker; every commit still succeeds, every published
// copy is checked and holds a gap-free committed prefix, and once the
// contention clears the next scheduled tick takes the owed backup without a
// further write.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { initDatabase, type SessionDatabase } from '../db'
import { logger } from '../logger'
import { integrityCheck, type BackupOutcome } from '../dbSafety/backups'

let dir: string
let dbPath: string
let backupsDir: string
let session: SessionDatabase | null = null
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-contention-'))
  dbPath = path.join(dir, 'kawai.db')
  backupsDir = path.join(dir, 'backups')
})
afterEach(() => {
  session?.close()
  session = null
  fs.rmSync(dir, { recursive: true, force: true })
})

async function waitFor<T>(probe: () => T | null | undefined, timeoutMs = 20_000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = probe()
    if (value !== null && value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting')
    await Bun.sleep(20)
  }
}

const childEnv = () => ({ PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? dir })
const snapshotOf = () => new Map(fs.readdirSync(backupsDir).map(name => [name, fs.readFileSync(path.join(backupsDir, name))]))
const goodIntervals = () => fs.readdirSync(backupsDir).filter(name => name.endsWith('-interval.db'))

function settingValue(file: string, key: string): unknown {
  const copy = new Database(file, { readonly: true })
  try {
    return (copy.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | null)?.value ?? null
  } finally {
    copy.close()
  }
}

// @covers: database-safety › Interval backups run one at a time, stay fresh, and end › The database is busy when an interval backup starts
test('a scheduled tick that meets a held write lock fails at acquire, and the next tick after the release takes the owed backup', async () => {
  session = initDatabase({ path: dbPath })
  const live = session
  const backups = live.backups!
  expect(await backups.snapshot('interval')).toMatchObject({ ok: true })
  live.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('owed-serving', 'v')
  const before = snapshotOf()

  const holder = Bun.spawn([process.execPath, '-e', `
    const { Database } = require('bun:sqlite')
    const db = new Database(process.argv[1])
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('BEGIN EXCLUSIVE')
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('owed-outside', 'v')").run()
    console.log('held')
    for await (const _ of console) break
    db.exec('COMMIT')
    db.close()
  `, dbPath], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: childEnv() })
  const reader = holder.stdout.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('held')
  reader.releaseLock()

  const written: Array<Record<string, unknown>> = []
  const info = spyOn(logger, 'info').mockImplementation((event: string, fields?: Record<string, unknown>) => {
    if (event === 'db_backup_written') written.push(fields ?? {})
  })
  const errorLog = spyOn(logger, 'error').mockImplementation(() => {})
  let failure: { error: string; path: string | null }
  let published: string
  try {
    backups.start(200)
    failure = await waitFor(() => backups.status().failures[0])
    // While the holder still holds: no good name, nothing left behind, earlier backups untouched.
    await waitFor(() => (backups.status().failures.length >= 2 ? true : null))
    const during = snapshotOf()
    expect([...during.keys()].filter(name => name.endsWith('.partial') || name.endsWith('.corrupt'))).toEqual([])
    expect([...during.keys()].sort()).toEqual([...before.keys()].sort())
    for (const [name, bytes] of before) expect(during.get(name)!.equals(bytes)).toBe(true)
    expect(written).toEqual([])

    holder.stdin.write('release\n')
    await holder.stdin.end()
    expect(await holder.exited).toBe(0)
    published = await waitFor(() => (written[0] ? String(written[0].path) : null))
    backups.stop()
  } finally {
    info.mockRestore()
    errorLog.mockRestore()
  }
  expect(failure.error).toMatch(/^acquire: /)
  expect(failure.path).toBeNull()
  expect(backups.status().failures.every(entry => entry.error.startsWith('acquire: '))).toBe(true)
  expect(integrityCheck(published)).toBeNull()
  expect(settingValue(published, 'owed-serving')).toBe('v')
  expect(settingValue(published, 'owed-outside')).toBe('v')
  expect(goodIntervals()).toHaveLength(2)
}, 60_000)

// @covers: database-safety › Backups are online, verified, and never fail a live commit › A backup during activity
test('an outside writer under its busy timeout loses no insert, and every published copy is a checked gap-free prefix', async () => {
  initDatabase({ path: dbPath }).close()
  const writes = 100
  const writer = Bun.spawn([process.execPath, '-e', `
    const { Database } = require('bun:sqlite')
    const db = new Database(process.argv[1])
    db.exec('PRAGMA busy_timeout = 5000')
    const insert = db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)')
    for (let i = 0; i < ${writes}; i++) insert.run('k' + i, 'v')
    db.close()
  `, dbPath], { stdout: 'pipe', stderr: 'pipe', env: childEnv() })
  session = initDatabase({ path: dbPath })
  const backups = session.backups!
  const errorLog = spyOn(logger, 'error').mockImplementation(() => {})
  const prefix = (file: string) => {
    const copy = new Database(file, { readonly: true })
    try {
      return (copy.prepare("SELECT key FROM app_settings WHERE key GLOB 'k[0-9]*'").all() as Array<{ key: string }>)
        .map(row => Number(row.key.slice(1))).sort((a, b) => a - b)
    } finally {
      copy.close()
    }
  }
  // Each published copy is checked as it lands: rotation keeps only the newest 24.
  const checked: Array<{ integrity: string | null; gapFree: boolean }> = []
  const record = (outcome: BackupOutcome) => {
    if (outcome.ok) {
      const keys = prefix(outcome.path)
      checked.push({ integrity: integrityCheck(outcome.path), gapFree: keys.every((key, i) => key === i) })
    }
    return outcome
  }
  const outcomes: BackupOutcome[] = []
  let after: BackupOutcome
  try {
    while (writer.exitCode === null && outcomes.length < 200) outcomes.push(record(await backups.snapshot('interval')))
    expect({ exit: await writer.exited, stderr: await new Response(writer.stderr).text() }).toEqual({ exit: 0, stderr: '' })
    after = record(await backups.snapshot('interval'))
  } finally {
    errorLog.mockRestore()
  }
  expect(outcomes.length).toBeGreaterThan(0)
  expect(outcomes.filter(outcome => !outcome.ok && !outcome.error.startsWith('acquire: '))).toEqual([])
  expect(checked.length).toBeGreaterThan(0)
  expect(checked.filter(entry => entry.integrity !== null || !entry.gapFree)).toEqual([])
  expect(after.ok).toBe(true)
  expect(prefix((after as { path: string }).path)).toHaveLength(writes)
  expect(fs.readdirSync(backupsDir).filter(name => name.endsWith('.partial'))).toEqual([])
}, 60_000)
