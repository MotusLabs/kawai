// Table R row R5 across limit retention (process-quota-history-and-incident-
// advice D5; contract r3 A4, finding F4 round 10) through the production
// ManagerAdvice, coalescing queue, evaluator, durable recommendations and the
// real LimitEventStore. Each final limit an open quota episode admits is
// recorded durably when the live path (or a replay) admits it, with its own
// end, so 15-day retention may remove the anchor and every linking member
// while the episode stays one: its survivors keep their episode, its anchor
// and cutoff, and a limit committed during downtime joins only when the
// episode's own end — its pruned members' included — is still ahead of it.
import { afterEach, describe, expect, test } from 'bun:test'
import { adviceHarness, MIN, recommendations, T0, type AdviceHarness } from './helpers/adviceHarness'

let open: AdviceHarness[] = []
afterEach(() => {
  for (const harness of open.reverse()) harness.close()
  open = []
})

const DAY = 24 * 60 * MIN
const iso = (day: number) => new Date(T0 + day * DAY).toISOString()

function harness(db?: AdviceHarness['db']): AdviceHarness {
  const h = adviceHarness(db ? { db } : {})
  h.workers = [{ model: 'glm', provider: 'zai', live: 1 }]
  open.push(h)
  return h
}

/** Restart over the same database at `at`: startup reconstruction and reconciliation, then the queue twice. */
function boot(previous: AdviceHarness, at: number): AdviceHarness {
  previous.advice.shutdown()
  const h = harness(previous.db)
  h.clock.now = at
  h.advice.start()
  h.drain()
  h.drain()
  return h
}

const limitDays = (h: AdviceHarness) =>
  (h.db.db.prepare('SELECT at FROM profile_limit_events ORDER BY at').all() as Array<{ at: string }>).map(row => (Date.parse(row.at) - T0) / DAY)
const summary = (h: AdviceHarness) => recommendations(h).map(rec => ({ cutoff: rec.cutoff, state: rec.assessments.at(-1)?.state }))
const frozen = (h: AdviceHarness) =>
  recommendations(h).map(rec => rec.assessments.map(({ id, version, cutoff, state, evidenceHash, createdAt }) => ({ id, version, cutoff, state, evidenceHash, createdAt })))

/** Same-team Z.ai seven-day finals on the given days, each reset seven days after its commit and drained. */
function chain(h: AdviceHarness, days: number[]): void {
  for (const day of days) {
    h.clock.now = T0 + day * DAY
    h.limit({ window: 'seven_day', resetsAt: iso(day + 7) })
    h.drain()
  }
}

describe('R5 open episode across retention', () => {
  test('R5: the control without a restart keeps one open episode as retention removes its anchor and linking members', () => {
    const h = harness()
    chain(h, [0, 6, 12, 18, 24])
    expect(limitDays(h)).toEqual([12, 18, 24])
    expect(summary(h)).toEqual([{ cutoff: iso(0), state: expect.not.stringMatching(/^resolved$/) }])
    expect(h.advice.members(recommendations(h)[0]!.id)).toHaveLength(5)
  })

  test('R5: a limit committed during downtime joins the open episode whose linking members retention removed, and a second restart adds nothing', () => {
    const h = harness()
    chain(h, [0, 6, 12, 18])
    const [before] = recommendations(h)
    expect(summary(h)).toEqual([{ cutoff: iso(0), state: expect.not.stringMatching(/^resolved$/) }])
    expect(h.advice.members(before!.id)).toHaveLength(4)
    const versions = frozen(h)
    h.advice.shutdown()
    h.clock.now = T0 + 24 * DAY
    h.limit({ window: 'seven_day', resetsAt: iso(31) })
    expect(limitDays(h)).toEqual([12, 18, 24])

    const first = boot(h, T0 + 24 * DAY + MIN)
    expect(summary(first)).toEqual([{ cutoff: before!.cutoff, state: before!.assessments.at(-1)!.state }])
    expect(recommendations(first)[0]!.id).toBe(before!.id)
    expect(first.advice.members(before!.id)).toHaveLength(5)
    // The joined limit may add a version; every stored one stays as it was (I3).
    const after = frozen(first)
    expect(after[0]!.slice(0, versions[0]!.length)).toEqual(versions[0]!)
    const second = boot(first, T0 + 24 * DAY + 2 * MIN)
    expect(frozen(second)).toEqual(after)
    expect(second.advice.members(before!.id)).toHaveLength(5)
  })

  test('R5: admissions hold only ids, times and profiles, and are immutable', () => {
    const h = harness()
    chain(h, [0, 6])
    const [rec] = recommendations(h)
    const rows = h.db.db.prepare('SELECT * FROM process_episode_admissions ORDER BY at').all()
    expect(rows).toEqual([0, 6].map(day => ({
      limit_event_id: expect.any(String), recommendation_id: rec!.id, at: iso(day), resets_at: iso(day + 7), profile_id: 'glm', provider_id: 'zai',
    })))
    expect(() => h.db.db.prepare('UPDATE process_episode_admissions SET at = ?').run(iso(1))).toThrow(/immutable/)
    expect(() => h.db.db.prepare('DELETE FROM process_episode_admissions').run()).toThrow(/immutable/)
  })

  test('R5: a downtime limit after the open episode\'s own end, pruned members included, opens its own episode', () => {
    const h = harness()
    chain(h, [0, 6, 12, 18])
    const [before] = recommendations(h)
    h.advice.shutdown()
    // The episode's own end is day 25 (day 18's reset); day 26 lies after it.
    h.clock.now = T0 + 26 * DAY
    h.limit({ window: 'seven_day', resetsAt: iso(33) })
    expect(limitDays(h)).toEqual([12, 18, 26])
    const first = boot(h, T0 + 26 * DAY + MIN)
    expect(summary(first)).toEqual([{ cutoff: iso(0), state: 'resolved' }, { cutoff: iso(26), state: 'new' }])
    expect(first.advice.members(before!.id)).toHaveLength(4)
    const versions = frozen(first)
    const second = boot(first, T0 + 26 * DAY + 2 * MIN)
    expect(frozen(second)).toEqual(versions)
  })
})
