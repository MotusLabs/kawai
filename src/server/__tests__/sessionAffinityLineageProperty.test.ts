// PA4 of fix-round-session-affinity (task 3.3, A1): over seeded histories of
// ordinary fixes, re-sends, forwards, Apply and pause Adapts and Restarts,
// and re-pins, each built through the real entry points on one Apply bench
// (applyBench: the real Apply, the real pause resolution, the real round fix
// and owed step), every instruction a send stores names a session only when
// the last dispatched attempt's work continues, and that session is the
// author of a result of the run or the holder (through forwards) of a
// lineage assignment an Adapt of the run superseded under its own key. It
// never names the claimant of a review handoff, and after a Restart with no
// later dispatch it names nobody, in either order of a Restart and an Adapt.
// The oracle is the history the test itself drove — who authored which
// result, who holds which assignment, which decisions it took — never Table
// N's reader; a round's own fix must name that round's author exactly.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { PlanContent } from '../../shared/plans'
import { dispatchOwedAttempt, redispatchStage, type DispatchDeps } from '../plans/execution/executionDispatch'
import { sendRoundFix } from '../plans/execution/fixStep'
import { TaskResultService } from '../team/TaskResultService'
import { TaskService } from '../team/TaskService'
import { applyBench, type ApplyBench } from './applyBench'
import { mulberry32 } from './helpers/digestHarness'
import { propertyCases } from './helpers/propertyCases'
import { writeGroup } from './planHarness'

const SEED = 0x46525346
const CASES = 200
const WORKERS = ['dev', 'dev2', 'dev3'] as const
const REVIEWER = 'rev'
const OPS = ['round-ci', 'round-review', 'round-then-decide', 'resend', 'forward', 'apply-adapt', 'apply-restart', 'apply-continue', 'pause-adapt', 'pause-restart', 'restart-then-adapt', 'adapt-then-restart'] as const
type Op = typeof OPS[number]

let wired: ApplyBench
let sequence = 0
beforeAll(async () => {
  wired = await applyBench('affinity-pa4', { database: 'template' })
  writeGroup(wired.world, 'reviewers', 'Review work.')
})
afterAll(() => wired.close())

const deps = (): DispatchDeps => ({
  team: wired.world.team, executions: wired.executions, plans: wired.bench.plans,
  tasks: new TaskService(wired.bench.tasks, { getSession: id => wired.bench.records.get(id), plans: wired.bench.plans }),
  assignments: wired.assignments, results: new TaskResultService(wired.tasks, { getSession: id => wired.bench.records.get(id), assignments: wired.assignments }),
  showFile: async () => ({ ok: false as const, missing: true }),
})
const reword = (guidance: string) => (content: PlanContent): PlanContent => ({
  ...content, changes: content.changes.map(entry => (entry.change === 'ui' ? { ...entry, guidance } : entry)),
})
function ok<T>(outcome: { ok: boolean; result?: T; message?: string }): T {
  if (!outcome.ok || outcome.result === undefined) throw new Error(outcome.ok ? 'the command wrote nothing' : (outcome.message ?? 'refused'))
  return outcome.result
}
const preferenceOf = (assignmentId: string): string | null => {
  const messageId = wired.bench.assignmentStore.byId(assignmentId)!.messageId!
  return (wired.bench.db.db.prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(messageId) as { preferred_session: string | null }).preferred_session
}

/** What the test drove: the oracle's facts, never read back through Table N. */
interface Model {
  executionId: string
  planId: string
  taskId: string
  /** Authors of the results recorded since the last Restart's dispatch. */
  authors: Set<string>
  /** Keys of the Adapts decided since the last Restart's dispatch (`apply:<cmd>` or a pause id). */
  adaptKeys: Set<string>
  /** Each lineage assignment's holder through the forwards the test made: the claimant of the chain's last message. */
  holders: Map<string, string>
  /** A Restart decided since the last dispatch. */
  restartPending: boolean
  /** The newest lineage instruction's assignment and its chain's last message. */
  newest: { assignmentId: string; messageId: string } | null
}

const pick = <T>(rng: () => number, from: readonly T[]): T => from[Math.floor(rng() * from.length)]!
/**
 * A lineage key: an attempt's stamped assignment's key (the bench's first
 * dispatch has its own) or an attempt send key, bare or with its `:retry:`
 * suffix — never a review handoff's.
 */
function lineage(model: Model, key: string | null): boolean {
  if (key === null) return false
  const base = key.replace(/:retry:\d+$/, '')
  if (new RegExp(`^exec:${model.executionId}:ui:attempt:\\d+:\\d+$`).test(base)) return true
  const stamped = new Set(wired.executions.attempts(model.executionId, 'ui').map(row => row.assignmentId).filter(id => id !== null))
  return wired.tasks.store.assignmentsOf(model.taskId).some(row => stamped.has(row.id) && row.requestKey === base)
}

/** The sessions PA4 admits for the next send: the run's authors and the holders of lineage assignments an Adapt of the run superseded. */
function admitted(model: Model): Set<string> {
  const allowed = new Set(model.authors)
  for (const row of wired.tasks.store.assignmentsOf(model.taskId)) {
    if (row.supersededBy === null || !model.adaptKeys.has(row.supersededBy) || !lineage(model, row.requestKey ?? null)) continue
    const holder = model.holders.get(row.id)
    if (holder !== undefined) allowed.add(holder)
  }
  return allowed
}

/** Claim a new lineage instruction by a worker, or leave it unclaimed. */
function maybeClaim(rng: () => number, model: Model, assignmentId: string): void {
  const messageId = wired.bench.assignmentStore.byId(assignmentId)!.messageId!
  model.newest = { assignmentId, messageId }
  if (rng() < 0.25) return
  const holder = pick(rng, WORKERS)
  wired.bench.mail.claim(messageId, holder)
  model.holders.set(assignmentId, holder)
}

/** Check one send against the model, then account for it: a dispatched Restart ends the earlier run. */
function checkSend(model: Model, assignmentId: string, label: string, exact: string | null | undefined, reached: Set<string>): void {
  const named = preferenceOf(assignmentId)
  const allowed = admitted(model)
  if (model.restartPending) {
    expect(named, `${label}: a Restart with no later dispatch names nobody`).toBeNull()
    reached.add(allowed.size > 0 ? 'restart-over-candidates' : 'restart')
    model.authors.clear()
    model.adaptKeys.clear()
    model.restartPending = false
  } else if (named !== null) {
    expect(named, `${label}: never a review handoff's claimant`).not.toBe(REVIEWER)
    expect([...allowed], `${label}: the named session is a result's author or an Adapt-superseded holder`).toContain(named)
    reached.add('named')
  } else reached.add('nobody')
  if (exact !== undefined && !model.restartPending) expect(named, `${label}: a round's fix names its author`).toBe(exact)
}

/** The owed step's one send after a decision. */
async function owedSend(model: Model): Promise<string> {
  const before = wired.tasks.store.assignmentsOf(model.taskId).length
  await dispatchOwedAttempt(deps(), { executionId: model.executionId, change: 'ui', group: 'middle-devs' })
  const sent = wired.tasks.store.assignmentsOf(model.taskId).slice(before)
  expect(sent).toHaveLength(1)
  return sent[0]!.id
}
async function applyChoice(model: Model, choice: 'adapt' | 'restart' | 'continue'): Promise<void> {
  const commandId = `pa4-apply-${++sequence}`
  await wired.approveNext(model.planId, reword(`Revise the UI (${commandId})`))
  expect(await wired.applyAs({ executionId: model.executionId, choices: { ui: choice }, commandId })).toMatchObject({ ok: true })
  if (choice === 'adapt') model.adaptKeys.add(`apply:${commandId}`)
  if (choice === 'restart') model.restartPending = true
}
function openPause(model: Model): { pauseId: string; holdId: string } {
  const hold = wired.placeHold(model.planId, ['ui'], `pa4-hold-${++sequence}`)
  const pause = ok(wired.pause({ planId: model.planId, holdId: hold.id, commandId: `pa4-pause-${++sequence}` })).pause
  // A withdrawn (unclaimed) instruction's target is paused at once; a claimed one is recorded Paused by its holder.
  if (wired.pauses.target(pause.id, 'ui')!.pausedAt === null) expect(wired.pauses.recordPaused(pause.id, 'ui', null).written).toBe(true)
  return { pauseId: pause.id, holdId: hold.id }
}
async function resolvePause(model: Model, pauseId: string, choice: 'adapt' | 'restart'): Promise<void> {
  ok(await wired.service.resolve(wired.bench.human, {
    planId: model.planId, pauseId, change: 'ui', choice, rationale: 'rethink', commandId: `pa4-resolve-${++sequence}`,
    ...(choice === 'adapt' ? { adapt: 'Build it wider' } : {}),
  }))
  if (choice === 'adapt') model.adaptKeys.add(pauseId)
  else model.restartPending = true
}
function releaseHold(holdId: string): void {
  expect(wired.holds.release({ teamId: wired.teamId, holdId, changes: ['ui'], reason: 'go', commandId: `pa4-release-${++sequence}` }).written).toBe(true)
}

/** Record a result by a random worker on the newest attempt as a round, failed on a check or on a claimed review; the change left implementing with no step. */
async function failedRound(rng: () => number, model: Model, reviewed: boolean): Promise<{ roundId: string; author: string }> {
  const author = pick(rng, WORKERS)
  const attempt = wired.executions.attempts(model.executionId, 'ui').at(-1)!
  const result = wired.tasks.store.results.insert({
    teamId: wired.teamId, taskId: model.taskId, summary: 'done', commit: `c-${++sequence}`, diff: null, worktree: null,
    tests: [], limitations: null, taskRevision: wired.tasks.store.get(model.taskId)!.revision, submittedBy: { kind: 'agent', sessionId: author },
  })
  const roundId = wired.executions.insertRound({ executionId: model.executionId, change: 'ui', attemptId: attempt.id, resultId: result.id, commitSha: `c-${sequence}`, fixRound: attempt.kind !== 'implement' }).round.id
  model.authors.add(author)
  if (reviewed) {
    const review = await deps().results.handoff({ kind: 'system', team: wired.world.team, origin: { kind: 'execution', executionId: model.executionId } }, model.taskId, {
      kind: 'review', resultId: result.id, target: { kind: 'group', id: 'reviewers' }, instructions: 'Review it.', requestKey: `exec:${model.executionId}:ui:round:${sequence}:review:0`,
    })
    wired.executions.setRoundReview(roundId, review.assignment.id)
    wired.bench.mail.claim(review.assignment.messageId!, REVIEWER)
    const findings = wired.tasks.store.results.insertFindings({
      teamId: wired.teamId, taskId: model.taskId, resultId: result.id, handoffId: null, kind: 'review', verdict: 'fail',
      findings: 'It breaks.', author: { kind: 'agent', sessionId: REVIEWER },
    })
    wired.executions.decideRound(roundId, 'fail', { verdictFindingsId: findings.id })
  } else {
    wired.executions.setRoundCi(roundId, [{ name: 'lint', source: 'check-run', conclusion: 'failure', link: null, startedAt: null, completedAt: null }], null)
    wired.executions.decideRound(roundId, 'fail', {})
  }
  expect(wired.executions.transition(model.executionId, 'ui', wired.executions.change(model.executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  return { roundId, author }
}

/** One operation of the history; returns the sends it made with their exact expectation, if any. */
async function step(rng: () => number, model: Model, op: Op): Promise<Array<{ assignmentId: string; exact?: string | null }>> {
  switch (op) {
    case 'round-ci':
    case 'round-review': {
      const { roundId, author } = await failedRound(rng, model, op === 'round-review')
      const before = wired.tasks.store.assignmentsOf(model.taskId).length
      await sendRoundFix({ store: wired.executions, plans: wired.bench.plans, tasks: deps().tasks, dispatch: deps() },
        wired.executions.change(model.executionId, 'ui')!, wired.executions.round(roundId)!, { fixRounds: 1 })
      const sent = wired.tasks.store.assignmentsOf(model.taskId).slice(before)
      expect(sent).toHaveLength(1)
      return [{ assignmentId: sent[0]!.id, exact: author }]
    }
    case 'round-then-decide': {
      // The owner decides over a failed round before its fix is sent: an Adapt continues from the round (its author), a Restart names nobody.
      const { author } = await failedRound(rng, model, rng() < 0.5)
      const decision = pick(rng, ['apply-adapt', 'apply-restart', 'pause-adapt', 'pause-restart'] as const)
      const sends = await step(rng, model, decision)
      return decision.endsWith('adapt') ? sends.map(send => ({ ...send, exact: author })) : sends
    }
    case 'resend': {
      const row = wired.executions.change(model.executionId, 'ui')!
      const before = wired.tasks.store.assignmentsOf(model.taskId).length
      await redispatchStage(deps(), { executionId: model.executionId, change: 'ui', taskId: model.taskId, generation: row.generation, groupOverride: null })
      const sent = wired.tasks.store.assignmentsOf(model.taskId).slice(before)
      expect(sent).toHaveLength(1)
      expect(sent[0]!.requestKey).toMatch(/:retry:\d+$/)
      // A re-send carries no preference of its own; it only joins the lineage.
      maybeClaim(rng, model, sent[0]!.id)
      return []
    }
    case 'forward': {
      const newest = model.newest
      if (newest === null || !model.holders.has(newest.assignmentId)) return []
      const to = pick(rng, WORKERS.filter(id => id !== model.holders.get(newest.assignmentId)))
      const successor = wired.forward(newest.messageId, to)
      wired.bench.mail.claim(successor.id, to)
      model.holders.set(newest.assignmentId, to)
      model.newest = { assignmentId: newest.assignmentId, messageId: successor.id }
      return []
    }
    case 'apply-adapt': await applyChoice(model, 'adapt'); return [{ assignmentId: await owedSend(model) }]
    case 'apply-restart': await applyChoice(model, 'restart'); return [{ assignmentId: await owedSend(model) }]
    case 'apply-continue': await applyChoice(model, 'continue'); return []
    case 'pause-adapt':
    case 'pause-restart': {
      const { pauseId, holdId } = openPause(model)
      const inline = rng() < 0.5
      if (inline) releaseHold(holdId)
      const before = wired.tasks.store.assignmentsOf(model.taskId).length
      await resolvePause(model, pauseId, op === 'pause-adapt' ? 'adapt' : 'restart')
      if (!inline) {
        releaseHold(holdId)
        await dispatchOwedAttempt(deps(), { executionId: model.executionId, change: 'ui', group: 'middle-devs' })
      }
      const sent = wired.tasks.store.assignmentsOf(model.taskId).slice(before).filter(row => lineage(model, row.requestKey ?? null))
      expect(sent).toHaveLength(1)
      return [{ assignmentId: sent[0]!.id }]
    }
    case 'restart-then-adapt':
    case 'adapt-then-restart': {
      const { pauseId, holdId } = openPause(model)
      if (op === 'restart-then-adapt') { await resolvePause(model, pauseId, 'restart'); await applyChoice(model, 'adapt') }
      else { await applyChoice(model, 'adapt'); await resolvePause(model, pauseId, 'restart') }
      releaseHold(holdId)
      const sent = await owedSend(model)
      // A second pass finds nothing owed: the one send was the newest row's.
      await dispatchOwedAttempt(deps(), { executionId: model.executionId, change: 'ui', group: 'middle-devs' })
      expect(wired.tasks.store.assignmentsOf(model.taskId).at(-1)!.id).toBe(sent)
      return [{ assignmentId: sent }]
    }
  }
}

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › An assignment another decision replaced is not used
// @covers: plan-execution › Fresh and reassigned work carries no preference › A pause Restart then an applied Adapt, before any send
// @covers: plan-execution › Fresh and reassigned work carries no preference › An applied Adapt then the Restart of the open pause, before any send
test('PA4: every send names nobody or a result author or Adapt-superseded holder of its run, and nobody after an undispatched Restart', async () => {
  const rng = mulberry32(SEED)
  const reached = new Set<string>()
  const opsReached = new Set<Op>()
  for (let index = 0; index < propertyCases(CASES); index++) {
    const holder = pick(rng, WORKERS)
    const { planId, executionId } = await wired.running()
    const flight = await wired.inFlightByKawai(executionId, 'ui', holder)
    expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
    const model: Model = {
      executionId, planId, taskId: flight.taskId, authors: new Set(), adaptKeys: new Set(),
      holders: new Map([[flight.assignmentId, holder]]), restartPending: false, newest: { assignmentId: flight.assignmentId, messageId: flight.mailId },
    }
    const history: Op[] = []
    const length = 2 + Math.floor(rng() * 5)
    for (let n = 0; n < length; n++) {
      const op = pick(rng, OPS)
      history.push(op)
      opsReached.add(op)
      const label = JSON.stringify({ index, history })
      const sends = await step(rng, model, op).catch((error: unknown) => { throw new Error(`${label}: ${String(error)}`) })
      for (const send of sends) {
        checkSend(model, send.assignmentId, label, send.exact, reached)
        maybeClaim(rng, model, send.assignmentId)
      }
    }
  }
  for (const op of OPS) expect(opsReached.has(op), op).toBe(true)
  for (const region of ['named', 'nobody', 'restart-over-candidates']) expect(reached.has(region), region).toBe(true)
}, 1_800_000)
