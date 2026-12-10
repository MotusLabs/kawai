// The scoped dispatch and result paths over attempts whose earlier manifests
// no reader may decode (task a8a333dc; contract r1#53b293b53be4 A2, I1, I2,
// V1). Over the Apply bench's real stores and services, each production path
// that needs only an attempt's count, id or kind — the implement dispatch's
// guard, a mint's newest-id guard, the round that records a result, a stage's
// re-send, the re-gate pass — runs with every stored manifest undecodable,
// and each path that sends an instruction reads the newest row's manifest
// alone. A fix or update mint takes the newest row's kind from its facts and
// opens a manifest only for a row of the kind it was asked for. A tap on the
// bench's connection records the SQL each path sends — the same tap as
// executionAttemptReads.test.ts, repeated here because a shared test helper
// is outside this change's scope — so a path that went back to the full
// reader, or to the count, fails here by its statements as well.
// fix-round-session-affinity (contract r2): a fix or update send also runs
// Table N's one scalar projection of the attempts' pins (PINS), admitted
// only in those sends' expectations; over undecodable pins it names nobody.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { commitAttemptInsert } from '../plans/execution/attemptSend'
import { ExecutionExecutor } from '../plans/execution/executor'
import { dispatchFixAttempt, dispatchImplementAttempt, dispatchOwedAttempt, dispatchUpdateAttempt, ensureFixAttempt, redispatchStage, type DispatchDeps } from '../plans/execution/executionDispatch'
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
/** The newest row's facts alone: the statement of a reader that uses the newest row and no count. */
const FACTS = 'SELECT id, execution_id, change, number, kind, assignment_id FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number DESC LIMIT 1'
const NEWEST = 'SELECT id, execution_id, change, number, kind, assignment_id, manifest_json, manifest_hash, created_at FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number DESC LIMIT 1'
/** An inserted row read back by its id: its own manifest, just written. */
const READBACK = 'SELECT * FROM plan_execution_attempts WHERE id = ?'
/** The payload reads a path may keep: the newest row's manifest, and a row just inserted. */
const KEPT_PAYLOADS = [NEWEST, READBACK]
/**
 * Table N's one scalar projection in a fix or update send (fix-round-session-affinity D2, contract r2):
 * the attempts through the sending one with their facts and json_valid-guarded revision and task pins,
 * no payload. Only a fix or update send's expectations admit it, once, after that send's newest-row read.
 */
const PINS = "SELECT id, number, assignment_id, CASE WHEN json_valid(manifest_json) THEN CASE WHEN json_type(manifest_json, '$.plan.revision') = 'integer' THEN json_extract(manifest_json, '$.plan.revision') END END AS plan_revision, CASE WHEN json_valid(manifest_json) THEN CASE WHEN json_type(manifest_json, '$.task.revision') = 'integer' THEN json_extract(manifest_json, '$.task.revision') END END AS task_revision, CASE WHEN json_valid(manifest_json) THEN json_extract(manifest_json, '$.task.id') END AS task_id FROM plan_execution_attempts WHERE execution_id = ? AND change = ? AND number <= ? ORDER BY number"
/** A fix or update send's allowances: the kept payloads and the pins projection. */
const SEND_PAYLOADS = [...KEPT_PAYLOADS, PINS]

/** A path's attempt reads are exactly `reads` when given, and none selects a payload beyond `kept` (`KEPT_PAYLOADS` unless the path sends a fix or update). */
function expectReads(statements: string[], reads?: string[], kept: string[] = KEPT_PAYLOADS): void {
  if (reads !== undefined) expect(attemptReads(statements)).toEqual(reads)
  expect(attemptReads(statements, true).filter(sql => !kept.includes(sql))).toEqual([])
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

/** `inFlight`, its round answered and decided failed, the change left as the round left it: the state in which a tick dispatches the failed round's first fix. */
async function failedInGating() {
  const world = await inFlight()
  const roundId = wired.answerNewestRow(world.executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  return { ...world, roundId }
}

/** A statement that inserts an attempt row. */
const insertsAttempt = (statement: string): boolean => /^\s*insert\s+into\s+plan_execution_attempts\b/i.test(sqlOf(statement))
/**
 * A dispatch's attempt statements around its one insert: the attempt reads
 * before it, the insert's SQL, and the attempt reads after it. The insert
 * names the manifest column it writes; only a read can select a payload.
 */
function aroundInsert(statements: string[]): { before: string[]; insert: string; after: string[] } {
  const own = statements.filter(statement => /\bplan_execution_attempts\b/i.test(sqlOf(statement)))
  const inserts = own.filter(insertsAttempt)
  expect(inserts).toHaveLength(1)
  const at = own.indexOf(inserts[0]!)
  return { before: attemptReads(own.slice(0, at)), insert: sqlOf(inserts[0]!), after: attemptReads(own.slice(at + 1)) }
}
/** A dispatch that minted a row: its kind check and its insert's guard read the facts alone, then the new row's manifest is read back and rendered. */
function expectMint(statements: string[]): void {
  const { before, insert, after } = aroundInsert(statements)
  expect({ before, inserted: insert.startsWith('INSERT INTO plan_execution_attempts ('), after }).toEqual({ before: [FACTS, FACTS], inserted: true, after: [READBACK, NEWEST, PINS] })
}
/**
 * The newest row is attempt `number` of `kind`, stamped under the key of its
 * own number and answering `roundId` — ordering, identity, stamp and
 * lineage — and that row.
 */
function expectStampedRow(world: { executionId: string; flight: { taskId: string } }, kind: 'fix' | 'update', number: number, roundId: string) {
  const row = wired.executions.latestAttemptForChange(world.executionId, 'ui')!
  if (row.assignmentId === null) throw new Error(`attempt ${number} is not stamped`)
  const generation = wired.executions.change(world.executionId, 'ui')!.generation
  expect({ number: row.number, kind: row.kind, answersRound: row.manifest.answers?.roundId ?? null }).toEqual({ number, kind, answersRound: roundId })
  expect(keysOf(world.flight.taskId)).toContainEqual([row.assignmentId, `exec:${world.executionId}:ui:attempt:${number}:${generation}`])
  return row
}
/** The production update dispatch's input for the change's round `roundId`. */
const updateInput = (executionId: string, roundId: string) => ({ executionId, change: 'ui', round: wired.executions.round(roundId)!, update: { base: 'base-sha', files: ['a.ts'] } })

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
/** The preferred session an assignment's instruction mail stored at enqueue (fix-round-session-affinity D1): read from the column, which no claim has spent yet. */
const preferenceOf = (assignmentId: string): string | null => {
  const messageId = wired.bench.assignmentStore.byId(assignmentId)!.messageId!
  return (wired.bench.db.db.prepare('SELECT preferred_session FROM team_messages WHERE id = ?').get(messageId) as { preferred_session: string | null }).preferred_session
}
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
    expectReads(minted.statements, [FACTS, READBACK])
    // An id read before another mint landed: nothing is inserted.
    const raced = await tap.run(store => mint(store, world.implement.id))
    expect(raced.value).toBeNull()
    expectReads(raced.statements, [FACTS])
  })

  test('the owed fix goes out over an implement row no reader decodes: asked again the mint reuses the row, and the dispatch sends it once under its own key, its transaction re-reading that row alone', async () => {
    const world = await failedRound(true)
    poison(world.executionId, true)
    const generation = wired.executions.change(world.executionId, 'ui')!.generation
    const tap = new TappedStore(wired.bench.db.db)
    const reused = await tap.run(store => ensureFixAttempt(deps(store), fixInput(world.executionId)))
    expect(reused.value).toEqual({ id: world.fix!.id, number: world.fix!.number, manifestHash: world.fix!.manifestHash })
    // The newest row is of the asked kind, so its manifest — the reuse candidate's — is the one payload read.
    expectReads(reused.statements, [FACTS, NEWEST])
    expect(rowsOf(world.executionId)).toBe(2)
    const dispatched = await tap.run(store => dispatchOwedAttempt(deps(store), { executionId: world.executionId, change: 'ui', group: 'middle-devs' }))
    const stamp = stored(world.fix!.id).assignment_id
    if (stamp === null) throw new Error('the owed fix was not stamped by its dispatch')
    expect(keysOf(world.flight.taskId)).toContainEqual([stamp, `exec:${world.executionId}:ui:attempt:${world.fix!.number}:${generation}`])
    expectReads(dispatched.statements, [NEWEST, NEWEST, PINS], SEND_PAYLOADS)
    // The implement row's pins do not decode, so Table N names nobody; the dispatch, key and stamp went out as before.
    expect(preferenceOf(stamp)).toBeNull()
  })

  test('the control with readable pins: the same owed fix names the failed result\'s author, with the same single projection', async () => {
    const world = await failedRound(true)
    const tap = new TappedStore(wired.bench.db.db)
    const dispatched = await tap.run(store => dispatchOwedAttempt(deps(store), { executionId: world.executionId, change: 'ui', group: 'middle-devs' }))
    const stamp = stored(world.fix!.id).assignment_id
    if (stamp === null) throw new Error('the owed fix was not stamped by its dispatch')
    expectReads(dispatched.statements, [NEWEST, NEWEST, PINS], SEND_PAYLOADS)
    const round = wired.executions.round(world.roundId)!
    const author = wired.tasks.store.results.get(round.resultId)!.submittedBy
    expect(author.kind).toBe('agent')
    expect(preferenceOf(stamp)).toBe(author.sessionId)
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
    expectReads(recorded.statements, [FACTS])
    // The failed round's fix is the newest row: a result recorded now answers it.
    const fixWorld = await failedRound(true)
    poison(fixWorld.executionId, true)
    const second = result(fixWorld.flight.taskId, 'fix-commit')
    const fixRecorded = await tap.run(store => stage(fixWorld.executionId, fixWorld.flight.taskId, second.id, store))
    expect(wired.executions.rounds(fixWorld.executionId, 'ui').at(-1)).toMatchObject({ attemptId: fixWorld.fix!.id, resultId: second.id, commitSha: 'fix-commit', fixRound: true })
    expectReads(fixRecorded.statements, [FACTS])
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
    expectReads(resent.statements, [FACTS])
  })

  test('the re-gate pass reads a kind from the facts and a fix attempt\'s own manifest alone: an implement newest row loads no payload, a fix newest row does', async () => {
    const tap = new TappedStore(wired.bench.db.db)
    const changeOf = (executionId: string) => wired.executions.change(executionId, 'ui')!
    const world = await failedRound(true)
    poison(world.executionId, true)
    const fixFacts = await tap.run(store => regateFacts({ executions: store, tasks: wired.tasks.store }, changeOf(world.executionId)))
    expect(fixFacts.value).toMatchObject({ newest: { id: world.roundId, outcome: 'fail' }, fixAttempt: { status: 'owed', answersRound: world.roundId } })
    expectReads(fixFacts.statements, [FACTS, NEWEST])
    // A change waiting for its first result: the newest row is the implement attempt, and nothing of it but its kind is read.
    const other = await inFlight()
    poison(other.executionId, false)
    const implementFacts = await tap.run(store => regateFacts({ executions: store, tasks: wired.tasks.store }, changeOf(other.executionId)))
    expect(implementFacts.value).toMatchObject({ newest: null, fixAttempt: null })
    expectReads(implementFacts.statements, [FACTS])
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
    // Both newest-id guards, the new row's read-back, and the newest row read to send it: the first three from the facts alone.
    expectReads(answered.statements, [FACTS, FACTS, FACTS, READBACK, NEWEST, NEWEST, PINS], SEND_PAYLOADS)
  })
})

describe('a fix or update mint checks the newest kind before it opens a manifest (A2, I1, I2, V1)', () => {
  test('the first fix of a failed round is minted over the implement row, whose stored manifest does not decode: the tick stamps the fix under its own key, no attempt read before the insert selects a payload, and after it the new row\'s manifest alone is read', async () => {
    const world = await failedInGating()
    poison(world.executionId, false)
    expect(wired.planFor().fixes).toContainEqual(expect.objectContaining({ executionId: world.executionId, change: 'ui', roundId: world.roundId }))
    const generation = wired.executions.change(world.executionId, 'ui')!.generation
    const tap = new TappedStore(wired.bench.db.db)
    const executor = executorOver(tap.store)
    const tick = await tap.run(() => executor.tick(wired.teamId))
    executor.close()
    // The newest row, read alone: the earlier rows' payloads are undecodable by construction.
    const fix = wired.executions.latestAttemptForChange(world.executionId, 'ui')!
    const stamp = stored(fix.id).assignment_id
    if (stamp === null) throw new Error('the tick left the first fix unstamped')
    // Identity and lineage: a new row after the implement attempt, answering the failed round; its key names its own number.
    expect({ id: fix.id !== world.implement.id, number: fix.number, kind: fix.kind, answers: fix.manifest.answers }).toEqual({
      id: true, number: 2, kind: 'fix',
      answers: { resultId: wired.executions.round(world.roundId)!.resultId, roundId: world.roundId, failingChecks: [], findingsIds: [] },
    })
    expect(keysOf(world.flight.taskId)).toContainEqual([stamp, `exec:${world.executionId}:ui:attempt:2:${generation}`])
    expect(wired.executions.change(world.executionId, 'ui')).toMatchObject({ state: 'implementing', step: null })
    const { before, insert, after } = aroundInsert(tick.statements)
    // The pass's summary, then the mint's kind check and the insert's own guard: facts alone.
    expect(before).toEqual([SUMMARY, FACTS, FACTS])
    expect(insert.startsWith('INSERT INTO plan_execution_attempts (')).toBe(true)
    // After the insert the new row's manifest alone: read back by its id, then as the newest row its send renders; the second pass reads the summary, the facts, and that row again for the re-gate.
    expect(after).toEqual([READBACK, NEWEST, PINS, SUMMARY, FACTS, NEWEST])
  })

  test('across the kinds: a fix is minted over an update row and an update over a fix row, neither stored manifest decodable — before each insert the facts alone are read, after it the new row\'s manifest alone, and each row goes out stamped under the key of its own number', async () => {
    const tap = new TappedStore(wired.bench.db.db)
    // An update minted over the implement row, then — with every stored payload undecodable — the fix minted over that update row.
    const overUpdate = await failedRound(false)
    expectMint((await tap.run(store => dispatchUpdateAttempt(deps(store), updateInput(overUpdate.executionId, overUpdate.roundId)))).statements)
    poison(overUpdate.executionId, false)
    expectMint((await tap.run(store => dispatchFixAttempt(deps(store), fixInput(overUpdate.executionId)))).statements)
    expectStampedRow(overUpdate, 'fix', 3, overUpdate.roundId)
    // An update minted over the failed round's fix row, every stored payload undecodable.
    const overFix = await failedRound(true)
    poison(overFix.executionId, false)
    expectMint((await tap.run(store => dispatchUpdateAttempt(deps(store), updateInput(overFix.executionId, overFix.roundId)))).statements)
    expectStampedRow(overFix, 'update', 3, overFix.roundId)
  })

  test('a newest row of the asked kind is the reuse candidate: its manifest alone is read, and while it answers the round it is sent again with no row minted — a fix and an update alike; a fix that answers an earlier round is read and not reused', async () => {
    const tap = new TappedStore(wired.bench.db.db)
    // The control: the failed round's fix is the newest row and every earlier payload is undecodable. Asked for the same round again, the mint reuses the row and the send reads that row once more.
    const fixWorld = await failedRound(true)
    poison(fixWorld.executionId, true)
    const fixAgain = await tap.run(store => dispatchFixAttempt(deps(store), fixInput(fixWorld.executionId)))
    expectReads(fixAgain.statements, [FACTS, NEWEST, NEWEST, PINS], SEND_PAYLOADS)
    expect(rowsOf(fixWorld.executionId)).toBe(2)
    expect(expectStampedRow(fixWorld, 'fix', 2, fixWorld.roundId)).toMatchObject({ id: fixWorld.fix!.id, manifestHash: fixWorld.fix!.manifestHash })
    // An update alike: the row the production update dispatch minted is the newest row, and a second ask for the same round reuses it.
    const updateWorld = await failedRound(false)
    await tap.run(store => dispatchUpdateAttempt(deps(store), updateInput(updateWorld.executionId, updateWorld.roundId)))
    poison(updateWorld.executionId, true)
    const updateAgain = await tap.run(store => dispatchUpdateAttempt(deps(store), updateInput(updateWorld.executionId, updateWorld.roundId)))
    // The first ask sent it, so this send replays its key: the dispatch writes nothing and Table N is not read.
    expectReads(updateAgain.statements, [FACTS, NEWEST, NEWEST])
    expect(rowsOf(updateWorld.executionId)).toBe(2)
    expectStampedRow(updateWorld, 'update', 2, updateWorld.roundId)
    // The boundary: a second result answers the fix, and its round fails too. The fix is of the asked kind, so its manifest is read; it answers the earlier round, so the new round gets an attempt of its own.
    const later = await failedRound(true)
    const second = wired.answerNewestRow(later.executionId, 'ui', 1)
    wired.executions.decideRound(second, 'fail', {})
    poison(later.executionId, true)
    const own = await tap.run(store => dispatchFixAttempt(deps(store), fixInput(later.executionId)))
    expectReads(own.statements, [FACTS, NEWEST, FACTS, READBACK, NEWEST, PINS], SEND_PAYLOADS)
    expectStampedRow(later, 'fix', 3, second)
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
    expectReads(tick.statements, [SUMMARY, FACTS])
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
    // Two passes, the second planning again over the sent fix: each reads the snapshot's summary; the re-gate pass takes the newest fix row's kind from the facts and its answers from its own manifest; the dispatch reads that row twice more.
    expectReads(tick.statements, [SUMMARY, FACTS, NEWEST, NEWEST, NEWEST, PINS, SUMMARY, FACTS, NEWEST], SEND_PAYLOADS)
  })
})
