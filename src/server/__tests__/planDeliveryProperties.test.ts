// plan-completes-on-promotion task 3.4 (V3, I1–I3): properties P1–P3 over
// the production plan composition and the real stores
// (`planDeliveryBench.ts`), run as seeded command sequences through
// `propertyCases`, with a small reference model of the plan's delivery
// (`expected`) deciding where a completion is due. P3 injects a plain Error
// into the completion's event write on a merged finish (the finish must roll
// back whole and the runner's next pass must write it with its completion),
// and a reader fault into a failed finish or the owner's Cancel. The
// persistent-fault test keeps the write failing over several runner passes.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import { mulberry32 } from '../../shared/__tests__/contractFixtures'
import { logger } from '../logger'
import { START_PRECONDITIONS } from '../plans/execution/startPreconditions'
import { PROMOTE_PRECONDITIONS } from '../plans/landing/integration/promotionPreconditions'
import { propertyCases } from './helpers/propertyCases'
import { createPlanWorld, type PlanWorld } from './planHarness'
import { createDeliveryBench, type DeliveryBench } from './planDeliveryBench'

let world: PlanWorld
let b: DeliveryBench
beforeAll(async () => { world = await createPlanWorld('kawai-plan-delivery-props-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
beforeEach(() => { b = createDeliveryBench(world) })
afterEach(() => b.close())

const COMMANDS = ['land', 'complete', 'legacy-complete', 'approve', 'start', 'promote', 'merged', 'failed', 'cancelled', 'complete-owner', 'cancel-owner', 'reopen', 'replay'] as const
type Command = typeof COMMANDS[number]
/** The full-property run (CI, --full-properties) executes four times the local cases over one database. */
const PROPERTY_TIMEOUT_MS = 600_000

/** Progress commands weigh more, so a 12-command sequence lands, completes, and promotes. */
const WEIGHTS: Record<Command, number> = {
  land: 4, complete: 4, 'legacy-complete': 1, approve: 1, start: 4, promote: 4, merged: 4, failed: 1, cancelled: 1, 'complete-owner': 1, 'cancel-owner': 1, reopen: 2, replay: 2,
}

/** The reference model: what the plan's rows must say after each command. */
interface Model {
  planId: string
  changes: string[]
  lifecycle: 'open' | 'completed' | 'cancelled'
  approved: number
  /** The last execution: id, revision, state. */
  last: { id: string; revision: number; state: 'running' | 'done' | 'stopped' } | null
  landedMax: number
  promotedThrough: number
  promotion: { id: string; throughSeq: number } | null
  lastFinished: { id: string; outcome: 'merged' | 'cancelled' | 'failed:ci-failed' } | null
  /** Executions whose exec:<E>:complete is recorded. */
  completed: Set<string>
  /** The command ids of the legacy fixture completions, which P1 does not judge. */
  legacy: Set<string>
}

/** How often a run reached each interesting branch: a property that never reaches one proves nothing about it. */
const reach = { owedMerge: 0, idleMerge: 0, replayedCompletion: 0, replay: 0 }

/** (a)–(e) after the trigger's own writes: is a system completion due? */
function due(m: Model, through = m.promotedThrough): boolean {
  return m.lifecycle === 'open' && m.last !== null && m.last.state === 'done' && m.last.revision === m.approved
    && m.landedMax <= through && !m.completed.has(m.last.id)
}

/** A fixture plan in integration mode with 1–3 changes; change names are team-unique while a running execution owns them. */
function fixture(rand: () => number, seed: number): Model {
  const changes = ['a', 'b', 'c'].slice(0, 1 + Math.floor(rand() * 3)).map(change => `${change}${seed}`)
  const planId = b.plan('integration-branch', changes)
  for (const change of changes) b.linkTask(planId, change, 'done')
  return { planId, changes, lifecycle: 'open', approved: 1, last: null, landedMax: 0, promotedThrough: 0, promotion: null, lastFinished: null, completed: new Set(), legacy: new Set() }
}

/** Run one command if its preconditions hold; returns whether it ran. */
async function run(m: Model, command: Command, rand: () => number, p3: boolean): Promise<boolean> {
  const running = m.last?.state === 'running' ? m.last : null
  switch (command) {
    case 'land': {
      const waiting = running && b.executions.changes(running.id).find(row => row.state !== 'landed')
      if (!running || !waiting) return false
      m.landedMax = b.land(running.id, waiting.change)
      return true
    }
    case 'complete': {
      if (!running || b.executions.changes(running.id).some(row => row.state !== 'landed')) return false
      const owed = m.lifecycle === 'open' && running.revision === m.approved && m.landedMax <= m.promotedThrough && !m.completed.has(running.id)
      expect(b.complete(running.id)).toBe(true)
      running.state = 'done'
      if (owed) { m.completed.add(running.id); m.lifecycle = 'completed' }
      return true
    }
    case 'legacy-complete':
      // The old code's completion on the last landing (X2: such plans stay as they are): exec:<E>:complete before any promotion.
      if (m.lifecycle !== 'open' || m.last?.state !== 'done' || m.last.revision !== m.approved || m.completed.has(m.last.id)) return false
      expect(b.plans.completeBySystem(m.planId, m.last.id).ok).toBe(true)
      m.completed.add(m.last.id)
      m.legacy.add(`exec:${m.last.id}:complete`)
      m.lifecycle = 'completed'
      return true
    case 'approve':
      if (m.lifecycle !== 'open') return false
      m.approved = b.approve(m.planId, 'integration-branch', m.changes)
      return true
    case 'start':
      if (m.lifecycle !== 'open' || running || m.promotion) return false
      m.last = { id: b.start(m.planId, 'integration-branch'), revision: m.approved, state: 'running' }
      return true
    case 'promote':
      if (running || m.promotion || m.landedMax <= m.promotedThrough) return false
      m.promotion = { id: b.promoteToFinish(m.planId, undefined, 'ci'), throughSeq: m.landedMax }
      return true
    case 'merged': {
      if (!m.promotion) return false
      const promotion = m.promotion
      b.recordMerge(promotion.id)
      const owed = due(m, Math.max(m.promotedThrough, promotion.throughSeq))
      if (owed) reach.owedMerge += 1
      else reach.idleMerge += 1
      if (m.last !== null && m.completed.has(m.last.id) && m.lifecycle === 'open') reach.replayedCompletion += 1
      const before = b.events(m.planId).length
      if (p3) {
        // P3: the fault is armed on every merged finish; it fires only where a completion write is due.
        b.store.completionFaults = 1
        if (owed) {
          expect(() => b.finish(promotion.id, 'merged')).toThrow('injected completion write fault')
          expect(b.events(m.planId).length).toBe(before)
          expect(b.lifecycle(m.planId)).toBe('open')
          expect(b.integration.promotion(promotion.id)).toMatchObject({ state: 'running', step: 'finish', mergeSha: 'm'.repeat(40) })
        }
        expect(b.store.completionFaults).toBe(owed ? 0 : 1)
        b.store.completionFaults = 0
        if (owed) await b.runner.pass(b.teamId)
        else expect(b.finish(promotion.id, 'merged')).toBe(true)
      } else {
        expect(b.finish(promotion.id, 'merged')).toBe(true)
      }
      const added = b.events(m.planId).slice(before).map(event => [event.kind, event.commandId])
      const frame = [['promotion-finished', `promo:${promotion.id}:finish`], ...(owed ? [['completed', `exec:${m.last!.id}:complete`]] : [])]
      expect(added).toEqual(frame)
      m.promotedThrough = Math.max(m.promotedThrough, promotion.throughSeq)
      if (owed) { m.completed.add(m.last!.id); m.lifecycle = 'completed' }
      m.lastFinished = { id: promotion.id, outcome: 'merged' }
      m.promotion = null
      return true
    }
    case 'failed':
    case 'cancelled': {
      if (!m.promotion) return false
      const outcome = command === 'failed' ? 'failed:ci-failed' : 'cancelled'
      expect(b.finish(m.promotion.id, outcome)).toBe(true)
      m.lastFinished = { id: m.promotion.id, outcome }
      m.promotion = null
      return true
    }
    case 'complete-owner':
      if (m.lifecycle !== 'open') return false
      expect((await b.plans.close(b.human, { planId: m.planId, outcome: 'completed', reason: 'Owner done', commandId: `own-${rand()}` })).ok).toBe(true)
      m.lifecycle = 'completed'
      if (running) running.state = 'stopped' // the close hook stops the plan's running execution
      return true
    case 'cancel-owner':
      if (m.lifecycle !== 'open') return false
      expect((await b.cancel(m.planId)).ok).toBe(true)
      m.lifecycle = 'cancelled'
      if (running) running.state = 'stopped'
      return true
    case 'reopen':
      if (m.lifecycle === 'open') return false
      expect(b.reopen(m.planId).ok).toBe(true)
      m.lifecycle = 'open'
      return true
    case 'replay': {
      if (!m.lastFinished) return false
      reach.replay += 1
      const rows = JSON.stringify([b.events(m.planId), b.store.get(m.planId), b.integration.promotionsOf(m.planId)])
      expect(b.finish(m.lastFinished.id, m.lastFinished.outcome)).toBe(false)
      expect(JSON.stringify([b.events(m.planId), b.store.get(m.planId), b.integration.promotionsOf(m.planId)])).toBe(rows) // P2
      return true
    }
  }
}

/** P1 and P2 after every command, and the model against the rows. */
function invariants(m: Model): void {
  const plan = b.store.get(m.planId)!
  expect(plan.lifecycle).toBe(m.lifecycle)
  // P1: every system completion was written while its reading was delivered with nothing unpromoted.
  for (const entry of b.store.completionReadings.filter(row => row.planId === m.planId && row.actor === 'system' && !m.legacy.has(row.commandId ?? ''))) {
    expect(entry.reading).toMatchObject({ delivery: 'delivered', unpromoted: [] })
  }
  // P2: at most one system completed event per execution, and exactly the model's.
  const system = b.completions(m.planId).map(event => event.commandId)
  expect(new Set(system).size).toBe(system.length)
  expect(system.sort()).toEqual([...m.completed].map(id => `exec:${id}:complete`).sort())
}

async function sequence(seed: number, p3: boolean): Promise<number> {
  const rand = mulberry32(seed)
  const m = fixture(rand, seed)
  let ran = 0
  // Every fourth sequence starts as a legacy plan the old code completed on landing, reopened by the owner (C3a's history).
  if (seed % 4 === 0) {
    for (const command of ['start', ...m.changes.map(() => 'land'), 'complete', 'legacy-complete', 'reopen'] as Command[]) {
      expect(await run(m, command, rand, p3)).toBe(true)
      invariants(m)
    }
  }
  for (let step = 0; step < 12; step++) {
    // A weighted draw among the commands, retried in that order until one is enabled, so sequences reach promotions.
    const order = COMMANDS.map(command => ({ command, key: rand() ** (1 / WEIGHTS[command]) })).sort((x, y) => y.key - x.key)
    for (const { command } of order) {
      if (!(await run(m, command, rand, p3))) continue
      ran += 1
      break
    }
    invariants(m)
  }
  return ran
}

describe('P1–P3 over seeded command sequences (3.4, V3)', () => {
  test('P1 (never completed while unpromoted) and P2 (at most once): seed 0x5eed0c0d, 200 cases', async () => {
    const cases = propertyCases(200)
    const base = 0x5eed0c0d
    let commands = 0
    for (const key of Object.keys(reach) as Array<keyof typeof reach>) reach[key] = 0
    for (let index = 0; index < cases; index++) commands += await sequence(base + index, false)
    expect(commands).toBeGreaterThan(cases)
    expect(reach).toEqual({ owedMerge: expect.any(Number), idleMerge: expect.any(Number), replayedCompletion: expect.any(Number), replay: expect.any(Number) })
    expect(Object.entries(reach).filter(([, count]) => count === 0)).toEqual([])
  }, PROPERTY_TIMEOUT_MS)

  test('P3 (finish atomicity): the same sequences with the completion write fault armed on every merged finish', async () => {
    const cases = propertyCases(200)
    const base = 0x5eed0c0d
    for (const key of Object.keys(reach) as Array<keyof typeof reach>) reach[key] = 0
    for (let index = 0; index < cases; index++) await sequence(base + index, true)
    expect([reach.owedMerge > 0, reach.idleMerge > 0]).toEqual([true, true])
  }, PROPERTY_TIMEOUT_MS)

  test('P3 second mode: a reader fault inside a failed finish or the owner\'s Cancel rolls back only that finish; the next pass commits it (C5): seed 0x5eed0c0e, 100 cases', async () => {
    const cases = propertyCases(100)
    for (let index = 0; index < cases; index++) {
      const rand = mulberry32(0x5eed0c0e + index)
      const changes = ['a', 'b', 'c'].slice(0, 1 + Math.floor(rand() * 3)).map(change => `${change}${index}`)
      const { planId } = b.awaiting(changes)
      const promotionId = b.promoteToFinish(planId, undefined, 'ci')
      const cancel = rand() < 0.5
      const before = b.events(planId).length
      b.store.readerCalls = []
      if (cancel) {
        // The Cancel's own command reads delivery once in its summary; the fault fires on the finish's first read.
        b.store.readerFaultAt = 2
        await expect(b.composed.promotions.cancel(b.human, { promotionId, reason: 'Stop', commandId: `cancel-${index}` })).rejects.toThrow('injected delivery reader fault')
        expect(b.events(planId).slice(before).map(event => event.kind)).toEqual(['promotion-cancelled'])
        expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'running', step: 'ci', cancelReason: 'Stop' })
        await b.runner.pass(b.teamId)
      } else {
        b.store.readerFaultAt = 1
        expect(() => b.finish(promotionId, 'failed:ci-failed')).toThrow('injected delivery reader fault')
        expect(b.events(planId).length).toBe(before)
        expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'running', step: 'ci', outcome: null })
        // The runner's next pass decides the failure again and finishes it through the same call.
        expect(b.finish(promotionId, 'failed:ci-failed')).toBe(true)
      }
      expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'finished', outcome: cancel ? 'cancelled' : 'failed:ci-failed' })
      expect(b.events(planId).slice(before).map(event => event.kind)).toEqual([...(cancel ? ['promotion-cancelled'] : []), 'promotion-finished'])
      expect([b.lifecycle(planId), b.state(planId)]).toEqual(['open', 'awaiting-promotion'])
    }
  }, PROPERTY_TIMEOUT_MS)

  // @covers: integration-promotion › A merged promotion completes a delivered plan › A persistent completion write error
  test('a persistent completion write error: each pass rolls back and logs promotion_step_failed; Promote and Start stay refused; another plan still lands', async () => {
    const { planId, executionId } = b.awaiting()
    const promotionId = b.promoteToFinish(planId)
    const errors = spyOn(logger, 'error')
    try {
      b.store.completionFaults = Number.MAX_SAFE_INTEGER
      for (let pass = 0; pass < 3; pass++) await b.runner.pass(b.teamId)
      expect(errors.mock.calls.filter(call => call[0] === 'promotion_step_failed').length).toBe(3)
      expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'running', step: 'finish', mergeSha: 'm'.repeat(40) })
      expect(b.finishes(planId)).toEqual([])
      expect(b.lifecycle(planId)).toBe('open')
      // This plan's Start (promotion-idle) and Promote (no-promotion) refuse while the promotion runs.
      const runningPromotion = b.integration.runningPromotion(planId)
      expect(runningPromotion?.id).toBe(promotionId)
      const idle = START_PRECONDITIONS.find(entry => entry.name === 'promotion-idle')!
      const noPromotion = PROMOTE_PRECONDITIONS.find(entry => entry.name === 'no-promotion')!
      expect(idle.check({ runningPromotion } as never)).toContain(`is running at step finish`)
      expect(noPromotion.check({ runningPromotion } as never)).toContain('is still running (step finish)')
      // The landing slot is free: another plan's change takes it.
      const other = b.plan('direct', ['x'])
      const otherExecution = b.start(other, 'direct')
      const row = b.executions.change(otherExecution, 'x')!
      expect(b.executions.transition(otherExecution, 'x', { state: row.state, generation: row.generation }, { state: 'landing' })).not.toBeNull()
      expect(b.executions.slot(b.teamId)).toMatchObject({ holderKind: 'change' })
      // The fault cleared, the next pass finishes with the completion.
      b.store.completionFaults = 0
      await b.runner.pass(b.teamId)
      expect(b.events(planId).slice(-2).map(event => [event.kind, event.commandId])).toEqual([
        ['promotion-finished', `promo:${promotionId}:finish`], ['completed', `exec:${executionId}:complete`],
      ])
    } finally {
      errors.mockRestore()
    }
  })
})
