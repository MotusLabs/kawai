// plan-lead-delegation D4 (invariant I3): every reader of a revision's
// assessments and decisions reads the one chain view `V(R)` in its total
// order (`created_at`, then insertion). Rows T1–T3b and C1–C5 on H6's chain
// A0 ← A ← N, through validation (the report), `plan_validation_get`, Start,
// and the composed `conditionsOf` — the one closure landing and supervision
// read. Equal timestamps are written by the test after insertion. C4a is
// the owner resolving, on N, a condition N inherited from A0.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import { effectiveDecision } from '../../shared/planDelegation'
import type { AssessmentRow, DecisionRecord } from '../../shared/planValidation'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-delegation-chain-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const ROLES_A = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]
const ROLES_N = [...ROLES_A, { group: 'senior-devs', profiles: [] }]
/** Later than every row the setup writes, so the tied rows are the newest. */
const TIE = '2099-01-01T00:00:00.000Z'

/** H6's chain: A0 approved with V's conditions `c0` (start) and `c1` (acceptance), A inheriting A0 approved, N inheriting A in review. */
async function chain(onA0?: (planId: string, a0: number, c0: string) => Promise<void>) {
  bench = createDelegationBench(world)
  const content = bench.content({ deliveryDecisions: true, operationalRevisions: true })
  let alignment = ''
  const { planId, revision: a0 } = await bench.approvedPlan(content, async (id, revision) => {
    alignment = await bench.assessConditions(id, revision, [
      { text: 'the base carries the fixture', gate: 'start', domain: 'delivery' },
      { text: 'the smoke run passes on the landed tree', gate: 'acceptance', domain: 'delivery' },
    ])
  })
  await onA0?.(planId, a0, `${alignment}#0`)
  const a = await bench.submit(planId, { ...content, roles: ROLES_A })
  expect(a.inheritsFrom).toBe(a0)
  expect(await bench.validate(planId, a.revision)).toBe(true)
  expect((await bench.approveAsHuman(planId, a.revision)).ok).toBe(true)
  const n = await bench.submit(planId, { ...content, roles: ROLES_N })
  expect(n.inheritsFrom).toBe(a.revision)
  return { planId, a0, a: a.revision, n, c0: `${alignment}#0`, c1: `${alignment}#1` }
}

const tie = (table: 'plan_assessments' | 'plan_validation_decisions', ids: string[]) => {
  for (const id of ids) bench.db.db.prepare(`UPDATE ${table} SET created_at = ? WHERE id = ?`).run(TIE, id)
}
const conditions = (assessment: 'aligned-with-conditions', texts: string[]) =>
  aligned({ assessment, conditions: texts.map(text => ({ text, gate: 'acceptance' as const, domain: 'delivery' as const })) })
const assess = async (planId: string, revision: number, texts: string[]) => {
  const outcome = await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision, alignment: conditions('aligned-with-conditions', texts) })
  if (!outcome.ok || !outcome.ids.alignment) throw new Error(outcome.ok ? 'no alignment' : outcome.message)
  return outcome.ids.alignment
}
const ownerDecide = async (planId: string, revision: number, kind: 'resolve-condition' | 'revoke', target: string, commandId: string) => {
  const outcome = await bench.validation.decide(bench.human, { planId, revision, kind, target, text: `${kind} ${target}`, commandId })
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.decision.id
}
const leadDecide = async (sessionId: string, planId: string, revision: number, target: string, commandId: string) => {
  const outcome = await bench.tools(sessionId).plan_validation_decide({ plan_id: planId, revision, kind: 'resolve-condition', target, rationale: 'checked', command_id: commandId }) as { ok: boolean; decision: { id: string }; message?: string }
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.decision.id
}
const carried = async (planId: string, revision: number) => {
  await bench.validate(planId, revision)
  return bench.validationStore.newestReport(planId, revision)!.readiness.carriedConditions
}
/** Approve N and start it as the human, the start condition c0 resolved by the owner first; the execution id. */
const startN = async (planId: string, n: { revision: number; hash: string }, c0: string) => {
  if (!(await carried(planId, n.revision)).find(row => row.target === c0)?.resolved) await ownerDecide(planId, n.revision, 'resolve-condition', c0, `o-start-${c0}`)
  expect(await bench.validate(planId, n.revision)).toBe(true)
  expect((await bench.approveAsHuman(planId, n.revision)).ok).toBe(true)
  await bench.validate(planId, n.revision)
  const started = await bench.composed.executions.start(bench.human, { planId, revision: n.revision, contentHash: n.hash, commandId: `start-${n.revision}` })
  if (!started.ok) throw new Error(started.message)
  return started.execution.id
}

describe('chain order (T1–T3b)', () => {
  // @covers: plan-delegation › Operational revisions inherit the approved revision's judgements › Equal timestamps across the chain
  test('T1: A\'s assessment a, then N\'s assessment n at one created_at; n is effective in the report, the tool, and the live conditions', async () => {
    const { planId, a, n, c0 } = await chain()
    const onA = await assess(planId, a, ['a: from A'])
    const onN = await assess(planId, n.revision, ['n: from N'])
    tie('plan_assessments', [onA, onN])
    expect((await carried(planId, n.revision)).map(row => row.text)).toEqual(['n: from N'])
    const got = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision: n.revision }) as unknown as { assessments: Array<{ id: string }> }
    expect(got.assessments.map(row => row.id).slice(-2)).toEqual([onA, onN])
    const execution = await startN(planId, n, c0)
    expect(bench.composed.conditionsOf(execution)).toEqual(['n: from N'])
  })

  test('T2: N\'s n, then a new a2 on still-approved A at one created_at; a2 is effective', async () => {
    const { planId, a, n, c0 } = await chain()
    const onN = await assess(planId, n.revision, ['n: from N'])
    const onA = await assess(planId, a, ['a2: from A'])
    tie('plan_assessments', [onN, onA])
    expect((await carried(planId, n.revision)).map(row => row.text)).toEqual(['a2: from A'])
    const execution = await startN(planId, n, c0)
    expect(bench.composed.conditionsOf(execution)).toEqual(['a2: from A'])
  })

  test('T3: the owner resolves c1 on A, then revokes it on N at one created_at; c1 is unresolved and landing holds', async () => {
    const { planId, a, n, c0, c1 } = await chain()
    const resolved = await ownerDecide(planId, a, 'resolve-condition', c1, 'o-res')
    const revoked = await ownerDecide(planId, n.revision, 'revoke', c1, 'o-rev')
    tie('plan_validation_decisions', [resolved, revoked])
    expect((await carried(planId, n.revision)).find(row => row.target === c1)).toMatchObject({ resolved: false })
    const execution = await startN(planId, n, c0)
    expect(bench.composed.conditionsOf(execution)).toEqual(['the smoke run passes on the landed tree'])
  })

  test('T3a: resolve on A, revoke on A, resolve again on N, the last two at one created_at; c1 is resolved and landing does not hold', async () => {
    const { planId, a, n, c0, c1 } = await chain()
    await ownerDecide(planId, a, 'resolve-condition', c1, 'o-res1')
    const revoked = await ownerDecide(planId, a, 'revoke', c1, 'o-rev')
    const again = await ownerDecide(planId, n.revision, 'resolve-condition', c1, 'o-res2')
    tie('plan_validation_decisions', [revoked, again])
    expect((await carried(planId, n.revision)).find(row => row.target === c1)).toMatchObject({ resolved: true })
    const execution = await startN(planId, n, c0)
    expect(bench.composed.conditionsOf(execution)).toEqual([])
  })

  test('T3b: L resolves c1 on A, then L2 on N at one created_at; plan_validation_get names L2 as the decider', async () => {
    const { planId, a, n, c0, c1 } = await chain()
    const first = await leadDecide('lead', planId, a, c1, 'l-a')
    const second = await leadDecide('lead2', planId, n.revision, c1, 'l-n')
    tie('plan_validation_decisions', [first, second])
    await bench.validate(planId, n.revision)
    const got = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision: n.revision }) as unknown as { decisions: DecisionRecord[] }
    expect(effectiveDecision(got.decisions, c1)?.actor).toEqual({ kind: 'agent', sessionId: 'lead2' })
  })
})

describe('readers agree (C1–C5)', () => {
  // @covers: plan-validation › The owner resolves conditions of every gate from the view › A delegated Lead resolves a delivery start condition
  test('C1–C3b: L resolves c0 on N; the report, Start, and the live conditions agree, and c1 holds and releases live', async () => {
    const { planId, n, c0, c1 } = await chain()
    await leadDecide('lead', planId, n.revision, c0, 'l-c0')
    const rows = await carried(planId, n.revision)
    expect(rows.map(row => [row.target, row.resolved])).toEqual([[c0, true], [c1, false]])
    // The decision is the Lead's: the row names the Lead session as its actor, and the read names it as c0's decider.
    const got = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision: n.revision }) as unknown as { decisions: DecisionRecord[] }
    expect(bench.validationStore.decisionByCommand(planId, 'l-c0')?.decision).toMatchObject({ kind: 'resolve-condition', target: c0, revision: n.revision, actor: { kind: 'agent', sessionId: 'lead' } })
    expect(effectiveDecision(got.decisions, c0)).toMatchObject({ kind: 'resolve-condition', target: c0, actor: { kind: 'agent', sessionId: 'lead' } })
    // C2: Start's start-conditions-resolved passes.
    const execution = await startN(planId, n, c0)
    // C3: the change is held on c1, which is exactly C1's unresolved acceptance condition.
    expect(bench.composed.conditionsOf(execution)).toEqual(['the smoke run passes on the landed tree'])
    // C3a: L resolves c1 on N; released live with no new report.
    const reports = bench.count('plan_validation_reports')
    await leadDecide('lead', planId, n.revision, c1, 'l-c1')
    expect(bench.composed.conditionsOf(execution)).toEqual([])
    // C3b: the owner revokes it; held again.
    await ownerDecide(planId, n.revision, 'revoke', c1, 'o-rev-c1')
    expect(bench.composed.conditionsOf(execution)).toEqual(['the smoke run passes on the landed tree'])
    expect(bench.count('plan_validation_reports')).toBe(reports)
  })

  // @covers: plan-validation › Owner decisions are idempotent and targeted › Inherited target
  test('C4a: the owner resolves A0\'s condition on the descendant N; the row is saved on N, keeps the inherited target, and counts for N\'s readiness', async () => {
    const { planId, a0, a, n, c0, c1 } = await chain()
    // N carries c1 from A0's assessment (through A), and no decision resolves it.
    expect((await carried(planId, n.revision)).map(row => [row.target, row.resolved])).toEqual([[c0, false], [c1, false]])
    const outcome = await bench.validation.decide(bench.human, { planId, revision: n.revision, kind: 'resolve-condition', target: c1, text: 'Signed off on the landed tree', commandId: 'o-n-c1' })
    if (!outcome.ok) throw new Error(outcome.message)
    const id = outcome.decision.id
    // Saved on N alone: the row's revision is the descendant's, and neither revision that carries the assessment holds it.
    expect(bench.db.db.prepare('SELECT revision, kind, target FROM plan_validation_decisions WHERE id = ?').get(id)).toEqual({ revision: n.revision, kind: 'resolve-condition', target: c1 })
    expect(bench.validationStore.decisions(planId, n.revision).map(row => row.id)).toEqual([id])
    expect(bench.validationStore.decisions(planId, a)).toEqual([])
    expect(bench.validationStore.decisions(planId, a0)).toEqual([])
    // N's read lists it as N's own row (the six fields of an own-revision owner decision) beside A0's assessment; A's read cannot reach it.
    const read = async (revision: number) => await bench.tools('rev').plan_validation_get({ plan_id: planId, revision }) as unknown as { assessments: AssessmentRow[]; decisions: DecisionRecord[] }
    const onN = await read(n.revision)
    expect(onN.assessments.map(row => [row.revision, `${row.id}#1`])).toEqual([[a0, c1]])
    expect(onN.decisions).toEqual([expect.objectContaining({ id, kind: 'resolve-condition', target: c1 })])
    expect(Object.keys(onN.decisions[0]!).sort()).toEqual(['createdAt', 'id', 'kind', 'scope', 'target', 'text'])
    expect((await read(a)).decisions).toEqual([])
    // N's own validation counts it for N's readiness: c1 resolved, c0 still open, and landing holds on nothing once c0 is resolved.
    expect((await carried(planId, n.revision)).map(row => [row.target, row.resolved])).toEqual([[c0, false], [c1, true]])
    expect(bench.composed.conditionsOf(await startN(planId, n, c0))).toEqual([])
  })

  // Not the witness of `Inherited target` (an owner resolution on the
  // descendant, C4a above): this decision is recorded on A0 itself and only
  // read through N.
  test('C4: plan_validation_get lists A0\'s rows with their source revision', async () => {
    const { planId, a0, n, c0 } = await chain(async (id, revision, target) => { await ownerDecide(id, revision, 'resolve-condition', target, 'o-a0') })
    await bench.validate(planId, n.revision)
    const got = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision: n.revision }) as unknown as { assessments: Array<{ revision: number }>; decisions: Array<Record<string, unknown>> }
    expect(got.assessments.map(row => row.revision)).toEqual([a0])
    expect(got.decisions).toEqual([expect.objectContaining({ target: c0, revision: a0, actor: { kind: 'human', sessionId: null } })])
  })

  // @covers: plan-validation › The input hash covers every input the checks read › A decision on an inherited revision
  test('C5: N\'s report is current; an owner decision on A turns N\'s standing out of date, naming decisions', async () => {
    const { planId, a, n, c0, c1 } = await chain()
    expect(await bench.validate(planId, n.revision)).toBe(true)
    const before = await bench.validation.validationGet(bench.human, { planId, revision: n.revision })
    expect(before.ok && before.standing.state).toBe('current')
    await ownerDecide(planId, a, 'resolve-condition', c1, 'o-c5')
    const after = await bench.validation.validationGet(bench.human, { planId, revision: n.revision })
    if (!after.ok || after.standing.state !== 'out-of-date') throw new Error(`expected out-of-date, got ${after.ok ? after.standing.state : after.message}`)
    expect(after.standing.changedParts.join(' ')).toMatch(/decisions|assessments/)
  })
})
