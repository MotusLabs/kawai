// fix-round-session-affinity task 3.2 over the real pause resolution
// (pauseResolveBench): the fix a pause Adapt mints names the holder its
// decision replaced, sent inline when the gate is open or by the owed step
// after the hold is released, forwards and re-sends included; a pause
// Restart's replacement names nobody, also when it carries the earlier
// round's answers or replaces a re-sent attempt. Each preference is read
// from the instruction mail's stored column before any claim spends it.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { CiCheck } from '../../shared/planExecution'
import { dispatchFixAttempt, dispatchOwedAttempt, redispatchStage, type DispatchDeps } from '../plans/execution/executionDispatch'
import { pauseResolveBench, targetOf, type PauseResolveBench } from './pauseResolveBench'

let wired: PauseResolveBench
let sequence = 0
beforeAll(async () => { wired = await pauseResolveBench('affinity-pause-sends') })
afterAll(() => wired.close())

function ok<T>(outcome: { ok: boolean; result?: T; message?: string }): T {
  if (!outcome.ok || outcome.result === undefined) throw new Error(outcome.ok ? 'the command wrote nothing' : (outcome.message ?? 'refused'))
  return outcome.result
}

const depsFor = (): DispatchDeps => ({
  team: wired.world.team, executions: wired.executions, plans: wired.bench.plans, tasks: wired.tasks,
  assignments: wired.assignments, results: wired.roundDeps().results,
})
const lint: CiCheck = { name: 'lint', source: 'actions', conclusion: 'failure', link: null, startedAt: null, completedAt: null }

/** The stored preference of an assignment's instruction mail. */
function preferenceOf(assignmentId: string): string | null {
  const messageId = wired.bench.assignmentStore.byId(assignmentId)!.messageId!
  return (wired.bench.db.db.prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(messageId) as { preferred_session: string | null }).preferred_session
}
/** The newest attempt's stamped assignment: the instruction sent for it. */
function sentFor(executionId: string): string {
  const newest = wired.executions.attempts(executionId, 'api').at(-1)!
  if (newest.assignmentId === null) throw new Error(`attempt ${newest.number} was not sent`)
  return newest.assignmentId
}
/** The dispatch facts the inline and owed sends need. */
function baseline(executionId: string): void {
  expect(wired.executions.transition(executionId, 'api', wired.executions.change(executionId, 'api')!, { baselineCommit: 'base' })).not.toBeNull()
}
function releaseHold(planId: string): void {
  const hold = wired.holds.active(wired.teamId, planId)[0]!
  expect(wired.holds.release({ teamId: wired.teamId, holdId: hold.id, changes: ['api'], reason: 'the dispatch may go', commandId: `release-${++sequence}` }).written).toBe(true)
}
/** A hold and a pause on `api`, recorded Paused. */
function pauseApi(planId: string): string {
  const hold = wired.placeHold(planId, ['api'], `hold-${++sequence}`)
  const pause = ok(wired.pause({ planId, holdId: hold.id, commandId: `pause-${++sequence}` })).pause
  wired.toPaused(pause.id, 'api')
  return pause.id
}
/** Resolve `choice`, inline (the gate opened first) or held (sent by the owed step once the hold is released); the sent instruction's assignment. */
async function resolveAndSend(world: { planId: string; executionId: string; pauseId: string }, choice: 'adapt' | 'restart', when: 'inline' | 'held'): Promise<string> {
  baseline(world.executionId)
  if (when === 'inline') releaseHold(world.planId)
  const before = wired.executions.attempts(world.executionId, 'api').length
  ok(await wired.resolve({ planId: world.planId, pauseId: world.pauseId, change: 'api', choice, ...(choice === 'adapt' ? { adapt: 'Build it wider', rationale: 'scope grew' } : {}) }))
  expect(wired.executions.attempts(world.executionId, 'api')).toHaveLength(before + 1)
  if (when === 'held') {
    expect(wired.executions.attempts(world.executionId, 'api').at(-1)!.assignmentId).toBeNull()
    releaseHold(world.planId)
    await dispatchOwedAttempt(depsFor(), { executionId: world.executionId, change: 'api', group: 'middle-devs' })
  }
  return sentFor(world.executionId)
}

async function pauseAdaptCase(when: 'inline' | 'held'): Promise<void> {
  const world = await wired.pausedAttempt({ holder: 'dev' })
  expect(new Set(wired.executions.attempts(world.executionId, 'api').map(row => row.manifest.plan.revision)).size).toBe(1)
  const sent = await resolveAndSend(world, 'adapt', when)
  // The Adapt superseded the holder's assignment under the pause's id; its claimant is still recorded.
  expect(wired.bench.assignmentStore.byId(world.assignmentId)).toMatchObject({ supersededBy: world.pauseId, claimedBy: 'dev' })
  expect(preferenceOf(sent)).toBe('dev')
}

async function pauseRestartCase(when: 'inline' | 'held'): Promise<void> {
  const { planId, executionId } = await wired.executionWith(['api'])
  const flight = await wired.inFlight(executionId, 'api', 'dev')
  baseline(executionId)
  const roundId = wired.answerNewestRow(executionId, 'api', 1)
  wired.executions.setRoundCi(roundId, [lint], null)
  wired.executions.decideRound(roundId, 'fail')
  expect(wired.executions.transition(executionId, 'api', wired.executions.change(executionId, 'api')!, { state: 'implementing', step: null })).not.toBeNull()
  await dispatchFixAttempt(depsFor(), {
    executionId, change: 'api', group: 'middle-devs', failingChecks: [{ name: 'lint', conclusion: 'failure', link: null }], findingsIds: [],
    findings: { blocking: [], blockingText: '', others: 0, legacyTexts: [] }, continueFrom: 'round-commit', fixRounds: 1,
  })
  // The control: the failed round's fix itself names its author.
  const fix = sentFor(executionId)
  expect(preferenceOf(fix)).toBe('dev')
  wired.bench.mail.claim(wired.bench.assignmentStore.byId(fix)!.messageId!, 'dev')
  const pauseId = pauseApi(planId)
  expect(targetOf(wired, pauseId, 'api').assignmentId).toBe(fix)
  const sent = await resolveAndSend({ planId, executionId, pauseId }, 'restart', when)
  expect(wired.executions.attempts(executionId, 'api').at(-1)!.manifest.answers).toMatchObject({ roundId })
  expect(wired.executions.change(executionId, "api")!.taskId).toBe(flight.taskId)
  expect(preferenceOf(sent)).toBeNull()
}

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › A pause Adapt on the first plan revision
// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › The replaced assignment still names its holder
test('N8: a pause Adapt on the first plan revision names the replaced holder, sent inline', () => pauseAdaptCase('inline'))

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › A pause Adapt on the first plan revision
test('N8: a pause Adapt on the first plan revision names the replaced holder, sent held', () => pauseAdaptCase('held'))

// @covers: plan-execution › Fresh and reassigned work carries no preference › A pause Restart that carries answers is fresh work
test("N4: a pause Restart of a fix carrying the earlier round's answers names nobody, sent inline", () => pauseRestartCase('inline'))

// @covers: plan-execution › Fresh and reassigned work carries no preference › A pause Restart that carries answers is fresh work
test("N4: a pause Restart of a fix carrying the earlier round's answers names nobody, sent held", () => pauseRestartCase('held'))

// @covers: plan-execution › An Adapt fix without a result prefers the current implementer › A forwarded instruction names its last holder
test('N8: the holder forwarded the implement instruction and V claimed the forward; a pause Adapt names V', async () => {
  const { planId, executionId } = await wired.executionWith(['api'])
  const flight = await wired.inFlight(executionId, 'api', 'dev')
  const successor = wired.forward(flight.mailId, 'v')
  wired.bench.mail.claim(successor.id, 'v')
  const pauseId = pauseApi(planId)
  expect(targetOf(wired, pauseId, 'api').assignmentId).toBe(flight.assignmentId)
  const sent = await resolveAndSend({ planId, executionId, pauseId }, 'adapt', 'inline')
  expect(wired.bench.assignmentStore.byId(flight.assignmentId)!.claimedBy).toBe('dev')
  expect(preferenceOf(sent)).toBe('v')
})

async function resentThenPauseCase(choice: 'adapt' | 'restart'): Promise<void> {
  const { planId, executionId } = await wired.executionWith(['api'])
  const flight = await wired.inFlight(executionId, 'api', 'dev')
  const row = wired.executions.change(executionId, 'api')!
  await redispatchStage(depsFor(), { executionId, change: 'api', taskId: flight.taskId, generation: row.generation, groupOverride: null })
  const retry = wired.tasks.store.assignmentsOf(flight.taskId).at(-1)!
  expect(retry.requestKey).toMatch(/:retry:\d+$/)
  wired.bench.mail.claim(retry.messageId!, 'v')
  const pauseId = pauseApi(planId)
  const sent = await resolveAndSend({ planId, executionId, pauseId }, choice, choice === 'adapt' ? 'inline' : 'held')
  expect(preferenceOf(sent)).toBe(choice === 'adapt' ? 'v' : null)
}

test('a re-sent implement instruction claimed by V, then a pause adapt: N8 names V', () => resentThenPauseCase('adapt'))

// @covers: plan-execution › Fresh and reassigned work carries no preference › A re-sent attempt restarted by a pause is fresh work
test('a re-sent implement instruction claimed by V, then a pause restart: N4 names nobody after the hold is released', () => resentThenPauseCase('restart'))

/** Every row of every table, keyed by table, as JSON text. */
function rowsNow(): Map<string, string[]> {
  const db = wired.bench.db.db
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map(row => row.name)
  return new Map(tables.map(table => [table, (db.prepare(`SELECT * FROM "${table}"`).all() as unknown[]).map(row => JSON.stringify(row))]))
}
/** The rows `after` holds that `before` did not, per table, with generated ids replaced by their order of first appearance and times by one token. */
function written(before: Map<string, string[]>, after: Map<string, string[]>): Record<string, unknown[]> {
  const tokens = new Map<string, string>()
  // A time is one token (two runs may share a millisecond in one place and not another); an id keeps its order.
  const token = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<time>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, match => {
      if (!tokens.has(match)) tokens.set(match, `<${tokens.size}>`)
      return tokens.get(match)!
    })
  const out: Record<string, unknown[]> = {}
  for (const [table, rows] of after) {
    const old = new Set(before.get(table) ?? [])
    const fresh = rows.filter(row => !old.has(row)).map(row => JSON.parse(token(row)) as Record<string, unknown>)
    if (fresh.length > 0) out[table] = fresh
  }
  return out
}

test('I5: a pause resolution\'s inline Adapt commits the same rows with and without the preference, the instruction mail\'s preferred_session alone differing', async () => {
  const world = await wired.pausedAttempt({ holder: 'dev' })
  baseline(world.executionId)
  releaseHold(world.planId)
  const db = wired.bench.db.db
  const input = { planId: world.planId, pauseId: world.pauseId, change: 'api', choice: 'adapt' as const, adapt: 'Build it wider', rationale: 'scope grew', commandId: 'i5-resolve' }
  const before = rowsNow()
  // Without: the same resolution with the dispatch's preference stripped, rolled back.
  const dispatchWithin = wired.assignments.dispatchWithin.bind(wired.assignments)
  db.exec('SAVEPOINT i5_without')
  wired.assignments.dispatchWithin = (caller, request) => {
    const { preferredSession: _dropped, ...rest } = request
    return dispatchWithin(caller, rest)
  }
  try {
    ok(await wired.resolve(input))
  } finally {
    wired.assignments.dispatchWithin = dispatchWithin
  }
  const without = written(before, rowsNow())
  db.exec('ROLLBACK TO i5_without')
  db.exec('RELEASE i5_without')
  ok(await wired.resolve(input))
  const withPreference = written(before, rowsNow())
  const named = (withPreference.team_messages as Array<Record<string, unknown>>).filter(row => row.preferred_session !== null)
  expect(named.map(row => row.preferred_session)).toEqual(['dev'])
  const unnamed = (rows: Record<string, unknown[]>): Record<string, unknown[]> => ({ ...rows, team_messages: (rows.team_messages as Array<Record<string, unknown>>).map(row => ({ ...row, preferred_session: null })) })
  expect(unnamed(withPreference)).toEqual(without)
  expect(Object.keys(without)).toContain('plan_execution_attempts')
})
