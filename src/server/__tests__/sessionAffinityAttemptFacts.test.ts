// @reads: src/server/**/*.ts
// Base facts (g)-(m) of fix-round-session-affinity task 1.1, pinned on the
// unchanged runtime before the change builds on them: who mints attempts,
// how their numbers grow and which row is sent, Apply's revision order, what
// a pause target records, the request keys an Adapt publishes, how the
// stop branches and a re-send supersede, and the review Restart on a
// revision-pending round. Each fact runs through the real Apply, pause
// resolve, dispatch, and round-stage entry points over the Apply bench and
// the pause-resolve bench; only rows those benches hand-insert are inserted
// by hand here.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PlanContent } from '../../shared/plans'
import { commitAttemptSend } from '../plans/execution/attemptSend'
import { attemptStatus } from '../plans/execution/attemptStatus'
import { dispatchOwedAttempt, ensureFixAttempt, redispatchStage, type DispatchDeps } from '../plans/execution/executionDispatch'
import { planSteps } from '../plans/execution/executionPlanner'
import { applyRoundStage } from '../plans/execution/executionRounds'
import { executionSnapshot } from '../plans/execution/executionSnapshot'
import { assignmentState } from '../team/assignmentStore'
import { TaskResultService } from '../team/TaskResultService'
import { TaskService } from '../team/TaskService'
import { applyBench, type ApplyBench } from './applyBench'
import { pauseResolveBench, targetOf, type PauseResolveBench } from './pauseResolveBench'

let apply: ApplyBench
let paused: PauseResolveBench

beforeAll(async () => {
  apply = await applyBench('affinity-facts-apply', { database: 'template' })
  paused = await pauseResolveBench('affinity-facts-pause')
})
afterAll(() => {
  apply.close()
  paused.close()
})

const SERVER = join(import.meta.dir, '..')

const reword = (change: string, guidance: string) => (content: PlanContent): PlanContent => ({
  ...content, changes: content.changes.map(entry => (entry.change === change ? { ...entry, guidance } : entry)),
})

function ok<T>(outcome: { ok: boolean; result?: T; message?: string }): T {
  if (!outcome.ok || outcome.result === undefined) throw new Error(outcome.ok ? 'the command wrote nothing' : (outcome.message ?? 'refused'))
  return outcome.result
}

/** Real task, assignment, and result services over the Apply bench's stores, as the server composes them for Kawai. */
const dispatchDeps = (): DispatchDeps => ({
  team: apply.world.team, executions: apply.executions, plans: apply.bench.plans,
  tasks: new TaskService(apply.bench.tasks, { getSession: id => apply.bench.records.get(id), plans: apply.bench.plans }),
  assignments: apply.assignments,
  results: new TaskResultService(apply.tasks, { getSession: id => apply.bench.records.get(id), assignments: apply.assignments }),
  showFile: async () => ({ ok: false as const, missing: true }),
})

/** A Kawai-created task of `change` in flight, held by `holder`, implementing from a baseline. */
async function inFlight(executionId: string, change: string, holder = 'dev') {
  const flight = await apply.inFlightByKawai(executionId, change, holder)
  const row = apply.executions.change(executionId, change)!
  expect(apply.executions.transition(executionId, change, row, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  return flight
}

/** The numbers of the change's attempts, oldest first. */
const numbersOf = (store: { attempts: (e: string, c: string) => Array<{ number: number }> }, executionId: string, change: string): number[] =>
  store.attempts(executionId, change).map(row => row.number)

/** The request key a task revision was published under (no store reader exposes it). */
const revisionKey = (db: ApplyBench['bench']['db']['db'], taskId: string, revision: number): string | null =>
  (db.prepare('SELECT request_key FROM team_task_revisions WHERE task_id = ? AND revision = ?').get(taskId, revision) as { request_key: string | null } | null)?.request_key ?? null

/** The production planner over the pause bench's stores — the executor's exact readers (as pauseResolveRestartInvariants.test.ts). */
function pausePlan() {
  const snapshot = executionSnapshot(paused.teamId, paused.world.repo, paused.executions, paused.bench.plans,
    taskId => paused.tasks.store.results.listByTask(taskId)
      .map(result => ({ id: result.id, commit: result.commit, taskRevision: result.taskRevision, submittedBySession: result.submittedBy.kind === 'agent' ? result.submittedBy.sessionId : null }))
      .reverse(),
    taskId => paused.tasks.store.get(taskId)?.revision ?? 1,
    taskId => paused.tasks.store.get(taskId)?.status ?? 'active',
    taskId => {
      const outstanding = paused.tasks.store.assignmentsOf(taskId).filter(row => row.supersededBy === null).at(-1)
      if (outstanding === undefined) return null
      const state = assignmentState(outstanding, outstanding.messageId !== null ? paused.bench.mail.get(outstanding.messageId) : null)
      return { id: outstanding.id, state: state.state, reason: state.reason, requestKey: outstanding.requestKey ?? null }
    },
    taskId => paused.tasks.store.assignmentsOf(taskId).map(row => ({ requestKey: row.requestKey })),
    planId => paused.holds.active(paused.teamId, planId).map(hold => ({ id: hold.id, scope: hold.scope, changes: hold.changes })),
    planId => paused.pauses.forPlan(paused.teamId, planId, true).flatMap(pause => paused.pauses.targets(pause.id).map(row => ({ pauseId: pause.id, change: row.change, decision: row.decision }))))
  return planSteps(snapshot, paused.now().toISOString())
}

/** Thrown by a send double: the send was reached, and the transaction rolls back. */
class SendReached extends Error {}

test('(g) the production callers of insertAttempt are exactly the five minting modules', () => {
  const callers: string[] = []
  for (const file of new Bun.Glob('**/*.ts').scanSync({ cwd: SERVER })) {
    if (file.split('/').includes('__tests__')) continue
    const source = readFileSync(join(SERVER, file), 'utf8')
    if (!/\binsertAttempt\b/.test(source)) continue
    const path = `src/server/${file}`
    if (path === 'src/server/plans/execution/executionStore.ts') {
      // The definition, and no call of its own.
      expect(source.match(/\binsertAttempt\b/g)).toHaveLength(1)
      expect(source).toMatch(/^\s+insertAttempt\(input: /m)
      continue
    }
    expect(source).toMatch(/\.insertAttempt\(/)
    callers.push(path)
  }
  expect(callers.sort()).toEqual([
    'src/server/plans/execution/attemptSend.ts',
    'src/server/plans/execution/owedSuccessor.ts',
    'src/server/plans/revisionControl/applyWrites.ts',
    'src/server/plans/revisionControl/pauseResolve.ts',
    'src/server/plans/revisionControl/pauseRestart.ts',
  ])
})

test('(h) each mint takes the change\'s next number, and commitAttemptSend refuses any row but the newest, writing nothing', async () => {
  const { planId, executionId } = await apply.running()
  const ui = await inFlight(executionId, 'ui')
  await inFlight(executionId, 'api')
  expect(numbersOf(apply.executions, executionId, 'ui')).toEqual([1])
  // A failed round owes a fix (applySendRace.test.ts's staleHandoff world).
  const roundId = apply.answerNewestRow(executionId, 'ui', 1)
  apply.executions.decideRound(roundId, 'fail')
  expect(apply.executions.transition(executionId, 'ui', apply.executions.change(executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  await apply.approveNext(planId, reword('ui', 'Revise the UI (h1)'))
  // attemptSend.ts: the fix mint (commitAttemptInsert).
  const fix = {
    executionId, change: 'ui', group: 'middle-devs', failingChecks: [{ name: 'lint', conclusion: 'failure', link: null }], findingsIds: [],
    findings: { blocking: [], blockingText: '', others: 0, legacyTexts: [] }, continueFrom: 'round-commit', fixRounds: 1,
  }
  expect(await ensureFixAttempt(dispatchDeps(), fix)).not.toBeNull()
  expect(numbersOf(apply.executions, executionId, 'ui')).toEqual([1, 2])
  // Continue moves the revision on and mints nothing; the owed step then
  // mints the stale row's successor (owedSuccessor.ts) and sends it alone.
  expect(await apply.applyAs({ executionId, choices: { ui: 'continue' } })).toMatchObject({ ok: true })
  expect(numbersOf(apply.executions, executionId, 'ui')).toEqual([1, 2])
  await dispatchOwedAttempt(dispatchDeps(), { executionId, change: 'ui', group: 'middle-devs' })
  const afterSuccessor = apply.executions.attempts(executionId, 'ui')
  expect(afterSuccessor.map(row => [row.number, row.kind, row.assignmentId !== null])).toEqual([[1, 'implement', true], [2, 'fix', false], [3, 'fix', true]])
  // applyWrites.ts: Adapt's fix, then Restart's row.
  await apply.approveNext(planId, reword('ui', 'Revise the UI (h2)'))
  expect(await apply.applyAs({ executionId, choices: { ui: 'adapt' } })).toMatchObject({ ok: true })
  expect(numbersOf(apply.executions, executionId, 'ui')).toEqual([1, 2, 3, 4])
  await apply.approveNext(planId, reword('ui', 'Revise the UI (h3)'))
  expect(await apply.applyAs({ executionId, choices: { ui: 'restart' } })).toMatchObject({ ok: true })
  expect(numbersOf(apply.executions, executionId, 'ui')).toEqual([1, 2, 3, 4, 5])
  // Numbers are per change: api's history never moved.
  expect(numbersOf(apply.executions, executionId, 'api')).toEqual([1])

  // Only the newest owed row is sent. Control: the newest row, pinned to the
  // running revision, reaches the send (a throwing send rolls back).
  const sendDeps = { executions: apply.executions, plans: apply.bench.plans, tasks: apply.bench.tasks }
  const restarted = apply.executions.attempts(executionId, 'ui').at(-1)!
  expect(restarted.assignmentId).toBeNull()
  expect(() => commitAttemptSend(sendDeps, { executionId, change: 'ui' }, restarted.id, () => { throw new SendReached('reached') })).toThrow(SendReached)
  // A newer row with the same pins (minted the way pauseResolveBench.mintOwed does).
  apply.executions.insertAttempt({ executionId, change: 'ui', kind: restarted.kind, assignmentId: null, manifest: restarted.manifest, manifestHash: restarted.manifestHash })
  expect(numbersOf(apply.executions, executionId, 'ui')).toEqual([1, 2, 3, 4, 5, 6])
  const before = { ...apply.counts(), assignments: apply.tasks.store.assignmentsOf(ui.taskId).length }
  let sends = 0
  expect(commitAttemptSend(sendDeps, { executionId, change: 'ui' }, restarted.id, () => { sends += 1; return 'never' })).toBe(false)
  expect(sends).toBe(0)
  expect({ ...apply.counts(), assignments: apply.tasks.store.assignmentsOf(ui.taskId).length }).toEqual(before)
  expect(apply.executions.attempts(executionId, 'ui').find(row => row.id === restarted.id)!.assignmentId).toBeNull()
  // The older stale rows were never sent either.
  expect(apply.executions.attempts(executionId, 'ui')[1].assignmentId).toBeNull()
})

test('(i) applied plan revisions strictly increase within an execution: Apply refuses a revision that is not newer', async () => {
  const { planId, executionId } = await apply.running()
  await inFlight(executionId, 'ui')
  const revisionsOf = () => apply.revisions.history(executionId).map(row => [row.seq, row.revision])
  expect(revisionsOf()).toEqual([[1, 1]])
  const second = await apply.approveNext(planId, reword('ui', 'Revise the UI (i1)'))
  expect(await apply.applyAs({ executionId, choices: { ui: 'continue' } })).toMatchObject({ ok: true })
  expect(revisionsOf()).toEqual([[1, 1], [2, second.revision]])
  // The same revision again is refused, nothing written.
  const before = apply.counts()
  const again = await apply.applyAs({ executionId, revision: second.revision, contentHash: second.hash, choices: { ui: 'continue' } })
  expect(again.ok).toBe(false)
  if (again.ok) throw new Error('unreachable')
  expect(again.reason).toBe('precondition')
  expect(again.failures?.map(failure => failure.name)).toContain('revision-newer')
  expect(apply.counts()).toEqual(before)
  const third = await apply.approveNext(planId, reword('ui', 'Revise the UI (i2)'))
  expect(await apply.applyAs({ executionId, choices: { ui: 'continue' } })).toMatchObject({ ok: true })
  const history = apply.revisions.history(executionId)
  expect(history.map(row => row.revision)).toEqual([1, second.revision, third.revision])
  for (let index = 1; index < history.length; index += 1) {
    expect(history[index].seq).toBe(history[index - 1].seq + 1)
    expect(history[index].revision).toBeGreaterThan(history[index - 1].revision)
  }
})

test('(j) a pause target of stage attempt records an attempt whose status is not owed', async () => {
  const statusOf = (executionId: string, change: string, attemptId: string) => {
    const row = paused.executions.attempts(executionId, change).find(attempt => attempt.id === attemptId)!
    const taskId = paused.executions.change(executionId, change)!.taskId!
    return attemptStatus(row, paused.bench.assignmentStore.listByTask(taskId), paused.executions.rounds(executionId, change))
  }
  // A dispatched newest row: the target names it, and it is out.
  const dispatched = await paused.pausedAttempt()
  const target = targetOf(paused, dispatched.pauseId, 'api')
  expect(target.stage).toBe('attempt')
  expect(target.attemptId).toBe(paused.executions.attempts(dispatched.executionId, 'api').at(-1)!.id)
  expect(statusOf(dispatched.executionId, 'api', target.attemptId!)).toBe('out')
  // An owed newest row (minted as pauseResolveBench.mintOwed does) holds no
  // live work: the pause records no attempt-stage target naming it.
  const { planId, executionId } = await paused.executionWith(['api'])
  await paused.inFlight(executionId, 'api', 'dev')
  const owedId = paused.mintOwed(executionId, 'api', 'fix')
  expect(statusOf(executionId, 'api', owedId)).toBe('owed')
  const hold = paused.placeHold(planId, ['api'], 'facts-j-hold')
  const outcome = paused.pause({ planId, holdId: hold.id, commandId: 'facts-j-pause' })
  const targets = outcome.ok && outcome.result ? paused.pauses.targets(outcome.result.pause.id) : []
  expect(targets.filter(row => row.attemptId === owedId)).toEqual([])
  // Every attempt-stage target this bench recorded (this test's and the
  // earlier tests' worlds) names a row that is not owed.
  const rows = paused.bench.db.db.prepare(`SELECT t.change, t.attempt_id, p.execution_id FROM plan_pause_targets t
    JOIN plan_pauses p ON p.id = t.pause_id WHERE t.stage = 'attempt' AND t.attempt_id IS NOT NULL`).all() as Array<{ change: string; attempt_id: string; execution_id: string }>
  expect(rows.length).toBeGreaterThan(0)
  for (const row of rows) expect(statusOf(row.execution_id, row.change, row.attempt_id)).not.toBe('owed')
})

test('(k) an Adapt publishes its task revision under apply:<command>:<change> or pause:<command>', async () => {
  // Apply's Adapt.
  const { planId, executionId } = await apply.running()
  const ui = await inFlight(executionId, 'ui')
  await apply.approveNext(planId, reword('ui', 'Revise the UI (k)'))
  expect(await apply.applyAs({ executionId, choices: { ui: 'adapt' }, commandId: 'facts-k-apply' })).toMatchObject({ ok: true })
  expect(apply.tasks.store.revisions(ui.taskId).map(row => row.revision)).toEqual([1, 2])
  expect(revisionKey(apply.bench.db.db, ui.taskId, 2)).toBe('apply:facts-k-apply:ui')
  // A pause resolution's Adapt; its fix is the change's next number (pauseResolve.ts).
  const world = await paused.pausedAttempt()
  expect(numbersOf(paused.executions, world.executionId, 'api')).toEqual([1])
  ok(await paused.resolve({ planId: world.planId, pauseId: world.pauseId, change: 'api', choice: 'adapt', adapt: 'Build it wider', rationale: 'scope grew', commandId: 'facts-k-pause' }))
  expect(paused.tasks.store.revisions(world.taskId).map(row => row.revision)).toEqual([1, 2])
  expect(revisionKey(paused.bench.db.db, world.taskId, 2)).toBe('pause:facts-k-pause')
  expect(numbersOf(paused.executions, world.executionId, 'api')).toEqual([1, 2])
})

test('(l) supersede is first-writer-wins and keeps the claimant; Apply, a pause, and a re-send each supersede the standing assignment', async () => {
  // The store: the first writer wins, the claimant stays.
  const first = await apply.running()
  const direct = await inFlight(first.executionId, 'ui')
  const store = apply.bench.assignmentStore
  expect(store.byId(direct.assignmentId)!.claimedBy).toBe('dev')
  expect(store.supersede(direct.assignmentId, 'first-writer')).toBe(true)
  expect(store.supersede(direct.assignmentId, 'second-writer')).toBe(false)
  expect(store.byId(direct.assignmentId)).toMatchObject({ supersededBy: 'first-writer', claimedBy: 'dev' })

  // Apply's Adapt and Restart supersede the task's standing assignment with apply:<commandId>.
  for (const choice of ['adapt', 'restart'] as const) {
    const { planId, executionId } = await apply.running()
    const ui = await inFlight(executionId, 'ui')
    await apply.approveNext(planId, reword('ui', `Revise the UI (l ${choice})`))
    expect(await apply.applyAs({ executionId, choices: { ui: choice }, commandId: `facts-l-${choice}` })).toMatchObject({ ok: true })
    expect(store.byId(ui.assignmentId)).toMatchObject({ supersededBy: `apply:facts-l-${choice}`, claimedBy: 'dev' })
  }

  // A pause's Adapt and Restart supersede the target's recorded assignment
  // with the pause id; the Restart's row is the next number (pauseRestart.ts).
  for (const choice of ['adapt', 'restart'] as const) {
    const world = await paused.pausedAttempt()
    const recorded = targetOf(paused, world.pauseId, 'api').assignmentId
    expect(recorded).toBe(world.assignmentId)
    ok(await paused.resolve({ planId: world.planId, pauseId: world.pauseId, change: 'api', choice, ...(choice === 'adapt' ? { adapt: 'Build it wider', rationale: 'scope grew' } : {}) }))
    expect(paused.bench.assignmentStore.byId(recorded)).toMatchObject({ supersededBy: world.pauseId, claimedBy: 'dev' })
    expect(numbersOf(paused.executions, world.executionId, 'api')).toEqual([1, 2])
  }

  // A re-send (redispatchStage) goes out under :retry:<generation> and supersedes its predecessor.
  const { executionId } = await apply.running()
  const resent = await inFlight(executionId, 'ui')
  const predecessor = store.byId(resent.assignmentId)!
  const generation = apply.executions.change(executionId, 'ui')!.generation
  await redispatchStage(dispatchDeps(), { executionId, change: 'ui', taskId: resent.taskId, generation, groupOverride: null })
  const successor = apply.tasks.store.assignmentsOf(resent.taskId).at(-1)!
  expect(successor.requestKey).toBe(`${predecessor.requestKey}:retry:${generation}`)
  expect(store.byId(predecessor.id)).toMatchObject({ supersededBy: successor.id, claimedBy: 'dev' })
})

test('(m) a review Restart on a round waiting for a task revision dispatches no review; the planner\'s revision stage then mints the fix answering that round', async () => {
  const world = await paused.pausedReview({ pending: true })
  const round = paused.executions.rounds(world.executionId, 'api')[0]
  const reviews = () => paused.tasks.store.assignmentsOf(world.taskId).filter(row => row.handoffKind === 'review').map(row => row.id)
  const reviewsBefore = reviews()
  const mailBefore = paused.bench.mail.forTask(world.taskId).length
  ok(await paused.resolve({ planId: world.planId, pauseId: world.pauseId, change: 'api', choice: 'restart' }))
  expect(targetOf(paused, world.pauseId, 'api').decisionDetail).toMatchObject({ revisionPending: 2 })
  // No review went out and no attempt was minted.
  expect(reviews()).toEqual(reviewsBefore)
  expect(paused.bench.mail.forTask(world.taskId)).toHaveLength(mailBefore)
  expect(numbersOf(paused.executions, world.executionId, 'api')).toEqual([1])
  expect(paused.executions.round(round.id)!.outcome).toBeNull()
  // The mint's dispatch facts (the bench's inFlight leaves the baseline unset).
  const row = paused.executions.change(world.executionId, 'api')!
  expect(paused.executions.transition(world.executionId, 'api', row, { baselineCommit: 'base' })).not.toBeNull()
  // The planner plans the revision stage for that round.
  const stage = pausePlan().stages.find(step => step.executionId === world.executionId && step.change === 'api')
  expect(stage).toMatchObject({ kind: 'revision', roundId: round.id })
  await applyRoundStage(paused.roundDeps(), paused.executions.change(world.executionId, 'api')!, stage!)
  // The fix is the change's next number and answers the round, which it supersedes.
  const attempts = paused.executions.attempts(world.executionId, 'api')
  expect(attempts.map(attempt => [attempt.number, attempt.kind])).toEqual([[1, 'implement'], [2, 'fix']])
  expect(attempts[1].manifest.answers).toMatchObject({ roundId: round.id, resultId: round.resultId })
  expect(attempts[1].manifest.task).toMatchObject({ id: world.taskId, revision: 2 })
  expect(paused.executions.round(round.id)!.outcome).toBe('superseded')
  expect(reviews()).toEqual(reviewsBefore)
})
