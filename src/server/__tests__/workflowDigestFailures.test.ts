// The digest scheduler's own failures never escape (process-workflow-
// observability D5): a startup whose team list throws leaves the heartbeat
// where it was, so the downtime is still owed; the interval timer's tick on a
// database that was closed underneath it (a manager never shut down) is
// logged, not thrown; and a stop on a closed database is logged too.
import { afterEach, expect, spyOn, test } from 'bun:test'
import { logger } from '../logger'
import { DigestScheduler, DIGEST_TICK_MS } from '../metrics/workflow/digestScheduler'
import { WorkflowSettingsStore } from '../metrics/workflow/settings'
import { HOUR, stubContent } from './helpers/digestHarness'
import { schemaCopy } from './schemaDb'

const T0 = Date.parse('2026-01-01T08:00:00Z')
const spies: Array<{ mockRestore: () => void }> = []
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore() })

function scheduler(teams: () => string[], now: () => number) {
  const db = schemaCopy()
  const settings = new WorkflowSettingsStore(db, now)
  return { db, scheduler: new DigestScheduler({ db, settings, teams, now, compose: (_t, _d, at) => stubContent(at) }) }
}

test('a startup whose team list throws is logged, starts the timer, and leaves the heartbeat unchanged', () => {
  const warn = spyOn(logger, 'warn'); spies.push(warn)
  let now = T0
  let broken = false
  const { db, scheduler: s } = scheduler(() => { if (broken) throw new Error('teams unavailable'); return ['team'] }, () => now)
  s.startup()
  s.stop()
  const beat = s.store.state('heartbeat')
  broken = true
  now = T0 + 3 * HOUR
  expect(() => s.start()).not.toThrow()
  expect(warn.mock.calls.map(c => c[0])).toContain('process_digest_scheduler_failed')
  // The failed startup recorded nothing: the next one still sees the downtime from the old heartbeat.
  expect(s.store.state('heartbeat')).toBe(beat)
  s.stop()
  db.close()
})

test('the interval tick on a closed database and a stop on it are logged, never thrown', () => {
  const warn = spyOn(logger, 'warn'); spies.push(warn)
  const timers: Array<() => void> = []
  const interval = spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
    expect(ms).toBe(DIGEST_TICK_MS)
    timers.push(fn)
    return { unref() {} } as unknown as ReturnType<typeof setInterval>
  }) as typeof setInterval)
  spies.push(interval)
  const clear = spyOn(globalThis, 'clearInterval').mockImplementation((() => {}) as typeof clearInterval); spies.push(clear)
  const { db, scheduler: s } = scheduler(() => ['team'], () => T0)
  s.start()
  expect(timers).toHaveLength(1)
  db.close()
  expect(() => timers[0]!()).not.toThrow()
  expect(() => s.stop()).not.toThrow()
  const phases = warn.mock.calls.filter(c => c[0] === 'process_digest_scheduler_failed').map(c => (c[1] as { phase: string }).phase)
  expect(phases).toEqual(['tick', 'stop'])
})
