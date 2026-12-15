// plan-lead-delegation D3 (invariant OR): the owner's decision on a
// superseded revision a running execution reads. Rows R7 and R12–R12d over
// `composePlanServices` (hazard M1): the owner decides through the Plans
// view's decision action (`team-plan-validation-decide` on the chat
// connection), the Lead through `plan_validation_decide`, and a running
// change's hold is read by the real landing step (`applyLanding`, step 1)
// over the composed `conditionsOf` — no Apply, no revalidation.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import { ChatConnections } from '../chat/ChatConnections'
import { TeamScopes } from '../team/teamScope'
import type { SessionTeams } from '../team/sessionTeams'
import { applyLanding, type LandingAdapters, type LandingDeps } from '../plans/execution/executionLanding'
import type { RoundRow } from '../plans/execution/executionRows'
import type { PlanDelegate } from '../../shared/plans'
import type { ServerMessage } from '../../shared/types'

let world: PlanWorld
let bench: DelegationBench
let messages: ServerMessage[]
let connections: ChatConnections
beforeAll(async () => { world = await createDelegationWorld('kawai-delegation-revoke-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const ACCEPTANCE = 'the smoke run passes on the landed tree'
const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]

/** The bench, and the owner's connection wired as `planConnections.test.ts` wires it. */
function open() {
  bench = createDelegationBench(world)
  messages = []
  const teamScopes = new TeamScopes({ teams: { hasTeam: async () => false } as unknown as SessionTeams, repositories: () => [world.team.teamId] })
  const manager = { whenRestored: () => Promise.resolve(), teamScopes, plans: bench.composed.plans, validation: bench.composed.validation, validationDetail: bench.composed.validationDetail } as unknown as ChatSessionManager
  connections = new ChatConnections(manager)
}

/** An approved revision 1 delegating `delegate`, its alignment carrying one delivery acceptance condition; the condition's target. */
async function approved(delegate?: PlanDelegate) {
  open()
  const content = bench.content(delegate)
  let alignment = ''
  const { planId, revision } = await bench.approvedPlan(content, async (id, revision) => {
    alignment = await bench.assessConditions(id, revision, [{ text: ACCEPTANCE, gate: 'acceptance', domain: 'delivery' }])
  })
  return { planId, a: revision, content, c1: `${alignment}#0` }
}

/** The human starts `revision` (validated first); the execution id. */
async function start(planId: string, revision: number) {
  await bench.validate(planId, revision)
  const hash = bench.plans.revision(planId, revision)!.contentHash
  const started = await bench.composed.executions.start(bench.human, { planId, revision, contentHash: hash, commandId: `start-${revision}` })
  if (!started.ok) throw new Error(started.message)
  return started.execution.id
}

/** The owner's decision action: the request, then its `team-plan-result` answer. */
async function ownerAction(planId: string, revision: number, kind: 'resolve-condition' | 'revoke', target: string, commandId: string) {
  const requestId = `req-${commandId}`
  await connections.handle({ send: (message: ServerMessage) => messages.push(message) }, {
    type: 'team-plan-validation-decide', teamPath: world.repo, requestId, planId, revision, kind, target, text: `${kind} by the owner`, commandId,
  })
  return messages.filter(message => message.type === 'team-plan-result' && (message as { requestId?: string }).requestId === requestId).at(-1) as
    { replayed?: boolean; error?: string; reason?: string }
}

const leadResolve = (planId: string, revision: number, target: string, commandId: string) =>
  bench.tools('lead').plan_validation_decide({ plan_id: planId, revision, kind: 'resolve-condition', target, rationale: 'the smoke run passed', command_id: commandId }) as
    Promise<{ ok: boolean; reason?: string; message?: string }>

/**
 * Landing's step 1 on the execution's `api` change, moved to `gating` with a
 * branch first: an unresolved acceptance condition holds it at `conditions`.
 * Called only where the hold is expected (a release would go on to the slot).
 */
async function landingStep(executionId: string): Promise<string | null> {
  const store = bench.composed.executionStore
  const row = store.change(executionId, 'api')!
  if (row.state !== 'gating') expect(store.transition(executionId, 'api', row, { state: 'gating', step: 'up-to-date', branch: 'plan/api' })).not.toBeNull()
  const deps = { executions: store, conditionsOf: bench.composed.conditionsOf } as unknown as LandingDeps
  await applyLanding(deps, {} as LandingAdapters, store.change(executionId, 'api')!, {} as RoundRow)
  return store.change(executionId, 'api')!.step
}

const decisions = () => bench.count('plan_validation_decisions')
const reports = () => bench.count('plan_validation_reports')

/** R12's first half: A runs, L resolves c1 on A, L publishes inheriting N, so A is superseded. */
async function leadSupersedesRunning() {
  const { planId, a, content, c1 } = await approved({ deliveryDecisions: true, operationalRevisions: true })
  const execution = await start(planId, a)
  expect(await leadResolve(planId, a, c1, 'l-res')).toMatchObject({ ok: true })
  const n = await bench.submit(planId, { ...content, roles: FIXED_ROLES })
  expect(n.inheritsFrom).toBe(a)
  expect(await bench.validate(planId, n.revision)).toBe(true)
  expect(await bench.tools('lead').plan_publish_operational({ plan_id: planId, revision: n.revision, content_hash: n.hash, rationale: 'roles fix', command_id: 'l-pub' })).toMatchObject({ ok: true })
  expect(bench.plans.revision(planId, a)!.status).toBe('superseded')
  expect(bench.composed.conditionsOf(execution)).toEqual([])
  return { planId, a, c1, execution }
}

// @covers: plan-validation › Owner decisions are idempotent and targeted › Revoke needs a decided target
test('R7: the owner revokes an undecided target from the decision action; refused, nothing written', async () => {
  const { planId, a, c1 } = await approved({ deliveryDecisions: true })
  const before = decisions()
  const answer = await ownerAction(planId, a, 'revoke', c1, 'o-r7')
  expect(answer.error).toContain('no effective decision to revoke')
  expect(decisions()).toBe(before)
  expect(bench.validationStore.decisionByCommand(planId, 'o-r7')).toBeNull()
})

// @covers: plan-delegation › The owner sees and revokes what the Lead did › Revoke on a running revision the Lead superseded
test('R12: A runs; L resolves its acceptance condition on A and publishes inheriting N; the owner revokes on A, and A\'s change is held without Apply or revalidation', async () => {
  const { planId, a, c1, execution } = await leadSupersedesRunning()
  // The Plans view lists superseded A beside N, so the owner can reach its decisions (D9).
  expect((await bench.composed.validationDetail.detail(planId)).map(entry => entry.revision)).toEqual([a, a + 1])
  const reportsBefore = reports()
  expect(await ownerAction(planId, a, 'revoke', c1, 'o-r12')).toMatchObject({ replayed: false })
  expect(bench.validationStore.decisionByCommand(planId, 'o-r12')!.payload).toMatchObject({ kind: 'revoke', target: c1, revision: a })
  expect(bench.composed.executionStore.execution(execution)!.revision).toBe(a)
  expect(reports()).toBe(reportsBefore)
  expect(bench.composed.conditionsOf(execution)).toEqual([ACCEPTANCE])
  expect(await landingStep(execution)).toBe('conditions')
})

test('R12a: the owner decides on a superseded revision no running execution reads; refused (revision), nothing written', async () => {
  const { planId, a, content, c1 } = await approved({ deliveryDecisions: true, operationalRevisions: true })
  expect(await leadResolve(planId, a, c1, 'l-res')).toMatchObject({ ok: true })
  const n = await bench.submit(planId, { ...content, roles: FIXED_ROLES })
  expect(await bench.validate(planId, n.revision)).toBe(true)
  expect(await bench.tools('lead').plan_publish_operational({ plan_id: planId, revision: n.revision, content_hash: n.hash, rationale: 'roles fix', command_id: 'l-pub' })).toMatchObject({ ok: true })
  const before = decisions()
  const answer = await ownerAction(planId, a, 'revoke', c1, 'o-r12a')
  expect(answer).toMatchObject({ reason: 'target', error: expect.any(String) })
  expect(decisions()).toBe(before)
})

test('R12b: L decides on R12\'s superseded A; refused (revision, the standing guard), nothing written', async () => {
  const { planId, a, c1 } = await leadSupersedesRunning()
  const before = decisions()
  const outcome = await leadResolve(planId, a, c1, 'l-r12b')
  expect([outcome.ok, outcome.reason]).toEqual([false, 'target'])
  expect(decisions()).toBe(before)
  expect(bench.validationStore.decisionByCommand(planId, 'l-r12b')).toBeNull()
})

test('R12c: L resolves on in-review B (no delegate); the human starts B and approves C; the owner revokes on B, and B\'s change is held without Apply', async () => {
  const { planId, content } = await approved({ deliveryDecisions: true })
  const b = await bench.submit(planId, { ...content, delegate: undefined, goal: 'B without a grant' }, 'lead2')
  expect(bench.plans.revision(planId, b.revision)!.content.delegate).toBeUndefined()
  const alignment = await bench.assessConditions(planId, b.revision, [{ text: ACCEPTANCE, gate: 'acceptance', domain: 'delivery' }])
  const c1 = `${alignment}#0`
  expect(await leadResolve(planId, b.revision, c1, 'l-res-b')).toMatchObject({ ok: true })
  expect(await bench.validate(planId, b.revision)).toBe(true)
  expect((await bench.approveAsHuman(planId, b.revision)).ok).toBe(true)
  const execution = await start(planId, b.revision)
  const c = await bench.submit(planId, { ...content, delegate: undefined, goal: 'C after B' }, 'lead2')
  await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: c.revision, alignment: aligned() })
  expect(await bench.validate(planId, c.revision)).toBe(true)
  expect((await bench.approveAsHuman(planId, c.revision)).ok).toBe(true)
  expect(bench.plans.revision(planId, b.revision)!.status).toBe('superseded')
  expect(bench.composed.conditionsOf(execution)).toEqual([])
  expect(await ownerAction(planId, b.revision, 'revoke', c1, 'o-r12c')).toMatchObject({ replayed: false })
  expect(bench.validationStore.decisionByCommand(planId, 'o-r12c')!.payload).toMatchObject({ kind: 'revoke', target: c1, revision: b.revision })
  expect(bench.composed.executionStore.execution(execution)!.revision).toBe(b.revision)
  expect(bench.composed.conditionsOf(execution)).toEqual([ACCEPTANCE])
  expect(await landingStep(execution)).toBe('conditions')
})

// @covers: plan-delegation › The owner sees and revokes what the Lead did › A plan that never delegated keeps the standing guard
test('R12d: no revision delegates; the human starts A with an unresolved acceptance condition and approves B; the owner\'s resolution on A is refused and A stays held', async () => {
  const { planId, a, content, c1 } = await approved()
  const execution = await start(planId, a)
  const b = await bench.submit(planId, { ...content, goal: 'B without Apply' })
  await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: b.revision, alignment: aligned() })
  expect(await bench.validate(planId, b.revision)).toBe(true)
  expect((await bench.approveAsHuman(planId, b.revision)).ok).toBe(true)
  expect(bench.plans.revision(planId, a)!.status).toBe('superseded')
  // A plan that never delegated lists only its standing revisions, as before (I1).
  expect((await bench.composed.validationDetail.detail(planId)).map(entry => entry.revision)).toEqual([b.revision])
  const before = decisions()
  const answer = await ownerAction(planId, a, 'resolve-condition', c1, 'o-r12d')
  expect(answer).toMatchObject({ reason: 'target', error: expect.any(String) })
  expect(decisions()).toBe(before)
  expect(bench.composed.conditionsOf(execution)).toEqual([ACCEPTANCE])
  expect(await landingStep(execution)).toBe('conditions')
})
