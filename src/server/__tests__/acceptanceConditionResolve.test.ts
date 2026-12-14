// An owner's resolution of an acceptance condition releases a held change
// through the live read (resolve-carried-conditions A5). On a real
// ChatSessionManager, a change gating at step `conditions` names its
// unresolved acceptance condition as its wait and raises one Resolve
// condition attention item. The human's `decide` on the acceptance target
// clears both with no new report — the stored one still says unresolved —
// because landing and supervision read the revision's decisions live (the
// composed `conditionsOf`). An agent's `decide` on a `start` or an
// `acceptance` target is refused as owner-only and writes nothing.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChangeSupervision, SupervisionCause } from '../../shared/planSupervision'
import { carriedConditionsOf } from '../../shared/planValidation'
import { normalizePlanContent } from '../../shared/plans'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import { fixtureQueryFactory } from '../chat/developmentFixture'
import type { SessionDatabase } from '../db'
import { cleanGitEnv } from '../git/gitCommand'
import type { ExecutionStore } from '../plans/execution/executionStore'
import { SessionRegistry } from '../SessionRegistry'
import type { TeamIdentity } from '../team/teamIdentity'
import { WorkspaceRead } from '../team/workspaceRead'
import { freshTestDatabase } from './helpers/testDatabase'

const START = 'CI is green before the work starts'
const ACCEPTANCE = 'The owner signs off the rollout'
const FLOOR = { lint: ['ci'], typecheck: ['ci'], 'unit-tests': ['ci'], 'ci-e2e': ['e2e'] }

let root: string
let db: SessionDatabase
let manager: ChatSessionManager
let team: TeamIdentity
let sessionId: string
let planId: string
let startTarget: string
let acceptanceTarget: string
let executionId: string

/** The execution store the manager composed, reached as the plan-execution bench reaches it. */
const executions = (): ExecutionStore =>
  (manager as unknown as { executionCore: { executionStore: ExecutionStore } }).executionCore.executionStore
/** The composed `conditionsOf` — the one closure the executor's landing and the supervision reads share. */
const conditionsOf = (): string[] =>
  (manager as unknown as { planWorkspaceRuntimeReads: { conditionsOf: (executionId: string) => string[] } }).planWorkspaceRuntimeReads.conditionsOf(executionId)
/** The change's supervision, as the plan detail reads it. */
const changeSupervision = () => manager.plans.detailWithExecutions(planId).supervision!.changes.find(change => change.change === 'api')!
/** The attention queue's condition items, through the workspace read. */
const conditionItems = () => new WorkspaceRead(manager).snapshot(team).attention.filter(item => item.kind === 'plan-condition')

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-condition-release-')))
  const repo = path.join(root, 'repo')
  const git = spawnSync('git', ['init', '--quiet', repo], { env: cleanGitEnv(), encoding: 'utf8' })
  if (git.status !== 0) throw new Error(git.stderr)
  fs.mkdirSync(path.join(repo, '.kawai/groups'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.kawai/groups/devs.md'), '---\nmax: 2\n---\nBuild features')
  db = freshTestDatabase(path.join(root, 'sessions.db'))
  manager = new ChatSessionManager({
    db, registry: new SessionRegistry(), authCheck: () => true, profileCatalogHome: root, onEvent: () => {},
    providerUsageFetch: (async () => { throw new Error('no provider pulls') }) as unknown as typeof fetch,
    queryFactory: fixtureQueryFactory,
  })
  await manager.whenRestored()
  const dev = await manager.createAvailableSession({ projectPath: repo, groupId: 'devs' })
  if (!dev.ok) throw new Error(dev.error)
  sessionId = dev.session.id
  team = (await manager.teams.resolvedTeamOf(sessionId))!
  // An approved revision, seeded as the e2e walkthrough seeds one.
  const plans = manager.plans.store
  planId = plans.atomically(() => {
    const id = plans.insertPlan({ teamId: team.teamId, title: 'Condition wave', creator: { kind: 'human', sessionId: null } })
    const revision = plans.insertRevision(id, {
      content: normalizePlanContent({
        goal: 'Ship the conditioned wave', changes: [{ change: 'api', dependsOn: [], group: 'devs', acceptance: [], extraChecks: [], guidance: '' }],
        roles: [{ group: 'devs', profiles: [] }], reviewGroup: 'devs',
      }),
      contentHash: 'hash-1', pin: null, author: { kind: 'human', sessionId: null },
    })
    plans.setRevisionStatus(id, revision, 'approved')
    plans.setCurrentApproved(id, revision)
    return id
  })
  // Its newest alignment assessment carries one `start` and one `acceptance` condition, both undecided.
  const assessment = manager.validation.store.insertAssessment({
    planId, revision: 1, kind: 'alignment', commandId: null, author: { kind: 'agent', sessionId },
    payload: {
      assessment: 'aligned-with-conditions', outcomes: [], experiment: null, conflicts: [], rationale: 'Two conditions gate the wave',
      conditions: [{ text: START, gate: 'start' }, { text: ACCEPTANCE, gate: 'acceptance' }],
    },
  })
  ;[startTarget, acceptanceTarget] = [`${assessment.id}#0`, `${assessment.id}#1`]
  // A Ready report made before any decision: what it carries stays unresolved until the next validation.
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
  // A running execution whose change waits on its acceptance conditions.
  const store = executions()
  executionId = store.insertExecution({
    teamId: team.teamId, planId, revision: 1, contentHash: 'hash-1', reportId: report.id, inputHash: 'hash-1',
    landingMode: 'direct', baseBranch: 'master', baseCommit: '0'.repeat(40), floor: { version: 1, map: FLOOR },
    maxParallel: 1, mergeMethod: 'merge', changes: [{ change: 'api', landed: false }],
  }).id
  expect(store.transition(executionId, 'api', store.change(executionId, 'api')!, { state: 'gating', step: 'conditions' })).not.toBeNull()
})

afterEach(() => {
  manager.shutdown()
  db.close()
  fs.rmSync(root, { recursive: true, force: true })
})

/** The plan's facts, as Today's plan attention gathers them. */
const planFacts = () => manager.planAttentionFacts(team.teamId).filter(fact => fact.planId === planId)
/** Whether any of a change's waits is a condition wait. */
const namesConditionWait = (supervision: ChangeSupervision): boolean =>
  [supervision.cause, ...supervision.alsoApplying].some(wait => wait.kind === 'condition')

// @covers: plan-validation › The owner resolves conditions of every gate from the view › Acceptance condition releases a held change
test('resolving an acceptance condition releases the held change with no new report: its wait, its attention item and what landing reads clear together', async () => {
  // Before any decision: the wait is the acceptance condition alone — a start condition never holds landing — …
  const wait = { kind: 'condition', conditions: [ACCEPTANCE] } satisfies SupervisionCause
  expect(changeSupervision().cause).toEqual(wait)
  expect(planFacts().flatMap(fact => fact.changes.map(change => change.supervision.cause))).toEqual([wait])
  // … the queue holds one item for it, naming the next action, …
  expect(conditionItems().map(item => [item.kind, item.nextAction, item.cause])).toEqual([
    ['plan-condition', 'Resolve condition', `Change api of plan "Condition wave" waits on acceptance condition: ${ACCEPTANCE}`],
  ])
  // … and the composed read landing uses holds the same one.
  expect(conditionsOf()).toEqual([ACCEPTANCE])

  const decided = await manager.validation.decide({ kind: 'human', team }, {
    planId, revision: 1, kind: 'resolve-condition', target: acceptanceTarget, text: 'Signed off at the review', commandId: 'resolve-acceptance-1',
  })
  expect(decided).toMatchObject({
    ok: true, replayed: false, decision: { kind: 'resolve-condition', target: acceptanceTarget, text: 'Signed off at the review' },
  })

  // No new report: the stored one still carries both conditions unresolved.
  expect(manager.validation.store.reports(planId, 1)).toHaveLength(1)
  expect(manager.validation.store.newestReport(planId, 1)!.readiness.carriedConditions.map(condition => [condition.target, condition.resolved]))
    .toEqual([[startTarget, false], [acceptanceTarget, false]])
  // The change itself is untouched, and now names no condition wait; the item is gone; landing reads no condition.
  expect(executions().change(executionId, 'api')).toMatchObject({ state: 'gating', step: 'conditions' })
  expect(namesConditionWait(changeSupervision())).toBe(false)
  expect(planFacts().flatMap(fact => fact.changes.map(change => namesConditionWait(change.supervision)))).toEqual([false])
  expect(conditionItems()).toEqual([])
  expect(conditionsOf()).toEqual([])
})

// @covers: plan-validation › The owner resolves conditions of every gate from the view › Agents cannot resolve a start or acceptance condition
test('an agent cannot resolve a start or an acceptance condition: each decide is refused as the owner\'s and records nothing', async () => {
  const rows = () => manager.validation.store.decisions(planId, 1)
  expect(rows()).toEqual([])
  for (const target of [startTarget, acceptanceTarget]) {
    const refused = await manager.validation.decide({ kind: 'agent', sessionId }, {
      planId, revision: 1, kind: 'resolve-condition', target, text: 'an agent tries to resolve it', commandId: `agent-${target}`,
    })
    expect(refused).toEqual({ ok: false, reason: 'forbidden', message: expect.stringContaining('Only the human (the owner)') })
    expect(rows()).toEqual([])
    expect(manager.validation.store.decisionByCommand(planId, `agent-${target}`)).toBeNull()
  }
  // The hold stands as before both refusals.
  expect(conditionsOf()).toEqual([ACCEPTANCE])
  expect(conditionItems()).toHaveLength(1)
})
