// plan-completes-on-promotion tasks 3.1–3.3 (V2): the completion triggers'
// rows C1–C7 with C2a, C3a and C3b as one table over the delivery bench, and
// `runRow`, which asserts each row's event frame (kind, command id, actor, in
// order), lifecycle and displayed state the same way. Split from
// planDeliveryCompletion.test.ts, which runs the rows, to keep each file
// under 500 lines; `useRowsBench` hands it the test's fresh bench.
import { expect } from 'bun:test'
import type { PlanDisplayState, PlanLifecycle } from '../../shared/plans'
import type { DeliveryBench } from './planDeliveryBench'

let b!: DeliveryBench
/** The bench the rows run against; the test file sets it before each test. */
export function useRowsBench(bench: DeliveryBench): void { b = bench }

export interface Ctx { planId: string; executionId: string; promotionId?: string; reads?: string[] }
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
export function awaiting(changes = ['a']): Ctx {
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

export const ROWS: Record<string, CRow> = {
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
export async function runRow(row: CRow): Promise<Ctx> {
  const ctx = await row.setup()
  const before = b.events(ctx.planId).length
  row.trigger(ctx)
  const resolve = (ref: 'promo' | 'exec') => (ref === 'promo' ? `promo:${ctx.promotionId}:finish` : `exec:${ctx.executionId}:complete`)
  const added = b.events(ctx.planId).slice(before).map(event => [event.kind, event.commandId, event.actor.kind])
  expect([row.id, added]).toEqual([row.id, row.frame.map(([kind, ref]) => [kind, resolve(ref), 'system'])])
  expect([row.id, b.lifecycle(ctx.planId), b.state(ctx.planId)]).toEqual([row.id, row.lifecycle, row.state])
  return ctx
}
