// plan-lead-delegation D4: inheritance recorded at submission, rows H1–H7
// through `plan_submit_for_review` (the agent tool handler) and the human's
// submit over `composePlanServices`. A revision inherits the current approved
// revision only when that revision delegates operationalRevisions, the pin is
// equal, and the operational diff is empty.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import type { PlanDelegate } from '../../shared/plans'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-delegation-inheritance-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]

async function approved(delegate: PlanDelegate | undefined = { operationalRevisions: true }) {
  bench = createDelegationBench(world)
  const content = bench.content(delegate)
  const { planId, revision } = await bench.approvedPlan(content)
  return { planId, a: revision, content }
}

/** Submit through the `plan_save_draft` and `plan_submit_for_review` tool handlers as `sessionId`. */
async function submitByTool(planId: string, content: Record<string, unknown>, sessionId = 'lead') {
  const stored = bench.plans.getDraft(planId, sessionId)
  const saved = await bench.tools(sessionId).plan_save_draft({ plan_id: planId, content, expected_draft_hash: stored?.contentHash ?? null }) as { ok: boolean }
  expect(saved.ok).toBe(true)
  const submitted = await bench.tools(sessionId).plan_submit_for_review({ plan_id: planId }) as { ok: true; revision: { revision: number; inheritsFrom?: number } }
  expect(submitted.ok).toBe(true)
  return submitted.revision
}

describe('inheritance at submission (H1–H7)', () => {
  // @covers: plan-delegation › Operational revisions inherit the approved revision's judgements › Roles fix inherits
  test('H1: A delegates operationalRevisions; a roles fix at the same pin inherits A', async () => {
    const { planId, a, content } = await approved()
    const n = await submitByTool(planId, { ...content, roles: FIXED_ROLES })
    expect(n.inheritsFrom).toBe(a)
    expect(bench.db.db.prepare('SELECT inherits_from FROM plan_revisions WHERE plan_id = ? AND revision = ?').get(planId, n.revision)).toEqual({ inherits_from: a })
  })

  test('H2: A without operationalRevisions; the roles fix inherits nothing', async () => {
    const { planId, content } = await approved({ deliveryDecisions: true })
    const n = await submitByTool(planId, { ...content, roles: FIXED_ROLES })
    expect(n).not.toHaveProperty('inheritsFrom')
  })

  test('H3: the strategy moved since A; the roles fix inherits nothing', async () => {
    const { planId, content } = await approved()
    bench.approveStrategy({ principles: [{ ref: 'P4' }, { ref: 'P5' }] })
    const n = await submitByTool(planId, { ...content, roles: FIXED_ROLES })
    expect(n).not.toHaveProperty('inheritsFrom')
  })

  // @covers: plan-delegation › Operational revisions inherit the approved revision's judgements › A goal edit does not inherit
  test('H4: a goal edit inherits nothing', async () => {
    const { planId, content } = await approved()
    const n = await submitByTool(planId, { ...content, goal: 'Another goal' })
    expect(n).not.toHaveProperty('inheritsFrom')
  })

  // @covers: plan-delegation › Operational revisions inherit the approved revision's judgements › A removed check does not inherit
  test('H4a: a removed plan check inherits nothing', async () => {
    bench = createDelegationBench(world)
    const content = bench.content({ operationalRevisions: true }, { extraChecks: [{ name: 'smoke', description: 'Smoke run', command: 'bun run smoke' }] })
    const { planId } = await bench.approvedPlan(content)
    const n = await submitByTool(planId, { ...content, extraChecks: [] })
    expect(n).not.toHaveProperty('inheritsFrom')
  })

  test('H5: with no approved revision, the first submission inherits nothing', async () => {
    bench = createDelegationBench(world)
    bench.approveStrategy()
    const { plan } = await bench.service.create(bench.agent('lead'), { title: 'Fresh', content: bench.content({ operationalRevisions: true }) }) as { plan: { id: string } }
    const submitted = await bench.tools('lead').plan_submit_for_review({ plan_id: plan.id }) as unknown as { ok: true; revision: Record<string, unknown> }
    expect(submitted.revision).not.toHaveProperty('inheritsFrom')
  })

  // @covers: plan-alignment › The newest assessment decides, with its conditions › Inherited assessment is effective
  test('H6: A inherits from A0; a roles fix of A inherits A, and its readiness reads N, A, and A0', async () => {
    const { planId, a: a0, content } = await approved()
    const a = await submitByTool(planId, { ...content, roles: FIXED_ROLES })
    expect(a.inheritsFrom).toBe(a0)
    expect(await bench.validate(planId, a.revision)).toBe(true)
    expect((await bench.approveAsHuman(planId, a.revision)).ok).toBe(true)
    const n = await submitByTool(planId, { ...content, roles: [...FIXED_ROLES, { group: 'senior-devs', profiles: [] }] })
    expect(n.inheritsFrom).toBe(a.revision)
    expect(bench.validationStore.chain(planId, n.revision)).toEqual([n.revision, a.revision, a0])
    // N carries no assessment of its own: A0's alignment is what makes it ready.
    expect(bench.validationStore.records(planId, n.revision).assessments.map(row => row.revision)).toEqual([a0])
    expect(await bench.validate(planId, n.revision)).toBe(true)
  })

  test('H7: H1 submitted by the human also inherits A', async () => {
    const { planId, a, content } = await approved()
    const saved = await bench.service.saveDraft(bench.human, { plan_id: planId, content: { ...content, roles: FIXED_ROLES } })
    expect(saved.ok).toBe(true)
    const submitted = await bench.service.submit(bench.human, { plan_id: planId })
    if (!submitted.ok) throw new Error(submitted.message)
    expect(submitted.revision.inheritsFrom).toBe(a)
  })
})
