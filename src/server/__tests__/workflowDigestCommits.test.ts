// The digest scheduler's commit count (process-workflow-observability D5): a
// tick writes every known team's cursor and the heartbeat in one commit, not
// one commit per team. Each commit costs fsyncs in rollback-journal mode, and
// a live database with 637 known teams spent 18-20 s of event loop a minute
// on the per-team commits. A team's failure still rolls back only its own
// writes (workflowDigestRecovery.test.ts), and `onDigest` fires after the
// commit, only for the teams that wrote.
import { afterEach, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { DigestScheduler } from '../metrics/workflow/digestScheduler'
import { WorkflowSettingsStore } from '../metrics/workflow/settings'
import { DAY, stubContent } from './helpers/digestHarness'
import { schemaCopy } from './schemaDb'

let db: Database | undefined
afterEach(() => { db?.close(); db = undefined })

/** A view of `target` that counts commits: outermost transactions, and statements run outside any transaction (autocommit). */
function counting(target: Database): { db: Database; commits: () => number } {
  let commits = 0
  const statement = (inner: object) => new Proxy(inner, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver)
      if (typeof value !== 'function') return value
      if (property !== 'run') return value.bind(object)
      return (...args: unknown[]) => {
        if (!target.inTransaction) commits++
        return value.apply(object, args)
      }
    },
  })
  const proxy = new Proxy(target, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver)
      if (typeof value !== 'function') return value
      if (property === 'prepare' || property === 'query') return (...args: unknown[]) => statement(value.apply(object, args))
      if (property === 'transaction') {
        return (body: (...a: unknown[]) => unknown) => {
          const wrapped = value.call(object, body) as (...a: unknown[]) => unknown
          return (...args: unknown[]) => {
            if (!target.inTransaction) commits++
            return wrapped(...args)
          }
        }
      }
      return value.bind(object)
    },
  })
  return { db: proxy, commits: () => commits }
}

const TEAMS = Array.from({ length: 50 }, (_, index) => `/repo/.worktrees/team-${index}`)
const START = Date.parse('2026-03-02T06:00:00Z')

test('a tick over fifty known teams commits once; startup commits its downtime record and its runs, twice', () => {
  db = schemaCopy()
  const tap = counting(db)
  let now = START
  const scheduler = new DigestScheduler({
    db: tap.db, settings: new WorkflowSettingsStore(tap.db, () => now), teams: () => TEAMS, now: () => now, compose: (_t, _d, at) => stubContent(at),
  })
  scheduler.startup()
  expect(tap.commits()).toBe(2)

  const before = tap.commits()
  now = START + 60_000
  scheduler.tick()
  expect(tap.commits() - before).toBe(1)
  // Every team's cursor and the heartbeat moved in that one commit.
  for (const team of TEAMS) expect(scheduler.store.state(`cursor:${team}`)).toBe(String(now))
  expect(scheduler.store.state('heartbeat')).toBe(String(now))
})

test('onDigest fires after the tick commits, once for each team that wrote a digest and for no other', () => {
  db = schemaCopy()
  const target = db
  let now = START
  const notified: Array<{ team: string; inTransaction: boolean; digests: number }> = []
  // The first five teams' digest is due at 09:00 UTC, the rest at 23:00 UTC (the scheduler reads settings through `get` alone).
  const stored = new WorkflowSettingsStore(target, () => now)
  const late = new Set(TEAMS.slice(5))
  const settings = { get: (team: string) => ({ ...stored.get(team), localTime: late.has(team) ? '23:00' : '09:00', timeZone: 'UTC' }) }
  const scheduler = new DigestScheduler({
    db: target, settings: settings as unknown as WorkflowSettingsStore, teams: () => TEAMS, now: () => now, compose: (_t, _d, at) => stubContent(at),
    onDigest: team => notified.push({
      team, inTransaction: target.inTransaction,
      digests: (target.prepare('SELECT COUNT(*) AS n FROM process_digests WHERE team_id = ?').get(team) as { n: number }).n,
    }),
  })
  scheduler.startup()
  expect(notified).toEqual([])
  now = START + DAY / 8 * 3 + 60_000 // 15:01 UTC: 09:00 UTC has passed, 23:00 has not
  scheduler.tick()
  expect(notified.map(entry => entry.team)).toEqual(TEAMS.slice(0, 5))
  for (const entry of notified) expect(entry).toMatchObject({ inTransaction: false, digests: 1 })
})
