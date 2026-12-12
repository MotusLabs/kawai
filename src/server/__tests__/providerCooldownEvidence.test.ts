import { expect, test } from 'bun:test'
import type { ChatUsageReport } from '../../shared/chat'
import { UsageLimitStore } from '../chat/usageLimits'
import { claudeQuotaEvidence } from '../chat/provider/runtimeEvents'
import { LimitEventStore, type LimitEventInput } from '../team/routing/limitEvents'
import type { ReceiptProof } from '../team/routing/cooldownReceipt'
import { propertyCases } from './helpers/propertyCases'
import { schemaCopy } from './schemaDb'

const E = Date.parse('2026-12-10T09:00:00.000Z')
const R = E + 600_000
const RESET = E + 3_600_000
const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()
const push: ReceiptProof = { kind: 'push', allowedBySource: true }

function world() {
  const db = schemaCopy()
  let now = R
  const store = new LimitEventStore(db, () => now)
  const usage = new UsageLimitStore()
  let wakes = 0
  store.subscribeRecovery(() => { wakes++ })
  return {
    db, store, usage,
    setNow: (at: number) => { now = at },
    wakes: () => wakes,
    record: (fields: Partial<LimitEventInput> = {}) => store.record({
      profileId: 'opus', providerId: 'p', sessionId: 's', groupId: null, status: null,
      kind: 'rate_limit', final: true, window: 'seven_day', message: null, at: iso(E), resetsAt: iso(RESET), ...fields,
    }),
    receive(providerId: string, report: ChatUsageReport, proof?: ReceiptProof) {
      usage.record(providerId, report, proof ? fresh => store.recoverFromUsage(providerId, fresh, proof) : undefined)
    },
    recovered: (id: string) => db.query<{ recovered_at_ms: number | null }, [string]>(
      'SELECT recovered_at_ms FROM profile_limit_events WHERE id = ?',
    ).get(id)?.recovered_at_ms,
  }
}

function report(at: string = iso(R), key = 'seven_day', percentUsed = 0, status: ChatUsageReport['status'] = 'allowed', reset: string | null = null): ChatUsageReport {
  return { status, receivedAt: at, windows: [{ key, label: 'weekly', percentUsed, resetsAt: reset }] }
}

const orderAxis = ['before', 'tied', 'expired', 'invalid', 'inside', 'stale pull', 'unproved pull'] as const
type ReceiptOrder = typeof orderAxis[number]
const identityAxis = ['exact', 'unverified', 'different provider', 'wrong window'] as const
type Identity = typeof identityAxis[number]
// Table E (including U1), with the expectation kept distinct from the stores.
const E_ROWS = [
  ['U1', 'other', 'yes', '*', '*'],
  ['E1', 'other', 'no', '*', '*'],
  ['E2', 'eligible', 'yes', '*', '*'],
  ['E3', 'eligible', 'no', 'unverified', '*'],
  ['E4', 'eligible', 'no', 'different provider', '*'],
  ['E5', 'eligible', 'no', 'wrong window', '*'],
  ['E6', 'eligible', 'no', 'exact', 'before'],
  ['E7', 'eligible', 'no', 'exact', 'tied'],
  ['E8', 'eligible', 'no', 'exact', 'expired'],
  ['E9', 'eligible', 'no', 'exact', 'invalid'],
  ['E10', 'eligible', 'no', 'exact', 'inside'],
  ['E11', 'eligible', 'no', 'exact', 'stale pull'],
  ['E12', 'eligible', 'no', 'exact', 'unproved pull'],
] as const
const matches = (pattern: readonly string[], tuple: readonly string[]) => pattern.every((value, i) => value === '*' || value === tuple[i])

function incoming(order: ReceiptOrder, identity: Identity): { provider: string; reading: ChatUsageReport; proof: ReceiptProof | undefined } {
  const at = ({ before: iso(E - 1), tied: iso(E), expired: iso(RESET), invalid: 'invalid' } as Partial<Record<ReceiptOrder, string>>)[order] ?? iso(R)
  const proof = identity === 'unverified' ? undefined : order === 'stale pull' || order === 'unproved pull'
    ? { kind: 'pull' as const, issuedAt: order === 'stale pull' ? E : undefined, allowedBySource: true } : push
  return { provider: identity === 'different provider' ? 'other' : 'p', reading: report(at, identity === 'wrong window' ? 'weekly_all' : 'seven_day'), proof }
}

function storedEvent(problem: 'finality' | 'provider' | 'window' | 'credit' | 'unknown' | 'time'): Partial<LimitEventInput> {
  switch (problem) {
    case 'finality': return { final: false }
    case 'provider': return { providerId: null }
    case 'window': return { window: null }
    case 'credit': return { window: 'credit' }
    case 'unknown': return { window: 'unknown' }
    case 'time': return { at: 'invalid' }
  }
}

// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › Old or simultaneous receipts do not clear cooling
// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › Recovery requires the exact provider and window
// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › Unsupported and missing event identities retain their cooldown
// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › A receipt at the natural expiry does not recover the event
test('only a timely exact receipt for an identified time-window final can end cooling', () => {
  const counts: Record<string, number> = {}
  for (const event of ['other', 'eligible']) for (const saved of ['yes', 'no']) for (const identity of identityAxis) for (const order of orderAxis) {
    const rows = E_ROWS.filter(([, ...pattern]) => matches(pattern, [event, saved, identity, order]))
    expect(rows).toHaveLength(1)
    const id = rows[0]![0]
    counts[id] = (counts[id] ?? 0) + 1
    if (id === 'U1') continue
    const variants = event === 'other'
      ? (['finality', 'provider', 'window', 'credit', 'unknown', 'time'] as const).map(storedEvent) : [{}]
    for (const variant of variants) {
      const f = world()
      try {
        const row = f.record(variant)
        if (saved === 'yes') f.receive('p', report(iso(E + 1)), push)
        f.setNow(order === 'expired' ? RESET : R)
        const next = incoming(order, identity)
        f.receive(next.provider, next.reading, next.proof)
        const expected = id === 'E10' ? R : saved === 'yes' ? E + 1 : null
        expect([f.recovered(row.id), f.wakes()], id).toEqual([expected, expected === null ? 0 : 1])
      } finally { f.db.close() }
    }
  }
  expect(counts).toEqual({ U1: 28, E1: 28, E2: 28, E3: 7, E4: 7, E5: 7, E6: 1, E7: 1, E8: 1, E9: 1, E10: 1, E11: 1, E12: 1 })
})

test('E5, E9 and E12 preserve cooling on ambiguous, old, future and incomplete inputs', () => {
  const old = report(iso(R - 1))
  const duplicate = report()
  const scenarios: Array<[ChatUsageReport, ReceiptProof, ChatUsageReport?]> = [
    [{ ...duplicate, windows: [...duplicate.windows, ...duplicate.windows] }, push],
    [{ ...duplicate, windows: [] }, push],
    [report(iso(R + 1)), push],
    [old, push, report(iso(R), 'five_hour')],
    [duplicate, { kind: 'pull', issuedAt: R + 1, allowedBySource: true }],
    [duplicate, { kind: 'pull', issuedAt: R, observedAt: E, allowedBySource: true }],
    [duplicate, { kind: 'pull', issuedAt: NaN, observedAt: R, allowedBySource: true }],
  ]
  for (const [reading, proof, previous] of scenarios) {
    const f = world()
    try {
      const event = f.record()
      if (previous) f.receive('p', previous)
      f.receive('p', reading, proof)
      expect(f.recovered(event.id)).toBeNull()
      expect(f.wakes()).toBe(0)
      expect(f.store.cooldownFor('opus', 'p').until).toBe(iso(RESET))
    } finally { f.db.close() }
  }
})

const H_ROWS = [
  ['H1', 'allowed', 'headroom', 'elapsed earlier', true],
  ['H2', 'allowed', 'headroom', 'other', true],
  ['H3', 'allowed', 'full', 'elapsed earlier', false],
  ['H4', 'allowed', 'full', 'other', false],
  ['H5', 'non-allowed', '*', 'elapsed earlier', false],
  ['H6', 'non-allowed', '*', 'other', false],
  ['H7', 'allowed', 'unusable', '*', false],
] as const

// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › An earlier reset and usable headroom corroborate recovery
// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › Full or non-allowed usage takes precedence over an earlier reset
// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › Future reset estimates do not decide recovery
test('headroom decides recovery with or without an elapsed earlier reset', () => {
  const counts: Record<string, number> = {}
  for (const status of ['allowed', 'non-allowed']) for (const meter of ['headroom', 'full', 'unusable']) for (const reset of ['elapsed earlier', 'other']) {
    const rows = H_ROWS.filter(([, s, m, r]) => matches([s, m, r], [status, meter, reset]))
    expect(rows).toHaveLength(1)
    const [id, , , , recovered] = rows[0]!
    counts[id] = (counts[id] ?? 0) + 1
    const resets = reset === 'elapsed earlier' ? [iso(E + 1)] : [null, 'invalid', iso(E), iso(R + 1), iso(RESET + 1)]
    const used = meter === 'headroom' ? [0, 99.5] : meter === 'full' ? [100] : [NaN, Infinity, -1, 101]
    const statuses = status === 'allowed' ? ['allowed' as const] : ['warning', 'limited', 'allowed'] as const
    for (const value of used) for (const reportedReset of resets) for (const aggregate of statuses) {
      const f = world()
      try {
        const event = f.record()
        f.receive('p', report(iso(R), 'seven_day', value, aggregate, reportedReset), {
          ...push, allowedBySource: status === 'allowed' || aggregate !== 'allowed',
        })
        expect(f.recovered(event.id), id).toBe(recovered ? R : null)
        expect(f.store.cooldownAt('opus', 'p', R - 1)).toBe(iso(RESET))
        expect(f.store.cooldownAt('opus', 'p', R)).toBe(recovered ? null : iso(RESET))
      } finally { f.db.close() }
    }
  }
  expect(counts).toEqual({ H1: 1, H2: 1, H3: 1, H4: 1, H5: 3, H6: 3, H7: 2 })
})

// @covers: profile-limit-handling › Fresh time-window usage qualifies for early recovery › A model-scoped receipt ends only the scoped event
test("an exact scoped receipt recovers only the event's originating profile", () => {
  const f = world()
  try {
    f.record({ window: 'seven_day_opus' })
    f.record({ profileId: 'sonnet', window: 'seven_day_sonnet' })
    f.record({ profileId: 'other-sonnet', providerId: 'other', window: 'seven_day_opus' })
    expect(f.store.providerCooldownUntil('p')).toBeNull()
    f.receive('p', report(iso(R), 'seven_day_opus'), push)
    expect(f.store.cooldownFor('opus', 'p').until).toBeNull()
    expect(f.store.cooldownFor('sonnet', 'p').until).toBe(iso(RESET))
    expect(f.store.cooldownFor('other-sonnet', 'other').until).toBe(iso(RESET))
    expect(f.store.providerCooldownUntil('p')).toBeNull()
  } finally { f.db.close() }
})

// @covers: profile-limit-handling › Recovered time windows keep their receipt cutoff › Recovered windows leave other cooling in place
// @covers: profile-limit-handling › Recovered time windows keep their receipt cutoff › A new final limit supersedes a recovered event
// @covers: profile-limit-handling › Recovered time windows keep their receipt cutoff › Latest final event wins a tie
test('each window keeps its own final event at ties, recovery and renewal', () => {
  const f = world()
  try {
    const first = f.record({ profileId: 'opus', resetsAt: iso(RESET + 1) })
    const tied = f.record({ profileId: 'sonnet' })
    f.receive('p', report(iso(E)), push)
    for (const profile of ['opus', 'sonnet']) {
      expect(f.store.cooldownFor(profile, 'p').until).toBe(iso(RESET))
      expect(f.store.cooldownAt(profile, 'p', E)).toBe(iso(RESET))
    }
    f.record({ window: 'five_hour', resetsAt: iso(RESET - 1) })
    f.receive('p', report(), push)
    expect([f.recovered(first.id), f.recovered(tied.id)]).toEqual([R, R])
    expect(f.store.cooldownFor('opus', 'p').until).toBe(iso(RESET - 1))
    f.setNow(R + 1)
    const renewed = f.record({ at: iso(R + 1), resetsAt: iso(RESET + 2) })
    f.receive('p', report(), push)
    expect(f.recovered(renewed.id)).toBeNull()
    expect(f.store.cooldownFor('sonnet', 'p').until).toBe(iso(RESET + 2))
  } finally { f.db.close() }
})

test('S11 checks the adjacent milliseconds of reset, fallback and read-window expiry', () => {
  for (const [end, reset] of [[RESET, iso(RESET)], [RESET, null], [E + DAY + 1, iso(E + 2 * DAY)]] as const) {
    for (const at of [end - 1, end, end + 1]) {
      const f = world()
      try {
        f.setNow(at)
        const event = f.record({ resetsAt: reset })
        f.receive('p', report(iso(at)), push)
        expect(f.recovered(event.id)).toBe(at < end ? at : null)
        expect(f.store.cooldownAt('opus', 'p', at)).toBeNull()
      } finally { f.db.close() }
    }
  }
})

test('proof for a live Claude report depends on its status and account scope', () => {
  const displayed = report()
  const parsed = { ...displayed, windows: [], source: 'push' as const, accountScope: 'session' as const }
  for (const source of ['push', 'report'] as const) {
    for (const [scope, statusVerified, recovers] of [
      ['session', true, true], ['session', undefined, false], ['unknown', true, false],
    ] as const) {
      const f = world()
      try {
        const event = f.record()
        const evidence = claudeQuotaEvidence({ ...parsed, source, accountScope: scope, ...(statusVerified ? { statusVerified } : {}) }, 'p')
        f.receive('p', displayed, evidence?.proof)
        expect(f.recovered(event.id)).toBe(recovers ? R : null)
      } finally { f.db.close() }
    }
  }
})

test('P1 exact live evidence follows the receipt model (seed 0xC00101, 200 cases)', () => {
  let seed = 0xc00101
  const choose = <T>(values: readonly T[]): T => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return values[(seed >>> 16) % values.length]! }
  const keys = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet']
  for (let i = 0; i < propertyCases(200); i++) {
    const f = world()
    try {
      const key = choose(keys)
      const incomingKey = choose([key, key, ...keys, 'weekly_all'])
      const provider = choose(['p', 'p', 'other'])
      const issue = choose([undefined, E - 1, E, E + 1, R, R + 1, NaN])
      const seen = choose([undefined, E - 1, E, E + 1, R, R + 1, NaN])
      const kind = choose(['push', 'pull'] as const)
      const allowed = choose([true, true, false])
      const used = choose([0, 99.5, 100, NaN])
      const event = f.record({ window: key })
      f.receive(provider, report(iso(R), incomingKey, used), kind === 'pull'
        ? { kind, allowedBySource: allowed, issuedAt: issue, observedAt: seen } : { kind, allowedBySource: allowed })
      const stampValid = (stamp: number | undefined) => stamp === undefined || (stamp > E && stamp <= R)
      const fresh = kind === 'push' || ((issue !== undefined || seen !== undefined) && stampValid(issue) && stampValid(seen))
      const expected = provider === 'p' && incomingKey === key && used < 100 && allowed && fresh ? R : null
      expect(f.recovered(event.id), `sequence ${i}`).toBe(expected)
    } finally { f.db.close() }
  }
})

test('P5 percent reports, credit readings and retries take separate paths (seed 0xC00105, 200 cases)', () => {
  let seed = 0xc00105
  for (let i = 0; i < propertyCases(200); i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const f = world()
    try {
      f.setNow(E)
      const credit = f.record({ providerId: 'balance', profileId: 'or', window: 'credit', resetsAt: null, status: 402 })
      const retry = f.record({ providerId: 'retry', profileId: 'retry-profile', final: false, status: 429 })
      const weekly = f.record()
      const complete = (seed & 0x10000) !== 0
      const increase = (seed & 0x20000) !== 0
      const timeWindow = (seed & 0x40000) !== 0
      f.setNow(R - 2)
      f.store.reportRemainingCredit('balance', 1)
      f.setNow(R - 1)
      f.store.reportRemainingCredit('balance', 0.5)
      f.setNow(R)
      f.receive('balance', report(iso(R), 'credit'), push)
      f.receive('retry', report(), push)
      if (timeWindow) f.receive('p', report(), push)
      if (complete) f.store.reportRemainingCredit('balance', increase ? 0.75 : 0.5)
      expect([f.recovered(credit.id), f.recovered(retry.id), f.recovered(weekly.id)]).toEqual([null, null, timeWindow ? R : null])
      expect(f.wakes()).toBe(Number(timeWindow))
      expect(f.store.providerCooldownUntil('balance')).toBe(complete && increase ? null : iso(RESET))
      expect(f.store.providerCooldownUntil('retry')).toBeNull()
      expect(f.store.providerCooldownUntil('p')).toBe(timeWindow ? null : iso(RESET))
      const reopened = new LimitEventStore(f.db, () => R)
      expect(reopened.providerCooldownUntil('balance')).toBe(iso(RESET))
      expect(reopened.providerCooldownUntil('p')).toBe(timeWindow ? null : iso(RESET))
    } finally { f.db.close() }
  }
})
