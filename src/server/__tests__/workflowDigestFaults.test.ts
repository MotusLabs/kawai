// The digest scheduler's batch faults (process-workflow-observability D5),
// through the production `start()` and its interval tick. A team's failure
// that SQLite confines to the team's savepoint (RAISE(ABORT)) rolls back that
// team alone while the others commit. A failure that rolls back the whole
// batch (RAISE(ROLLBACK)) stops the pass: no later team and no tick heartbeat
// may autocommit outside it, and no notice fires. A failed heartbeat or a
// COMMIT refused by a deferred constraint likewise keeps every team's work
// owed. In each case the next tick, once the fault is gone, writes and
// notifies every team exactly once. A throwing `onDigest` never suppresses
// the later teams' notices. Faults are triggers on a disposable schema copy.
import { afterEach, expect, spyOn, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { logger } from '../logger'
import { DigestScheduler, DIGEST_TICK_MS } from '../metrics/workflow/digestScheduler'
import { WorkflowSettingsStore } from '../metrics/workflow/settings'
import { DAY, MIN, stubContent } from './helpers/digestHarness'
import { schemaCopy } from './schemaDb'

const TEAMS = ['A', 'B', 'C']
const T0 = Date.parse('2026-01-01T08:00:00Z') // the default digest is due at 09:00 UTC
const NINE = T0 + 60 * MIN

const spies: Array<{ mockRestore: () => void }> = []
let db: Database | undefined
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
  db?.close()
  db = undefined
})

/** A scheduler started through `start()`; its interval tick is captured, not scheduled. */
function started(at: number, database: Database, onDigest?: (team: string) => void) {
  const timers: Array<() => void> = []
  const interval = spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
    expect(ms).toBe(DIGEST_TICK_MS)
    timers.push(fn)
    return { unref() {} } as unknown as ReturnType<typeof setInterval>
  }) as typeof setInterval)
  const clear = spyOn(globalThis, 'clearInterval').mockImplementation((() => {}) as typeof clearInterval)
  spies.push(interval, clear)
  const clock = { now: at }
  const composed: string[] = []
  const notified: Array<{ team: string; inTransaction: boolean; digests: number }> = []
  const scheduler = new DigestScheduler({
    db: database, settings: new WorkflowSettingsStore(database, () => clock.now), teams: () => TEAMS, now: () => clock.now,
    compose: (team, _d, due) => { composed.push(team); return stubContent(due) },
    onDigest: team => {
      notified.push({ team, inTransaction: database.inTransaction, digests: count(database, 'process_digests', team) })
      onDigest?.(team)
    },
  })
  scheduler.start()
  expect(timers).toHaveLength(1)
  const tick = (now: number) => { clock.now = now; timers[0]!() }
  return { scheduler, tick, composed, notified, clock }
}

function count(database: Database, table: string, team: string): number {
  return (database.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE team_id = ?`).get(team) as { n: number }).n
}

function warnings() {
  const warn = spyOn(logger, 'warn')
  spies.push(warn)
  return () => warn.mock.calls.map((call): { event: string; teamId?: string; phase?: string; error?: string } =>
    ({ event: call[0], ...(call[1] as object) }))
}

/** Every team's progress: digests, misses, cursor, pending spans; and the heartbeat. */
function progress(scheduler: DigestScheduler, database: Database) {
  return {
    heartbeat: scheduler.store.state('heartbeat'),
    teams: TEAMS.map(team => ({
      team, digests: count(database, 'process_digests', team), misses: count(database, 'process_digest_misses', team),
      cursor: scheduler.store.state(`cursor:${team}`), pending: scheduler.store.state(`pending:${team}`),
    })),
  }
}

const faultOnB = (raise: 'ABORT' | 'ROLLBACK') => `CREATE TRIGGER fault_b BEFORE INSERT ON process_digests
  WHEN NEW.team_id = 'B' BEGIN SELECT RAISE(${raise}, 'fault on B'); END`

test('a tick where B fails inside its savepoint (ABORT) commits A and C, keeps B owed, and notifies A and C', () => {
  db = schemaCopy()
  const read = warnings()
  const s = started(T0, db)
  db.run(faultOnB('ABORT'))
  s.tick(NINE)
  expect(progress(s.scheduler, db)).toEqual({ heartbeat: String(NINE), teams: [
    { team: 'A', digests: 1, misses: 0, cursor: String(NINE), pending: null },
    { team: 'B', digests: 0, misses: 0, cursor: String(T0), pending: null },
    { team: 'C', digests: 1, misses: 0, cursor: String(NINE), pending: null },
  ] })
  expect(s.notified).toEqual([{ team: 'A', inTransaction: false, digests: 1 }, { team: 'C', inTransaction: false, digests: 1 }])
  expect(read().filter(w => w.event === 'process_digest_failed').map(w => w.teamId)).toEqual(['B'])
  db.run('DROP TRIGGER fault_b')
  s.tick(NINE + MIN)
  expect(s.notified.map(n => n.team)).toEqual(['A', 'C', 'B'])
  expect(TEAMS.map(team => count(db!, 'process_digests', team))).toEqual([1, 1, 1])
})

test('a tick where B rolls back the whole batch (ROLLBACK) stops before C and the heartbeat; the next tick writes and notifies all three once', () => {
  db = schemaCopy()
  const read = warnings()
  const s = started(T0, db)
  const before = progress(s.scheduler, db)
  expect(before.heartbeat).toBe(String(T0))
  db.run(faultOnB('ROLLBACK'))
  s.composed.length = 0
  s.tick(NINE)
  expect(db.inTransaction).toBe(false)
  // A's rolled-back digest stays rolled back, C never ran, and the heartbeat did not move.
  expect(progress(s.scheduler, db)).toEqual(before)
  expect(s.composed).toEqual(['A', 'B'])
  expect(s.notified).toEqual([])
  expect(read().filter(w => w.event === 'process_digest_scheduler_failed').map(w => w.phase)).toEqual(['tick'])

  db.run('DROP TRIGGER fault_b')
  s.tick(NINE + MIN)
  expect(progress(s.scheduler, db)).toEqual({ heartbeat: String(NINE + MIN), teams: TEAMS.map(team => (
    { team, digests: 1, misses: 0, cursor: String(NINE + MIN), pending: null })) })
  expect(s.notified).toEqual(TEAMS.map(team => ({ team, inTransaction: false, digests: 1 })))
})

test('a startup whose run of B rolls back the whole batch keeps the downtime record, every pending span, and no catch-up; the next tick catches all three up once', () => {
  db = schemaCopy()
  const first = started(T0 - MIN, db)
  first.clock.now = T0
  first.scheduler.stop()
  for (const spy of spies.splice(0)) spy.mockRestore()
  db.run(faultOnB('ROLLBACK'))
  const read = warnings()
  const restart = T0 + 2 * DAY + 2 * 60 * MIN // Jan 3 10:00 UTC
  const s = started(restart, db)
  const span = JSON.stringify([[T0, restart]])
  // The downtime transaction committed its heartbeat and spans; no team's run survived the rolled-back batch.
  expect(progress(s.scheduler, db)).toEqual({ heartbeat: String(restart), teams: TEAMS.map(team => (
    { team, digests: 0, misses: 0, cursor: String(T0 - MIN), pending: span })) })
  expect(s.composed).toEqual(['A', 'B'])
  expect(s.notified).toEqual([])
  expect(read().filter(w => w.event === 'process_digest_scheduler_failed').map(w => w.phase)).toEqual(['startup'])

  db.run('DROP TRIGGER fault_b')
  s.tick(restart + MIN)
  // Latest-only catch-up (Jan 3) and one miss naming Jan 1 and Jan 2, for each team, once.
  expect(progress(s.scheduler, db)).toEqual({ heartbeat: String(restart + MIN), teams: TEAMS.map(team => (
    { team, digests: 1, misses: 1, cursor: String(restart + MIN), pending: '[]' })) })
  for (const team of TEAMS) {
    expect(db.prepare('SELECT local_date AS date, kind FROM process_digests WHERE team_id = ?').all(team)).toEqual([{ date: '2026-01-03', kind: 'catch-up' }])
    expect(JSON.parse((db.prepare('SELECT skipped_dates_json AS s FROM process_digest_misses WHERE team_id = ?').get(team) as { s: string }).s))
      .toEqual(['2026-01-01', '2026-01-02'])
  }
  expect(s.notified).toEqual(TEAMS.map(team => ({ team, inTransaction: false, digests: 1 })))
})

/** A tick whose batch fails at its end (`install`): nothing commits and no team is notified; after `remove`, the next tick writes and notifies each once. */
function failsAtTheEnd(install: string[], remove: string[]) {
  db = schemaCopy()
  const read = warnings()
  const s = started(T0, db)
  const before = progress(s.scheduler, db)
  for (const sql of install) db.run(sql)
  s.tick(NINE)
  expect(db.inTransaction).toBe(false)
  expect(s.composed).toEqual(TEAMS)
  expect(progress(s.scheduler, db)).toEqual(before)
  expect(s.notified).toEqual([])
  expect(read().filter(w => w.event === 'process_digest_scheduler_failed').map(w => w.phase)).toEqual(['tick'])

  for (const sql of remove) db.run(sql)
  s.tick(NINE + MIN)
  expect(progress(s.scheduler, db)).toEqual({ heartbeat: String(NINE + MIN), teams: TEAMS.map(team => (
    { team, digests: 1, misses: 0, cursor: String(NINE + MIN), pending: null })) })
  expect(s.notified).toEqual(TEAMS.map(team => ({ team, inTransaction: false, digests: 1 })))
}

test('when the tick heartbeat write fails, the tick commits nothing and notifies no team; the next tick writes and notifies each once', () => {
  failsAtTheEnd([`CREATE TRIGGER fault_beat BEFORE UPDATE ON process_workflow_state
    WHEN NEW.key = 'heartbeat' BEGIN SELECT RAISE(ABORT, 'heartbeat fault'); END`], ['DROP TRIGGER fault_beat'])
})

test('when COMMIT fails on a deferred foreign key, the tick commits nothing and notifies no team; the next tick writes and notifies each once', () => {
  failsAtTheEnd([
    'PRAGMA foreign_keys = ON',
    'CREATE TABLE fault_parent (id INTEGER PRIMARY KEY)',
    'CREATE TABLE fault_child (parent INTEGER REFERENCES fault_parent(id) DEFERRABLE INITIALLY DEFERRED)',
    `CREATE TRIGGER fault_commit AFTER INSERT ON process_digests WHEN NEW.team_id = 'C'
      BEGIN INSERT INTO fault_child (parent) VALUES (42); END`,
  ], ['DROP TRIGGER fault_commit'])
})

test('an onDigest that throws for the first team still lets every later team be notified once', () => {
  db = schemaCopy()
  const read = warnings()
  const s = started(T0, db, team => { if (team === 'A') throw new Error('notice failed') })
  s.tick(NINE)
  expect(s.notified).toEqual(TEAMS.map(team => ({ team, inTransaction: false, digests: 1 })))
  expect(read().filter(w => w.event === 'process_digest_failed')).toEqual([{ event: 'process_digest_failed', teamId: 'A', error: 'notice failed' }])
  expect(progress(s.scheduler, db).heartbeat).toBe(String(NINE))
})
