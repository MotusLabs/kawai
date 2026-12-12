import { expect, test } from 'bun:test'
import type { ProcessMetrics } from '../../shared/processMetrics'
import { MetricsReader, readMetrics } from '../metrics/computeMetrics'
import { loadMetricsInputs } from '../metrics/metricsQuery'
import { ProcessReportService, type ReportCaller } from '../metrics/reportService'
import type { GroupDefinition } from '../team/groupFile'
import { SessionDirectory } from '../team/sessionDirectory'
import { adviceHarness, recommendations, TEAM } from './helpers/adviceHarness'
import { propertyCases } from './helpers/propertyCases'
import { at, availableUsage, cooldownMailbox, EVENT, iso, RECEIPT, RESET } from './helpers/providerCooldownMailbox'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const time = (minutes: number) => EVENT + minutes * MIN
const tax = (metrics: ProcessMetrics) => metrics.metrics.find(metric => metric.id === 'limit_tax_hours')!
type Fixture = Awaited<ReturnType<typeof cooldownMailbox>>

function addMember(f: Fixture, sessionId: string) {
  new SessionDirectory(f.db).upsert(f.teamId, { sessionId, name: sessionId, group: null }, iso(EVENT))
}

function taxAt(f: Fixture, end: number) {
  return tax(readMetrics(f.db, f.teamId, '1d', null, end, () => 'claude'))
}

// @covers: team-process-metrics › Cooling time follows the routing rule › A fresh receipt cuts off historical cooling at receipt
// @covers: team-process-metrics › Cooling time follows the routing rule › A later receipt leaves a frozen report alone
test('a durable receipt clips cooling at the cutoff without rewriting frozen advice or reports', async () => {
  const f = await cooldownMailbox(true)
  const advice = adviceHarness()
  try {
    addMember(f, 'holder')
    const event = f.limit()
    at(time(5))
    const report = new ProcessReportService(f.db, new MetricsReader(f.db, Date.now, () => 'claude'))
    const caller: ReportCaller = { teamId: f.teamId, sessionId: 'holder', groupIds: new Set(),
      group: { canReportProcess: true } as GroupDefinition }
    const frozen = report.submit(caller, { summary: 'Fixed five-minute cutoff', window: '1d' })
    expect(tax(frozen.snapshot).value).toBeCloseTo(5 / 60)

    advice.clock.now = EVENT
    advice.workers = [{ model: 'glm', provider: 'zai', live: 1 }]
    advice.scopes = { glm: 'test-account' }
    advice.limit({ window: 'seven_day', resetsAt: iso(RESET) })
    advice.drain()
    const oldAssessment = recommendations(advice)[0]!.assessments[0]!
    expect(oldAssessment.cutoff).toBe(iso(EVENT))

    f.recover()
    advice.clock.now = RECEIPT
    advice.limits.recoverFromUsage('zai', availableUsage(), { kind: 'push', allowedBySource: true })
    advice.advice.historyWritten([TEAM])
    advice.drain()
    expect(advice.limits.cooldownAt('glm', 'zai', time(5))).toBe(iso(RESET))
    expect(advice.limits.cooldownAt('glm', 'zai', RECEIPT)).toBeNull()
    expect(recommendations(advice)[0]?.assessments[0]).toEqual(oldAssessment)

    await f.reopen()
    const persisted = new ProcessReportService(f.db, new MetricsReader(f.db, Date.now, () => 'claude'))
    expect(persisted.report(f.teamId, frozen.id)).toEqual(frozen)
    for (const [minutes, expected] of [[5, 5], [10, 10], [15, 10]]) {
      const cutoff = time(minutes!)
      expect(f.runtime.limits.cooldownAt('default', 'claude', cutoff)).toBe(cutoff < RECEIPT ? iso(RESET) : null)
      expect(taxAt(f, cutoff).value).toBeCloseTo(expected! / 60)
    }
    const inputs = loadMetricsInputs(f.db, f.teamId, EVENT - DAY, time(15), () => 'claude')
    expect(inputs.limitEvents.get('default')).toMatchObject([{ id: event.id, recoveredAt: RECEIPT, at: iso(EVENT), resetsAt: iso(RESET) }])
  } finally { advice.close(); await f.close() }
})

// @covers: team-process-metrics › Cooling time follows the routing rule › Overlap and renewed limits use their own intervals
test('overlap and renewal contribute their union to each metric window', async () => {
  const f = await cooldownMailbox()
  try {
    addMember(f, 'holder')
    f.limit()
    at(time(2))
    f.limit({ window: 'five_hour', resetsAt: iso(time(15)) })
    f.recover()
    expect(f.runtime.limits.cooldownFor('default', 'claude').until).toBe(iso(time(15)))
    at(time(20))
    f.limit({ resetsAt: iso(time(35)) })
    f.recover(time(25))
    expect(f.runtime.limits.cooldownAt('default', 'claude', time(20))).toBe(iso(time(35)))
    expect(f.runtime.limits.cooldownAt('default', 'claude', time(25))).toBeNull()
    expect(taxAt(f, time(25)).value).toBeCloseTo(20 / 60)
    const split = taxAt(f, time(12) + DAY)
    expect(split.value).toBeCloseTo(8 / 60)
    expect(split.baseline.value).toBeCloseTo(12 / 60)
  } finally { await f.close() }
})

test('S5 applies an exact scoped receipt only to the originating profile in the real metrics population', async () => {
  const f = await cooldownMailbox()
  try {
    addMember(f, 'holder')
    addMember(f, 'other')
    f.limit({ window: 'seven_day_opus' })
    f.limit({ profileId: 'sibling', sessionId: 'other', window: 'seven_day_sonnet' })
    f.limit({ window: 'five_hour', resetsAt: iso(time(12)) })
    f.recover(RECEIPT, ['seven_day_opus'])
    expect(f.runtime.limits.cooldownAt('default', 'claude', RECEIPT)).toBe(iso(time(12)))
    expect(f.runtime.limits.cooldownAt('sibling', 'claude', RECEIPT)).toBe(iso(RESET))
    const breakdown = taxAt(f, time(20)).breakdown!
    expect(breakdown.find(row => row.key === 'default')?.value).toBeCloseTo(12 / 60)
    expect(breakdown.find(row => row.key === 'sibling')?.value).toBeCloseTo(20 / 60)
  } finally { await f.close() }
})

// @covers: team-process-metrics › Cooling time follows the routing rule › Recovery and actual park time are counted separately
test('parked hours follow actual settlement after a receipt shortens cooling', async () => {
  const f = await cooldownMailbox()
  try {
    addMember(f, 'holder')
    const { work } = await f.workThatHitsLimit(true)
    const holder = f.records.get('holder')!
    holder.status = 'working'
    f.runtime.start()
    await f.runtime.dispatcher.settled()
    f.recover()
    await f.runtime.dispatcher.settled()
    expect(f.store.get(work.id)).toEqual({ ...work, parkedUntil: iso(RECEIPT) })
    expect(f.deliveries).toEqual([])
    expect(taxAt(f, time(20)).value).toBeCloseTo((10 + 20) / 60)

    at(time(30))
    holder.status = 'waiting'
    f.runtime.dispatcher.notify()
    await f.runtime.dispatcher.settled()
    expect(f.deliveries).toEqual([work.resumeMessageId!])
    f.runtime.settleRecipient('holder')
    f.runtime.turnEnded('holder', true)
    await f.runtime.dispatcher.settled()
    expect(f.store.get(work.id)).toMatchObject({ state: 'delivered', parkedUntil: null, parkCount: 1 })
    expect(f.store.events.forMessage(work.id).filter(e => e.kind === 'parked')).toHaveLength(1)
    const settled = taxAt(f, time(40))
    expect(settled.value).toBeCloseTo((10 + 30) / 60)
    expect(settled.drill.messages).toMatchObject([{ id: work.id }])
    expect(f.errors).toEqual([])
  } finally { await f.close() }
})

interface ModelFinal { key: string; start: number; reset: number; firstReceipt?: number }

/** Reference for discrete minute commands. Draw the timeline one minute at a time. */
function activeAt(events: readonly ModelFinal[], minute: number) {
  const latest = new Map<string, ModelFinal>()
  for (const event of events) if (event.start <= minute && minute - event.start <= 24 * 60) latest.set(event.key, event)
  return [...latest.values()].filter(event => minute < event.reset && (event.firstReceipt === undefined || minute < event.firstReceipt))
}

test('P2 real cutoff and tax agree with the history of final limits and receipts (seed 0xC00102, 200 cases)', async () => {
  const f = await cooldownMailbox()
  let seed = 0xc00102
  function choose(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 16) % n
  }
  const keys = ['five_hour', 'seven_day']
  try {
    addMember(f, 'holder')
    for (let i = 0; i < propertyCases(200); i++) {
      f.db.run('DELETE FROM profile_limit_events')
      const events: ModelFinal[] = []
      for (let step = 0; step <= 45; step += 3) {
        const key = keys[choose(keys.length)]!
        if (choose(5) < 3) {
          at(time(step))
          const final = choose(4) !== 0
          const reset = step + 1 + choose(40)
          f.limit({ window: key, final, resetsAt: iso(time(reset)) })
          if (final) events.push({ key, start: step, reset })
          if (final && choose(3) === 0) {
            f.limit({ window: key, resetsAt: iso(time(reset + 1)) })
            events.push({ key, start: step, reset: reset + 1 })
          }
        } else {
          f.recover(time(step), [key])
          for (const event of events) if (event.key === key && event.start < step && step < event.reset) event.firstReceipt ??= step
        }
      }
      for (const minute of [choose(15), 15 + choose(30), 45 + choose(44)]) {
        const cutoff = time(minute)
        const active = activeAt(events, minute)
        const expected = active.length ? iso(time(Math.max(...active.map(event => event.reset)))) : null
        expect(f.runtime.limits.cooldownAt('default', 'claude', cutoff), `case ${i}, cutoff ${minute}`).toBe(expected)
        let minutes = 0
        for (let tick = 0; tick < minute; tick++) if (activeAt(events, tick).length > 0) minutes++
        expect(taxAt(f, cutoff).value ?? 0, `case ${i}, tax ${minute}`).toBeCloseTo(minutes / 60, 9)
      }
    }
  } finally { await f.close() }
})
