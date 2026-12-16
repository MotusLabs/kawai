// plan-lead-delegation D7: the Lead role's operational publication through
// the `plan_publish_operational` tool handler over `composePlanServices`
// (hazard M1) — rows P1–P12: the grant from the content of the revision N
// inherits from, replay first with the rationale and actor in the compared
// payload, and every approval precondition with `expectedApprovedRevision =
// N.inherits_from`. Each refusal asserts that nothing was written.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import { sessionRow, type PlanWorld } from './planHarness'
import type { PlanDelegate } from '../../shared/plans'
import { leadActionsOf } from '../plans/delegation/leadActions'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-lead-publish-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const SMOKE = [{ name: 'smoke', description: 'Smoke run', command: 'bun run smoke' }]
const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]

/** Approved A (delegating `delegate`, with a plan check) and N, a roles fix submitted and validated (H1). */
async function setup(delegate: PlanDelegate = { operationalRevisions: true }) {
  bench = createDelegationBench(world)
  const content = bench.content(delegate, { extraChecks: SMOKE })
  const { planId, revision } = await bench.approvedPlan(content)
  const n = await bench.submit(planId, { ...content, roles: FIXED_ROLES })
  expect(await bench.validate(planId, n.revision)).toBe(true)
  return { planId, a: revision, content, n }
}

const publish = (sessionId: string, planId: string, revision: number, hash: string, commandId: string, rationale = 'roles fix: give middle-devs a profile') =>
  bench.tools(sessionId).plan_publish_operational({ plan_id: planId, revision, content_hash: hash, rationale, command_id: commandId })
const approvals = (planId: string) => bench.plans.events(planId).filter(event => event.kind === 'approved').length
const status = (planId: string, revision: number) => bench.plans.revision(planId, revision)!.status

/** A non-inheriting revision (goal edit), assessed aligned and validated; the human approves it when `approve` is set. */
async function goalEdit(planId: string, content: Record<string, unknown>, goal: string, approve: boolean, sessionId = 'lead2') {
  const next = await bench.submit(planId, { ...content, goal }, sessionId)
  await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: next.revision, alignment: aligned() })
  expect(await bench.validate(planId, next.revision)).toBe(true)
  if (approve) expect((await bench.approveAsHuman(planId, next.revision)).ok).toBe(true)
  return next
}

describe('plan_publish_operational (P1–P12)', () => {
  // @covers: plan-delegation › The Lead role publishes operational revisions › Lead publishes a roles fix
  // @covers: plan-approval › Approval binds an exact revision and content hash › Lead approval records its actor
  test('P1: L publishes inheriting N; N approved, A superseded, the event names L with the rationale', async () => {
    const { planId, a, n } = await setup()
    const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p1')
    expect(outcome).toMatchObject({ ok: true, replayed: false })
    expect([status(planId, n.revision), status(planId, a)]).toEqual(['approved', 'superseded'])
    const recorded = bench.plans.eventByCommand(planId, 'k-p1')!
    expect(recorded.event.actor).toEqual({ kind: 'agent', sessionId: 'lead' })
    expect(recorded.payload).toEqual({
      command: 'approve', revision: n.revision, contentHash: n.hash, expectedApprovedRevision: a,
      rationale: 'roles fix: give middle-devs a profile', actor: { kind: 'agent', sessionId: 'lead' },
    })
  })

  // @covers: plan-delegation › The Lead role publishes operational revisions › Base superseded before commit
  test('P2: the human approved A\' after N\'s submission; refused approved-revision-unchanged, naming the base', async () => {
    const { planId, a, content, n } = await setup()
    await goalEdit(planId, content, 'Another goal', true)
    const before = approvals(planId)
    const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p2') as { ok: boolean; reason: string; message: string }
    expect([outcome.ok, outcome.reason]).toEqual([false, 'precondition'])
    expect(outcome.message).toContain('approved-revision-unchanged')
    expect(outcome.message).toContain(`expected ${a}`)
    expect([approvals(planId), status(planId, n.revision)]).toEqual([before, 'in_review'])
  })

  // @covers: plan-delegation › The Lead role publishes operational revisions › Non-operational revision refused
  test('P3: N inherits nothing (goal, landing, a removed check); refused naming each in table order', async () => {
    bench = createDelegationBench(world)
    const content = bench.content({ operationalRevisions: true }, { extraChecks: SMOKE })
    const { planId } = await bench.approvedPlan(content)
    const n = await bench.submit(planId, { ...content, goal: 'Edited', landing: { mode: 'integration-branch', branch: 'integration/x' }, extraChecks: [] })
    expect(n.inheritsFrom).toBeUndefined()
    const before = approvals(planId)
    const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p3') as { ok: boolean; reason: string; message: string }
    const message = outcome.message
    expect([outcome.ok, outcome.reason]).toEqual([false, 'forbidden'])
    expect(message).toContain('goal, extraChecks, landing')
    expect(approvals(planId)).toBe(before)
  })

  test('P4: a reviewer caller is refused: not the Lead role', async () => {
    const { planId, n } = await setup()
    const outcome = await publish('rev', planId, n.revision, n.hash, 'k-p4')
    expect(outcome).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining('Not the Lead role') })
    expect(status(planId, n.revision)).toBe('in_review')
  })

  // @covers: plan-delegation › The Lead role publishes operational revisions › Preconditions still apply
  test('P5: N\'s report is out of date; refused validation-current', async () => {
    const { planId, n } = await setup()
    await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: n.revision, findings: [{ text: 'late finding', subject: null }] })
    const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p5')
    expect(outcome).toMatchObject({ ok: false, reason: 'precondition', message: expect.stringContaining('validation-current') })
    expect(status(planId, n.revision)).toBe('in_review')
  })

  test('P6: a blank rationale is refused', async () => {
    const { planId, n } = await setup()
    const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p6', '   ')
    expect(outcome).toMatchObject({ ok: false, reason: 'invalid', message: expect.stringContaining('rationale') })
    expect(status(planId, n.revision)).toBe('in_review')
  })

  test('P7: a wrong content hash is refused hash-matches', async () => {
    const { planId, n } = await setup()
    const outcome = await publish('lead', planId, n.revision, 'f'.repeat(64), 'k-p7')
    expect(outcome).toMatchObject({ ok: false, reason: 'precondition', message: expect.stringContaining('hash-matches') })
    expect(status(planId, n.revision)).toBe('in_review')
  })

  // @covers: plan-delegation › The Lead role publishes operational revisions › A lost publication reply replays
  test('P8: P1 resent after success, N now current; a replay with one event', async () => {
    const { planId, n } = await setup()
    await publish('lead', planId, n.revision, n.hash, 'k-p8')
    const again = await publish('lead', planId, n.revision, n.hash, 'k-p8')
    expect(again).toMatchObject({ ok: true, replayed: true })
    expect(bench.plans.events(planId).filter(event => event.commandId === 'k-p8')).toHaveLength(1)
  })

  // A publication command's id resent against the same revision. Not the
  // witness of plan-approval's `Changed payload refused` (an approval's id
  // reused for another revision): that is the revision 2→3 resend in
  // planApproval.test.ts.
  test('P8a, P8b: P1\'s id resent with another rationale names rationale; by L2 names actor', async () => {
    const { planId, n } = await setup()
    await publish('lead', planId, n.revision, n.hash, 'k-p8a')
    const before = bench.plans.events(planId).length
    expect(await publish('lead', planId, n.revision, n.hash, 'k-p8a', 'another rationale')).toMatchObject({ ok: false, reason: 'payload', message: expect.stringContaining('different rationale') })
    expect(await publish('lead2', planId, n.revision, n.hash, 'k-p8a')).toMatchObject({ ok: false, reason: 'payload', message: expect.stringContaining('different actor') })
    expect(bench.plans.events(planId)).toHaveLength(before)
  })

  // @covers: plan-approval › Approval is idempotent by command id › Human reuses a Lead approval's id
  test('P8c: the human approves under P1\'s id with P1\'s revision, hash, and expected revision; refused naming rationale', async () => {
    const { planId, a, n } = await setup()
    await publish('lead', planId, n.revision, n.hash, 'k-p8c')
    const before = bench.plans.events(planId).length
    const outcome = await bench.service.approve(bench.human, { planId, revision: n.revision, contentHash: n.hash, expectedApprovedRevision: a, commandId: 'k-p8c' })
    expect(outcome).toMatchObject({ ok: false, reason: 'payload', message: expect.stringContaining('different rationale') })
    expect(bench.plans.events(planId)).toHaveLength(before)
  })

  test('P8d: P1\'s reply is lost, the human approves A2, L resends P1; a replay of P1\'s event, nothing written', async () => {
    const { planId, content, n } = await setup()
    const first = await publish('lead', planId, n.revision, n.hash, 'k-p8d') as { ok: true; event: { id: string } }
    await goalEdit(planId, content, 'A2 goal', true)
    const before = bench.plans.events(planId).length
    const again = await publish('lead', planId, n.revision, n.hash, 'k-p8d')
    expect(again).toMatchObject({ ok: true, replayed: true, event: { id: first.event.id } })
    expect(bench.plans.events(planId)).toHaveLength(before)
  })

  test('P9: a cancelled plan is refused plan-open', async () => {
    const { planId, n } = await setup()
    bench.db.db.prepare("UPDATE plans SET lifecycle = 'cancelled' WHERE id = ?").run(planId)
    const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p9')
    expect(outcome).toMatchObject({ ok: false, reason: 'precondition', message: expect.stringContaining('plan-open') })
    expect(status(planId, n.revision)).toBe('in_review')
  })

  test('P10: the human approves N from the view as today: actor human, payload without actor or rationale', async () => {
    const { planId, a, n } = await setup()
    const outcome = await bench.service.approve(bench.human, { planId, revision: n.revision, contentHash: n.hash, expectedApprovedRevision: a, commandId: 'h-p10' })
    expect(outcome.ok).toBe(true)
    const recorded = bench.plans.eventByCommand(planId, 'h-p10')!
    expect(recorded.event.actor).toEqual({ kind: 'human', sessionId: null })
    expect(recorded.payload).toEqual({ command: 'approve', revision: n.revision, contentHash: n.hash, expectedApprovedRevision: a })
  })

  test('P11: held in its approval pre-reads while the human approves A2 (still delegating); refused approved-revision-unchanged', async () => {
    const { planId, content, n } = await setup()
    const a2 = await goalEdit(planId, content, 'A2 still delegating', false)
    leadActionsOf(bench.service)!.seams.publishAfterPrepare = async () => {
      expect((await bench.approveAsHuman(planId, a2.revision)).ok).toBe(true)
    }
    const before = approvals(planId)
    const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p11')
    expect(outcome).toMatchObject({ ok: false, reason: 'precondition', message: expect.stringContaining('approved-revision-unchanged') })
    expect(approvals(planId)).toBe(before + 1)
    expect(status(planId, n.revision)).toBe('in_review')
  })

  // AU: the caller's group is re-read in the approval transaction, after
  // replay; a session removed or moved out of the Lead group while the
  // publication waits in its pre-reads is refused with nothing written.
  async function callerChangesDuringPrepare(change: () => void) {
    const { planId, a, n } = await setup()
    const restore = bench.records.get('lead')!
    leadActionsOf(bench.service)!.seams.publishAfterPrepare = change
    const before = approvals(planId)
    try {
      const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p11a') as { ok: boolean; reason: string; message: string }
      expect([outcome.ok, outcome.reason]).toEqual([false, 'forbidden'])
      expect(outcome.message).toContain('Not the Lead role')
      expect([approvals(planId), status(planId, n.revision), status(planId, a)]).toEqual([before, 'in_review', 'approved'])
      expect(bench.plans.eventByCommand(planId, 'k-p11a')).toBeNull()
    } finally {
      bench.records.set('lead', restore)
    }
  }
  test('P11a: the caller is removed while the publication waits in its pre-reads; refused, N in review, no approval event', () =>
    callerChangesDuringPrepare(() => { bench.records.delete('lead') }))
  test('P11a: the caller is moved to senior-devs while the publication waits in its pre-reads; refused, N in review, no approval event', () =>
    callerChangesDuringPrepare(() => { bench.records.set('lead', sessionRow('lead', 'senior-devs', world.repo)) }))

  // @covers: plan-alignment › Alignment never authorizes anything › Delegated approval after an exception
  // @covers: plan-alignment › Alignment never authorizes anything › Exception does not approve
  test('P12: V\'s conflicting assessment on N; the owner records an exception, N is revalidated, L publishes N', async () => {
    const { planId, n } = await setup()
    const conflict = await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: n.revision, alignment: aligned({ assessment: 'conflicting', conflicts: ['crosses a non-goal'] }) })
    if (!conflict.ok || !conflict.ids.alignment) throw new Error('no conflicting assessment')
    const exception = await bench.validation.decide(bench.human, { planId, revision: n.revision, kind: 'alignment-exception', target: conflict.ids.alignment, text: 'accepted for this wave', scope: 'this wave', commandId: 'h-exc' })
    expect(exception.ok).toBe(true)
    expect(await bench.validate(planId, n.revision)).toBe(true)
    expect(status(planId, n.revision)).toBe('in_review')
    expect(approvals(planId)).toBe(1)
    const outcome = await publish('lead', planId, n.revision, n.hash, 'k-p12')
    expect(outcome).toMatchObject({ ok: true, replayed: false })
    expect(bench.plans.eventByCommand(planId, 'k-p12')!.event.actor).toEqual({ kind: 'agent', sessionId: 'lead' })
  })
})
