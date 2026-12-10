// fix-round-session-affinity task 3.2 over the real Apply (applyBench): the
// owed step sends what Apply minted, and Table N names its session from the
// rows the send's transaction reads. An Adapt names the holder it replaced
// (re-sends included) or, with a result, the result's author; a Restart in
// the run, in either order with an Adapt, names nobody until its own attempt
// has been dispatched; a continue only re-pins; a Reassign names nobody. The
// manifest, hash, request key, and instruction are byte-identical to the
// same send with the preference stripped (I4), and Apply's own transaction
// writes the same rows with and without the preference path (I5).
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { PlanContent } from '../../shared/plans'
import { dispatchOwedAttempt, dispatchUpdateAttempt, ensureFixAttempt, redispatchStage, type DispatchDeps } from '../plans/execution/executionDispatch'
import { sendRoundFix } from '../plans/execution/fixStep'
import type { AssignmentService } from '../team/AssignmentService'
import { TaskResultService } from '../team/TaskResultService'
import { TaskService } from '../team/TaskService'
import { applyBench, type ApplyBench } from './applyBench'
import { writeGroup } from './planHarness'
import { rowsNow, written } from './sessionAffinityRows'

let wired: ApplyBench
let sequence = 0
beforeAll(async () => { wired = await applyBench('affinity-apply-sends', { database: 'template' }) })
afterAll(() => wired.close())

const deps = (assignments: AssignmentService = wired.assignments): DispatchDeps => ({
  team: wired.world.team, executions: wired.executions, plans: wired.bench.plans,
  tasks: new TaskService(wired.bench.tasks, { getSession: id => wired.bench.records.get(id), plans: wired.bench.plans }),
  assignments, results: new TaskResultService(wired.tasks, { getSession: id => wired.bench.records.get(id), assignments }),
  showFile: async () => ({ ok: false as const, missing: true }),
})
const reword = (guidance: string) => (content: PlanContent): PlanContent => ({
  ...content, changes: content.changes.map(entry => (entry.change === 'ui' ? { ...entry, guidance } : entry)),
})
const fixInput = (executionId: string) => ({
  executionId, change: 'ui', group: 'middle-devs', failingChecks: [{ name: 'lint', conclusion: 'failure', link: null }], findingsIds: [],
  findings: { blocking: [], blockingText: '', others: 0, legacyTexts: [] }, continueFrom: 'round-commit', fixRounds: 1,
})

function preferenceOf(assignmentId: string): string | null {
  const messageId = wired.bench.assignmentStore.byId(assignmentId)!.messageId!
  return (wired.bench.db.db.prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(messageId) as { preferred_session: string | null }).preferred_session
}
/** Instructions sent for the task after `before` of them. */
const sentAfter = (taskId: string, before: number) => wired.tasks.store.assignmentsOf(taskId).slice(before)
const countOf = (taskId: string) => wired.tasks.store.assignmentsOf(taskId).length

/** `ui` implementing on a Kawai-created task, its implement attempt held by `holder` (claimed unless `queued`). */
async function implementing(holder = 'dev', claim: 'claim' | 'queued' = 'claim') {
  const { planId, executionId } = await wired.running()
  const flight = claim === 'claim' ? await wired.inFlightByKawai(executionId, 'ui', holder) : await wired.inFlight(executionId, 'ui', holder, 'queued')
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  return { planId, executionId, taskId: flight.taskId, assignmentId: flight.assignmentId }
}
/** Approve the next revision and apply `choice` for `ui`. */
async function applyChoice(world: { planId: string; executionId: string }, choice: 'adapt' | 'restart' | 'continue'): Promise<string> {
  const commandId = `affinity-apply-${++sequence}`
  await wired.approveNext(world.planId, reword(`Revise the UI (${commandId})`))
  expect(await wired.applyAs({ executionId: world.executionId, choices: { ui: choice }, commandId })).toMatchObject({ ok: true })
  return commandId
}
/** The owed step sends the newest owed row; the one instruction it sent. */
async function owedSend(world: { executionId: string; taskId: string }): Promise<string> {
  const before = countOf(world.taskId)
  await dispatchOwedAttempt(deps(), { executionId: world.executionId, change: 'ui', group: 'middle-devs' })
  const sent = sentAfter(world.taskId, before)
  expect(sent).toHaveLength(1)
  return sent[0]!.id
}

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › The developer mid-work receives the Adapt fix
test('N8: Apply chooses adapt while W holds the implement attempt: the fix naming the new revision names W', async () => {
  const world = await implementing('dev')
  const commandId = await applyChoice(world, 'adapt')
  expect(wired.bench.assignmentStore.byId(world.assignmentId)!.supersededBy).toBe(`apply:${commandId}`)
  expect(preferenceOf(await owedSend(world))).toBe('dev')
})

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › An unclaimed attempt names nobody
test('N9: Apply chooses adapt for an implement attempt no session has claimed: no preference', async () => {
  const world = await implementing('dev', 'queued')
  await applyChoice(world, 'adapt')
  expect(preferenceOf(await owedSend(world))).toBeNull()
})

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › A re-sent assignment names its current claimant
test('N8: the implement instruction was re-sent and V claimed it, then Apply chooses adapt: the fix names V', async () => {
  const world = await implementing('dev')
  const row = wired.executions.change(world.executionId, 'ui')!
  await redispatchStage(deps(), { executionId: world.executionId, change: 'ui', taskId: world.taskId, generation: row.generation, groupOverride: null })
  const retry = wired.tasks.store.assignmentsOf(world.taskId).at(-1)!
  expect(retry.requestKey).toMatch(/:retry:\d+$/)
  wired.bench.mail.claim(retry.messageId!, 'v')
  await applyChoice(world, 'adapt')
  expect(preferenceOf(await owedSend(world))).toBe('v')
})

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › An assignment another decision replaced is not used
test("N6/N9: Apply's adapt supersedes the change's review handoff: the fix never names the reviewer, and names the result's author", async () => {
  writeGroup(wired.world, 'reviewers', 'Review work.')
  const world = await implementing('dev')
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  const result = wired.executions.round(roundId)!.resultId
  const review = await deps().results.handoff({ kind: 'system', team: wired.world.team, origin: { kind: 'execution', executionId: world.executionId } }, world.taskId, {
    kind: 'review', resultId: result, target: { kind: 'group', id: 'reviewers' }, instructions: 'Review it.', requestKey: `exec:${world.executionId}:ui:round:1:review:0`,
  })
  wired.executions.setRoundReview(roundId, review.assignment.id)
  wired.bench.mail.claim(review.assignment.messageId!, 'rev')
  // The review failed the round; its handoff is the task's newest standing assignment when the owner adapts.
  wired.executions.decideRound(roundId, 'fail', {})
  const commandId = await applyChoice(world, 'adapt')
  expect(wired.bench.assignmentStore.byId(review.assignment.id)!.supersededBy).toBe(`apply:${commandId}`)
  const named = preferenceOf(await owedSend(world))
  expect(named).not.toBe('rev')
  expect(named).toBe('dev')
})

// @covers: plan-execution › Fresh and reassigned work carries no preference › An applied Restart is fresh work
test('N5: an applied revision restarts a change whose newest attempt is a claimed fix: the attempt it dispatches names nobody', async () => {
  const world = await implementing('dev')
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  expect(wired.executions.transition(world.executionId, 'ui', wired.executions.change(world.executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  const before = countOf(world.taskId)
  await sendRoundFix({ store: wired.executions, plans: wired.bench.plans, tasks: deps().tasks, dispatch: deps() }, wired.executions.change(world.executionId, 'ui')!, wired.executions.round(roundId)!, { fixRounds: 1 })
  const fix = sentAfter(world.taskId, before)[0]!
  expect(preferenceOf(fix.id)).toBe('dev')
  wired.bench.mail.claim(fix.messageId!, 'dev')
  await applyChoice(world, 'restart')
  expect(preferenceOf(await owedSend(world))).toBeNull()
})

// @covers: plan-execution › Fresh and reassigned work carries no preference › Adapt after a dispatched Restart names the new holder
test("N8: a Restart's attempt was dispatched and claimed by V, then the owner chooses adapt: the fix names V", async () => {
  const world = await implementing('dev')
  await applyChoice(world, 'restart')
  const restarted = await owedSend(world)
  expect(preferenceOf(restarted)).toBeNull()
  wired.bench.mail.claim(wired.bench.assignmentStore.byId(restarted)!.messageId!, 'v')
  await applyChoice(world, 'adapt')
  expect(preferenceOf(await owedSend(world))).toBe('v')
})

// @covers: plan-execution › Fresh and reassigned work carries no preference › A re-pinned Restart stays fresh
test("N5: a Restart's owed attempt is re-pinned by a later continue: the successor names nobody", async () => {
  const world = await implementing('dev')
  await applyChoice(world, 'restart')
  await applyChoice(world, 'continue')
  expect(preferenceOf(await owedSend(world))).toBeNull()
  // The successor replaced the stale Restart row: it is the newest of three.
  expect(wired.executions.attempts(world.executionId, 'ui').map(row => row.number)).toEqual([1, 2, 3])
})

// @covers: plan-execution › A fix or update attempt prefers the failed result's author › A re-pinned fix keeps its writer
test("N6: an owed fix for a failed round is re-pinned by continue: the successor names the result's author", async () => {
  const world = await implementing('dev')
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  expect(wired.executions.transition(world.executionId, 'ui', wired.executions.change(world.executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  expect(await ensureFixAttempt(deps(), fixInput(world.executionId))).not.toBeNull()
  await applyChoice(world, 'continue')
  expect(preferenceOf(await owedSend(world))).toBe('dev')
  expect(wired.executions.attempts(world.executionId, 'ui').map(row => [row.number, row.kind])).toEqual([[1, 'implement'], [2, 'fix'], [3, 'fix']])
})

// @covers: plan-execution › A fix or update attempt prefers the failed result's author › An update attempt returns to its writer
test("N6: a passed round's branch update conflicts: the update attempt names the round's author", async () => {
  const world = await implementing('dev')
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  const before = countOf(world.taskId)
  await dispatchUpdateAttempt(deps(), { executionId: world.executionId, change: 'ui', round: wired.executions.round(roundId)!, update: { base: 'base-2', files: ['src/ui.ts'] } })
  const sent = sentAfter(world.taskId, before)
  expect(sent.map(entry => entry.handoffKind)).toEqual(['fix'])
  expect(wired.executions.attempts(world.executionId, 'ui').at(-1)!.kind).toBe('update')
  expect(preferenceOf(sent[0]!.id)).toBe('dev')
})

// @covers: plan-execution › Fresh and reassigned work carries no preference › Reassigned fixes do not return to the earlier writer
test('N2: a diagnosis decided with Reassign to senior-devs: the fix goes to senior-devs with no preference', async () => {
  writeGroup(wired.world, 'senior-devs', 'Build hard things.')
  const world = await implementing('dev')
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  const before = countOf(world.taskId)
  await sendRoundFix({ store: wired.executions, plans: wired.bench.plans, tasks: deps().tasks, dispatch: deps() }, wired.executions.change(world.executionId, 'ui')!, wired.executions.round(roundId)!,
    { fixRounds: 0, patch: { groupOverride: 'senior-devs' } })
  const sent = sentAfter(world.taskId, before)
  expect(sent.map(entry => [entry.targetKind, entry.targetId])).toEqual([['group', 'senior-devs']])
  expect(preferenceOf(sent[0]!.id)).toBeNull()
  expect(wired.executions.change(world.executionId, 'ui')!.groupOverride).toBe('senior-devs')
})

// @covers: plan-execution › A fix or update attempt prefers the failed result's author › The manifest does not record the preference
test('I4: the same owed fix sent with and without its preference: identical manifest, hash, request key, and instruction', async () => {
  const world = await implementing('dev')
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  expect(wired.executions.transition(world.executionId, 'ui', wired.executions.change(world.executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  const fix = (await ensureFixAttempt(deps(), fixInput(world.executionId)))!
  const db = wired.bench.db.db
  const facts = async (assignments: AssignmentService) => {
    const before = countOf(world.taskId)
    await dispatchOwedAttempt(deps(assignments), { executionId: world.executionId, change: 'ui', group: 'middle-devs' })
    const sent = sentAfter(world.taskId, before)[0]!
    const row = db.prepare('SELECT manifest_json, manifest_hash, assignment_id FROM plan_execution_attempts WHERE id = ?').get(fix.id) as Record<string, unknown>
    const message = db.prepare('SELECT body, to_kind, to_id, allowed_profiles, preferred_session FROM team_messages WHERE id = ?').get(sent.messageId!) as Record<string, unknown>
    return { manifest: row.manifest_json, hash: row.manifest_hash, stamped: row.assignment_id === sent.id, key: sent.requestKey, instruction: sent.instruction, message }
  }
  // Without: the same dispatch with the preference stripped, rolled back.
  const stripped = new Proxy(wired.assignments, {
    get: (target, property) => {
      if (property === 'dispatchWithin') {
        return (caller: Parameters<AssignmentService['dispatchWithin']>[0], input: Parameters<AssignmentService['dispatchWithin']>[1]) => {
          const { preferredSession: _dropped, ...rest } = input
          return target.dispatchWithin(caller, rest)
        }
      }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  db.exec('SAVEPOINT affinity_without')
  const without = await facts(stripped)
  db.exec('ROLLBACK TO affinity_without')
  db.exec('RELEASE affinity_without')
  const withPreference = await facts(wired.assignments)
  expect(without.message.preferred_session).toBeNull()
  expect(withPreference.message.preferred_session).toBe('dev')
  type Facts = Awaited<ReturnType<typeof facts>>
  const strip = (seen: Facts) => ({ ...seen, message: { ...seen.message, preferred_session: undefined } })
  expect(strip(withPreference)).toEqual(strip(without))
  expect(withPreference.key).toBe(`exec:${world.executionId}:ui:attempt:${fix.number}:${wired.executions.change(world.executionId, 'ui')!.generation}`)
  expect(withPreference.hash).toBe(fix.manifestHash)
})

test('N8: the session is read inside the send transaction: a forward of the replaced instruction committed as the send begins names its new holder', async () => {
  const world = await implementing('dev')
  await applyChoice(world, 'adapt')
  const endpoint = wired.bench.assignmentStore.byId(world.assignmentId)!
  // The writer the race stands for: the moment the send's transaction first reads the execution, W's instruction is forwarded and V claims it.
  let raced = false
  const executions = new Proxy(wired.executions, {
    get: (target, property) => {
      const value = Reflect.get(target, property)
      if (property === 'execution') {
        return (id: string) => {
          if (!raced && target.db.inTransaction) {
            raced = true
            wired.bench.mail.claim(wired.forward(endpoint.messageId!, 'v').id, 'v')
          }
          return target.execution(id)
        }
      }
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const before = countOf(world.taskId)
  await dispatchOwedAttempt({ ...deps(), executions }, { executionId: world.executionId, change: 'ui', group: 'middle-devs' })
  expect(raced).toBe(true)
  const sent = sentAfter(world.taskId, before)
  expect(sent).toHaveLength(1)
  expect(preferenceOf(sent[0]!.id)).toBe('v')
})

/**
 * I5 for Apply: the real Apply command run twice from the same state, once
 * with every dispatch entry stripped of its preference and once as it ships,
 * the first rolled back; the rows its transaction writes, before the owed
 * send, are compared with ids and times normalized. The owed send that
 * follows names the session Table N gives, so the preference path was live.
 */
async function applyRowsCase(choice: 'adapt' | 'restart'): Promise<{ rows: Record<string, unknown[]>; dispatches: string[]; preference: string | null }> {
  const world = await implementing('dev')
  const commandId = `affinity-i5-${++sequence}`
  await wired.approveNext(world.planId, reword(`Revise the UI (${commandId})`))
  const db = wired.bench.db.db
  const service = wired.assignments
  const dispatch = service.dispatch.bind(service)
  const dispatchWithin = service.dispatchWithin.bind(service)
  const run = async (strip: boolean): Promise<{ rows: Record<string, unknown[]>; dispatches: string[] }> => {
    const dispatches: string[] = []
    const drop = <T extends { preferredSession?: unknown }>(input: T): T => {
      if (!strip) return input
      const { preferredSession: _dropped, ...rest } = input
      return rest as T
    }
    service.dispatch = (caller, input) => { dispatches.push(`dispatch:${input.requestKey}`); return dispatch(caller, drop(input)) }
    service.dispatchWithin = (caller, input) => { dispatches.push(`within:${input.requestKey}`); return dispatchWithin(caller, drop(input)) }
    const before = rowsNow(db)
    try {
      expect(await wired.applyAs({ executionId: world.executionId, choices: { ui: choice }, commandId })).toMatchObject({ ok: true })
    } finally {
      service.dispatch = dispatch
      service.dispatchWithin = dispatchWithin
    }
    return { rows: written(before, rowsNow(db)), dispatches }
  }
  db.exec('SAVEPOINT i5_apply_without')
  const without = await run(true)
  db.exec('ROLLBACK TO i5_apply_without')
  db.exec('RELEASE i5_apply_without')
  const shipped = await run(false)
  expect(shipped).toEqual(without)
  // The command did its work: the attempt it minted is owed and unsent, and it replaced the holder's assignment.
  const minted = shipped.rows.plan_execution_attempts as Array<Record<string, unknown>>
  expect(minted).toHaveLength(1)
  expect(minted[0]!.assignment_id).toBeNull()
  expect(wired.bench.assignmentStore.byId(world.assignmentId)!.supersededBy).toBe(`apply:${commandId}`)
  const preference = preferenceOf(await owedSend(world))
  return { ...shipped, preference }
}

test('I5: an applied Adapt writes the same rows with and without the preference path, before its owed send names the holder', async () => {
  const { rows, dispatches, preference } = await applyRowsCase('adapt')
  // Apply dispatches nothing: the preference's only entries are never reached in its transaction.
  expect(dispatches).toEqual([])
  expect(Object.keys(rows).filter(table => !table.endsWith(' (removed)')).sort()).toEqual([
    'plan_events', 'plan_execution_attempts', 'plan_execution_publication_changes', 'plan_execution_revisions', 'plan_executions',
    'team_message_events', 'team_messages', 'team_task_assignments', 'team_task_notifications', 'team_task_revisions', 'team_tasks',
  ])
  expect((rows.team_messages as Array<Record<string, unknown>>).map(row => row.preferred_session)).toEqual((rows.team_messages as unknown[]).map(() => null))
  expect(preference).toBe('dev')
})

test('I5: an applied Restart writes the same rows with and without the preference path, before its owed send names nobody', async () => {
  const { rows, dispatches, preference } = await applyRowsCase('restart')
  expect(dispatches).toEqual([])
  expect(Object.keys(rows).filter(table => !table.endsWith(' (removed)')).sort()).toEqual([
    'plan_events', 'plan_execution_attempts', 'plan_execution_publication_changes', 'plan_execution_revisions', 'plan_executions', 'team_task_assignments',
  ])
  expect(rows.team_messages).toBeUndefined()
  expect(preference).toBeNull()
})

// Review findings-b9854161 F1: the owed Restart row (attempt 3) is missing when the owed send mints the
// successor (attempt 4), so the run 1, 2, 4 looks like a bare continue. The send must stay ordinary and name nobody.
test('N5: a missing owed Restart row leaves the successor dispatch ordinary and unpreferred, with the intact lineage as its control', async () => {
  const world = await implementing('dev')
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  expect(wired.executions.transition(world.executionId, 'ui', wired.executions.change(world.executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  expect(await ensureFixAttempt(deps(), fixInput(world.executionId))).not.toBeNull()
  await applyChoice(world, 'restart')
  const restart = wired.executions.attempts(world.executionId, 'ui').at(-1)!
  expect([restart.number, restart.kind, restart.assignmentId]).toEqual([3, 'fix', null])
  await applyChoice(world, 'continue')
  const db = wired.bench.db.db
  const generation = wired.executions.change(world.executionId, 'ui')!.generation
  /** The owed send: the attempt numbers after it, whether it stamped the newest, its request key, and the stored preference. */
  const sendOwed = async () => {
    const sent = await owedSend(world)
    const rows = wired.executions.attempts(world.executionId, 'ui')
    return { numbers: rows.map(row => row.number), stamped: rows.at(-1)!.assignmentId === sent, key: wired.bench.assignmentStore.byId(sent)!.requestKey, preference: preferenceOf(sent) }
  }
  const key = `exec:${world.executionId}:ui:attempt:4:${generation}`
  // The control: with every row present, the Restart in the run names nobody.
  db.exec('SAVEPOINT f1_intact')
  expect(await sendOwed()).toEqual({ numbers: [1, 2, 3, 4], stamped: true, key, preference: null })
  db.exec('ROLLBACK TO f1_intact')
  db.exec('RELEASE f1_intact')
  // The Restart's row alone removed once the send has minted attempt 4: the Apply publication and every
  // other row stay, and the send reads the run 1, 2, 4.
  db.exec(`CREATE TEMP TRIGGER f1_drop_restart AFTER INSERT ON plan_execution_attempts WHEN NEW.number = 4
    BEGIN DELETE FROM plan_execution_attempts WHERE id = '${restart.id}'; END`)
  expect(await sendOwed()).toEqual({ numbers: [1, 2, 4], stamped: true, key, preference: null })
  db.exec('DROP TRIGGER f1_drop_restart')
})

// Review findings-b9854161 F1, the reviewer's own steps: the owed Restart row (attempt 3) is deleted before
// the owed send, which then mints its successor as attempt 3, so the run is dense and only Apply's history
// still records the Restart. The send must stay ordinary and name nobody.
test('N5: an owed Restart row deleted before the send leaves the renumbered successor ordinary and unpreferred', async () => {
  const world = await implementing('dev')
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  expect(wired.executions.transition(world.executionId, 'ui', wired.executions.change(world.executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  expect(await ensureFixAttempt(deps(), fixInput(world.executionId))).not.toBeNull()
  await applyChoice(world, 'restart')
  const restart = wired.executions.attempts(world.executionId, 'ui').at(-1)!
  expect([restart.number, restart.kind, restart.assignmentId]).toEqual([3, 'fix', null])
  await applyChoice(world, 'continue')
  const db = wired.bench.db.db
  expect(db.prepare('DELETE FROM plan_execution_attempts WHERE id = ?').run(restart.id).changes).toBe(1)
  const sent = await owedSend(world)
  const rows = wired.executions.attempts(world.executionId, 'ui')
  const generation = wired.executions.change(world.executionId, 'ui')!.generation
  expect({ numbers: rows.map(row => row.number), stamped: rows.at(-1)!.assignmentId === sent, key: wired.bench.assignmentStore.byId(sent)!.requestKey, preference: preferenceOf(sent) })
    .toEqual({ numbers: [1, 2, 3], stamped: true, key: `exec:${world.executionId}:ui:attempt:3:${generation}`, preference: null })
})

// Review findings-7f22d53a F1: the claimed, answered second attempt is deleted while its round, result, and
// assignment stay; the next fix reuses number 2, so only the orphan round shows the history is gone. The real
// sendRoundFix must send once under the replacement's key, stamp it, and name nobody; intact, it names v.
test('N6: a missing answered attempt leaves the renumbered next fix ordinary and unpreferred, with the intact lineage naming its author', async () => {
  const world = await implementing('dev')
  const firstRound = wired.answerNewestRow(world.executionId, 'ui', 1)
  const send = async (id: string, fixRounds: number) => {
    wired.executions.decideRound(id, 'fail', {})
    expect(wired.executions.transition(world.executionId, 'ui', wired.executions.change(world.executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
    const count = countOf(world.taskId)
    await sendRoundFix({ store: wired.executions, plans: wired.bench.plans, tasks: deps().tasks, dispatch: deps() }, wired.executions.change(world.executionId, 'ui')!, wired.executions.round(id)!, { fixRounds })
    const sent = sentAfter(world.taskId, count)
    expect(sent).toHaveLength(1)
    return sent[0]!
  }
  const firstFix = await send(firstRound, 1)
  expect(wired.bench.mail.claim(firstFix.messageId!, 'v')).toBe(true)
  const second = wired.executions.attempts(world.executionId, 'ui').at(-1)!
  expect(second.number).toBe(2)
  const secondRound = wired.answerNewestRow(world.executionId, 'ui', 1)
  const db = wired.bench.db.db
  db.prepare("UPDATE team_task_results SET submitted_by_session = 'v' WHERE id = ?").run(wired.executions.round(secondRound)!.resultId)
  // The control: with the second attempt present, its author v is named.
  db.exec('SAVEPOINT f1_orphan_intact')
  expect(preferenceOf((await send(secondRound, 2)).id)).toBe('v')
  db.exec('ROLLBACK TO f1_orphan_intact')
  db.exec('RELEASE f1_orphan_intact')
  // Only the attempt row is deleted: its round, result, and assignment stay.
  expect(db.prepare('DELETE FROM plan_execution_attempts WHERE id = ?').run(second.id).changes).toBe(1)
  expect(wired.executions.round(secondRound)!.attemptId).toBe(second.id)
  const sent = await send(secondRound, 2)
  const rows = wired.executions.attempts(world.executionId, 'ui')
  expect(rows.map(row => row.number)).toEqual([1, 2])
  expect(rows.at(-1)!.id).not.toBe(second.id)
  expect(rows.at(-1)!.assignmentId).toBe(sent.id)
  expect(sent.requestKey).toBe(`exec:${world.executionId}:ui:attempt:2:${wired.executions.change(world.executionId, 'ui')!.generation - 1}`)
  expect(sent.requestKey).not.toBe(firstFix.requestKey)
  expect(preferenceOf(sent.id)).toBeNull()
})
