// Recovery after a transient startup failure (process-workflow-observability
// D5, Table D DG-8; advisory on checkpoint 2): the downtime a startup found is
// kept until each team's catch-up commits. Up Dec 31 20:00, down Jan 1 08:00,
// back Jan 3 10:00 — then either the team list fails at that startup, or only
// team B's catch-up write fails. The next timer tick (Jan 3 10:01) must still
// give each team one latest-only catch-up for Jan 3 and a missed interval
// naming Jan 1 and Jan 2, never three scheduled digests; and a stop before
// the retry must not move the heartbeat past the downtime it has not handled.
import { afterEach, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { DigestHarness, stubContent } from './helpers/digestHarness'
import { schemaCopy } from './schemaDb'

let db: Database | undefined
let h: DigestHarness | undefined
afterEach(() => { h?.scheduler.stop(); h = undefined; db?.close(); db = undefined })

const at = (iso: string) => Date.parse(iso)
const DOWN_FROM = '2026-01-01T08:00:00.000Z'

function lifetimeOne(compose?: (team: string, date: string, when: number) => ReturnType<typeof stubContent>) {
  db = schemaCopy()
  h = new DigestHarness(db, ['A', 'B'], compose)
  h.run(at('2025-12-31T20:00:00Z'), at('2026-01-01T08:00:00Z'))
  return h
}

const view = (harness: DigestHarness, team: string) => ({
  digests: harness.digests(team),
  misses: harness.misses(team).map(m => [m.from, m.until, m.skipped, m.digest !== null]),
})

test('a startup whose team list fails is retried by the next tick with the whole downtime: latest-only and the miss', () => {
  const s = lifetimeOne()
  s.failTeams = true
  s.restart(at('2026-01-03T10:00:00Z'))
  s.failTeams = false
  s.now = at('2026-01-03T10:01:00Z')
  s.scheduler.tick()
  for (const team of ['A', 'B']) {
    expect(view(s, team)).toEqual({
      digests: [{ date: '2026-01-03', kind: 'catch-up' }],
      misses: [[DOWN_FROM, '2026-01-03T10:01:00.000Z', ['2026-01-01', '2026-01-02'], true]],
    })
  }
  // Running on: each later date due gets its own scheduled digest, and no further miss.
  s.now = at('2026-01-04T09:00:00Z'); s.scheduler.tick()
  s.now = at('2026-01-05T09:00:00Z'); s.scheduler.tick()
  for (const team of ['A', 'B']) {
    expect(s.digests(team)).toEqual([{ date: '2026-01-03', kind: 'catch-up' }, { date: '2026-01-04', kind: 'scheduled' }, { date: '2026-01-05', kind: 'scheduled' }])
    expect(s.misses(team)).toHaveLength(1)
  }
})

test('a stop before the retry keeps the heartbeat, so the next start still sees the whole downtime', () => {
  const s = lifetimeOne()
  s.failTeams = true
  s.restart(at('2026-01-03T10:00:00Z'))
  s.now = at('2026-01-03T10:05:00Z')
  s.scheduler.stop()
  expect(s.scheduler.store.state('heartbeat')).toBe(String(at('2026-01-01T08:00:00Z')))
  s.failTeams = false
  s.run(at('2026-01-04T10:00:00Z'), at('2026-01-04T10:30:00Z'))
  for (const team of ['A', 'B']) {
    expect(view(s, team)).toEqual({
      digests: [{ date: '2026-01-04', kind: 'catch-up' }],
      misses: [[DOWN_FROM, '2026-01-04T10:00:00.000Z', ['2026-01-01', '2026-01-02', '2026-01-03'], true]],
    })
  }
})

test('only B’s catch-up write fails at startup: the next tick gives B the same catch-up and miss, A is untouched', () => {
  let failB = false
  const s = lifetimeOne((team, _date, when) => {
    if (team === 'B' && failB) throw new Error('compose failed')
    return stubContent(when)
  })
  failB = true
  s.restart(at('2026-01-03T10:00:00Z'))
  // A later stop or heartbeat write must not shorten B's owed downtime.
  s.now = at('2026-01-03T10:00:30Z')
  s.scheduler.tick()
  expect(s.digests('B')).toEqual([])
  const expected = { digests: [{ date: '2026-01-03', kind: 'catch-up' }], misses: [[DOWN_FROM, '2026-01-03T10:00:00.000Z', ['2026-01-01', '2026-01-02'], true]] }
  expect(view(s, 'A')).toEqual(expected)
  failB = false
  s.now = at('2026-01-03T10:01:00Z')
  s.scheduler.tick()
  // The miss is bounded by the startup that found the downtime, not by the retry.
  for (const team of ['A', 'B']) expect(view(s, team)).toEqual(expected)
  s.now = at('2026-01-04T09:00:00Z'); s.scheduler.tick()
  for (const team of ['A', 'B']) expect(s.digests(team).at(-1)).toEqual({ date: '2026-01-04', kind: 'scheduled' })
  // A stop and a restart after the recovery: the heartbeat bounds only the new downtime.
  s.now = at('2026-01-04T12:00:00Z'); s.scheduler.stop()
  s.run(at('2026-01-05T08:00:00Z'), at('2026-01-05T08:30:00Z'))
  for (const team of ['A', 'B']) {
    expect(s.misses(team).at(-1)).toMatchObject({ from: '2026-01-04T12:00:00.000Z', until: '2026-01-05T08:00:00.000Z', skipped: [], digest: null })
    expect(s.digests(team)).toHaveLength(2)
  }
})
