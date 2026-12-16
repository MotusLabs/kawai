// plan-completes-on-promotion tasks 3.1–3.4 (V2, V3, A2, A4, A5, I1–I4): the
// completion triggers' rows C1–C7 with C2a, C3a and C3b (`planDeliveryRows.ts`,
// a table asserted by `runRow`: each row's event frame, lifecycle and
// displayed state) and the properties P1–P3 (`planDeliveryModel.ts`, seeded
// command sequences through `propertyCases`), over the production plan
// composition (`composePlanServices` sets the delivery reader) and the real
// stores (`planDeliveryBench.ts`). P3 injects a plain Error into the
// completion's event write on a merged finish, and a reader fault into a
// failed finish or the owner's Cancel; the next real runner pass commits what
// the fault rolled back. The persistent-fault test keeps the write failing
// over several passes.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import { mulberry32 } from '../../shared/__tests__/contractFixtures'
import { somethingToPromote } from '../../shared/planIntegration'
import { logger } from '../logger'
import { START_PRECONDITIONS } from '../plans/execution/startPreconditions'
import { PROMOTE_PRECONDITIONS } from '../plans/landing/integration/promotionPreconditions'
import { PlanStore } from '../plans/planStore'
import { propertyCases } from './helpers/propertyCases'
import { createPlanWorld, type PlanWorld } from './planHarness'
import { createDeliveryBench, type DeliveryBench } from './planDeliveryBench'
import { PROPERTY_TIMEOUT_MS, reach, sequence, useModelBench } from './planDeliveryModel'
import { awaiting, ROWS, runRow, useRowsBench } from './planDeliveryRows'

let world: PlanWorld
let b: DeliveryBench
beforeAll(async () => { world = await createPlanWorld('kawai-plan-delivery-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
beforeEach(() => {
  b = createDeliveryBench(world)
  useRowsBench(b)
  useModelBench(b)
})
afterEach(() => b.close())

describe('the execution-completion trigger (3.1, D2)', () => {
  // @covers: plan-execution › An execution completes when its changes have landed › The last landing completes the plan
  test('C1: a direct plan\'s last landing completes it with exec:<E>:complete by the system, as before', async () => {
    const ctx = await runRow(ROWS.C1!)
    expect(b.executions.execution(ctx.executionId)).toMatchObject({ state: 'finished', outcome: 'completed' })
  })

  // @covers: plans › Plan state is derived from lifecycle, approval, and links › A direct revision after integration work merged outside Kawai
  test('C1 (T3u): a direct revision after integration work merged outside Kawai completes on its landing; reopened, it shows In progress', async () => {
    const ctx = await runRow(ROWS.C1u!)
    expect(b.store.delivery(ctx.planId)).toMatchObject({ unpromoted: [{ branch: b.branchOf(ctx.planId), targetBranch: 'master' }] })
    expect(b.reopen(ctx.planId).ok).toBe(true)
    expect(b.state(ctx.planId)).toBe('in-progress')
    expect(b.store.delivery(ctx.planId).delivery).toBe('delivered')
  })

  // @covers: plan-execution › An execution completes when its changes have landed › An integration plan's last landing leaves the plan open
  // @covers: plans › Plan state is derived from lifecycle, approval, and links › Landed but unpromoted
  test('C2: an integration plan\'s last landing completes the execution and leaves the plan open, Awaiting promotion, with no plan write', async () => {
    const ctx = await runRow(ROWS.C2!)
    expect(b.executions.execution(ctx.executionId)).toMatchObject({ state: 'finished', outcome: 'completed' })
    expect(b.completions(ctx.planId)).toEqual([])
  })

  // @covers: integration-landing › Landing on the integration branch is acceptance, not delivery › The plan awaits promotion
  test('C2: the plan awaits promotion and its view shows the branch as not yet promoted', async () => {
    const ctx = await runRow(ROWS.C2!)
    const [view] = b.plans.detailWithExecutions(ctx.planId).integration!
    expect(view).toMatchObject({ branch: b.branchOf(ctx.planId), promotedThroughSeq: 0 })
    expect(somethingToPromote(view!)).toBe(true)
    expect(b.store.summary(b.store.get(ctx.planId)!).state).toBe('awaiting-promotion')
  })

  // @covers: integration-landing › Landing on the integration branch is acceptance, not delivery › A newer approval during the run
  test('C2a: r2 approved while E runs; the last landing completes E and the plan stays open, In progress, with no completion event', async () => {
    const ctx = await runRow(ROWS.C2a!)
    expect(b.executions.execution(ctx.executionId)).toMatchObject({ state: 'finished', outcome: 'completed' })
    expect(b.completions(ctx.planId)).toEqual([])
  })

  // @covers: plan-execution › An execution completes when its changes have landed › A newer approved revision keeps the plan open
  test('C2a (direct): a later approved revision keeps the plan open when the execution\'s last change lands', async () => {
    const ctx = await runRow(ROWS.C2aDirect!)
    expect(b.executions.execution(ctx.executionId)).toMatchObject({ state: 'finished', outcome: 'completed' })
  })

  test('C6 (execution trigger): a plan that is not open gains no event and keeps its lifecycle', async () => {
    await runRow(ROWS.C6exec!)
  })

  // @covers: plans › Plan state is derived from lifecycle, approval, and links › Ready becomes In progress
  test('T6: a Ready plan shows In progress once a task is linked, with no plan write', () => {
    const planId = b.plan('direct', ['a'])
    expect(b.state(planId)).toBe('ready')
    const [plan, events] = [b.store.get(planId), b.events(planId)]
    b.linkTask(planId, 'a', 'active')
    expect(b.state(planId)).toBe('in-progress')
    expect([b.store.get(planId), b.events(planId)]).toEqual([plan, events])
  })

  // @covers: plans › Plan state is derived from lifecycle, approval, and links › Draft until approved
  test('T2: an open plan with a revision in review and none approved shows Draft', () => {
    const planId = b.store.insertPlan({ teamId: b.teamId, title: 'Draft', creator: { kind: 'human', sessionId: null } })
    b.store.insertRevision(planId, { content: b.store.revision(b.plan('direct', ['a']), 1)!.content, contentHash: 'in-review', pin: null, author: { kind: 'agent', sessionId: 'lead' } })
    expect(b.store.revisions(planId).map(revision => revision.status)).toEqual(['in_review'])
    expect(b.state(planId)).toBe('draft')
  })

  // @covers: plans › Plan state is derived from lifecycle, approval, and links › A new revision leaves Awaiting promotion
  test('T8: approving a later revision of an Awaiting promotion plan shows In progress, and Promote stays offered', () => {
    const { planId } = awaiting()
    b.approve(planId, 'integration-branch', ['a'])
    expect(b.state(planId)).toBe('in-progress')
    expect(somethingToPromote(b.plans.detailWithExecutions(planId).integration![0]!)).toBe(true)
  })

  test('1.3/2.2: the wired reader reads T3, T4 and T5 with the last execution\'s id; a bare PlanStore reads In progress for the T4 rows', async () => {
    const direct = await runRow(ROWS.C1!)
    expect(b.reopen(direct.planId).ok).toBe(true)
    expect(b.store.delivery(direct.planId)).toEqual({ delivery: 'delivered', executionId: direct.executionId, unpromoted: [] }) // T3
    const ctx = awaiting()
    expect(b.store.delivery(ctx.planId)).toEqual({ delivery: 'awaiting-promotion', executionId: ctx.executionId, unpromoted: [{ branch: b.branchOf(ctx.planId), targetBranch: 'master' }] }) // T4
    expect(new PlanStore(b.db.db).summary(b.store.get(ctx.planId)!).state).toBe('in-progress') // no reader set: today's state
    expect(b.finish(b.promoteToFinish(ctx.planId), 'merged')).toBe(true)
    expect(b.reopen(ctx.planId).ok).toBe(true)
    expect(b.store.delivery(ctx.planId)).toEqual({ delivery: 'delivered', executionId: ctx.executionId, unpromoted: [] }) // T5
  })
})

describe('the merged finish (3.3, D3)', () => {
  // @covers: integration-promotion › A merged promotion completes a delivered plan › The promotion completes the plan
  test('C3: promotion-finished, then completed exec:<E>:complete by the system, in one finish', async () => {
    const ctx = await runRow(ROWS.C3!)
    expect(b.integration.promotion(ctx.promotionId!)).toMatchObject({ state: 'finished', outcome: 'merged' })
  })

  // @covers: integration-promotion › A merged promotion completes a delivered plan › A completion write error rolls the finish back
  test('P3 one-time fault: the finish throws and rolls back whole; the next runner pass writes the finish and the completion together', async () => {
    const { planId, executionId } = awaiting()
    const promotionId = b.promoteToFinish(planId)
    const failed = spyOn(logger, 'error')
    try {
      b.store.completionFaults = 1
      const before = b.events(planId).length
      expect(() => b.finish(promotionId, 'merged')).toThrow('injected completion write fault')
      expect(b.events(planId).length).toBe(before)
      expect(b.lifecycle(planId)).toBe('open')
      expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'running', step: 'finish', mergeSha: 'm'.repeat(40), outcome: null })
      expect(b.store.completionFaults).toBe(0)
      // The runner's next pass, the fault cleared.
      const events: Array<[string, string | null, string]> = []
      const start = b.events(planId).length
      await b.runner.pass(b.teamId)
      events.push(...b.events(planId).slice(start).map((event): [string, string | null, string] => [event.kind, event.commandId, event.actor.kind]))
      expect(events).toEqual([
        ['promotion-finished', `promo:${promotionId}:finish`, 'system'],
        ['completed', `exec:${executionId}:complete`, 'system'],
      ])
      expect(b.lifecycle(planId)).toBe('completed')
      expect(failed.mock.calls.filter(call => (call[0] as string) === 'promotion_step_failed')).toEqual([])
    } finally {
      failed.mockRestore()
    }
  })

  test('C3 (control twin of C4 T3u): with B2 absent, the merge of B1 completes the plan for E2', async () => {
    const ctx = await runRow(ROWS.C3twin!)
    // The reading the finish completed on: delivered for E2 with an empty unpromoted list, so C4 (T3u) differs only by B2 (M8).
    expect(b.store.completionReadings.filter(row => row.planId === ctx.planId)).toEqual([{ planId: ctx.planId, commandId: `exec:${ctx.executionId}:complete`, actor: 'system',
      reading: { delivery: 'delivered', executionId: ctx.executionId, unpromoted: [] } }])
  })

  test('C4 (T3u): with B2 still unpromoted, the reading is delivered but (d) fails, so the merge of B1 completes nothing (M8)', async () => {
    const ctx = await runRow(ROWS.C4T3u!)
    expect(b.store.delivery(ctx.planId)).toEqual({ delivery: 'delivered', executionId: ctx.executionId, unpromoted: [{ branch: `${b.branchOf(ctx.planId)}-b2`, targetBranch: 'master' }] })
  })

  // @covers: integration-promotion › A merged promotion completes a delivered plan › A reopened plan's promotion merges
  test('C3a: a reopened plan\'s merge replays exec:<E>:complete and leaves it open; Complete without a reason then follows R3, or R4 with an open task', async () => {
    const ctx = await runRow(ROWS.C3a!)
    expect(b.completions(ctx.planId).length).toBe(1)
    const done = await b.plans.close(b.human, { planId: ctx.planId, outcome: 'completed', commandId: 'c3a-r3' })
    expect(done).toMatchObject({ ok: true, event: { kind: 'completed', actor: { kind: 'human' } } })
    // R4: the same history, then an open task linked to the landed change before the owner completes.
    const other = await runRow(ROWS.C3a!)
    b.linkTask(other.planId, 'a', 'active')
    const refused = await b.plans.close(b.human, { planId: other.planId, outcome: 'completed', commandId: 'c3a-r4' })
    expect(refused).toEqual({ ok: false, reason: 'invalid', message: 'Changes not done: a. Completing anyway needs a reason.' })
    expect(b.lifecycle(other.planId)).toBe('open')
  })

  test('C3b: exec:<E>:complete recorded with another payload refuses as payload; the finish commits alone', async () => {
    const error = spyOn(b.plans, 'completeBySystemWithin')
    try {
      await runRow(ROWS.C3b!)
      expect(error.mock.results.map(result => result.value)).toEqual([expect.objectContaining({ ok: false, reason: 'payload' })])
    } finally {
      error.mockRestore()
    }
  })

  test('C4 (T4): a promotion that leaves other landed work unpromoted completes nothing', async () => {
    await runRow(ROWS.C4T4!)
  })

  // @covers: integration-promotion › A merged promotion completes a delivered plan › A newer approved revision keeps the plan open
  test('C4 (T8): r2 approved before the earlier execution\'s promotion merges: recorded as merged, the plan stays open', async () => {
    const ctx = await runRow(ROWS.C4T8!)
    expect(b.integration.promotion(ctx.promotionId!)).toMatchObject({ outcome: 'merged' })
  })

  test('C4 (T7): the increment of an execution the owner stopped is promoted; the plan stays open', async () => {
    await runRow(ROWS.C4T7!)
  })

  // @covers: integration-promotion › A merged promotion completes a delivered plan › A failed promotion keeps the plan open
  test('C5: a failed promotion never invokes the completion callback; the summary still reads delivery once; Promote, Start, and approval stay available', async () => {
    const ctx = await runRow(ROWS.C5failed!)
    expect(ctx.reads).toEqual([ctx.planId])
    expect(b.integration.runningPromotion(ctx.planId)).toBeNull()
    expect(somethingToPromote(b.plans.detailWithExecutions(ctx.planId).integration![0]!)).toBe(true)
    expect(b.executions.running(ctx.planId)).toBeNull()
  })

  test('C5 (cancelled): a cancelled finish never invokes the completion callback either', () => {
    const ctx = awaiting()
    const promotionId = b.promoteToFinish(ctx.planId, undefined, 'ci')
    b.store.readerCalls = []
    const events = b.events(ctx.planId).length
    expect(b.finish(promotionId, 'cancelled')).toBe(true)
    expect(b.store.readerCalls).toEqual([ctx.planId])
    expect(b.events(ctx.planId).slice(events).map(event => event.kind)).toEqual(['promotion-finished'])
    expect(b.state(ctx.planId)).toBe('awaiting-promotion')
  })

  // @covers: integration-promotion › A merged promotion completes a delivered plan › The owner closed the plan during the promotion
  test('C6 (finish): the owner cancels while the promotion runs; it is recorded as merged and the plan stays cancelled', async () => {
    const ctx = await runRow(ROWS.C6finish!)
    expect(b.integration.promotion(ctx.promotionId!)).toMatchObject({ outcome: 'merged' })
    expect(b.completions(ctx.planId)).toEqual([])
  })

  test('C7: a replayed finish writes nothing and never runs the completion callback', async () => {
    const ctx = await runRow(ROWS.C3!)
    const within = spyOn(b.plans, 'completeBySystemWithin')
    try {
      const events = b.events(ctx.planId).length
      expect(b.finish(ctx.promotionId!, 'merged')).toBe(false)
      expect(b.plans.recordPromotionEvent(ctx.planId, { kind: 'promotion-finished', promotionId: ctx.promotionId!, outcome: 'merged' }, () => true)).toMatchObject({ ok: true, replayed: true })
      expect(within).not.toHaveBeenCalled()
      expect(b.events(ctx.planId).length).toBe(events)
    } finally {
      within.mockRestore()
    }
  })
})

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

  test('P3 second mode: a reader fault inside a failed finish or the owner\'s Cancel rolls back only that finish; the next runner pass commits it (C5): seed 0x5eed0c0e, 100 cases', async () => {
    const cases = propertyCases(100)
    for (let index = 0; index < cases; index++) {
      const rand = mulberry32(0x5eed0c0e + index)
      const changes = ['a', 'b', 'c'].slice(0, 1 + Math.floor(rand() * 3)).map(change => `${change}${index}`)
      const { planId } = b.awaiting(changes)
      const cancel = rand() < 0.5
      // Cancel at `ci`; or a failure the real planner decides at `branch`, its create-promotion-branch effect failed.
      const promotionId = cancel ? b.promoteToFinish(planId, undefined, 'ci') : b.stageFailedBranch(planId)
      const before = b.events(planId).length
      b.store.readerCalls = []
      if (cancel) {
        // The Cancel's own command reads delivery once in its summary; the fault fires on the finish's first read.
        b.store.readerFaultAt = 2
        await expect(b.composed.promotions.cancel(b.human, { promotionId, reason: 'Stop', commandId: `cancel-${index}` })).rejects.toThrow('injected delivery reader fault')
        expect(b.events(planId).slice(before).map(event => event.kind)).toEqual(['promotion-cancelled'])
        expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'running', step: 'ci', cancelReason: 'Stop' })
      } else {
        // The runner's pass decides failed:effect-failed; the fault fires on the finish summary's read, its one read.
        b.store.readerFaultAt = 1
        const errors = spyOn(logger, 'error')
        try {
          await b.runner.pass(b.teamId)
          expect(errors.mock.calls.filter(call => call[0] === 'promotion_step_failed').map(call => String((call[1] as { error: string }).error)))
            .toEqual(['Error: injected delivery reader fault'])
        } finally { errors.mockRestore() }
        expect(b.store.readerCalls).toEqual([planId])
        expect(b.events(planId).length).toBe(before)
        expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'running', step: 'branch', outcome: null })
      }
      // The next real runner pass commits the finish the fault rolled back.
      await b.runner.pass(b.teamId)
      expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'finished', outcome: cancel ? 'cancelled' : 'failed:effect-failed' })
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
