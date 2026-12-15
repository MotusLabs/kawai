// plan-lead-delegation D6, first runtime checkpoint: `plan_validation_decide`
// through the agent tool handler over `composePlanServices` — L1 (a Lead
// resolution recorded with its actor and counted by the next report), L24
// (the grant withdrawn while the call is held at its team resolution), and
// the replay rows L18 and L18d.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { createDelegationBench, createDelegationWorld, aligned, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import type { PlanDelegate } from '../../shared/plans'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-lead-decisions-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

/** A delegating approved A with `rev`'s delivery start condition, and N inheriting from A (a roles fix). */
async function setup(delegate: PlanDelegate = { deliveryDecisions: true, operationalRevisions: true }) {
  bench = createDelegationBench(world)
  let condition = ''
  const content = bench.content(delegate)
  const { planId } = await bench.approvedPlan(content, async (id, revision) => {
    condition = `${await bench.assessConditions(id, revision, [{ text: 'the base contains the Plan 07 artifacts', gate: 'start', domain: 'delivery' }])}#0`
  })
  const fix = { ...content, roles: [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }] }
  const n = await bench.submit(planId, fix)
  expect(n.inheritsFrom).toBe(1)
  return { planId, condition, n: n.revision }
}

const decide = (sessionId: string, input: { plan_id: string; revision: number; target: string; command_id: string; rationale?: string; kind?: string }) =>
  bench.tools(sessionId).plan_validation_decide({ kind: 'resolve-condition', rationale: 'base commit abc123 holds them', ...input })

describe('plan_validation_decide: first checkpoint (L1, L24, L18, L18d)', () => {
  // @covers: plan-delegation › The Lead role decides delivery validation items › Lead resolves a factual start condition
  test('L1: a Lead resolution of a delivery start condition is recorded with actor L, and the next report counts it resolved', async () => {
    const { planId, condition, n } = await setup()
    const outcome = await decide('lead', { plan_id: planId, revision: n, target: condition, command_id: 'k-l1' })
    expect(outcome).toMatchObject({ ok: true, replayed: false, decision: { kind: 'resolve-condition', target: condition, revision: n, actor: { kind: 'agent', sessionId: 'lead' } } })
    expect(bench.count('plan_validation_decisions', "actor_kind = 'agent' AND actor_session = 'lead'")).toBe(1)
    await bench.validate(planId, n)
    const report = bench.validationStore.newestReport(planId, n)!
    expect(report.readiness.carriedConditions).toEqual([{ target: condition, text: 'the base contains the Plan 07 artifacts', gate: 'start', resolved: true }])
  })

  // @covers: plan-delegation › The Lead role decides delivery validation items › Delegation withdrawn before commit
  test('L24: the human approves A2 without deliveryDecisions while the call is held at its team resolution; refused, no row', async () => {
    const { planId, condition, n } = await setup()
    const a2 = await bench.submit(planId, bench.content(undefined, { goal: 'Without the grant' }))
    await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: a2.revision, alignment: aligned() })
    expect(await bench.validate(planId, a2.revision)).toBe(true)
    let held = false
    bench.validation.seams.leadDecision = async () => {
      held = true
      const approved = await bench.approveAsHuman(planId, a2.revision)
      expect(approved.ok).toBe(true)
    }
    const before = bench.count('plan_validation_decisions')
    const outcome = await decide('lead', { plan_id: planId, revision: n, target: condition, command_id: 'k-l24' })
    expect(held).toBe(true)
    expect(outcome).toMatchObject({ ok: false, reason: 'forbidden' })
    expect((outcome as { message: string }).message).toContain('No delegation')
    expect(bench.count('plan_validation_decisions')).toBe(before)
  })

  test('L18: L1 resent with the same id and payload replays; one row', async () => {
    const { planId, condition, n } = await setup()
    const first = await decide('lead', { plan_id: planId, revision: n, target: condition, command_id: 'k-l18' })
    const again = await decide('lead', { plan_id: planId, revision: n, target: condition, command_id: 'k-l18' })
    expect(again).toMatchObject({ ok: true, replayed: true, decision: { id: (first as { decision: { id: string } }).decision.id } })
    expect(bench.count('plan_validation_decisions')).toBe(1)
  })

  // @covers: plan-delegation › Lead commands replay by command id › Another session reuses the id
  test('L18d: L1\'s id resent by L2 is refused naming actor; nothing written', async () => {
    const { planId, condition, n } = await setup()
    await decide('lead', { plan_id: planId, revision: n, target: condition, command_id: 'k-l18d' })
    const other = await decide('lead2', { plan_id: planId, revision: n, target: condition, command_id: 'k-l18d' })
    expect(other).toMatchObject({ ok: false, reason: 'payload' })
    expect((other as { message: string }).message).toContain('different actor')
    expect(bench.count('plan_validation_decisions')).toBe(1)
  })
})
