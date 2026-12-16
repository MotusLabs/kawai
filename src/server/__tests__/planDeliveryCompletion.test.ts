// plan-completes-on-promotion tasks 3.1–3.3 (V2, A2, A4, A5, I1–I4): the
// completion triggers' rows C1–C7 with C2a, C3a and C3b, as a table over the
// production plan composition (`composePlanServices` sets the delivery
// reader) and the real stores (`planDeliveryBench.ts`). Every row states its
// event frame — the events the trigger adds, in order, as kind, command id
// and actor — and the lifecycle and displayed state it leaves; `runRow`
// asserts them all the same way.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import { logger } from '../logger'
import type { PlanDisplayState, PlanLifecycle } from '../../shared/plans'
import { somethingToPromote } from '../../shared/planIntegration'
import { createPlanWorld, type PlanWorld } from './planHarness'
import { createDeliveryBench, type DeliveryBench } from './planDeliveryBench'

let world: PlanWorld
let b: DeliveryBench
beforeAll(async () => { world = await createPlanWorld('kawai-plan-delivery-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
beforeEach(() => { b = createDeliveryBench(world) })
afterEach(() => b.close())

interface Ctx { planId: string; executionId: string; promotionId?: string; reads?: string[] }
type Frame = Array<['promotion-finished', 'promo'] | ['completed', 'exec']>
interface CRow {
  id: string
  /** The plan, its execution, and the promotion the trigger finishes, before the trigger. */
  setup: () => Ctx | Promise<Ctx>
  trigger: (ctx: Ctx) => unknown
  frame: Frame
  lifecycle: PlanLifecycle
  state: PlanDisplayState
}

/** An integration plan whose execution completed with its candidates landed and its tasks done: T4. */
function awaiting(changes = ['a']): Ctx {
  const ctx = b.awaiting(changes)
  expect(b.state(ctx.planId)).toBe('awaiting-promotion')
  return ctx
}

/** An awaiting plan with a promotion of its branch at `finish`, its merge recorded. */
const promoted = (ctx: Ctx = awaiting()): Ctx => ({ ...ctx, promotionId: b.promoteToFinish(ctx.planId) })

/**
 * The T3u fixture (C4) and its C3 control twin: revision 1 landed on B1 (and,
 * with `b2`, a landed candidate on B2), both merged outside Kawai; direct
 * revision 2 ran as E2 and finished as completed through
 * `finishExecution` alone (`exec:<E2>:complete` unused); a promotion of B1.
 */
function directAfterIntegration(b2: boolean): Ctx {
  const { planId, executionId: e1 } = awaiting()
  if (b2) b.landCandidate(planId, `${b.branchOf(planId)}-b2`, e1, 'a')
  b.approve(planId, 'direct', ['b'])
  const e2 = b.start(planId, 'direct')
  b.land(e2, 'b')
  b.linkTask(planId, 'b', 'done')
  expect(b.executions.finishExecution(e2, 'completed')).toBe(true)
  return { planId, executionId: e2, promotionId: b.promoteToFinish(planId) }
}

const ROWS: Record<string, CRow> = {
  C1: {
    id: 'C1', frame: [['completed', 'exec']], lifecycle: 'completed', state: 'completed',
    setup: () => {
      const planId = b.plan('direct', ['a'])
      const executionId = b.start(planId, 'direct')
      b.land(executionId, 'a')
      return { planId, executionId }
    },
    trigger: ctx => expect(b.complete(ctx.executionId)).toBe(true),
  },
  C1u: {
    id: 'C1 (T3u)', frame: [['completed', 'exec']], lifecycle: 'completed', state: 'completed',
    setup: () => {
      // Revision 1 landed on an integration branch; its commit reached master outside Kawai, so no Kawai promotion merged it.
      const { planId } = awaiting()
      b.approve(planId, 'direct', ['b'])
      const executionId = b.start(planId, 'direct')
      b.land(executionId, 'b')
      b.linkTask(planId, 'b', 'done')
      return { planId, executionId }
    },
    trigger: ctx => expect(b.complete(ctx.executionId)).toBe(true),
  },
  C2: {
    id: 'C2', frame: [], lifecycle: 'open', state: 'awaiting-promotion',
    setup: () => {
      const planId = b.plan('integration-branch', ['a'])
      const executionId = b.start(planId, 'integration-branch')
      b.land(executionId, 'a')
      b.linkTask(planId, 'a', 'done')
      return { planId, executionId }
    },
    trigger: ctx => expect(b.complete(ctx.executionId)).toBe(true),
  },
  C2a: {
    id: 'C2a', frame: [], lifecycle: 'open', state: 'in-progress',
    setup: () => {
      const planId = b.plan('integration-branch', ['a'])
      const executionId = b.start(planId, 'integration-branch')
      b.linkTask(planId, 'a', 'done')
      b.approve(planId, 'integration-branch', ['a']) // r2, approved while E (r1) runs
      b.land(executionId, 'a')
      return { planId, executionId }
    },
    trigger: ctx => expect(b.complete(ctx.executionId)).toBe(true),
  },
  C2aDirect: {
    id: 'C2a (direct)', frame: [], lifecycle: 'open', state: 'in-progress',
    setup: () => {
      const planId = b.plan('direct', ['a'])
      const executionId = b.start(planId, 'direct')
      b.linkTask(planId, 'a', 'done')
      b.approve(planId, 'direct', ['a'])
      b.land(executionId, 'a')
      return { planId, executionId }
    },
    trigger: ctx => expect(b.complete(ctx.executionId)).toBe(true),
  },
  C3: {
    id: 'C3', frame: [['promotion-finished', 'promo'], ['completed', 'exec']], lifecycle: 'completed', state: 'completed',
    setup: () => promoted(),
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
  C3twin: {
    id: 'C3 (control twin of C4 T3u)', frame: [['promotion-finished', 'promo'], ['completed', 'exec']], lifecycle: 'completed', state: 'completed',
    setup: () => directAfterIntegration(false),
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
  C3a: {
    id: 'C3a', frame: [['promotion-finished', 'promo']], lifecycle: 'open', state: 'in-progress',
    setup: () => {
      // The old code completed the plan on its last landing under exec:<E>:complete; the owner reopened it.
      const ctx = awaiting()
      expect(b.plans.completeBySystem(ctx.planId, ctx.executionId).ok).toBe(true)
      expect(b.reopen(ctx.planId).ok).toBe(true)
      expect(b.state(ctx.planId)).toBe('awaiting-promotion')
      return promoted(ctx)
    },
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
  C3b: {
    id: 'C3b', frame: [['promotion-finished', 'promo']], lifecycle: 'open', state: 'in-progress',
    setup: () => {
      // A fixture: exec:<E>:complete recorded with a payload the real path never writes.
      const ctx = awaiting()
      b.store.insertEvent(ctx.planId, {
        kind: 'completed', actor: { kind: 'system', sessionId: null }, commandId: `exec:${ctx.executionId}:complete`,
        payload: { command: 'complete-by-system', executionId: 'exec-other' },
      })
      return promoted(ctx)
    },
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
  C4T4: {
    id: 'C4 (T4)', frame: [['promotion-finished', 'promo']], lifecycle: 'open', state: 'awaiting-promotion',
    setup: () => {
      const ctx = awaiting(['a', 'b'])
      // The promotion carries a's increment only; b's stays unpromoted.
      const promotionId = b.promoteToFinish(ctx.planId, undefined, 'finish', 1)
      return { ...ctx, promotionId }
    },
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
  C4T8: {
    id: 'C4 (T8)', frame: [['promotion-finished', 'promo']], lifecycle: 'open', state: 'in-progress',
    setup: () => {
      const ctx = promoted()
      b.approve(ctx.planId, 'integration-branch', ['a']) // r2, after E (r1) completed, before the outcome is recorded
      return ctx
    },
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
  C4T7: {
    id: 'C4 (T7)', frame: [['promotion-finished', 'promo']], lifecycle: 'open', state: 'in-progress',
    setup: () => {
      const planId = b.plan('integration-branch', ['a', 'b'])
      const executionId = b.start(planId, 'integration-branch')
      b.land(executionId, 'a')
      b.linkTask(planId, 'a', 'done')
      expect(b.executions.finishExecution(executionId, 'stopped', 'owner stop')).toBe(true)
      return { planId, executionId, promotionId: b.promoteToFinish(planId) }
    },
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
  C4T3u: {
    id: 'C4 (T3u)', frame: [['promotion-finished', 'promo']], lifecycle: 'open', state: 'in-progress',
    setup: () => directAfterIntegration(true),
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
  C5failed: {
    id: 'C5 (failed)', frame: [['promotion-finished', 'promo']], lifecycle: 'open', state: 'awaiting-promotion',
    setup: () => ({ ...awaiting(), promotionId: undefined }),
    trigger: ctx => {
      const promotionId = b.promoteToFinish(ctx.planId, undefined, 'ci')
      ctx.promotionId = promotionId
      b.store.readerCalls = []
      expect(b.finish(promotionId, 'failed:ci-failed')).toBe(true)
      ctx.reads = [...b.store.readerCalls]
    },
  },
  C6exec: {
    id: 'C6 (execution trigger)', frame: [], lifecycle: 'cancelled', state: 'cancelled',
    setup: () => {
      const planId = b.plan('direct', ['a'])
      const executionId = b.start(planId, 'direct')
      b.land(executionId, 'a')
      b.store.setLifecycle(planId, 'cancelled') // the owner's close, before its hook stops the execution
      return { planId, executionId }
    },
    trigger: ctx => expect(b.complete(ctx.executionId)).toBe(true),
  },
  C6finish: {
    id: 'C6 (finish)', frame: [['promotion-finished', 'promo']], lifecycle: 'cancelled', state: 'cancelled',
    setup: async () => {
      const ctx = promoted()
      expect((await b.cancel(ctx.planId)).ok).toBe(true) // the owner cancels while the promotion runs
      return ctx
    },
    trigger: ctx => expect(b.finish(ctx.promotionId!, 'merged')).toBe(true),
  },
}

/** Run one row: its setup, then the trigger, asserting the added frame, the lifecycle, and the displayed state. */
async function runRow(row: CRow): Promise<Ctx> {
  const ctx = await row.setup()
  const before = b.events(ctx.planId).length
  row.trigger(ctx)
  const resolve = (ref: 'promo' | 'exec') => (ref === 'promo' ? `promo:${ctx.promotionId}:finish` : `exec:${ctx.executionId}:complete`)
  const added = b.events(ctx.planId).slice(before).map(event => [event.kind, event.commandId, event.actor.kind])
  expect([row.id, added]).toEqual([row.id, row.frame.map(([kind, ref]) => [kind, resolve(ref), 'system'])])
  expect([row.id, b.lifecycle(ctx.planId), b.state(ctx.planId)]).toEqual([row.id, row.lifecycle, row.state])
  return ctx
}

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
    await runRow(ROWS.C3twin!)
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
