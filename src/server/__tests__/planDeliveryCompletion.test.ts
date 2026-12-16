// plan-completes-on-promotion tasks 3.1–3.3 (V2, A2, A4, A5, I1–I4): the
// completion triggers' rows C1–C7 with C2a, C3a and C3b, over the production
// plan composition (`composePlanServices` sets the delivery reader) and the
// real stores (`planDeliveryBench.ts`). Each row asserts the event frame:
// which events the trigger adds, in which order, with which actor and
// command id, and the lifecycle it leaves.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import { logger } from '../logger'
import { createPlanWorld, type PlanWorld } from './planHarness'
import { createDeliveryBench, type DeliveryBench } from './planDeliveryBench'

let world: PlanWorld
let b: DeliveryBench
beforeAll(async () => { world = await createPlanWorld('kawai-plan-delivery-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
beforeEach(() => { b = createDeliveryBench(world) })
afterEach(() => b.close())

/** The events a step adds, as `[kind, commandId, actor]`. */
function added(planId: string, step: () => unknown): Array<[string, string | null, string]> {
  const before = b.events(planId).length
  step()
  return b.events(planId).slice(before).map(event => [event.kind, event.commandId, event.actor.kind])
}

/** An integration plan of one change whose execution completed with its candidate landed: T4, awaiting promotion. */
function awaiting(changes = ['a']): { planId: string; executionId: string } {
  const planId = b.plan('integration-branch', changes)
  const executionId = b.start(planId, 'integration-branch')
  for (const change of changes) b.land(executionId, change)
  expect(b.complete(executionId)).toBe(true)
  return { planId, executionId }
}

describe('C3: a merged finish completes the plan it delivers, in the same transaction', () => {
  // @covers: integration-promotion › A merged promotion completes a delivered plan › The promotion completes the plan
  test('C3: promotion-finished, then completed exec:<E>:complete by the system, and the lifecycle completed', () => {
    const { planId, executionId } = awaiting()
    expect(b.state(planId)).toBe('awaiting-promotion')
    const promotionId = b.promoteToFinish(planId)
    const events = added(planId, () => expect(b.finish(promotionId, 'merged')).toBe(true))
    expect(events).toEqual([
      ['promotion-finished', `promo:${promotionId}:finish`, 'system'],
      ['completed', `exec:${executionId}:complete`, 'system'],
    ])
    expect(b.lifecycle(planId)).toBe('completed')
    expect(b.state(planId)).toBe('completed')
    expect(b.integration.promotion(promotionId)).toMatchObject({ state: 'finished', outcome: 'merged' })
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
})
