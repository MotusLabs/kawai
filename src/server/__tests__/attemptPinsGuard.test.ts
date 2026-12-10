// Table N's pins projection fails closed on a revision pin that is not a JSON
// integer or not a positive safe integer, and judges retirement before revisions (fix-round-session-affinity
// D2; contract r2's attempt-read decision, Lead note 0ba87bca). SQLite's
// json_extract reads JSON true as 1, so a guard on the extracted value alone
// would take a Boolean pin for revision 1: the projection reads a revision
// only where json_type says integer. A row whose readable task id proves it
// retired is not current, so its revisions are never needed: an unreadable
// one there leaves the current selection intact. Each case runs the
// production owed-fix send over the Apply bench's real stores, and compares
// the dispatch, request key, stamp, and stored preference with its control.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { attemptPins } from '../plans/execution/attemptPins'
import { dispatchOwedAttempt, ensureFixAttempt, type DispatchDeps } from '../plans/execution/executionDispatch'
import { TaskResultService } from '../team/TaskResultService'
import { TaskService } from '../team/TaskService'
import { applyBench, type ApplyBench } from './applyBench'

let wired: ApplyBench
beforeAll(async () => {
  wired = await applyBench('attempt-pins-guard', { database: 'template' })
})
afterAll(() => wired.close())

const UI_ONLY = { changes: [{ change: 'ui', dependsOn: [], group: 'middle-devs', acceptance: [], extraChecks: [], guidance: 'Use the store' }] }
const deps = (): DispatchDeps => ({
  team: wired.world.team, executions: wired.executions, plans: wired.bench.plans,
  tasks: new TaskService(wired.bench.tasks, { getSession: id => wired.bench.records.get(id) ?? null, plans: wired.bench.plans }),
  assignments: wired.assignments,
  results: new TaskResultService(wired.tasks, { getSession: id => wired.bench.records.get(id), assignments: wired.assignments }),
})
const sql = () => wired.bench.db.db

/** `ui`'s implement attempt answered by `dev` and failed, and the owed fix minted for it (attempt 2), not yet sent. */
async function owedFix() {
  const { executionId } = await wired.running(UI_ONLY)
  const flight = await wired.inFlightByKawai(executionId, 'ui', 'dev')
  const implement = wired.executions.attempts(executionId, 'ui').at(-1)!
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  const roundId = wired.answerNewestRow(executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  const fix = (await ensureFixAttempt(deps(), {
    executionId, change: 'ui', group: 'middle-devs', failingChecks: [], findingsIds: [],
    findings: { blocking: [], blockingText: '', others: 0, legacyTexts: [] }, continueFrom: 'round-commit', fixRounds: 1,
  }))!
  const author = wired.tasks.store.results.get(wired.executions.round(roundId)!.resultId)!.submittedBy
  if (author.kind !== 'agent') throw new Error('the round was not answered by an agent')
  return { executionId, taskId: flight.taskId, implement, fix, author: author.sessionId }
}

/** Send the owed fix through production and read what it committed: the stamp's request key and the mail's stored preference. */
async function send(world: Awaited<ReturnType<typeof owedFix>>) {
  const generation = wired.executions.change(world.executionId, 'ui')!.generation
  await dispatchOwedAttempt(deps(), { executionId: world.executionId, change: 'ui', group: 'middle-devs' })
  const stamp = (sql().prepare('SELECT assignment_id FROM plan_execution_attempts WHERE id = ?').get(world.fix.id) as { assignment_id: string | null }).assignment_id
  if (stamp === null) throw new Error('the owed fix was not stamped by its dispatch')
  const assignment = wired.bench.assignmentStore.byId(stamp)!
  const preferred = (sql().prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(assignment.messageId!) as { preferred_session: string | null }).preferred_session
  expect(assignment.requestKey).toBe(`exec:${world.executionId}:ui:attempt:${world.fix.number}:${generation}`)
  expect(assignment.taskId).toBe(world.taskId)
  return preferred
}

/** Set `path` in attempt `id`'s stored manifest to the JSON `value`. */
const setPin = (id: string, path: string, value: string): void => {
  sql().prepare('UPDATE plan_execution_attempts SET manifest_json = json_set(manifest_json, ?, json(?)) WHERE id = ?').run(path, value, id)
}
const pinsOf = (world: Awaited<ReturnType<typeof owedFix>>) =>
  attemptPins(sql(), { executionId: world.executionId, change: 'ui', taskId: world.taskId, attemptId: world.fix.id, throughNumber: world.fix.number })

describe('the pins projection reads JSON-integer revisions only, after retirement', () => {
  const booleanPinCase = async (path: string): Promise<void> => {
    const world = await owedFix()
    expect(sql().prepare('SELECT json_extract(json(?), \'$.r\') AS r').get('{"r":true}')).toEqual({ r: 1 })
    setPin(world.implement.id, path, 'true')
    expect(pinsOf(world)).toBeNull()
    expect(await send(world)).toBeNull()
  }

  test('a Boolean $.plan.revision pin on the earlier attempt: the fix goes out under its own key and stamp, naming nobody', () => booleanPinCase('$.plan.revision'))

  test('a Boolean $.task.revision pin on the earlier attempt: the fix goes out under its own key and stamp, naming nobody', () => booleanPinCase('$.task.revision'))

  const unusablePinCase = async (value: string): Promise<void> => {
    const world = await owedFix()
    setPin(world.implement.id, '$.plan.revision', value)
    expect(sql().prepare("SELECT json_type(manifest_json, '$.plan.revision') AS type FROM plan_execution_attempts WHERE id = ?").get(world.implement.id)).toEqual({ type: 'integer' })
    expect(pinsOf(world)).toBeNull()
    expect(await send(world)).toBeNull()
  }

  test('an unsafe integer $.plan.revision pin on the earlier attempt: the fix goes out under its own key and stamp, naming nobody', () => unusablePinCase('9007199254740993'))

  test('a zero $.plan.revision pin on the earlier attempt: the fix goes out under its own key and stamp, naming nobody', () => unusablePinCase('0'))

  test('the control with an integer pin set the same way: the fix names the failed result\'s author', async () => {
    const world = await owedFix()
    setPin(world.implement.id, '$.plan.revision', '1')
    expect(pinsOf(world)?.attempts.map(row => row.id)).toEqual([world.implement.id, world.fix.id])
    expect(await send(world)).toBe(world.author)
  })

  test('a provably retired earlier row whose revision is unreadable is excluded before its revisions are judged: the current rows and the author stand', async () => {
    const world = await owedFix()
    retiredRow(world, 'task-retired-earlier')
    sql().prepare("INSERT INTO plan_execution_publication_changes (execution_id, seq, change, class, choice, fields_json, task_id, task_revision) VALUES (?, 2, 'ui', 'removed', NULL, NULL, 'task-retired-earlier', 1)").run(world.executionId)
    expect(pinsOf(world)?.attempts.map(row => row.id)).toEqual([world.implement.id, world.fix.id])
    expect(await send(world)).toBe(world.author)
  })

  test('a known retired round answering its retained raw attempt is omitted, not unprovable: the current rows and the author stand', async () => {
    const world = await owedFix()
    retiredRow(world, 'task-retired-earlier')
    sql().prepare("INSERT INTO plan_execution_publication_changes (execution_id, seq, change, class, choice, fields_json, task_id, task_revision) VALUES (?, 2, 'ui', 'removed', NULL, NULL, 'task-retired-earlier', 1)").run(world.executionId)
    const old = wired.tasks.store.results.insert({
      teamId: wired.teamId, taskId: world.taskId, summary: 'old', commit: 'old-commit', diff: null, worktree: null,
      tests: [], limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'old-writer' },
    })
    const retiredRound = wired.executions.insertRound({ executionId: world.executionId, change: 'ui', attemptId: `attempt-retired-${world.executionId}`, resultId: old.id, commitSha: 'old-commit', fixRound: false }).round
    const pins = pinsOf(world)
    expect(pins?.attempts.map(row => row.id)).toEqual([world.implement.id, world.fix.id])
    expect(pins?.rounds.map(round => round.id)).not.toContain(retiredRound.id)
    expect(await send(world)).toBe(world.author)
  })

  test('the control: the same row with no removal naming its task is current, so its unreadable revision makes the read unusable and the fix names nobody', async () => {
    const world = await owedFix()
    retiredRow(world, 'task-retired-earlier')
    expect(pinsOf(world)).toBeNull()
    expect(await send(world)).toBeNull()
  })
})

/**
 * An earlier incarnation's attempt of task `taskId` whose plan revision is a
 * string, unreadable under any guard. It takes number 1 and the current rows
 * move up one, as an earlier incarnation holds the lowest numbers of the
 * change's dense sequence.
 */
function retiredRow(world: Awaited<ReturnType<typeof owedFix>>, taskId: string): void {
  // Two steps, so the unique (execution, change, number) key never collides mid-update.
  sql().prepare("UPDATE plan_execution_attempts SET number = -number WHERE execution_id = ? AND change = 'ui'").run(world.executionId)
  sql().prepare("UPDATE plan_execution_attempts SET number = 1 - number WHERE execution_id = ? AND change = 'ui'").run(world.executionId)
  world.implement.number += 1
  world.fix.number += 1
  sql().prepare("INSERT INTO plan_execution_attempts (id, execution_id, change, number, kind, assignment_id, manifest_json, manifest_hash, created_at) VALUES (?, ?, 'ui', 1, 'implement', NULL, ?, 'h', '2026-01-01T00:00:00.000Z')")
    .run(`attempt-retired-${world.executionId}`, world.executionId, JSON.stringify({ plan: { revision: 'one' }, task: { id: taskId, revision: 1 } }))
}
