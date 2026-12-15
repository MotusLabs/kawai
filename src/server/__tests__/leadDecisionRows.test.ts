// plan-lead-delegation D6: the L table (L2–L17, L19, L22, L23) and the LR
// replay rows (L18a–L18c, L18e) through the `plan_validation_decide` tool
// handler over `composePlanServices`. The plan is open, A delegates
// deliveryDecisions (and operationalRevisions, so the roles fix N inherits
// A's items), and the target is N unless a row says otherwise. Every refusal
// asserts that no decision row was written and carries L5's envelope.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import { planInput } from '../../shared/__tests__/planFixtures'
import { effectiveDecision } from '../../shared/planDelegation'
import type { DecisionRecord } from '../../shared/planValidation'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-lead-decision-rows-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]
/** L5's envelope: every refusal of the table carries exactly these keys. */
const ENVELOPE = ['message', 'ok', 'reason']

interface Items {
  planId: string
  a: number
  n: number
  start: string
  acceptance: string
  productQuestion: string
  bareQuestion: string
  deliveryQuestion: string
  ownerQuestion: string
  l2Finding: string
  ownFinding: string
  goneFinding: string
}

const ids = async (outcome: Promise<unknown>) => {
  const result = await outcome as { ok: boolean; message?: string; ids: { alignment: string | null; questions: string[]; findings: string[] } }
  if (!result.ok) throw new Error(result.message)
  return result.ids
}

/** Approved A carrying every item kind the table names, then N, a roles fix inheriting A, validated. */
async function setup(): Promise<Items> {
  bench = createDelegationBench(world)
  const content = bench.content({ deliveryDecisions: true, operationalRevisions: true })
  let alignment = ''
  const { planId, revision: a } = await bench.approvedPlan(content, async (id, revision) => {
    alignment = await bench.assessConditions(id, revision, [
      { text: 'the base carries the fixture', gate: 'start', domain: 'delivery' },
      { text: 'the smoke run passes', gate: 'acceptance', domain: 'delivery' },
    ])
  })
  const v = await ids(bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: a, questions: [
    { text: 'Is the scope right?', mandatory: false, subject: null, domain: 'product' },
    { text: 'Untagged question', mandatory: false, subject: null },
    { text: 'Which base commit?', mandatory: false, subject: null, domain: 'delivery' },
  ] }))
  // The owner's form records no questions, so L3's human-authored question is seeded through the store's own insert.
  const ownerQuestion = bench.validationStore.insertAssessment({
    planId, revision: a, kind: 'question', payload: { text: 'Which runner?', mandatory: false, subject: null, domain: 'delivery' },
    author: { kind: 'human', sessionId: null }, commandId: null,
  }).id
  const finding = (sessionId: string) => ids(bench.validation.assess(bench.agent(sessionId), { plan_id: planId, revision: a, findings: [{ text: `${sessionId} finding`, subject: null, domain: 'delivery' }] }))
  const l2 = await finding('lead2')
  const own = await finding('lead')
  const gone = await finding('gone')
  const n = await bench.submit(planId, { ...content, roles: FIXED_ROLES })
  expect(n.inheritsFrom).toBe(a)
  await bench.validate(planId, n.revision)
  return {
    planId, a, n: n.revision, start: `${alignment}#0`, acceptance: `${alignment}#1`,
    productQuestion: v.questions[0]!, bareQuestion: v.questions[1]!, deliveryQuestion: v.questions[2]!, ownerQuestion,
    l2Finding: `finding:${l2.findings[0]!}`, ownFinding: `finding:${own.findings[0]!}`, goneFinding: `finding:${gone.findings[0]!}`,
  }
}

type Outcome = { ok: boolean; reason?: string; message?: string; replayed?: boolean; decision?: DecisionRecord; effective?: DecisionRecord | null }
const decide = (sessionId: string, planId: string, revision: number, kind: string, target: string, commandId: string, rationale = 'checked against the base') =>
  bench.tools(sessionId).plan_validation_decide({ plan_id: planId, revision, kind, target, rationale, command_id: commandId }) as Promise<Outcome>
const owner = async (planId: string, revision: number, kind: 'resolve-condition' | 'revoke' | 'answer', target: string, commandId: string) => {
  const outcome = await bench.validation.decide(bench.human, { planId, revision, kind, target, text: `owner ${kind}`, commandId })
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.decision
}
const rows = () => bench.count('plan_validation_decisions')

/** A refusal of the table: L5's envelope, the message part, and no row written. */
async function refused(call: () => Promise<Outcome>, part: string | RegExp) {
  const before = rows()
  const outcome = await call()
  expect(Object.keys(outcome).sort()).toEqual(ENVELOPE)
  expect(outcome.ok).toBe(false)
  expect(outcome.message).toMatch(part)
  expect(rows()).toBe(before)
  return outcome
}
const recorded = async (call: () => Promise<Outcome>) => {
  const outcome = await call()
  if (!outcome.ok) throw new Error(outcome.message)
  expect(outcome).toMatchObject({ ok: true, replayed: false })
  return outcome.decision!
}
const view = (planId: string, revision: number) => bench.validationStore.records(planId, revision).decisions

describe('Lead decisions (L2–L17, L19, L22, L23)', () => {
  test('L2: an overlap check warning (delivery) is accepted', async () => {
    const it = await setup()
    // Another open plan names the same change, so N's next report raises the overlap warning.
    const { plan } = await bench.service.create(bench.agent('lead2'), { title: 'Overlapping', content: planInput() }) as { plan: { id: string } }
    expect((await bench.service.submit(bench.agent('lead2'), { plan_id: plan.id })).ok).toBe(true)
    await bench.validate(it.planId, it.n)
    const key = bench.validationStore.newestReport(it.planId, it.n)!.findings.find(finding => finding.check === 'change-claimed-elsewhere')!.key
    expect((await recorded(() => decide('lead', it.planId, it.n, 'accept-warning', key, 'k-l2'))).actor).toEqual({ kind: 'agent', sessionId: 'lead' })
  })

  test('L3: the owner\'s delivery question is answered', async () => {
    const it = await setup()
    await recorded(() => decide('lead', it.planId, it.n, 'answer', it.ownerQuestion, 'k-l3'))
  })

  test('L4: an acceptance condition on the current approved A is resolved', async () => {
    const it = await setup()
    expect((await recorded(() => decide('lead', it.planId, it.a, 'resolve-condition', it.acceptance, 'k-l4'))).revision).toBe(it.a)
  })

  // @covers: plan-delegation › The Lead role decides delivery validation items › Product item refused
  test('L5: V\'s product question is refused naming product', async () => {
    const it = await setup()
    await refused(() => decide('lead', it.planId, it.n, 'answer', it.productQuestion, 'k-l5'), /product/)
  })

  // Not the witness of plan-validation's `Missing domain reads as product`
  // (a question stored and shown as product): this row is the Lead's refusal.
  test('L6: V\'s question with no domain is refused naming product', async () => {
    const it = await setup()
    await refused(() => decide('lead', it.planId, it.n, 'answer', it.bareQuestion, 'k-l6'), /product/)
  })

  // @covers: plan-delegation › The Lead role decides delivery validation items › Own item refused
  test('L7–L9: the author rule refuses L2\'s finding, L\'s own, and one by a deleted session', async () => {
    const it = await setup()
    await refused(() => decide('lead', it.planId, it.n, 'accept-warning', it.l2Finding, 'k-l7'), /author rule/)
    await refused(() => decide('lead', it.planId, it.n, 'accept-warning', it.ownFinding, 'k-l8'), /author rule/)
    bench.records.delete('gone')
    await refused(() => decide('lead', it.planId, it.n, 'accept-warning', it.goneFinding, 'k-l9'), /author rule/)
  })

  // Not the witness of `Owner decision on an inheriting revision` (the Lead's
  // retry on A after the owner's revoke on N, L22 below): these two act on N.
  test('L10, L11: an owner resolution, or an owner revoke, on N refuses the Lead', async () => {
    const it = await setup()
    await owner(it.planId, it.n, 'resolve-condition', it.start, 'o-l10')
    await refused(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l10'), /owner decided/)
    await recorded(() => decide('lead', it.planId, it.n, 'answer', it.deliveryQuestion, 'k-l11a'))
    await owner(it.planId, it.n, 'revoke', it.deliveryQuestion, 'o-l11')
    await refused(() => decide('lead', it.planId, it.n, 'answer', it.deliveryQuestion, 'k-l11b'), /owner decided/)
  })

  // @covers: plan-delegation › Owner decisions take precedence over the Lead's › Lead decisions supersede each other
  test('L12: L supersedes L2\'s resolution', async () => {
    const it = await setup()
    await recorded(() => decide('lead2', it.planId, it.n, 'resolve-condition', it.start, 'k-l12a'))
    const mine = await recorded(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l12b'))
    expect(effectiveDecision(view(it.planId, it.n), it.start)?.id).toBe(mine.id)
  })

  // @covers: plan-delegation › The Lead role decides delivery validation items › Owner kinds stay with the owner
  test('L13: exceptions, exploration authorizations, and revokes are the owner\'s', async () => {
    const it = await setup()
    for (const kind of ['alignment-exception', 'authorize-exploration', 'revoke']) {
      await refused(() => decide('lead', it.planId, it.n, kind, it.start, `k-l13-${kind}`), /owner's/)
    }
  })

  test('L14: a blank rationale is refused', async () => {
    const it = await setup()
    await refused(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l14', '   '), /rationale/)
  })

  test('L15: a target on a superseded revision is refused naming the revision', async () => {
    const it = await setup()
    // N carries open items, so the supersession is the state the row starts from, set as approval would leave it.
    bench.db.db.prepare("UPDATE plan_revisions SET status = 'superseded' WHERE plan_id = ? AND revision = ?").run(it.planId, it.a)
    bench.db.db.prepare("UPDATE plan_revisions SET status = 'approved' WHERE plan_id = ? AND revision = ?").run(it.planId, it.n)
    bench.db.db.prepare('UPDATE plans SET current_approved_revision = ? WHERE id = ?').run(it.n, it.planId)
    await refused(() => decide('lead', it.planId, it.a, 'resolve-condition', it.start, 'k-l15'), /superseded/)
  })

  test('L16: a completed plan is refused naming completed', async () => {
    const it = await setup()
    bench.db.db.prepare("UPDATE plans SET lifecycle = 'completed' WHERE id = ?").run(it.planId)
    await refused(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l16'), /completed/)
  })

  // The caller is outside the plan's Lead group: not a "No delegation" row
  // (G2 proves that one); the whole "Agents cannot decide" scenario is
  // witnessed in planValidationSpecScenarios.test.ts.
  test('L17: a senior-devs caller is refused: not the Lead role', async () => {
    const it = await setup()
    await refused(() => decide('sd', it.planId, it.n, 'resolve-condition', it.start, 'k-l17'), /Not the Lead role/)
  })

  // @covers: plan-validation › Agent validation tools › Decision tool on another team's plan
  test('L19: another team\'s plan id is not found', async () => {
    const it = await setup()
    const foreign = bench.plans.insertPlan({ teamId: world.otherTeam.teamId, title: 'Elsewhere', creator: { kind: 'human', sessionId: null } })
    await refused(() => decide('lead', foreign, it.n, 'resolve-condition', it.start, 'k-l19'), /not found/i)
  })

  // @covers: plan-delegation › The Lead role decides delivery validation items › Owner decision on an inheriting revision
  // @covers: plan-delegation › Owner decisions take precedence over the Lead's › A newer Lead row does not outrank the owner
  test('L22: L resolved on A, the owner revoked on N; L resolving on A again is refused and N stays unresolved', async () => {
    const it = await setup()
    await recorded(() => decide('lead', it.planId, it.a, 'resolve-condition', it.start, 'k-l22a'))
    await owner(it.planId, it.n, 'revoke', it.start, 'o-l22')
    await refused(() => decide('lead', it.planId, it.a, 'resolve-condition', it.start, 'k-l22b'), /owner decided/)
    expect(effectiveDecision(view(it.planId, it.n), it.start)?.kind).toBe('revoke')
    // The F1 sequence: the old writer let L's second row through. Written past the service, newer than the
    // owner's revoke, it still does not outrank it: N's report keeps the condition unresolved.
    const late = bench.validationStore.insertDecision({
      planId: it.planId, revision: it.a, kind: 'resolve-condition', target: it.start, text: 'past the service', scope: null,
      commandId: 'k-l22-past', payload: {}, actorSession: 'lead',
    })
    bench.db.db.prepare('UPDATE plan_validation_decisions SET created_at = ? WHERE id = ?').run('2099-01-01T00:00:00.000Z', late.id)
    await bench.validate(it.planId, it.n)
    expect(bench.validationStore.newestReport(it.planId, it.n)!.readiness.carriedConditions.find(row => row.target === it.start)).toMatchObject({ resolved: false })
  })

  test('L23: the owner resolved on N; L resolving on A is refused and N\'s effective decision is the owner\'s', async () => {
    const it = await setup()
    const mine = await owner(it.planId, it.n, 'resolve-condition', it.start, 'o-l23')
    await refused(() => decide('lead', it.planId, it.a, 'resolve-condition', it.start, 'k-l23'), /owner decided/)
    expect(effectiveDecision(view(it.planId, it.n), it.start)?.id).toBe(mine.id)
  })
})

describe('replay of Lead decisions (L18a–L18c, L18e)', () => {
  // @covers: plan-delegation › Lead commands replay by command id › A lost decision reply after the owner revoked
  test('L18a: L1\'s reply is lost, the owner revokes on N, L resends; the replay returns L1\'s row and the effective revoke', async () => {
    const it = await setup()
    const first = await recorded(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l18a'))
    const revoke = await owner(it.planId, it.n, 'revoke', it.start, 'o-l18a')
    const before = rows()
    const again = await decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l18a')
    expect(again).toMatchObject({ ok: true, replayed: true, decision: { id: first.id }, effective: { id: revoke.id, kind: 'revoke' } })
    expect(rows()).toBe(before)
    await bench.validate(it.planId, it.n)
    expect(bench.validationStore.newestReport(it.planId, it.n)!.readiness.carriedConditions.find(row => row.target === it.start)).toMatchObject({ resolved: false })
  })

  test('L18b: L1\'s reply is lost, the owner approves A2 without delegation, L resends; a replay, no row', async () => {
    const it = await setup()
    const first = await recorded(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l18b'))
    const a2 = await bench.submit(it.planId, bench.content(undefined, { goal: 'No delegation now' }), 'lead2')
    await bench.validation.assess(bench.agent('rev'), { plan_id: it.planId, revision: a2.revision, alignment: aligned() })
    expect(await bench.validate(it.planId, a2.revision)).toBe(true)
    expect((await bench.approveAsHuman(it.planId, a2.revision)).ok).toBe(true)
    const before = rows()
    expect(await decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l18b')).toMatchObject({ ok: true, replayed: true, decision: { id: first.id } })
    expect(rows()).toBe(before)
  })

  test('L18c: L1\'s id resent with another rationale is refused naming text', async () => {
    const it = await setup()
    await recorded(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l18c'))
    await refused(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'k-l18c', 'another rationale'), /different text/)
  })

  // @covers: plan-validation › Owner decisions are idempotent and targeted › Same id, another actor
  test('L18e: L reuses the id of an owner decision with the owner\'s payload; refused naming actor', async () => {
    const it = await setup()
    await owner(it.planId, it.n, 'resolve-condition', it.start, 'o-l18e')
    await refused(() => decide('lead', it.planId, it.n, 'resolve-condition', it.start, 'o-l18e', 'owner resolve-condition'), /different actor/)
  })
})
