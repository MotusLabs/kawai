// plan-lead-delegation Q3 (rights isolation): seeded tuples over the caller's
// group, the approved revision's delegation, the plan's lifecycle, the
// decision kind, the item's domain and author, the owner's decisions on the
// target, and the rationale. Each goes through the production
// `plan_validation_decide` handler over `composePlanServices` (hazard M1),
// and a row is recorded exactly when the L-table predicate holds. Tuples
// start from the recording one; case i moves axis i mod 8 through its
// alternatives in turn, and maybe one more at random, so both outcomes and
// every value of every axis occur within the reduced case count. An
// always-allow decider is the negative control: the same check rejects it.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import { createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import { mulberry32 } from '../../shared/__tests__/contractFixtures'
import { propertyCases } from './helpers/propertyCases'
import { normalizePlanContent, type PlanDelegate } from '../../shared/plans'

const CASES = 128
const SEED = 0xde1e3

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => {
  world = await createDelegationWorld('kawai-delegation-rights-')
  bench = createDelegationBench(world)
})
afterAll(() => {
  bench.db.close()
  fs.rmSync(world.root, { recursive: true, force: true })
})

const AXES = {
  caller: ['lead', 'sd'],
  delegation: ['deliveryDecisions', 'none', 'start', 'all'],
  lifecycle: ['open', 'completed'],
  kind: ['resolve-condition', 'answer', 'accept-warning', 'alignment-exception', 'authorize-exploration', 'revoke'],
  domain: ['delivery', 'product', 'missing'],
  author: ['rev', 'human', 'lead', 'lead2', 'ghost'],
  owner: ['none', 'decided', 'revoked'],
  rationale: ['given', 'blank'],
} as const
type Axis = keyof typeof AXES
type Tuple = { [K in Axis]: (typeof AXES)[K][number] }
const RECORDING: Tuple = { caller: 'lead', delegation: 'deliveryDecisions', lifecycle: 'open', kind: 'resolve-condition', domain: 'delivery', author: 'rev', owner: 'none', rationale: 'given' }
const LEAD_KINDS = ['resolve-condition', 'answer', 'accept-warning']

/** The L-table predicate: the Lead's delivery item, outside its group, undecided by the owner, on an open delegating plan, with a rationale. */
function reference(t: Tuple): boolean {
  return t.caller === 'lead' && (t.delegation === 'deliveryDecisions' || t.delegation === 'all') && t.lifecycle === 'open'
    && LEAD_KINDS.includes(t.kind) && t.domain === 'delivery' && (t.author === 'rev' || t.author === 'human')
    && t.owner === 'none' && t.rationale === 'given'
}

/** Case `index` moves axis `index mod 8` to its alternatives in turn, then maybe one more axis at random. */
function generate(rand: () => number, index: number): Tuple {
  const tuple: Tuple = { ...RECORDING }
  const axes = Object.keys(AXES) as Axis[]
  const set = (axis: Axis, values: readonly string[]) => {
    ;(tuple as Record<Axis, string>)[axis] = values[Math.floor(rand() * values.length)]!
  }
  const first = axes[index % axes.length]!
  const others = (AXES[first] as readonly string[]).filter(value => value !== RECORDING[first])
  ;(tuple as Record<Axis, string>)[first] = others[Math.floor(index / axes.length) % others.length]!
  if (rand() < 0.5) {
    const axis = axes[Math.floor(rand() * axes.length)]!
    set(axis, AXES[axis] as readonly string[])
  }
  return tuple
}

const GRANTS: Record<Tuple['delegation'], PlanDelegate | undefined> = {
  deliveryDecisions: { deliveryDecisions: true }, none: undefined, start: { start: true },
  all: { deliveryDecisions: true, operationalRevisions: true, start: true },
}
const ITEM_KIND = { answer: 'answer', 'accept-warning': 'accept-warning' } as const

/** A plan for one tuple, seeded through the stores: approved revision 1, the item, and the owner's decisions; the target. */
function seed(t: Tuple, index: number): { planId: string; target: string } {
  const plans = bench.plans
  const planId = plans.atomically(() => {
    const id = plans.insertPlan({ teamId: world.team.teamId, title: `Rights ${index}`, creator: { kind: 'human', sessionId: null } })
    plans.insertRevision(id, { content: normalizePlanContent(bench.content(GRANTS[t.delegation])), contentHash: `hash-${index}`, pin: null, author: { kind: 'human', sessionId: null } })
    plans.setRevisionStatus(id, 1, 'approved')
    plans.setCurrentApproved(id, 1)
    return id
  })
  const domain = t.domain === 'missing' ? {} : { domain: t.domain }
  const author = t.author === 'human' ? { kind: 'human' as const, sessionId: null } : { kind: 'agent' as const, sessionId: t.author }
  const insert = (kind: 'question' | 'finding' | 'alignment', payload: Record<string, unknown>) =>
    bench.validationStore.insertAssessment({ planId, revision: 1, kind, payload, author, commandId: null } as never).id
  const target = t.kind === 'answer'
    ? insert('question', { text: 'Which base?', mandatory: false, subject: null, ...domain })
    : t.kind === 'accept-warning'
      ? `finding:${insert('finding', { text: 'A flaky check', subject: null, ...domain })}`
      : `${insert('alignment', { assessment: 'aligned-with-conditions', outcomes: [], experiment: null, conflicts: [], rationale: 'r', conditions: [{ text: 'smoke passes', gate: 'acceptance', ...domain }] })}#0`
  const owner = (kind: string, n: number) => bench.validationStore.insertDecision({
    planId, revision: 1, kind: kind as never, target, text: 'owner', scope: null, commandId: `owner-${index}-${n}`, payload: {},
  })
  // A stored report, so an accept-warning has one to accept from (the base rule).
  bench.validationStore.insertReport({
    planId, revision: 1, inputHash: `hash-${index}`, inputs: {
      checksVersion: 1, plan: { planId, revision: 1, contentHash: `hash-${index}` }, impactStateKey: 'impact',
      adapter: { tool: 'openspec', version: '1.14.2', capabilities: [] }, changes: [],
      catalog: { groups: {}, profiles: 'p' }, claims: { branch: [], changes: {} }, records: { assessments: [], decisions: [] },
    },
    findings: [], relations: [], evidence: { changes: {}, branch: null, capacity: [] },
    readiness: { ready: true, errors: [], unansweredQuestions: [], unacceptedWarnings: [], alignment: { state: 'unassessed', reason: null, effective: null }, carriedConditions: [] },
    ready: true, requestedBy: { kind: 'human', sessionId: null },
  } as never)
  if (t.owner !== 'none') owner(ITEM_KIND[t.kind as keyof typeof ITEM_KIND] ?? 'resolve-condition', 1)
  if (t.owner === 'revoked') owner('revoke', 2)
  if (t.lifecycle !== 'open') bench.db.db.prepare('UPDATE plans SET lifecycle = ? WHERE id = ?').run(t.lifecycle, planId)
  return { planId, target }
}

type Decider = (t: Tuple, index: number) => Promise<boolean>

/** The production handler: whether a row was recorded, cross-checked against the outcome. */
const production: Decider = async (t, index) => {
  const { planId, target } = seed(t, index)
  const rows = () => bench.count('plan_validation_decisions', `plan_id = '${planId}' AND actor_session IS NOT NULL`)
  const before = rows()
  const outcome = await bench.tools(t.caller).plan_validation_decide({
    plan_id: planId, revision: 1, kind: t.kind, target, rationale: t.rationale === 'given' ? 'checked' : '  ', command_id: `lead-${index}`,
  }) as { ok: boolean }
  expect(rows() - before).toBe(outcome.ok ? 1 : 0)
  return outcome.ok
}
const alwaysAllow: Decider = async () => true

/** The tuples whose recording disagrees with the reference. */
async function mismatches(decider: Decider): Promise<Tuple[]> {
  const rand = mulberry32(SEED)
  const wrong: Tuple[] = []
  for (let i = 0; i < propertyCases(CASES); i += 1) {
    const tuple = generate(rand, i)
    if (await decider(tuple, i) !== reference(tuple)) wrong.push(tuple)
  }
  return wrong
}

test(`Q3: ${CASES} seeded tuples through plan_validation_decide record a row exactly when the L-table predicate holds (seed 0xde1e3)`, async () => {
  const rand = mulberry32(SEED)
  const tuples = Array.from({ length: propertyCases(CASES) }, (_, index) => generate(rand, index))
  // The cases reach both outcomes and refuse along every axis.
  expect(tuples.some(reference)).toBe(true)
  for (const axis of Object.keys(AXES) as Axis[]) expect(tuples.some(t => t[axis] !== RECORDING[axis] && !reference(t))).toBe(true)
  expect(await mismatches(production)).toEqual([])
}, 60_000)

test('Q3 negative control: an always-allow decider disagrees with the reference', async () => {
  expect((await mismatches(alwaysAllow)).length).toBeGreaterThan(0)
})
