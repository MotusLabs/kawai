// plan-lead-delegation D9: the morning summary's `leadPlanActions` bucket.
// Rows Y1–Y4 over `planSummaryRows` with real stores: the Lead's decision
// (L1), publication (P1), and Start (S1), driven through the production tool
// handlers over `composePlanServices`, are listed with the Lead session and
// plan links; the owner's decision, the human's approval and Start (stopped
// before the Lead's), a 25-hour-old Lead action, and another team's actions
// are not.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import type { Database } from 'bun:sqlite'
import { createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import { DecisionStore } from '../plans/decisions/decisionStore'
import { ExecutionStore } from '../plans/execution/executionStore'
import { PlanStore } from '../plans/planStore'
import { StallAlertStore } from '../plans/supervision/stallAlertStore'
import { LeadPlanActionReads } from '../team/leadPlanActionRows'
import { planSummaryRows, type PlanSummaryRowReads } from '../team/planAttention'
import { morningSummary } from '../team/workspaceSummary'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-delegation-summary-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]
const ALL = { deliveryDecisions: true, operationalRevisions: true, start: true } as const

const reads = (db: Database): PlanSummaryRowReads => ({
  plans: new PlanStore(db), executions: new ExecutionStore(db), decisions: new DecisionStore(db), alerts: new StallAlertStore(db),
  leadPlanActions: new LeadPlanActionReads(db),
})
const summary = (teamId: string, since: string) => morningSummary({
  now: new Date().toISOString(), sessions: [], messages: [], messageEvents: () => [], waiting: {}, turnEnds: [],
  nameOf: (id: string) => id, hasResult: () => false, results: [], outboundCounts: { allowed: 0, unknown: 0, violations: 0 },
  plans: planSummaryRows(reads(bench.db.db), teamId, since),
})

/**
 * One plan "Delegated" (all three switches): the owner resolves the start
 * condition (an owner decision), the human starts A and stops it (a human
 * Start), L resolves the acceptance condition (L1), L publishes the roles
 * fix N (P1), and L starts N (S1). The approvals of A are the human's.
 */
async function lead() {
  bench = createDelegationBench(world)
  const content = bench.content(ALL)
  let alignment = ''
  const { planId } = await bench.approvedPlan(content, async (id, revision) => {
    alignment = await bench.assessConditions(id, revision, [
      { text: 'the base carries the fixture', gate: 'start', domain: 'delivery' },
      { text: 'the smoke run passes', gate: 'acceptance', domain: 'delivery' },
    ])
  })
  bench.db.db.prepare('UPDATE plans SET title = ? WHERE id = ?').run('Delegated', planId)
  const owner = await bench.validation.decide(bench.human, { planId, revision: 1, kind: 'resolve-condition', target: `${alignment}#0`, text: 'seen', commandId: 'o-start' })
  expect(owner.ok).toBe(true)
  await bench.validate(planId, 1)
  const human = await bench.composed.executions.start(bench.human, { planId, revision: 1, contentHash: bench.plans.revision(planId, 1)!.contentHash, commandId: 'h-start' })
  if (!human.ok) throw new Error(human.message)
  expect((await bench.composed.executions.stop(bench.human, { executionId: human.execution.id, reason: 'enough', commandId: 'h-stop' })).ok).toBe(true)
  expect(await bench.tools('lead').plan_validation_decide({ plan_id: planId, revision: 1, kind: 'resolve-condition', target: `${alignment}#1`, rationale: 'passed', command_id: 'l1' })).toMatchObject({ ok: true })
  const n = await bench.submit(planId, { ...content, roles: FIXED_ROLES })
  expect(await bench.validate(planId, n.revision)).toBe(true)
  expect(await bench.tools('lead').plan_publish_operational({ plan_id: planId, revision: n.revision, content_hash: n.hash, rationale: 'roles fix', command_id: 'p1' })).toMatchObject({ ok: true })
  await bench.validate(planId, n.revision)
  expect(await bench.tools('lead').plan_start({ plan_id: planId, revision: n.revision, content_hash: n.hash, command_id: 's1' })).toMatchObject({ ok: true })
  return { planId, n: n.revision }
}

const hourAgo = () => new Date(Date.now() - 60 * 60 * 1000).toISOString()

// @covers: plan-delegation › The owner sees and revokes what the Lead did › Lead action in the summary
test('Y1: L1, P1, and S1 inside the window are listed in order, naming L and linking to the plan', async () => {
  const { planId, n } = await lead()
  const items = summary(world.team.teamId, hourAgo()).leadPlanActions.items
  expect(items.map(item => item.label)).toEqual([
    expect.stringMatching(/^Lead lead recorded resolve-condition on pas-[^ ]+#1 of revision 1 on "Delegated"$/),
    `Lead lead published revision ${n} on "Delegated"`,
    `Lead lead started revision ${n} on "Delegated"`,
  ])
  for (const item of items) expect(item.link).toEqual({ kind: 'plan', id: planId, planId })
})

test('Y2: owner decisions, human approvals, and human Starts are not listed', async () => {
  const { planId } = await lead()
  const rows = planSummaryRows(reads(bench.db.db), world.team.teamId, hourAgo()).leadPlanActions
  expect(rows.map(row => [row.action, row.sessionId])).toEqual([['decision', 'lead'], ['publication', 'lead'], ['start', 'lead']])
  expect(rows.every(row => row.planId === planId)).toBe(true)
  // The human's records exist in the same window: an owner decision, the approvals, and the human Start.
  expect(bench.count('plan_validation_decisions', "actor_kind = 'human'")).toBeGreaterThan(0)
  expect(bench.count('plan_events', `kind = 'approved' AND actor_kind = 'human'`)).toBe(1)
  expect(bench.count('plan_events', `kind = 'execution-started' AND actor_kind = 'human'`)).toBe(1)
})

test('Y3: a Lead action 25 hours old is outside the 24-hour window', async () => {
  const { planId } = await lead()
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
  bench.db.db.prepare(`UPDATE plan_events SET created_at = ? WHERE plan_id = ? AND kind = 'execution-started'`).run(old, planId)
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  expect(summary(world.team.teamId, since).leadPlanActions.items.map(item => item.label)).toEqual([
    expect.stringContaining('recorded resolve-condition'), expect.stringContaining('published revision'),
  ])
})

test('Y4: another team\'s Lead actions are not listed', async () => {
  const { planId } = await lead()
  bench.db.db.prepare('UPDATE plans SET team_id = ? WHERE id = ?').run(world.otherTeam.teamId, planId)
  expect(summary(world.team.teamId, hourAgo()).leadPlanActions.items).toEqual([])
  expect(summary(world.otherTeam.teamId, hourAgo()).leadPlanActions.items).toHaveLength(3)
})
