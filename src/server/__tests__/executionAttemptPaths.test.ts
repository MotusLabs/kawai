// The scoped dispatch and result paths over attempts whose earlier manifests
// no reader may decode (task a8a333dc; contract r1#53b293b53be4 A2, I1, I2,
// V1). Over the Apply bench's real stores and services, each production path
// that needs only an attempt's count, id or kind — the implement dispatch's
// guard, a mint's newest-id guard, the round that records a result, a stage's
// re-send, the re-gate pass — runs with every stored manifest undecodable,
// and each path that sends an instruction reads the newest row's manifest
// alone. A tap on the bench's connection records the SQL each path sends —
// the same tap as executionAttemptReads.test.ts, repeated here because a
// shared test helper is outside this change's scope — so a path that went
// back to the full reader fails here by its statements as well.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { commitAttemptInsert } from '../plans/execution/attemptSend'
import { ExecutionExecutor } from '../plans/execution/executor'
import { dispatchImplementAttempt, dispatchOwedAttempt, ensureFixAttempt, redispatchStage, type DispatchDeps } from '../plans/execution/executionDispatch'
import { provisionAdapter } from '../plans/execution/executionProvision'
import { applyRoundStage, type RoundDeps } from '../plans/execution/executionRounds'
import { ExecutionStore } from '../plans/execution/executionStore'
import { dispatchRevisionAttempt } from '../plans/execution/revisionAttempt'
import { regateFacts } from '../plans/execution/regateRefuted'
import { TaskResultService } from '../team/TaskResultService'
import { TaskService } from '../team/TaskService'
import { applyBench, type ApplyBench } from './applyBench'
import { neutralExecutorSeams } from './executorTestSeams'

/** An `ExecutionStore` on the bench's live connection that records the SQL the store sends while a `run` body is pending, prefixed with the connection method's name. */
class TappedStore {
  readonly statements: string[] = []
  private recording = false
  readonly store: ExecutionStore
  constructor(db: Database) {
    this.store = new ExecutionStore(new Proxy(db, {
      get: (target, property, receiver) => {
        const value = Reflect.get(target, property, receiver)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          if (this.recording && typeof args[0] === 'string') this.statements.push(`${String(property)}: ${args[0].replace(/\s+/g, ' ')}`)
          return value.apply(target, args)
        }
      },
    }))
  }
  /** `body`'s result and the statements it issued through the tapped connection, recorded until a body that awaits has settled. */
  async run<T>(body: (store: ExecutionStore) => T | Promise<T>): Promise<{ value: T; statements: string[] }> {
    this.statements.length = 0
    this.recording = true
    try {
      const value = await body(this.store)
      return { value, statements: [...this.statements] }
    } finally {
      this.recording = false
    }
  }
}

/** A recorded statement's SQL: its text without the connection method's prefix. */
const sqlOf = (statement: string): string => statement.replace(/^[a-z]+: /, '')
/** A statement that returns rows of the attempts table: a SELECT, alone or behind a CTE, or a write's RETURNING. */
const attemptRead = (statement: string): boolean => {
  const sql = sqlOf(statement)
  return (/^\s*(?:select|with)\b/i.test(sql) || /\breturning\b/i.test(sql)) && /\bplan_execution_attempts\b/i.test(sql)
}
/** An attempt read that selects a manifest: it names the column, or keeps a `*` outside `COUNT(*)` — bare or qualified. */
const loadsPayload = (statement: string): boolean => {
  const sql = sqlOf(statement)
  return attemptRead(statement) && (/manifest_json/i.test(sql) || sql.replace(/count\s*\(\s*\*\s*\)/gi, '').includes('*'))
}
/** The attempt reads among `statements` as their SQL; only those that select a manifest when `payloads`. */
const attemptReads = (statements: string[], payloads = false): string[] => statements.filter(payloads ? loadsPayload : attemptRead).map(sqlOf)

// The reads the store sends, as its SQL spells them.
const SUMMARY = 'SELECT (SELECT COUNT(*) FROM plan_execution_attempts WHERE execution_id = ? AND change = ?) AS total, id, execution_id, change, number, kind, assignment_id FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number DESC LIMIT 1'
const COUNT = 'SELECT COUNT(*) AS total FROM plan_execution_attempts WHERE execution_id = ? AND change = ?'
const NEWEST = 'SELECT id, execution_id, change, number, kind, assignment_id, manifest_json, manifest_hash, created_at FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number DESC LIMIT 1'
/** An inserted row read back by its id: its own manifest, just written. */
const READBACK = 'SELECT * FROM plan_execution_attempts WHERE id = ?'
/** The payload reads a path may keep: the newest row's manifest, and a row just inserted. */
const KEPT_PAYLOADS = [NEWEST, READBACK]

/** A path's attempt reads are exactly `reads` when given, and none selects a payload beyond `KEPT_PAYLOADS`. */
function expectReads(statements: string[], reads?: string[]): void {
  if (reads !== undefined) expect(attemptReads(statements)).toEqual(reads)
  expect(attemptReads(statements, true).filter(sql => !KEPT_PAYLOADS.includes(sql))).toEqual([])
}

let wired: ApplyBench

/** The plan's one change: nothing else is due on a tick, so each read below is the path's own. */
const UI_ONLY = { changes: [{ change: 'ui', dependsOn: [], group: 'middle-devs', acceptance: [], extraChecks: [], guidance: 'Use the store' }] }

beforeAll(async () => {
  wired = await applyBench('attempt-paths', { database: 'template' })
})
afterAll(() => wired.close())

/** The bench's task store behind a TaskService that resolves plan links, as a server composes it for Kawai's task creation. */
const linking = (): TaskService => new TaskService(wired.bench.tasks, { getSession: id => wired.bench.records.get(id) ?? null, plans: wired.bench.plans })
const results = (): TaskResultService => new TaskResultService(wired.tasks, { getSession: id => wired.bench.records.get(id), assignments: wired.assignments })
/** The dispatch's deps over `executions`; the round stage's, with no adapter these paths reach. */
const deps = (executions: ExecutionStore): DispatchDeps => ({
  team: wired.world.team, executions, plans: wired.bench.plans, tasks: linking(), assignments: wired.assignments, results: results(),
})
const roundDeps = (executions: ExecutionStore): RoundDeps => ({
  team: wired.world.team, executions, plans: wired.bench.plans, tasks: wired.tasks, assignments: wired.assignments, results: results(),
  repo: 'test-only', adapters: {} as never, records: () => wired.bench.records.values(), now: () => wired.now().toISOString(), ...neutralExecutorSeams,
})

/** `ui` implementing on a Kawai-created task, its implement row stamped: the steady state before a result. */
async function inFlight() {
  const { planId, executionId } = await wired.running(UI_ONLY)
  const flight = await wired.inFlightByKawai(executionId, 'ui', 'dev')
  const implement = wired.executions.attempts(executionId, 'ui').at(-1)!
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  return { planId, executionId, flight, implement }
}

/** `inFlight`, its round answered and decided failed and, once `mintFix`, the fix attempt the production mint inserts for it: the owed dispatch's input. */
async function failedRound(mintFix: boolean) {
  const world = await inFlight()
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  expect(wired.executions.transition(world.executionId, 'ui', wired.executions.change(world.executionId, 'ui')!, { state: 'implementing', step: null })).not.toBeNull()
  const fix = mintFix ? await ensureFixAttempt(deps(wired.executions), {
    executionId: world.executionId, change: 'ui', group: 'middle-devs', failingChecks: [], findingsIds: [],
    findings: { blocking: [], blockingText: '', others: 0, legacyTexts: [] }, continueFrom: 'round-commit', fixRounds: 1,
  }) : null
  return { ...world, roundId, fix }
}

/** Make `ui`'s stored manifests undecodable: all of them, or all but the newest row's. */
function poison(executionId: string, keepNewest: boolean): void {
  const scope = keepNewest ? " AND change = 'ui' AND number < (SELECT MAX(number) FROM plan_execution_attempts WHERE execution_id = ? AND change = 'ui')" : ''
  wired.bench.db.db.prepare(`UPDATE plan_execution_attempts SET manifest_json = '{not json' WHERE execution_id = ?${scope}`).run(...(keepNewest ? [executionId, executionId] : [executionId]))
}
/** One stored attempt's stamp and facts, read without its manifest. */
const stored = (id: string): { assignment_id: string | null; number: number; kind: string } =>
  wired.bench.db.db.prepare('SELECT assignment_id, number, kind FROM plan_execution_attempts WHERE id = ?').get(id) as { assignment_id: string | null; number: number; kind: string }
/** A task's assignments as `[assignment id, request key]`. */
const keysOf = (taskId: string): Array<[string, string | null]> => wired.tasks.store.assignmentsOf(taskId).map(entry => [entry.id, entry.requestKey])
/** The fix attempt's input: a failed round with no recorded check or finding. */
const fixInput = (executionId: string) => ({
  executionId, change: 'ui', group: 'middle-devs', failingChecks: [], findingsIds: [],
  findings: { blocking: [], blockingText: '', others: 0, legacyTexts: [] }, continueFrom: 'round-commit', fixRounds: 1,
})
/** How many attempt rows the execution stores, history included. */
const rowsOf = (executionId: string): number => (wired.bench.db.db.prepare('SELECT COUNT(*) AS n FROM plan_execution_attempts WHERE execution_id = ?').get(executionId) as { n: number }).n

/** The production executor over the bench's stores, as `applyBench.executor()` builds it, on `store`; no git effect or GitHub read succeeds here. */
function executorOver(store: ExecutionStore): ExecutionExecutor {
  const noGitHub = async () => ({ ok: false as const, error: { argv: ['gh'], exitCode: 1, httpStatus: null, message: 'no GitHub in the Apply bench' } })
  return new ExecutionExecutor({
    ...neutralExecutorSeams, plansService: wired.bench.service, store, plans: wired.bench.plans, tasks: wired.tasks, assignments: wired.assignments,
    mailbox: wired.bench.mail, results: results(), records: () => wired.bench.records.values(),
    teamOf: id => (id === wired.teamId ? wired.world.team : undefined),
    adapters: { provision: provisionAdapter(store) },
    holds: {
      active: (teamId, planId) => wired.holds.active(teamId, planId).map(hold => ({ id: hold.id, scope: hold.scope, changes: hold.changes })),
      openTargets: () => [],
    },
    now: wired.now,
    roundAdapters: {
      lsRemoteHead: async () => ({ ok: true, sha: null }),
      push: async () => ({ ok: false, error: { argv: ['git', 'push'], exitCode: 1, stderr: 'no remote in the Apply bench' } }),
      checkRuns: noGitHub, statuses: noGitHub, prList: noGitHub, prCreate: noGitHub, rerun: noGitHub,
    },
  })
}

describe('the scoped paths read an attempt\'s count, id or kind without a manifest (A2, I1, V1)', () => {
  test('the implement dispatch\'s guard reads a count and a mint\'s guard the newest id: with every stored manifest undecodable the first writes nothing, and the second inserts or, read stale, refuses', async () => {
    const world = await failedRound(false)
    poison(world.executionId, false)
    const before = wired.executions.change(world.executionId, 'ui')
    const tap = new TappedStore(wired.bench.db.db)
    // H4: a row exists, so the implement dispatch sends nothing — and reads no row to know it.
    const guarded = await tap.run(store => dispatchImplementAttempt(deps(store), { executionId: world.executionId, change: 'ui', group: 'middle-devs' }))
    expectReads(guarded.statements, [COUNT])
    expect(wired.executions.change(world.executionId, 'ui')).toEqual(before)
    const mint = (store: ExecutionStore, newestId: string) => commitAttemptInsert({ executions: store, plans: wired.bench.plans, taskRevisionOf: () => 1 },
      { executionId: world.executionId, change: 'ui', kind: 'fix' }, { newestId, roundId: world.roundId, taskRevision: 1 },
      { taskId: world.flight.taskId, baseline: 'base-sha', startCommit: 'start-sha', artifacts: {} })
    // The guard compares the newest id alone: an undecodable row stops no insert. The new row is read back by its id.
    const minted = await tap.run(store => mint(store, world.implement.id))
    expect(minted.value).toMatchObject({ number: 2 })
    expectReads(minted.statements, [SUMMARY, READBACK])
    // An id read before another mint landed: nothing is inserted.
    const raced = await tap.run(store => mint(store, world.implement.id))
    expect(raced.value).toBeNull()
    expectReads(raced.statements, [SUMMARY])
  })

  test('the owed fix goes out over an implement row no reader decodes: asked again the mint reuses the row, and the dispatch sends it once under its own key, its transaction re-reading that row alone', async () => {
    const world = await failedRound(true)
    poison(world.executionId, true)
    const generation = wired.executions.change(world.executionId, 'ui')!.generation
    const tap = new TappedStore(wired.bench.db.db)
    const reused = await tap.run(store => ensureFixAttempt(deps(store), fixInput(world.executionId)))
    expect(reused.value).toEqual({ id: world.fix!.id, number: world.fix!.number, manifestHash: world.fix!.manifestHash })
    expectReads(reused.statements, [NEWEST])
    expect(rowsOf(world.executionId)).toBe(2)
    const dispatched = await tap.run(store => dispatchOwedAttempt(deps(store), { executionId: world.executionId, change: 'ui', group: 'middle-devs' }))
    const stamp = stored(world.fix!.id).assignment_id
    if (stamp === null) throw new Error('the owed fix was not stamped by its dispatch')
    expect(keysOf(world.flight.taskId)).toContainEqual([stamp, `exec:${world.executionId}:ui:attempt:${world.fix!.number}:${generation}`])
    expectReads(dispatched.statements, [NEWEST, NEWEST])
  })

  test('a result is recorded against the newest attempt with every stored manifest undecodable: the round names that attempt, and its kind from the facts makes it a fix round', async () => {
    const result = (taskId: string, commit: string) => wired.tasks.store.results.insert({
      teamId: wired.teamId, taskId, summary: 'done', commit, diff: null, worktree: null, tests: [], limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'dev' },
    })
    const stage = (executionId: string, taskId: string, resultId: string, store: ExecutionStore) =>
      applyRoundStage(roundDeps(store), { executionId, change: 'ui', branch: 'ui', worktree: wired.world.repo, taskId }, { kind: 'result', roundId: null, resultId })
    const tap = new TappedStore(wired.bench.db.db)
    const world = await inFlight()
    poison(world.executionId, false)
    const first = result(world.flight.taskId, 'result-commit')
    const recorded = await tap.run(store => stage(world.executionId, world.flight.taskId, first.id, store))
    expect(wired.executions.rounds(world.executionId, 'ui').at(-1)).toMatchObject({ attemptId: world.implement.id, resultId: first.id, commitSha: 'result-commit', fixRound: false })
    expectReads(recorded.statements, [SUMMARY])
    // The failed round's fix is the newest row: a result recorded now answers it.
    const fixWorld = await failedRound(true)
    poison(fixWorld.executionId, true)
    const second = result(fixWorld.flight.taskId, 'fix-commit')
    const fixRecorded = await tap.run(store => stage(fixWorld.executionId, fixWorld.flight.taskId, second.id, store))
    expect(wired.executions.rounds(fixWorld.executionId, 'ui').at(-1)).toMatchObject({ attemptId: fixWorld.fix!.id, resultId: second.id, commitSha: 'fix-commit', fixRound: true })
    expectReads(fixRecorded.statements, [SUMMARY])
  })

  test('a stage\'s re-send is judged from the newest row\'s facts: with every stored manifest undecodable the standing instruction re-sends under the generation\'s retry key', async () => {
    const world = await inFlight()
    poison(world.executionId, false)
    const before = keysOf(world.flight.taskId)
    const generation = wired.executions.change(world.executionId, 'ui')!.generation
    const tap = new TappedStore(wired.bench.db.db)
    const resent = await tap.run(store => redispatchStage(deps(store), { executionId: world.executionId, change: 'ui', taskId: world.flight.taskId, generation, groupOverride: null }))
    const added = keysOf(world.flight.taskId).filter(entry => !before.some(prior => prior[0] === entry[0]))
    expect(added.map(entry => entry[1])).toEqual([`${before.at(-1)![1]}:retry:${generation}`])
    expectReads(resent.statements, [SUMMARY])
  })

  test('the re-gate pass reads a kind from the facts and a fix attempt\'s own manifest alone: an implement newest row loads no payload, a fix newest row does', async () => {
    const tap = new TappedStore(wired.bench.db.db)
    const changeOf = (executionId: string) => wired.executions.change(executionId, 'ui')!
    const world = await failedRound(true)
    poison(world.executionId, true)
    const fixFacts = await tap.run(store => regateFacts({ executions: store, tasks: wired.tasks.store }, changeOf(world.executionId)))
    expect(fixFacts.value).toMatchObject({ newest: { id: world.roundId, outcome: 'fail' }, fixAttempt: { status: 'owed', answersRound: world.roundId } })
    expectReads(fixFacts.statements, [SUMMARY, NEWEST])
    // A change waiting for its first result: the newest row is the implement attempt, and nothing of it but its kind is read.
    const other = await inFlight()
    poison(other.executionId, false)
    const implementFacts = await tap.run(store => regateFacts({ executions: store, tasks: wired.tasks.store }, changeOf(other.executionId)))
    expect(implementFacts.value).toMatchObject({ newest: null, fixAttempt: null })
    expectReads(implementFacts.statements, [SUMMARY])
  })

  test('a pending task revision is answered by a fix minted over undecodable rows: the round is superseded, the fix answers it and goes out, and no manifest but the new row\'s is read', async () => {
    const world = await inFlight()
    const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
    const round = wired.executions.round(roundId)!
    poison(world.executionId, false)
    await linking().amend(wired.bench.human, world.flight.taskId, { direction: 'Do it differently now' })
    expect(wired.tasks.store.get(world.flight.taskId)!.revision).toBe(2)
    const tap = new TappedStore(wired.bench.db.db)
    const answered = await tap.run(store => dispatchRevisionAttempt(roundDeps(store), { executionId: world.executionId, change: 'ui', taskId: world.flight.taskId }, round))
    expect(answered.value).toBe(true)
    const minted = wired.bench.db.db.prepare("SELECT id, assignment_id, manifest_json FROM plan_execution_attempts WHERE execution_id = ? AND change = 'ui' AND number = 2").get(world.executionId) as { id: string; assignment_id: string | null; manifest_json: string }
    expect({ stamped: minted.assignment_id !== null, answers: JSON.parse(minted.manifest_json).answers }).toEqual({ stamped: true, answers: { resultId: round.resultId, roundId, failingChecks: [], findingsIds: [] } })
    expect(wired.executions.round(roundId)).toMatchObject({ outcome: 'superseded' })
    expect(wired.executions.change(world.executionId, 'ui')).toMatchObject({ state: 'implementing' })
    // Both newest-id guards, the new row's read-back, and the newest row read to send it.
    expectReads(answered.statements, [SUMMARY, SUMMARY, SUMMARY, READBACK, NEWEST, NEWEST])
  })
})

describe('the executor\'s tick over undecodable manifests (A1, A2, V1)', () => {
  test('an idle tick reads the change\'s summary in the snapshot and again for the re-gate pass, the newest kind from the facts: with every stored manifest undecodable, two attempt reads and no payload', async () => {
    const world = await inFlight()
    poison(world.executionId, false)
    expect(wired.planFor()).toMatchObject({ dispatches: [], stages: [], fixes: [], transitions: [], effects: [] })
    const tap = new TappedStore(wired.bench.db.db)
    const executor = executorOver(tap.store)
    const tick = await tap.run(() => executor.tick(wired.teamId))
    executor.close()
    expectReads(tick.statements, [SUMMARY, SUMMARY])
  })

  test('a tick sends the owed fix over the undecodable implement row: stamped under its own key, and every attempt read of the tick is the snapshot\'s summary or the newest row alone', async () => {
    const world = await failedRound(true)
    expect(wired.planFor().dispatches).toContainEqual(expect.objectContaining({ executionId: world.executionId, change: 'ui', kind: 'owed' }))
    poison(world.executionId, true)
    const generation = wired.executions.change(world.executionId, 'ui')!.generation
    const tap = new TappedStore(wired.bench.db.db)
    const executor = executorOver(tap.store)
    const tick = await tap.run(() => executor.tick(wired.teamId))
    executor.close()
    const stamp = stored(world.fix!.id).assignment_id
    if (stamp === null) throw new Error('the tick left the owed fix unstamped')
    expect(keysOf(world.flight.taskId)).toContainEqual([stamp, `exec:${world.executionId}:ui:attempt:${world.fix!.number}:${generation}`])
    expect(wired.planFor().dispatches).toEqual([])
    // Two passes, the second planning again over the sent fix: each reads the snapshot's summary, and the re-gate pass the newest fix row's kind and its own manifest; the dispatch reads that row twice more.
    expectReads(tick.statements, [SUMMARY, SUMMARY, NEWEST, NEWEST, NEWEST, SUMMARY, SUMMARY, NEWEST])
  })
})
