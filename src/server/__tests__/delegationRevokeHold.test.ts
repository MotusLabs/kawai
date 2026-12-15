// plan-lead-delegation row R8 (D3): the owner's revoke of a Lead resolution
// holds a running change on its acceptance condition again, with no new
// report. On a real ChatSessionManager, the Lead role's
// `plan_validation_decide` releases the change through the live read — its
// supervision wait and the composed `conditionsOf` clear — and the human's
// `revoke` (the service call the decision action makes; the action itself is
// exercised by `delegationOwnerRevoke.test.ts`) brings the condition back:
// landing's step 1 holds the change at `conditions` over the manager's own
// store, and supervision names the wait again. The Lead decision also
// reaches the workspace snapshot's morning summary (`leadPlanActions`, D9).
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
import { applyLanding, type LandingAdapters, type LandingDeps } from '../plans/execution/executionLanding'
import type { ExecutionStore } from '../plans/execution/executionStore'
import type { RoundRow } from '../plans/execution/executionRows'
import { validationHandlers } from '../plans/validation/validationTools'
import { SessionRegistry } from '../SessionRegistry'
import type { TeamIdentity } from '../team/teamIdentity'
import { WorkspaceRead } from '../team/workspaceRead'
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
/** The composed `conditionsOf` — the one closure the executor's landing and the supervision reads share. */
const composedConditionsOf = (): ((executionId: string) => string[]) =>
  (manager as unknown as { planWorkspaceRuntimeReads: { conditionsOf: (executionId: string) => string[] } }).planWorkspaceRuntimeReads.conditionsOf
const conditionsOf = (): string[] => composedConditionsOf()(executionId)
/** Whether the change's supervision names a condition wait, as the plan detail reads it. */
const conditionWait = () => {
  const change = manager.plans.detailWithExecutions(planId).supervision!.changes.find(row => row.change === 'api')!
  return [change.cause, ...change.alsoApplying].find(wait => wait.kind === 'condition') ?? null
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-delegation-hold-')))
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
  // An approved revision delegating delivery decisions to `leads`.
  const plans = manager.plans.store
  planId = plans.atomically(() => {
    const id = plans.insertPlan({ teamId: team.teamId, title: 'Delegated wave', creator: { kind: 'human', sessionId: null } })
    const revision = plans.insertRevision(id, {
      content: normalizePlanContent({
        goal: 'Ship the delegated wave', changes: [{ change: 'api', dependsOn: [], group: 'devs', acceptance: [], extraChecks: [], guidance: '' }],
        roles: [{ group: 'devs', profiles: [] }, { group: 'leads', profiles: [] }], reviewGroup: 'devs',
        leadGroup: 'leads', delegate: { deliveryDecisions: true },
      }),
      contentHash: 'hash-1', pin: null, author: { kind: 'human', sessionId: null },
    })
    plans.setRevisionStatus(id, revision, 'approved')
    plans.setCurrentApproved(id, revision)
    return id
  })
  // A dev's alignment carries one delivery acceptance condition.
  const assessment = manager.validation.store.insertAssessment({
    planId, revision: 1, kind: 'alignment', commandId: null, author: { kind: 'agent', sessionId: devId },
    payload: {
      assessment: 'aligned-with-conditions', outcomes: [], experiment: null, conflicts: [], rationale: 'One condition gates landing',
      conditions: [{ text: ACCEPTANCE, gate: 'acceptance', domain: 'delivery' }],
    },
  })
  target = `${assessment.id}#0`
  const report = manager.validation.store.insertReport({
    planId, revision: 1, inputHash: 'hash-1', inputs: {
      checksVersion: 1, plan: { planId, revision: 1, contentHash: 'hash-1' }, impactStateKey: 'impact',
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
  const store = executions()
  executionId = store.insertExecution({
    teamId: team.teamId, planId, revision: 1, contentHash: 'hash-1', reportId: report.id, inputHash: 'hash-1',
    landingMode: 'direct', baseBranch: 'master', baseCommit: '0'.repeat(40), floor: { version: 1, map: FLOOR },
    maxParallel: 1, mergeMethod: 'merge', changes: [{ change: 'api', landed: false }],
  }).id
  expect(store.transition(executionId, 'api', store.change(executionId, 'api')!, { state: 'gating', step: 'conditions', branch: 'plan/api' })).not.toBeNull()
})

afterEach(() => {
  manager.shutdown()
  db.close()
  fs.rmSync(root, { recursive: true, force: true })
})

// @covers: plan-delegation › The owner sees and revokes what the Lead did › Owner revokes a Lead resolution
test('R8: L resolves the running change\'s acceptance condition, the owner revokes it; the change is held on the condition again with no new report', async () => {
  expect(conditionWait()).toEqual({ kind: 'condition', conditions: [ACCEPTANCE] })
  const resolved = await validationHandlers(manager.validation, leadId).plan_validation_decide({
    plan_id: planId, revision: 1, kind: 'resolve-condition', target, rationale: 'the smoke run passed', command_id: 'lead-resolve',
  })
  expect(resolved).toMatchObject({ ok: true, decision: { kind: 'resolve-condition', target } })
  expect(conditionWait()).toBeNull()
  expect(conditionsOf()).toEqual([])
  // The workspace snapshot's morning summary lists it, naming the session (D9, the production wiring).
  expect(new WorkspaceRead(manager).snapshot(team).summary.leadPlanActions.items).toEqual([{
    id: expect.stringMatching(/^lead-plan-action:pvd-/), label: `Lead ${leadId} recorded resolve-condition on ${target} of revision 1 on "Delegated wave"`,
    link: { kind: 'plan', id: planId, planId },
  }])

  // Move the change off `conditions`, so the hold below is landing's own write.
  const store = executions()
  expect(store.transition(executionId, 'api', store.change(executionId, 'api')!, { step: 'up-to-date' })).not.toBeNull()
  const revoked = await manager.validation.decide({ kind: 'human', team }, {
    planId, revision: 1, kind: 'revoke', target, text: 'Not signed off yet', commandId: 'owner-revoke',
  })
  expect(revoked).toMatchObject({ ok: true, replayed: false, decision: { kind: 'revoke', target } })
  expect(manager.validation.store.reports(planId, 1)).toHaveLength(1)
  expect(conditionsOf()).toEqual([ACCEPTANCE])
  const deps = { executions: store, conditionsOf: composedConditionsOf() } as unknown as LandingDeps
  await applyLanding(deps, {} as LandingAdapters, store.change(executionId, 'api')!, {} as RoundRow)
  expect(store.change(executionId, 'api')).toMatchObject({ state: 'gating', step: 'conditions' })
  expect(conditionWait()).toEqual({ kind: 'condition', conditions: [ACCEPTANCE] })
})
