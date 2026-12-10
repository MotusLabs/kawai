// fix-round-session-affinity task 3.2: a Restart and an Adapt both decided
// before any send, in either order, through the real Apply and the real
// pause resolution on one database (applyBench). Nothing records which came
// last, and none is needed: the owed step dispatches once and names nobody.
// Also the Adapt that Apply decides before the change's first implement
// dispatch committed (no D) names nobody.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { PlanContent } from '../../shared/plans'
import { dispatchOwedAttempt, type DispatchDeps } from '../plans/execution/executionDispatch'
import { TaskResultService } from '../team/TaskResultService'
import { TaskService } from '../team/TaskService'
import { applyBench, type ApplyBench } from './applyBench'

let wired: ApplyBench
let sequence = 0
beforeAll(async () => { wired = await applyBench('affinity-mixed-orders', { database: 'template' }) })
afterAll(() => wired.close())

function ok<T>(outcome: { ok: boolean; result?: T; message?: string }): T {
  if (!outcome.ok || outcome.result === undefined) throw new Error(outcome.ok ? 'the command wrote nothing' : (outcome.message ?? 'refused'))
  return outcome.result
}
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
const reword = (guidance: string) => (content: PlanContent): PlanContent => ({
  ...content, changes: content.changes.map(entry => (entry.change === 'ui' ? { ...entry, guidance } : entry)),
})
async function applyAdapt(world: { planId: string; executionId: string }): Promise<void> {
  const commandId = `mixed-apply-${++sequence}`
  await wired.approveNext(world.planId, reword(`Revise the UI (${commandId})`))
  expect(await wired.applyAs({ executionId: world.executionId, choices: { ui: 'adapt' }, commandId })).toMatchObject({ ok: true })
}
/** `ui` implementing, its implement attempt claimed by W (`dev`), paused under a hold that stays active. */
async function pausedImplement() {
  const { planId, executionId } = await wired.running()
  const flight = await wired.inFlightByKawai(executionId, 'ui', 'dev')
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  const hold = wired.placeHold(planId, ['ui'], `mixed-hold-${++sequence}`)
  const pause = ok(wired.pause({ planId, holdId: hold.id, commandId: `mixed-pause-${++sequence}` })).pause
  expect(wired.pauses.recordPaused(pause.id, 'ui', null).written).toBe(true)
  return { planId, executionId, taskId: flight.taskId, holdId: hold.id, pauseId: pause.id }
}
const restart = async (world: { planId: string; pauseId: string }) =>
  ok(await wired.service.resolve(wired.bench.human, { planId: world.planId, pauseId: world.pauseId, change: 'ui', choice: 'restart', rationale: 'start over', commandId: `mixed-resolve-${++sequence}` }))
/** Release the hold, then the owed step: the instructions sent. */
async function releaseAndSend(world: { executionId: string; taskId: string; holdId: string }): Promise<string[]> {
  const before = wired.tasks.store.assignmentsOf(world.taskId).length
  expect(wired.holds.release({ teamId: wired.teamId, holdId: world.holdId, changes: ['ui'], reason: 'go', commandId: `mixed-release-${++sequence}` }).written).toBe(true)
  await dispatchOwedAttempt(deps(), { executionId: world.executionId, change: 'ui', group: 'middle-devs' })
  // A second pass finds nothing owed: the one send was the newest row's.
  await dispatchOwedAttempt(deps(), { executionId: world.executionId, change: 'ui', group: 'middle-devs' })
  return wired.tasks.store.assignmentsOf(world.taskId).slice(before).map(entry => entry.id)
}

// @covers: plan-execution › Fresh and reassigned work carries no preference › A pause Restart then an applied Adapt, before any send
test('N4: W holds a paused implement attempt; the pause resolves restart, then Apply chooses adapt, before any send: one fix, no preference', async () => {
  const world = await pausedImplement()
  await restart(world)
  await applyAdapt(world)
  const rows = wired.executions.attempts(world.executionId, 'ui')
  expect(rows.map(row => [row.kind, row.assignmentId === null])).toEqual([['implement', false], ['implement', true], ['fix', true]])
  const sent = await releaseAndSend(world)
  expect(sent).toHaveLength(1)
  expect(wired.executions.attempts(world.executionId, 'ui').at(-1)!.assignmentId).toBe(sent[0]!)
  expect(preferenceOf(sent[0]!)).toBeNull()
})

// @covers: plan-execution › Fresh and reassigned work carries no preference › An applied Adapt then the Restart of the open pause, before any send
test('N4: W holds a paused implement attempt; Apply chooses adapt while the pause is open, then the pause resolves restart: one handoff, no preference', async () => {
  const world = await pausedImplement()
  await applyAdapt(world)
  await restart(world)
  const sent = await releaseAndSend(world)
  expect(sent).toHaveLength(1)
  expect(wired.executions.attempts(world.executionId, 'ui').at(-1)!.assignmentId).toBe(sent[0]!)
  expect(preferenceOf(sent[0]!)).toBeNull()
})

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › Adapt before the first assignment names nobody
test("N3: Apply chooses adapt before the change's first implement dispatch committed: the fix names nobody", async () => {
  const { planId, executionId } = await wired.running()
  const flight = await wired.inFlight(executionId, 'ui', 'dev', 'queued', false)
  expect(wired.executions.attempts(executionId, 'ui')).toEqual([])
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  await applyAdapt({ planId, executionId })
  expect(wired.executions.attempts(executionId, 'ui').map(row => row.kind)).toEqual(['fix'])
  const before = wired.tasks.store.assignmentsOf(flight.taskId).length
  await dispatchOwedAttempt(deps(), { executionId, change: 'ui', group: 'middle-devs' })
  const sent = wired.tasks.store.assignmentsOf(flight.taskId).slice(before)
  expect(sent).toHaveLength(1)
  expect(preferenceOf(sent[0]!.id)).toBeNull()
})
