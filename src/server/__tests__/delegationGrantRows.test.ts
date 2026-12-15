// plan-lead-delegation D1 (invariant AU): where each Lead path reads its
// grant. Rows G1–G5 through each of the three tools over
// `composePlanServices` (hazard M1) — `plan_validation_decide` on in-review
// N, `plan_publish_operational` of N, and `plan_start` (of A where one is
// approved, as G2's "Start names A" asks). Decide and publish read the grant
// from the current approved revision A (publish through N's base, or, when N
// inherits nothing, A itself); Start from the requested revision's own
// content. Every refusal writes nothing.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import { writeGroup, type PlanWorld } from './planHarness'
import type { PlanDelegate } from '../../shared/plans'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => {
  world = await createDelegationWorld('kawai-delegation-grant-')
  writeGroup(world, 'change-leads', 'Lead a change.')
})
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const ALL: PlanDelegate = { deliveryDecisions: true, operationalRevisions: true, start: true }
const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }, { group: 'change-leads', profiles: [] }]
const ROLES = FIXED_ROLES.map(role => role.group === 'middle-devs' ? { ...role, profiles: [] } : role)

type Outcome = { ok: boolean; reason?: string; message?: string }

/**
 * A plan whose approved A has `lead`/`aDelegate` (none approved when `lead`
 * is undefined and `approve` false), then N submitted by `lead2` as a roles
 * fix of A, or with `nDelegate` when given, carrying one delivery acceptance
 * condition assessed by `rev` on N.
 */
async function setup(row: { approve: boolean; lead?: string; aDelegate?: PlanDelegate; nDelegate?: PlanDelegate }) {
  bench = createDelegationBench(world)
  const base = bench.content(undefined, { roles: ROLES })
  const a = { ...base, leadGroup: row.lead, ...(row.aDelegate ? { delegate: row.aDelegate } : {}) }
  let planId: string
  let approved: number | null = null
  if (row.approve) {
    const made = await bench.approvedPlan(a)
    planId = made.planId
    approved = made.revision
  } else {
    if (!bench.strategies.forTeam(world.team.teamId)) bench.approveStrategy()
    const { plan } = await bench.service.create(bench.agent('lead2'), { title: 'No approved revision', content: { ...a, delegate: row.nDelegate } })
    planId = plan.id
  }
  const nContent = row.nDelegate ? { ...a, delegate: row.nDelegate } : { ...a, roles: FIXED_ROLES }
  const n = await bench.submit(planId, nContent, 'lead2')
  const alignment = await bench.assessConditions(planId, n.revision, [{ text: 'the smoke run passes', gate: 'acceptance', domain: 'delivery' }])
  return { planId, a: approved, n, target: `${alignment}#0` }
}

const tools = () => bench.tools('lead')
const decide = (planId: string, revision: number, target: string, commandId: string) =>
  tools().plan_validation_decide({ plan_id: planId, revision, kind: 'resolve-condition', target, rationale: 'checked', command_id: commandId }) as Promise<Outcome>
const publish = (planId: string, n: { revision: number; hash: string }, commandId: string) =>
  tools().plan_publish_operational({ plan_id: planId, revision: n.revision, content_hash: n.hash, rationale: 'roles fix', command_id: commandId }) as Promise<Outcome>
const start = (planId: string, revision: number, commandId: string) =>
  tools().plan_start({ plan_id: planId, revision, content_hash: bench.plans.revision(planId, revision)!.contentHash, command_id: commandId }) as Promise<Outcome>

const written = () => [
  bench.count('plan_validation_decisions', 'actor_session IS NOT NULL'),
  bench.count('plan_events', "kind = 'approved' AND actor_kind = 'agent'"),
  bench.count('plan_executions'),
]

/** All three Lead paths on the row, each refused with `expected[i]` in its message and nothing written. */
async function refusedEverywhere(planId: string, n: { revision: number; hash: string }, startRevision: number, target: string, expected: [string, string, string]) {
  const before = written()
  const outcomes = [await decide(planId, n.revision, target, 'k-d'), await publish(planId, n, 'k-p'), await start(planId, startRevision, 'k-s')]
  outcomes.forEach((outcome, index) => {
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain(expected[index])
  })
  expect(written()).toEqual(before)
}

test('G1: A delegates all three to leads; L\'s decide, publish, and Start each pass authority and record', async () => {
  const { planId, n, target } = await setup({ approve: true, lead: 'leads', aDelegate: ALL })
  expect(n.inheritsFrom).toBeDefined()
  expect(await decide(planId, n.revision, target, 'k-d')).toMatchObject({ ok: true })
  expect(await bench.validate(planId, n.revision)).toBe(true)
  expect(await publish(planId, n, 'k-p')).toMatchObject({ ok: true })
  expect(await bench.validate(planId, n.revision)).toBe(true)
  expect(await start(planId, n.revision, 'k-s')).toMatchObject({ ok: true })
  expect(written()).toEqual([1, 1, 1])
})

// @covers: plan-delegation › Plan content may delegate to the Lead role › An in-review delegation grants nothing
// @covers: plan-approval › Only the human approves a plan revision › A forged delegation grants nothing
// @covers: plan-delegation › The Lead role decides delivery validation items › No delegation
test('G2: A delegates nothing, N delegates all three; every Lead path refused: no delegation (Start names A)', async () => {
  const { planId, a, n, target } = await setup({ approve: true, lead: 'leads', nDelegate: ALL })
  expect(n.inheritsFrom).toBeUndefined()
  await refusedEverywhere(planId, n, a!, target, [
    `No delegation: approved revision ${a} does not delegate deliveryDecisions`,
    `No delegation: approved revision ${a} does not delegate operationalRevisions`,
    `No delegation: revision ${a} does not delegate start`,
  ])
})

test('G3: A names no Lead role; refused: no Lead role', async () => {
  const { planId, a, n, target } = await setup({ approve: true })
  await refusedEverywhere(planId, n, a!, target, [
    `No Lead role: approved revision ${a}`, `No Lead role: approved revision ${a}`, `No Lead role: revision ${a}`,
  ])
})

test('G4: A delegates all three to change-leads; L of leads is refused: not the Lead role', async () => {
  const { planId, a, n, target } = await setup({ approve: true, lead: 'change-leads', aDelegate: ALL })
  expect(n.inheritsFrom).toBe(a!)
  await refusedEverywhere(planId, n, a!, target, [
    `Not the Lead role: approved revision ${a}`, `Not the Lead role: revision ${a}`, `Not the Lead role: revision ${a}`,
  ])
})

// Start reads its grant from the requested revision's own content (D8), and
// N's delegates start: its refusal is the base `revision-current` (as S6),
// since nothing is approved.
test('G5: no approved revision, N delegates all three; decide and publish refused: no delegation, Start refused: revision-current', async () => {
  const { planId, n, target } = await setup({ approve: false, lead: 'leads', nDelegate: ALL })
  await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: n.revision, alignment: aligned() })
  await refusedEverywhere(planId, n, n.revision, target, [
    'No delegation: the plan has no approved revision', 'No delegation: the plan has no approved revision', 'revision-current',
  ])
})
