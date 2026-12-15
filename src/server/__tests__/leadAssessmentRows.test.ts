// plan-lead-delegation D2/D6: a delegating plan's Lead group records no
// alignment assessment — rows L20–L21 through the `plan_assess` tool handler
// over `composePlanServices`. V's newest assessment on A is
// aligned-with-conditions with an unresolved product start condition. The
// grant is read inside the assessment's transaction (AU), so L20d's race
// refuses on the delegation approved while the call was held.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import type { PlanDelegate } from '../../shared/plans'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-lead-assessment-rows-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]
const PRODUCT_START = 'the owner confirms the launch market'

/** Approved A (with `delegate`) whose newest assessment, V's, carries an unresolved product start condition. */
async function setup(delegate: PlanDelegate | undefined) {
  bench = createDelegationBench(world)
  const content = bench.content(delegate, { roles: FIXED_ROLES })
  let condition = ''
  const { planId, revision } = await bench.approvedPlan(content, async (id, rev) => {
    condition = `${await bench.assessConditions(id, rev, [{ text: PRODUCT_START, gate: 'start', domain: 'product' }])}#0`
  })
  return { planId, a: revision, content, condition }
}

const assess = (sessionId: string, planId: string, revision: number, input: Record<string, unknown>) =>
  bench.tools(sessionId).plan_assess({ plan_id: planId, revision, ...input }) as Promise<{ ok: boolean; reason?: string; message?: string }>
const rows = () => bench.count('plan_assessments')

async function refusedAlignment(planId: string, revision: number) {
  const before = rows()
  const outcome = await assess('lead', planId, revision, { alignment: aligned() })
  expect(outcome).toMatchObject({ ok: false, reason: 'target' })
  expect(rows()).toBe(before)
}

describe('Lead assessments (L20–L21)', () => {
  test('L20: A delegates deliveryDecisions; L\'s aligned on N is refused, nothing written', async () => {
    const { planId, content } = await setup({ deliveryDecisions: true })
    const n = await bench.submit(planId, { ...content, goal: 'N' })
    await refusedAlignment(planId, n.revision)
  })

  // @covers: plan-delegation › A delegating plan's Lead group does not assess alignment › Start delegated alone
  test('L20a: start alone; L\'s aligned on A is refused, and a following Lead Start is refused start-conditions-resolved', async () => {
    const { planId, a } = await setup({ start: true })
    await refusedAlignment(planId, a)
    const outcome = await bench.tools('lead').plan_start({ plan_id: planId, revision: a, content_hash: bench.plans.revision(planId, a)!.contentHash, command_id: 'k-l20a' }) as { ok: boolean; failures?: Array<{ name: string }> }
    expect(outcome.ok).toBe(false)
    expect(outcome.failures?.map(failure => failure.name)).toContain('start-conditions-resolved')
  })

  // @covers: plan-delegation › A delegating plan's Lead group does not assess alignment › Operational publication delegated alone
  // @covers: plan-delegation › A delegating plan's Lead group does not assess alignment › Lead cannot erase a condition
  test('L20b: operationalRevisions alone; L\'s aligned on inheriting N is refused and N\'s report keeps the condition', async () => {
    const { planId, content, condition } = await setup({ operationalRevisions: true })
    const n = await bench.submit(planId, { ...content, roles: [...FIXED_ROLES, { group: 'senior-devs', profiles: [] }] })
    expect(n.inheritsFrom).toBe(1)
    await refusedAlignment(planId, n.revision)
    await bench.validate(planId, n.revision)
    expect(bench.validationStore.newestReport(planId, n.revision)!.readiness.carriedConditions).toEqual([
      { target: condition, text: PRODUCT_START, gate: 'start', resolved: false },
    ])
  })

  // L20c records an optional delivery question and a finding; the scenario
  // "Lead still raises questions" (a mandatory product question that blocks
  // readiness) is witnessed in planValidationSpecScenarios.test.ts.
  test('L20c: all three; L\'s question and finding are recorded', async () => {
    const { planId, a } = await setup({ deliveryDecisions: true, operationalRevisions: true, start: true })
    const before = rows()
    const outcome = await assess('lead', planId, a, {
      questions: [{ text: 'Is the base pinned?', mandatory: false, subject: null, domain: 'delivery' }],
      findings: [{ text: 'The runner is slow', subject: null, domain: 'delivery' }],
    })
    expect(outcome.ok).toBe(true)
    expect(rows()).toBe(before + 2)
  })

  // @covers: plan-alignment › Alignment is assessed against the pinned strategy › Delegating plan's Lead refused
  test('L20d: no delegation at the call; held at its team resolution while the human approves A2 delegating start; refused', async () => {
    const { planId } = await setup(undefined)
    const a2 = await bench.submit(planId, bench.content({ start: true }, { roles: FIXED_ROLES, goal: 'A2 delegates start' }), 'lead2')
    await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: a2.revision, alignment: aligned() })
    expect(await bench.validate(planId, a2.revision)).toBe(true)
    let held = false
    bench.validation.seams.assessment = async () => {
      held = true
      bench.validation.seams.assessment = undefined
      expect((await bench.approveAsHuman(planId, a2.revision)).ok).toBe(true)
    }
    await refusedAlignment(planId, a2.revision)
    expect(held).toBe(true)
  })

  test('L21: no delegation; L\'s aligned is recorded as before', async () => {
    const { planId, a } = await setup(undefined)
    const before = rows()
    expect(await assess('lead', planId, a, { alignment: aligned() })).toMatchObject({ ok: true })
    expect(rows()).toBe(before + 1)
  })
})
