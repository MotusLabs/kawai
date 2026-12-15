// plan-lead-delegation rows C3–C3b through the production executor (review
// F1): on a real ChatSessionManager, the composed executor's own landing
// stage (its tick, not a hand-passed closure) and the supervision wait agree
// on a running change of an inheriting chain — A0 approved with V's delivery
// acceptance condition, A inheriting A0 approved and running. The executor
// holds the passed change at `conditions`; the Lead's resolve on A clears the
// supervision wait and the next tick releases the change from the condition
// gate (to `awaiting-slot`, a probe holding the team's slot); the owner's
// revoke brings the wait back and a tick returns the change to `conditions`,
// with no new report; the owner's resolve releases it and, the slot freed,
// the next tick takes the change into `landing` (review round 2, F1).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { carriedConditionsOf } from '../../shared/planValidation'
import { normalizePlanContent } from '../../shared/plans'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import { fixtureQueryFactory } from '../chat/developmentFixture'
import type { SessionDatabase } from '../db'
import { cleanGitEnv } from '../git/gitCommand'
import type { ExecutionStore } from '../plans/execution/executionStore'
import type { ExecutionExecutor } from '../plans/execution/executor'
import { validationHandlers } from '../plans/validation/validationTools'
import { SessionRegistry } from '../SessionRegistry'
import type { TeamIdentity } from '../team/teamIdentity'
import { freshTestDatabase } from './helpers/testDatabase'

const ACCEPTANCE = 'The smoke run passes on the landed tree'
const FLOOR = { lint: ['ci'], typecheck: ['ci'], 'unit-tests': ['ci'], 'ci-e2e': ['e2e'] }

let root: string
let db: SessionDatabase
let manager: ChatSessionManager
let team: TeamIdentity
let devId: string
let leadId: string
let planId: string
let target: string
let executionId: string

const executions = (): ExecutionStore =>
  (manager as unknown as { executionCore: { executionStore: ExecutionStore } }).executionCore.executionStore
/** The executor the manager composed and runs (plan-execution D5): its tick is the production landing path. */
const executor = (): ExecutionExecutor =>
  (manager as unknown as { executionRuntime: { deps: { executor: ExecutionExecutor } } }).executionRuntime.deps.executor
const tick = async () => {
  await executor().idle()
  await executor().tick(team.teamId)
  await executor().idle()
}
/** The change's supervision condition wait, as the plan detail reads it. */
const conditionWait = () => {
  const change = manager.plans.detailWithExecutions(planId).supervision!.changes.find(row => row.change === 'api')!
  return [change.cause, ...change.alsoApplying].find(wait => wait.kind === 'condition') ?? null
}
const change = () => executions().change(executionId, 'api')!

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-delegation-landing-')))
  const repo = path.join(root, 'repo')
  const git = spawnSync('git', ['init', '--quiet', repo], { env: cleanGitEnv(), encoding: 'utf8' })
  if (git.status !== 0) throw new Error(git.stderr)
  fs.mkdirSync(path.join(repo, '.kawai/groups'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.kawai/groups/devs.md'), '---\nmax: 2\n---\nBuild features')
  fs.writeFileSync(path.join(repo, '.kawai/groups/leads.md'), '---\nmax: 1\n---\nLead the plan')
  db = freshTestDatabase(path.join(root, 'sessions.db'))
  manager = new ChatSessionManager({
    db, registry: new SessionRegistry(), authCheck: () => true, profileCatalogHome: root, onEvent: () => {},
    providerUsageFetch: (async () => { throw new Error('no provider pulls') }) as unknown as typeof fetch,
    queryFactory: fixtureQueryFactory,
  })
  await manager.whenRestored()
  const dev = await manager.createAvailableSession({ projectPath: repo, groupId: 'devs' })
  if (!dev.ok) throw new Error(dev.error)
  devId = dev.session.id
  const lead = await manager.createAvailableSession({ projectPath: repo, groupId: 'leads' })
  if (!lead.ok) throw new Error(lead.error)
  leadId = lead.session.id
  team = (await manager.teams.resolvedTeamOf(devId))!
  // H6's chain: A0 (1) approved, A (2) inheriting A0 approved and current; both delegate.
  const plans = manager.plans.store
  const content = normalizePlanContent({
    goal: 'Ship the delegated wave', changes: [{ change: 'api', dependsOn: [], group: 'devs', acceptance: [], extraChecks: [], guidance: '' }],
    roles: [{ group: 'devs', profiles: [] }, { group: 'leads', profiles: [] }], reviewGroup: 'devs',
    leadGroup: 'leads', delegate: { deliveryDecisions: true, operationalRevisions: true },
  })
  planId = plans.atomically(() => {
    const id = plans.insertPlan({ teamId: team.teamId, title: 'Delegated wave', creator: { kind: 'human', sessionId: null } })
    plans.insertRevision(id, { content, contentHash: 'hash-1', pin: null, author: { kind: 'human', sessionId: null } })
    plans.setRevisionStatus(id, 1, 'approved')
    plans.insertRevision(id, { content, contentHash: 'hash-2', pin: null, author: { kind: 'human', sessionId: null }, inheritsFrom: 1 })
    plans.setRevisionStatus(id, 1, 'superseded')
    plans.setRevisionStatus(id, 2, 'approved')
    plans.setCurrentApproved(id, 2)
    return id
  })
  // V's alignment on A0 carries one delivery acceptance condition; A reads it through its chain.
  const assessment = manager.validation.store.insertAssessment({
    planId, revision: 1, kind: 'alignment', commandId: null, author: { kind: 'agent', sessionId: devId },
    payload: {
      assessment: 'aligned-with-conditions', outcomes: [], experiment: null, conflicts: [], rationale: 'One condition gates landing',
      conditions: [{ text: ACCEPTANCE, gate: 'acceptance', domain: 'delivery' }],
    },
  })
  target = `${assessment.id}#0`
  const report = manager.validation.store.insertReport({
    planId, revision: 2, inputHash: 'hash-2', inputs: {
      checksVersion: 1, plan: { planId, revision: 2, contentHash: 'hash-2' }, impactStateKey: 'impact',
      adapter: { tool: 'openspec', version: '1.14.2', capabilities: [] }, changes: [],
      catalog: { groups: {}, profiles: 'p' }, claims: { branch: [], changes: {} }, records: { assessments: [assessment.id], decisions: [] },
    },
    findings: [], relations: [], evidence: { changes: {}, branch: null, capacity: [] },
    readiness: {
      ready: true, errors: [], unansweredQuestions: [], unacceptedWarnings: [], alignment: { state: 'passes', reason: null, effective: assessment.id },
      carriedConditions: carriedConditionsOf([assessment], []),
    },
    ready: true, requestedBy: { kind: 'human', sessionId: null },
  })
  // The running execution of A with `api` passed: its task, the result, the attempt, and the passed round.
  const store = executions()
  executionId = store.insertExecution({
    teamId: team.teamId, planId, revision: 2, contentHash: 'hash-2', reportId: report.id, inputHash: 'hash-2',
    landingMode: 'direct', baseBranch: 'master', baseCommit: '0'.repeat(40), floor: { version: 1, map: FLOOR },
    maxParallel: 1, mergeMethod: 'merge', changes: [{ change: 'api', landed: false }],
  }).id
  const task = manager.tasks.store.create({ teamId: team.teamId, title: 'api work', direction: 'Build it', creator: { kind: 'human', sessionId: null } })
  const result = manager.tasks.store.results.insert({
    teamId: team.teamId, taskId: task.id, summary: 'done', commit: 'c'.repeat(40), diff: null, worktree: null,
    tests: [], limitations: null, taskRevision: task.revision, submittedBy: { kind: 'agent', sessionId: devId },
  })
  const manifest = {
    version: 1 as const, plan: { id: planId, revision: 2, contentHash: 'hash-2' }, execution: executionId, task: { id: task.id, revision: task.revision },
    validation: { reportId: report.id, inputHash: 'hash-2' }, baseline: 'b', startCommit: 's', artifacts: {}, roleProfiles: [],
  }
  const attempt = store.insertAttempt({ executionId, change: 'api', kind: 'implement', assignmentId: null, manifest, manifestHash: 'mh' })
  expect(store.transition(executionId, 'api', store.change(executionId, 'api')!, { state: 'implementing', branch: 'plan/api', taskId: task.id })).not.toBeNull()
  const { round } = store.insertRound({ executionId, change: 'api', attemptId: attempt.id, resultId: result.id, commitSha: 'c'.repeat(40), fixRound: false })
  store.decideRound(round.id, 'pass')
  expect(store.transition(executionId, 'api', store.change(executionId, 'api')!, { passedAt: new Date().toISOString() })).not.toBeNull()
})

afterEach(() => {
  manager.shutdown()
  db.close()
  fs.rmSync(root, { recursive: true, force: true })
})

// @covers: plan-delegation › The owner sees and revokes what the Lead did › Owner revokes a Lead resolution
// @covers: plan-delegation › Operational revisions inherit the approved revision's judgements › Inherited acceptance condition holds landing
test('C3–C3b through the composed executor: the passed change of A (inheriting A0) is held at conditions; L resolves and the tick releases it, the owner revokes and the tick holds it again, the owner resolves and the tick lands it', async () => {
  // C3: the executor's own landing stage holds the change, and supervision names the same condition.
  await tick()
  expect(change()).toMatchObject({ state: 'gating', step: 'conditions' })
  expect(conditionWait()).toEqual({ kind: 'condition', conditions: [ACCEPTANCE] })
  const reports = manager.validation.store.reports(planId, 2).length

  // A live foreign holder occupies the team's landing slot, so a change the
  // executor releases from `conditions` stops at the next step,
  // `awaiting-slot`, where a revoke can still reach it.
  executions().registerHolderKind('delegation-probe', () => true)
  expect(executions().takeSlotFor(team.teamId, 'delegation-probe', 'probe')).toBe(true)

  // C3a: L resolves it on A; supervision clears, and the executor's own tick
  // releases the change from the condition gate — with no new report.
  const resolved = await validationHandlers(manager.validation, leadId).plan_validation_decide({
    plan_id: planId, revision: 2, kind: 'resolve-condition', target, rationale: 'the smoke run passed', command_id: 'lead-resolve',
  })
  expect(resolved).toMatchObject({ ok: true, decision: { kind: 'resolve-condition', target } })
  expect(conditionWait()).toBeNull()
  await tick()
  expect(change()).toMatchObject({ state: 'gating', step: 'awaiting-slot' })
  expect(manager.validation.store.reports(planId, 2)).toHaveLength(reports)

  // C3b: the owner revokes it; the executor's tick returns the change to
  // conditions and supervision names the wait again (supervision reads a
  // condition wait at the `conditions` step only, planSupervision.ts).
  const revoked = await manager.validation.decide({ kind: 'human', team }, { planId, revision: 2, kind: 'revoke', target, text: 'Not signed off yet', commandId: 'owner-revoke' })
  expect(revoked).toMatchObject({ ok: true, decision: { kind: 'revoke', target } })
  await tick()
  expect(change()).toMatchObject({ state: 'gating', step: 'conditions' })
  expect(conditionWait()).toEqual({ kind: 'condition', conditions: [ACCEPTANCE] })

  // The owner resolves it and the probe frees the slot: supervision clears and the executor's tick takes the change into landing.
  const ownerResolved = await manager.validation.decide({ kind: 'human', team }, { planId, revision: 2, kind: 'resolve-condition', target, text: 'Signed off', commandId: 'owner-resolve' })
  expect(ownerResolved).toMatchObject({ ok: true })
  expect(conditionWait()).toBeNull()
  executions().releaseSlotFor(team.teamId, 'delegation-probe', 'probe')
  await tick()
  expect(change().state).toBe('landing')
  expect(manager.validation.store.reports(planId, 2)).toHaveLength(reports)
})
