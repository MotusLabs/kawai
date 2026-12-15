// plan-lead-delegation D1, structure S-rows (review F3): a `delegate` with no
// `leadGroup` is refused at the `plan_save_draft` tool boundary over
// `composePlanServices`, for every switch and their combination, and the
// stored draft stays as it was. Boundaries: every switch off normalizes to no
// delegation and saves; a delegation with a Lead role saves.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import { createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import type { PlanDelegate } from '../../shared/plans'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-delegation-save-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

type SaveOutcome = { ok: boolean; reason?: string; message?: string; errors?: string[]; stored?: { contentHash: string } | null }

/** A plan created by `lead`, whose stored draft is the valid content without a delegation. */
async function created() {
  bench = createDelegationBench(world)
  const { plan } = await bench.service.create(bench.agent('lead'), { title: 'Save structure', content: bench.content() }) as { plan: { id: string } }
  const stored = bench.plans.getDraft(plan.id, 'lead')!
  return { planId: plan.id, stored }
}

const save = (planId: string, content: Record<string, unknown>, expected: string) =>
  bench.tools('lead').plan_save_draft({ plan_id: planId, content, expected_draft_hash: expected }) as Promise<SaveOutcome>

/** The S-row oracle: `delegate` without a leadGroup is refused at save, naming the Lead role, and the stored draft is unchanged. */
async function refusedWithoutLeadGroup(delegate: PlanDelegate) {
  const { planId, stored } = await created()
  const drafts = bench.count('plan_drafts')
  const outcome = await save(planId, bench.content(delegate, { leadGroup: undefined }), stored.contentHash)
  expect(outcome.ok).toBe(false)
  expect(outcome.reason).toBe('structure')
  expect(outcome.message).toContain('needs a Lead role')
  expect(outcome.errors!.some(error => error.includes('delegate') && error.includes('Lead role'))).toBe(true)
  expect(outcome.stored?.contentHash).toBe(stored.contentHash)
  expect(bench.plans.getDraft(planId, 'lead')).toEqual(stored)
  expect(bench.count('plan_drafts')).toBe(drafts)
}

// @covers: plan-delegation › Plan content may delegate to the Lead role › Delegation without a Lead role refused
test('S-row: plan_save_draft refuses delegate (start alone) without a leadGroup, naming the Lead role, and writes nothing', () =>
  refusedWithoutLeadGroup({ start: true }))
test('S-row: plan_save_draft refuses delegate (deliveryDecisions alone) without a leadGroup, naming the Lead role, and writes nothing', () =>
  refusedWithoutLeadGroup({ deliveryDecisions: true }))
test('S-row: plan_save_draft refuses delegate (operationalRevisions alone) without a leadGroup, naming the Lead role, and writes nothing', () =>
  refusedWithoutLeadGroup({ operationalRevisions: true }))
test('S-row: plan_save_draft refuses delegate (all three) without a leadGroup, naming the Lead role, and writes nothing', () =>
  refusedWithoutLeadGroup({ deliveryDecisions: true, operationalRevisions: true, start: true }))

test('S-row boundary: every switch off without a leadGroup normalizes to no delegation and saves', async () => {
  const { planId, stored } = await created()
  const outcome = await save(planId, bench.content(undefined, { leadGroup: undefined, delegate: { start: false, deliveryDecisions: false } }), stored.contentHash)
  expect(outcome).toMatchObject({ ok: true })
  expect(bench.plans.getDraft(planId, 'lead')!.content).not.toHaveProperty('delegate')
})

test('S-row boundary: a delegation with a leadGroup saves and keeps the switch', async () => {
  const { planId, stored } = await created()
  const outcome = await save(planId, bench.content({ start: true }), stored.contentHash)
  expect(outcome).toMatchObject({ ok: true })
  expect(bench.plans.getDraft(planId, 'lead')!.content.delegate).toEqual({ start: true })
})
