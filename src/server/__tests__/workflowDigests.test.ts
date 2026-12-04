// Table D (process-workflow-observability D5) through the production digest
// scheduler with a fake clock, in `Europe/Berlin` and `UTC`, plus the
// advisory round's fixtures: a live tick that fails for one team after
// another committed, a crash inside a team's write, the exact tick that
// writes a DST-day digest, and DG-10's empty missed interval.
import { afterEach, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { addDays } from '../metrics/workflow/digestTime'
import { schemaCopy } from './schemaDb'
import { DAY, DigestHarness, HOUR, MIN, modelInstant, stubContent } from './helpers/digestHarness'

let db: Database
afterEach(() => db?.close())
const at = (iso: string) => Date.parse(iso)

function harness(zone: string, time = '09:00', teams = ['team']) {
  db = schemaCopy()
  const h = new DigestHarness(db, teams)
  for (const team of teams) {
    if (zone !== 'UTC' || time !== '09:00') {
      h.settings.update(team, { timeZone: zone, localTime: time, cadence: 'daily', usageRetentionDays: 90, detailRetentionDays: 14, commandId: `s-${team}` })
    }
  }
  return h
}

// DG-1, DG-4 and DG-6 run in each zone; each zone's test has its literal
// title (a citable title, independent-verification D5).
function dg1(zone: string) {
  const h = harness(zone)
  const due = modelInstant('2026-01-05', '09:00', zone)
  h.run(due - HOUR, due + HOUR, [due - MIN, due + MIN, due + 2 * MIN])
  expect(h.digests()).toEqual([{ date: '2026-01-05', kind: 'scheduled' }])
  expect(h.misses()).toEqual([])
}

function dg4(zone: string) {
  const h = harness(zone)
  const first = modelInstant('2026-02-01', '09:00', zone)
  h.run(first - 2 * HOUR, first - HOUR)
  h.run(first + 2 * DAY + HOUR, first + 2 * DAY + 2 * HOUR)
  expect(h.digests()).toEqual([{ date: '2026-02-03', kind: 'catch-up' }])
  expect(h.misses().map(m => m.skipped)).toEqual([['2026-02-01', '2026-02-02']])
}

function dg6(zone: string) {
  const h = harness(zone)
  const due = modelInstant('2026-01-05', '09:00', zone)
  h.run(due - HOUR, due + HOUR, [due])
  const before = JSON.stringify(db.prepare('SELECT * FROM process_digests').all())
  h.settings.update('team', { timeZone: 'America/New_York', localTime: '07:15', cadence: 'daily', usageRetentionDays: 120, detailRetentionDays: 30, commandId: 'edit' })
  const next = modelInstant('2026-01-06', '07:15', 'America/New_York')
  h.run(due + HOUR, next + HOUR, [next - MIN, next])
  const rows = db.prepare('SELECT * FROM process_digests ORDER BY local_date').all() as Array<Record<string, string>>
  expect(JSON.stringify(rows.slice(0, 1))).toBe(before)
  expect(rows[1]).toMatchObject({ local_date: '2026-01-06', time_zone: 'America/New_York', local_time: '07:15' })
}

// | id | situation | → digests |
describe('Table D — digests (time zone Europe/Berlin and UTC)', () => {
  test('DG-1 (Europe/Berlin): scheduled time passes → one for that local date', () => dg1('Europe/Berlin'))
  test('DG-1 (UTC): scheduled time passes → one for that local date', () => dg1('UTC'))
  test('DG-4 (Europe/Berlin): server down for three due dates → one, for the latest due date; missed interval names the two earlier dates', () => dg4('Europe/Berlin'))
  test('DG-4 (UTC): server down for three due dates → one, for the latest due date; missed interval names the two earlier dates', () => dg4('UTC'))
  test('DG-6 (Europe/Berlin): schedule edited after a digest → earlier digests unchanged', () => dg6('Europe/Berlin'))
  test('DG-6 (UTC): schedule edited after a digest → earlier digests unchanged', () => dg6('UTC'))

  test('DG-2: DST fall-back repeats 02:00–03:00 with schedule 02:30 → one for that date', () => {
    const h = harness('Europe/Berlin', '02:30')
    // 2026-10-25: 02:30 CEST (00:30Z) and 02:30 CET (01:30Z) both exist; the first is due.
    h.run(at('2026-10-24T22:00:00Z'), at('2026-10-25T03:00:00Z'), [at('2026-10-25T00:29:00Z'), at('2026-10-25T00:30:00Z'), at('2026-10-25T01:30:00Z'), at('2026-10-25T02:00:00Z')])
    expect(h.digests()).toEqual([{ date: '2026-10-25', kind: 'scheduled' }])
    expect((db.prepare('SELECT scheduled_at FROM process_digests').get() as { scheduled_at: string }).scheduled_at).toBe('2026-10-25T00:30:00.000Z')
  })

  test('DG-3: DST spring-forward skips 02:30 → one, at the next valid minute', () => {
    const h = harness('Europe/Berlin', '02:30')
    // 2026-03-29: 02:00–03:00 CET does not exist; 03:00 CEST (01:00Z) is the next valid minute.
    h.run(at('2026-03-28T22:00:00Z'), at('2026-03-29T03:00:00Z'), [at('2026-03-29T00:59:00Z'), at('2026-03-29T01:00:00Z'), at('2026-03-29T02:00:00Z')])
    expect(h.digests()).toEqual([{ date: '2026-03-29', kind: 'scheduled' }])
    expect((db.prepare('SELECT scheduled_at FROM process_digests').get() as { scheduled_at: string }).scheduled_at).toBe('2026-03-29T01:00:00.000Z')
  })

  test('DG-7: invalid zone, time, or cadence → refused, nothing stored', () => {
    const h = harness('UTC')
    const base = { timeZone: 'UTC', localTime: '09:00', cadence: 'daily', usageRetentionDays: 90, detailRetentionDays: 14 }
    for (const [i, bad] of [{ timeZone: 'Mars/Olympus' }, { timeZone: '' }, { localTime: '24:00' }, { localTime: '9:00' }, { localTime: '09:60' },
      { cadence: 'hourly' }, { usageRetentionDays: 89 }, { usageRetentionDays: 90.5 }, { detailRetentionDays: 13 }].entries()) {
      expect(() => h.settings.update('team', { ...base, ...bad, commandId: `bad-${i}` } as never)).toThrow('Nothing was stored.')
    }
    expect(db.prepare('SELECT COUNT(*) AS c FROM process_workflow_settings').get()).toEqual({ c: 0 })
    expect(db.prepare(`SELECT COUNT(*) AS c FROM process_commands WHERE kind = 'workflow-settings'`).get()).toEqual({ c: 0 })
    expect(h.settings.get('team')).toMatchObject({ timeZone: 'UTC', localTime: '09:00', usageRetentionDays: 90, version: 0 })
  })

  test('DG-8: UTC 09:00; no digest yet; down Jan 1 08:00 → Jan 3 10:00 → one digest, for Jan 3; missed interval Jan 1 08:00–Jan 3 10:00 naming Jan 1 and Jan 2; none for Jan 1 or Jan 2', () => {
    const h = harness('UTC')
    h.run(at('2025-12-31T20:00:00Z'), at('2026-01-01T08:00:00Z'), [], 'crash')
    expect(h.digests()).toEqual([])
    h.run(at('2026-01-03T10:00:00Z'), at('2026-01-03T11:00:00Z'))
    expect(h.digests()).toEqual([{ date: '2026-01-03', kind: 'catch-up' }])
    expect(h.misses()).toEqual([{ from: '2026-01-01T08:00:00.000Z', until: '2026-01-03T10:00:00.000Z', skipped: ['2026-01-01', '2026-01-02'], digest: expect.any(String) }])
  })

  test('DG-9: running through Jan 1–3 09:00 → one digest each for Jan 1, Jan 2, Jan 3; no missed interval', () => {
    const h = harness('UTC')
    h.run(at('2026-01-01T00:00:00Z'), at('2026-01-03T12:00:00Z'), [at('2026-01-01T09:00:00Z'), at('2026-01-02T09:00:30Z'), at('2026-01-03T11:00:00Z')])
    expect(h.digests()).toEqual(['2026-01-01', '2026-01-02', '2026-01-03'].map(date => ({ date, kind: 'scheduled' })))
    expect(h.misses()).toEqual([])
  })

  test('DG-10: digest for Jan 1 written at 09:00, down Jan 1 09:30 → Jan 1 12:00 → no new digest at startup; missed interval names no skipped date', () => {
    const h = harness('UTC')
    h.run(at('2026-01-01T08:00:00Z'), at('2026-01-01T09:30:00Z'), [at('2026-01-01T09:00:00Z')], 'crash')
    h.run(at('2026-01-01T12:00:00Z'), at('2026-01-01T12:05:00Z'))
    expect(h.digests()).toEqual([{ date: '2026-01-01', kind: 'scheduled' }])
    expect(h.misses()).toEqual([{ from: '2026-01-01T09:30:00.000Z', until: '2026-01-01T12:00:00.000Z', skipped: [], digest: null }])
  })
})

describe('advisory round 1 fixtures', () => {
  test('a live tick failing for team B after A committed: both teams get both dates, no missed interval', () => {
    db = schemaCopy()
    let failB = true
    const h = new DigestHarness(db, ['A', 'B'], (team, _date, when) => {
      if (team === 'B' && failB) throw new Error('compose failed')
      return stubContent(when)
    })
    h.run(at('2026-01-01T08:59:00Z'), at('2026-01-01T08:59:00Z'), [], 'crash')
    h.now = at('2026-01-01T09:00:00Z'); h.scheduler.tick()
    expect(h.digests('A').map(d => d.date)).toEqual(['2026-01-01'])
    expect(h.digests('B')).toEqual([])
    failB = false
    h.now = at('2026-01-02T09:01:00Z'); h.scheduler.tick()
    expect(h.digests('A').map(d => d.date)).toEqual(['2026-01-01', '2026-01-02'])
    expect(h.digests('B').map(d => d.date)).toEqual(['2026-01-01', '2026-01-02'])
    expect([...h.misses('A'), ...h.misses('B')]).toEqual([])
  })

  test('a crash inside B’s write: the restart uses persisted progress without losing B or duplicating A', () => {
    db = schemaCopy()
    const h = new DigestHarness(db, ['A', 'B'])
    h.run(at('2026-01-01T08:00:00Z'), at('2026-01-01T08:58:00Z'), [], 'crash')
    db.exec(`CREATE TRIGGER crash_b BEFORE INSERT ON process_digests WHEN NEW.team_id = 'B' BEGIN SELECT RAISE(ABORT, 'crash'); END;`)
    h.now = at('2026-01-01T09:00:00Z'); h.scheduler.tick()
    db.exec('DROP TRIGGER crash_b')
    // The process dies here; it restarts at 09:10 the same day.
    h.run(at('2026-01-01T09:10:00Z'), at('2026-01-01T09:20:00Z'))
    expect(h.digests('A')).toEqual([{ date: '2026-01-01', kind: 'scheduled' }])
    expect(h.digests('B')).toEqual([{ date: '2026-01-01', kind: 'scheduled' }])
  })

  test('the exact Berlin tick: the fold digest is written at 00:30Z, the spring digest at 01:00Z', () => {
    for (const [date, before, due] of [['2026-10-25', '2026-10-25T00:29:59Z', '2026-10-25T00:30:00Z'], ['2026-03-29', '2026-03-29T00:59:59Z', '2026-03-29T01:00:00Z']] as const) {
      const h = harness('Europe/Berlin', '02:30')
      h.run(at(before) - HOUR, at(before) - HOUR, [], 'crash')
      h.now = at(before); h.scheduler.tick()
      expect(h.digests(), date).toEqual([])
      h.now = at(due); h.scheduler.tick()
      expect(h.digests(), date).toEqual([{ date, kind: 'scheduled' }])
      db.close()
    }
  })

  test('a fresh database records no downtime; a new team starts at the heartbeat', () => {
    const h = harness('UTC', '09:00', ['A'])
    h.run(at('2026-01-01T08:00:00Z'), at('2026-01-01T08:30:00Z'))
    expect(h.misses('A')).toEqual([])
    h.teams.push('B')
    h.run(at('2026-01-01T10:00:00Z'), at('2026-01-01T10:05:00Z'))
    expect(h.digests('B')).toEqual([{ date: '2026-01-01', kind: 'catch-up' }])
    expect(h.misses('B').map(m => m.skipped)).toEqual([[]])
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})
