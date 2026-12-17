// plan-completes-on-promotion tasks 3.3 (V2: C3 and C4 through a restart):
// the merged finish's completion when the server stops after a promotion's
// merge was requested and before its outcome was recorded. The executor runs
// over a real bare origin and the scripted GitHub (the promotion bench, with
// the delivery reader `composePlanServices` sets). The restart's inspection
// finds the pull request merged and the promotion finishes as merged: it
// completes the plan in that same write when (a)–(e) hold (C3), and leaves it
// open when a later revision was approved meanwhile (C4, T8) or when the
// owner had stopped the execution after one of its two changes (C4, T7).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { createMatrixBench, createMatrixWorld, originHead, passedChange, removeMatrixWorld, type MatrixBench, type MatrixWorld } from './executionMatrixHarness'
import { createIntegrationBench, startedIntegration, type IntegrationBench } from './integrationMatrixHarness'
import { finishPromotion } from '../plans/landing/integration/promotionFinish'
import { createPromotionBench, twoLandings, type PromotionBench } from './promotionMatrixHarness'

let matrix: MatrixWorld
let h: MatrixBench
let i: IntegrationBench
let p: PromotionBench
let n = 0

beforeAll(async () => { matrix = await createMatrixWorld('kawai-plan-delivery-restart-') })
afterAll(() => removeMatrixWorld(matrix))
beforeEach(() => { h = createMatrixBench(matrix); i = createIntegrationBench(h); p = createPromotionBench(h, i); n += 1 })
afterEach(() => { p.executor.close(); i.executor.close(); h.executor.close(); h.bench.db.close() })

const added = (planId: string, from: number) => h.bench.plans.events(planId).slice(from).map(event => [event.kind, event.commandId, event.actor.kind])
const state = (planId: string) => h.bench.plans.summary(h.bench.plans.get(planId)!)

async function promote(planId: string, branch: string) {
  const outcome = await p.service.promote(p.human, { planId, branch, fromSha: originHead(matrix, branch)!, commandId: `promote-${n}` })
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.promotion
}

/** Promote, crash while the merge effect runs on GitHub, and restart: the merge is requested, its outcome unrecorded. */
async function crashDuringMerge(planId: string, branch: string): Promise<string> {
  const promotion = await promote(planId, branch)
  const prMerge = h.landingAdapters.prMerge
  h.landingAdapters.prMerge = async (...args) => {
    expect((await prMerge(...args)).ok).toBe(true)
    return new Promise(() => {})
  }
  void p.tick()
  const mergeEffect = () => i.store.promotionEffects(promotion.id).find(effect => effect.kind === 'merge')
  for (let wait = 0; wait < 200 && (h.gh.merges.length === 0 || mergeEffect()?.state !== 'running'); wait++) await Bun.sleep(25)
  h.landingAdapters.prMerge = prMerge
  expect(mergeEffect()!.state).toBe('running')
  expect(i.store.promotion(promotion.id)!.mergeSha).toBeNull()
  p.executor.close()
  p.executor = p.restart()
  return promotion.id
}

/** The restart's startup and passes until the promotion finishes. */
async function recover(promotionId: string) {
  await p.executor.startup()
  for (let tick = 0; tick < 40 && i.store.promotion(promotionId)!.state === 'running'; tick++) {
    await p.tick()
    h.clock.now += 11 * 60_000
  }
  return i.store.promotion(promotionId)!
}

/** A later revision of the plan approved: its content with another approach, submitted and approved by the owner. */
async function approveLaterRevision(planId: string): Promise<number> {
  const current = h.bench.plans.approvedRevision(planId)!
  const draft = h.bench.plans.getDraft(planId, 'lead')!
  const saved = await h.bench.service.saveDraft(h.bench.agent('lead'), { plan_id: planId, content: { ...current.content, approach: `${current.content.approach} (r2)` }, expected_draft_hash: draft.contentHash })
  if (!saved.ok) throw new Error(saved.message)
  const submitted = await h.bench.service.submit(h.bench.agent('lead'), { plan_id: planId })
  if (!submitted.ok) throw new Error(submitted.message)
  const approved = await h.bench.approve(planId, submitted.revision.revision)
  if (!approved.ok) throw new Error(approved.message)
  return submitted.revision.revision
}

describe('a restart before the merge is recorded (C3, C4, C7)', () => {
  // @covers: integration-promotion › A merged promotion completes a delivered plan › A restart before the merge is recorded
  test('C3: the restart finds the pull request merged; the promotion finishes as merged and the plan completes in that write, once', async () => {
    const branch = `wave/restart-${n}`
    const planId = await twoLandings(h, i, p, branch, String(n))
    const executionId = h.executions.latestForPlan(planId)!.id
    expect(state(planId)).toMatchObject({ lifecycle: 'open', state: 'awaiting-promotion' })
    const promotionId = await crashDuringMerge(planId, branch)
    const from = h.bench.plans.events(planId).length
    expect(await recover(promotionId)).toMatchObject({ state: 'finished', outcome: 'merged' })
    expect(h.gh.merges.length).toBe(1)
    expect(added(planId, from)).toEqual([
      ['promotion-finished', `promo:${promotionId}:finish`, 'system'],
      ['completed', `exec:${executionId}:complete`, 'system'],
    ])
    expect(state(planId)).toMatchObject({ lifecycle: 'completed', state: 'completed' })
    // C7: a repeated finish writes nothing.
    const events = h.bench.plans.events(planId).length
    expect(finishPromotion({ integration: i.store, executions: h.executions, plans: h.plansService, repoOf: () => 'o/r' }, i.store.promotion(promotionId)!, 'merged')).toBe(false)
    expect(h.bench.plans.events(planId).length).toBe(events)
  })

  // @covers: integration-promotion › A merged promotion completes a delivered plan › A recovered merge after a newer approval
  test('C4 (T8): a later revision approved before the restart records the merge; the promotion finishes as merged and the plan stays open', async () => {
    const branch = `wave/restart-${n}`
    const planId = await twoLandings(h, i, p, branch, String(n))
    const promotionId = await crashDuringMerge(planId, branch)
    await approveLaterRevision(planId)
    const from = h.bench.plans.events(planId).length
    expect(await recover(promotionId)).toMatchObject({ state: 'finished', outcome: 'merged' })
    expect(added(planId, from)).toEqual([['promotion-finished', `promo:${promotionId}:finish`, 'system']])
    expect(state(planId).lifecycle).toBe('open')
    expect(h.bench.plans.events(planId).filter(event => event.kind === 'completed')).toEqual([])
  })

  // @covers: integration-promotion › A merged promotion completes a delivered plan › A stopped execution's increment is promoted
  test('C4 (T7): the owner stopped the execution after one of two changes landed; its promoted increment merges and the plan stays open', async () => {
    const branch = `wave/restart-${n}`
    const executionId = await startedIntegration(h, i, branch, [{ change: `a${n}` }, { change: `b${n}`, dependsOn: [`a${n}`] }])
    const real = h.tick
    h.tick = () => p.tick()
    try {
      await passedChange(h, executionId, `a${n}`)
      for (let tick = 0; tick < 6 && h.executions.change(executionId, `a${n}`)!.state !== 'landed'; tick++) await p.tick()
    } finally {
      h.tick = real
    }
    expect(h.executions.change(executionId, `a${n}`)!.state).toBe('landed')
    const planId = h.executions.execution(executionId)!.planId
    const stopped = await h.service.stop(p.human, { executionId, reason: 'Ship a alone', commandId: `stop-${n}` })
    if (!stopped.ok) throw new Error(stopped.message)
    expect(h.executions.execution(executionId)).toMatchObject({ state: 'finished', outcome: 'stopped' })
    const promotionId = await crashDuringMerge(planId, branch)
    const from = h.bench.plans.events(planId).length
    expect(await recover(promotionId)).toMatchObject({ state: 'finished', outcome: 'merged' })
    expect(added(planId, from)).toEqual([['promotion-finished', `promo:${promotionId}:finish`, 'system']])
    expect(state(planId).lifecycle).toBe('open')
    expect(h.bench.plans.events(planId).filter(event => event.kind === 'completed')).toEqual([])
  })
})
