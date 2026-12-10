// fix-round-session-affinity N6/N7 through the real fix and update sends
// (review findings-b9854161 F3): the round's result is the human's or
// Kawai's while dev holds the claimed attempt it answered, and the stored
// preference stays null; a session-authored result (writer, not the
// claimant) is the control and is named. The task result store writes agent
// results only, so the human and Kawai rows are planted by kind in SQL; the
// sends, the reads Table N makes, and the stored mail column are production.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { dispatchUpdateAttempt, type DispatchDeps } from '../plans/execution/executionDispatch'
import { sendRoundFix } from '../plans/execution/fixStep'
import { TaskResultService } from '../team/TaskResultService'
import { TaskService } from '../team/TaskService'
import { applyBench, type ApplyBench } from './applyBench'

let wired: ApplyBench
beforeAll(async () => { wired = await applyBench('affinity-result-authors', { database: 'template' }) })
afterAll(() => wired.close())

const deps = (): DispatchDeps => ({
  team: wired.world.team, executions: wired.executions, plans: wired.bench.plans,
  tasks: new TaskService(wired.bench.tasks, { getSession: id => wired.bench.records.get(id), plans: wired.bench.plans }),
  assignments: wired.assignments, results: new TaskResultService(wired.tasks, { getSession: id => wired.bench.records.get(id), assignments: wired.assignments }),
  showFile: async () => ({ ok: false as const, missing: true }),
})

function preferenceOf(assignmentId: string): string | null {
  const messageId = wired.bench.assignmentStore.byId(assignmentId)!.messageId!
  return (wired.bench.db.db.prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(messageId) as { preferred_session: string | null }).preferred_session
}

type Author = 'writer' | 'the human' | 'Kawai'

/** `ui` implementing, its attempt claimed by dev, answered by a result of `author`; the round and the task. */
async function answeredBy(author: Author) {
  const { executionId } = await wired.running()
  const flight = await wired.inFlightByKawai(executionId, 'ui', 'dev')
  expect(wired.bench.assignmentStore.byId(flight.assignmentId)!.claimedBy).toBe('dev')
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  const attempt = wired.executions.attempts(executionId, 'ui').at(-1)!
  const result = wired.tasks.store.results.insert({
    teamId: wired.teamId, taskId: flight.taskId, summary: 'done', commit: 'round-commit', diff: null, worktree: null,
    tests: [], limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'writer' },
  })
  if (author !== 'writer') {
    wired.bench.db.db.prepare("UPDATE team_task_results SET submitted_by_kind = ?, submitted_by_session = '' WHERE id = ?").run(author === 'Kawai' ? 'system' : 'human', result.id)
  }
  expect(wired.tasks.store.results.get(result.id)!.submittedBy).toEqual(author === 'writer' ? { kind: 'agent', sessionId: 'writer' } : { kind: 'human', sessionId: null })
  const round = wired.executions.insertRound({ executionId, change: 'ui', attemptId: attempt.id, resultId: result.id, commitSha: 'round-commit', fixRound: false }).round
  return { executionId, taskId: flight.taskId, round }
}

/** The one instruction a send wrote for the task. */
async function sentBy(taskId: string, send: () => Promise<unknown>): Promise<string> {
  const before = wired.tasks.store.assignmentsOf(taskId).length
  await send()
  const sent = wired.tasks.store.assignmentsOf(taskId).slice(before)
  expect(sent.map(entry => entry.handoffKind)).toEqual(['fix'])
  return sent[0]!.id
}

/** A failed round's fix, sent by the production fix step; its stored preference. */
async function fixAfter(author: Author): Promise<string | null> {
  const world = await answeredBy(author)
  wired.executions.decideRound(world.round.id, 'fail', {})
  const sent = await sentBy(world.taskId, () => sendRoundFix({ store: wired.executions, plans: wired.bench.plans, tasks: deps().tasks, dispatch: deps() },
    wired.executions.change(world.executionId, 'ui')!, wired.executions.round(world.round.id)!, { fixRounds: 0 }))
  expect(wired.executions.attempts(world.executionId, 'ui').at(-1)!.kind).toBe('fix')
  return preferenceOf(sent)
}

/** A passed round's branch update, sent by the production update dispatch; its stored preference. */
async function updateAfter(author: Author): Promise<string | null> {
  const world = await answeredBy(author)
  const sent = await sentBy(world.taskId, () => dispatchUpdateAttempt(deps(), { executionId: world.executionId, change: 'ui', round: wired.executions.round(world.round.id)!, update: { base: 'base-2', files: ['src/ui.ts'] } }))
  expect(wired.executions.attempts(world.executionId, 'ui').at(-1)!.kind).toBe('update')
  return preferenceOf(sent)
}

test("N7: a human's result failed while dev holds the claimed attempt: the fix send names nobody", async () => {
  expect(await fixAfter('the human')).toBeNull()
})

test("N7: Kawai's result failed while dev holds the claimed attempt: the fix send names nobody", async () => {
  expect(await fixAfter('Kawai')).toBeNull()
})

test("N7: a human's passed result needs a branch update while dev holds the claimed attempt: the update send names nobody", async () => {
  expect(await updateAfter('the human')).toBeNull()
})

test("N7: Kawai's passed result needs a branch update while dev holds the claimed attempt: the update send names nobody", async () => {
  expect(await updateAfter('Kawai')).toBeNull()
})

test('N6 control: a session-authored result that is not the claimant names its author on the fix and the update sends', async () => {
  expect(await fixAfter('writer')).toBe('writer')
  expect(await updateAfter('writer')).toBe('writer')
})
