// Attempt reads of the executor snapshot and the execution view (task
// a8a333dc; contract r1#53b293b53be4 A1, I1, V1). Over the Apply bench's real
// stores and services, the production `teamSnapshot` and `executionViews`
// keep their results — counts, the newest attempt and its owed marker, the
// visible round's attempt identity and hash — while the statements the store
// issues for them select no manifest. A tap on the bench's connection records
// the SQL of every statement the store sends, whichever connection method
// carries it, so a narrowed read that went back to a wildcard — bare or
// qualified — or named `manifest_json` fails here, and so does one that
// merely stopped decoding (poisoned payloads).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import type { PlanChange, PlanContent } from '../../shared/plans'
import type { AttemptManifest } from '../../shared/planExecution'
import { dispatchImplementAttempt } from '../plans/execution/executionDispatch'
import type { ExecutionSnapshot, PlannedChange } from '../plans/execution/executionSnapshot'
import { planSteps } from '../plans/execution/executionPlanner'
import { executionViewReads, executionViews } from '../plans/execution/executionView'
import type { AttemptRow } from '../plans/execution/executionRows'
import { ExecutionStore } from '../plans/execution/executionStore'
import { teamSnapshot } from '../plans/execution/teamSnapshot'
import { TaskService } from '../team/TaskService'
import { applyBench, type ApplyBench } from './applyBench'

/**
 * An `ExecutionStore` on the bench's live connection that records the SQL
 * the store sends while `read` runs: the first string argument of any
 * connection method (`prepare`, `query`, `exec`, `run`, …), prefixed with the
 * method's name. A statement is recorded when the store sends it, so a
 * statement object kept from before a read and run inside it would escape
 * the tap; the store keeps none.
 */
class TappedStore {
  readonly statements: string[] = []
  private recording = false
  readonly db: Database
  readonly store: ExecutionStore
  constructor(db: Database) {
    this.db = new Proxy(db, {
      get: (target, property, receiver) => {
        const value = Reflect.get(target, property, receiver)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          if (this.recording && typeof args[0] === 'string') this.statements.push(`${String(property)}: ${args[0].replace(/\s+/g, ' ')}`)
          return value.apply(target, args)
        }
      },
    })
    this.store = new ExecutionStore(this.db)
  }
  /** `body`'s result and the statements it issued through the tapped connection. */
  read<T>(body: (store: ExecutionStore) => T): { value: T; statements: string[] } {
    this.statements.length = 0
    this.recording = true
    try {
      return { value: body(this.store), statements: [...this.statements] }
    } finally {
      this.recording = false
    }
  }
}

/** A recorded statement's SQL: its text without the connection method's prefix. */
const sqlOf = (statement: string): string => statement.replace(/^[a-z]+: /, '')
/** Whether `sql` returns rows to the caller: a SELECT, alone or behind a CTE, or a write's RETURNING. */
const returns = (sql: string): boolean => /^\s*(?:select|with)\b/i.test(sql) || /\breturning\b/i.test(sql)
/** A statement that returns rows of the attempts table. */
const attemptRead = (statement: string): boolean => returns(sqlOf(statement)) && /\bplan_execution_attempts\b/i.test(sqlOf(statement))
/**
 * An attempt read that selects a manifest: it names the column, or keeps a
 * `*` outside `COUNT(*)` — bare or qualified (`a.*`), which selects the
 * column without naming it.
 */
const loadsPayload = (statement: string): boolean => {
  const sql = sqlOf(statement)
  return attemptRead(statement) && (/manifest_json/i.test(sql) || sql.replace(/count\s*\(\s*\*\s*\)/gi, '').includes('*'))
}

// The reads the store sends, as its SQL spells them: the gate every narrowed
// read checks first (a removed change's retired tasks), then the narrowed
// projections and the full reader's one statement.
const GATE = "SELECT task_id FROM plan_execution_publication_changes WHERE execution_id = ? AND change = ? AND class = 'removed' AND task_id IS NOT NULL"
const SUMMARY = 'SELECT (SELECT COUNT(*) FROM plan_execution_attempts WHERE execution_id = ? AND change = ?) AS total, id, execution_id, change, number, kind, assignment_id FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number DESC LIMIT 1'
const FACTS = 'SELECT id, execution_id, change, number, kind, assignment_id FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number DESC LIMIT 1'
const COUNT = 'SELECT COUNT(*) AS total FROM plan_execution_attempts WHERE execution_id = ? AND change = ?'
const METADATA = 'SELECT id, execution_id, change, number, kind, assignment_id, manifest_hash, created_at FROM plan_execution_attempts WHERE execution_id = ? AND change = ? AND id = ?'
const NEWEST = 'SELECT id, execution_id, change, number, kind, assignment_id, manifest_json, manifest_hash, created_at FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number DESC LIMIT 1'
const FULL = 'SELECT * FROM plan_execution_attempts WHERE execution_id = ? AND change = ? ORDER BY number'
const sent = (...statements: string[]): string[] => statements.map(sql => `prepare: ${sql}`)

/** The read did read attempts, at most `atMost` statements' worth, and none of them selects a manifest. */
function expectNoPayload(statements: string[], atMost: number): void {
  const attemptReads = statements.filter(attemptRead)
  expect(attemptReads.filter(loadsPayload)).toEqual([])
  expect(attemptReads.length).toBeGreaterThan(0)
  expect(attemptReads.length).toBeLessThanOrEqual(atMost)
}

/** Make every stored manifest of the execution's attempts undecodable — all but the newest row of `ui` when `keepNewest`. */
function poison(executionId: string, keepNewest = false): void {
  const scope = keepNewest ? " AND change = 'ui' AND number < (SELECT MAX(number) FROM plan_execution_attempts WHERE execution_id = ? AND change = 'ui')" : ''
  wired.bench.db.db.prepare(`UPDATE plan_execution_attempts SET manifest_json = '{not json' WHERE execution_id = ?${scope}`).run(...(keepNewest ? [executionId, executionId] : [executionId]))
}

let wired: ApplyBench

beforeAll(async () => {
  wired = await applyBench('attempt-reads')
})
afterAll(() => wired.close())

/** A minted manifest naming its task. */
const manifest = (planId: string, executionId: string, taskId: string): AttemptManifest => ({
  version: 1, plan: { id: planId, revision: 1, contentHash: 'h' }, execution: executionId, task: { id: taskId, revision: 1 },
  validation: { reportId: 'r', inputHash: 'i' }, baseline: 'b', startCommit: 's', artifacts: {}, roleProfiles: [],
})
/** A stored manifest from before attempts named their task (none Kawai mints one): it names no retired task. */
function legacyManifest(planId: string, executionId: string): AttemptManifest {
  const stored = JSON.parse(JSON.stringify(manifest(planId, executionId, 'none'))) as Partial<AttemptManifest>
  delete stored.task
  return stored as AttemptManifest
}

/**
 * `ui` waiting on its owed fix: a stamped implement attempt, the failed round
 * answering it, and a newer unstamped fix row — the row a dispatch mints
 * before its transaction commits, here left as a crash or a refusal leaves it.
 */
async function owedFixWorld() {
  const { planId, executionId } = await wired.running()
  const flight = await wired.inFlight(executionId, 'ui', 'dev', 'claim', true)
  const implement = wired.executions.attempts(executionId, 'ui').at(-1)!
  const roundId = wired.answerNewestRow(executionId, 'ui', 1)
  wired.executions.decideRound(roundId, 'fail', {})
  wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', step: null })
  const fix = wired.executions.insertAttempt({
    executionId, change: 'ui', kind: 'fix', assignmentId: null, manifestHash: 'mh-fix', manifest: manifest(planId, executionId, flight.taskId),
  })
  return { planId, executionId, flight, implement, fix, roundId }
}

/** The production snapshot read, as the executor's tick builds it, and the production view of the plan. */
function snapshotOf(tap: TappedStore) {
  return tap.read(store => teamSnapshot({ store, plans: wired.bench.plans, tasks: wired.tasks, mailbox: wired.bench.mail }, wired.teamId, wired.world.repo))
}
function viewOf(tap: TappedStore, planId: string) {
  return tap.read(store => executionViews(store, planId, executionViewReads(wired.bench.plans, store.db)))
}

function one<T>(rows: T[], change: string): T {
  const found = rows.filter(row => (row as { change: string }).change === change)
  expect(found).toHaveLength(1)
  return found[0]!
}
/** The one running execution's change in the snapshot. */
const planned = (snapshot: ExecutionSnapshot, change: string): PlannedChange => one(snapshot.executions.flatMap(execution => execution.changes), change)
/** The plan's one execution's change in the view. */
const changeView = (view: ReturnType<typeof executionViews>, change: string) => one(view[0]!.changes, change)
/** Whether the production planner, over the snapshot, schedules `ui`'s owed dispatch — the step the executor's tick runs. */
function owedStep(snapshot: ExecutionSnapshot): boolean {
  return planSteps(snapshot, wired.now().toISOString()).dispatches.some(step => step.change === 'ui' && step.kind === 'owed')
}

describe('the snapshot and the view read attempts without their manifests (A1, I1, V1)', () => {
  test('a stamped implement attempt with a visible round and a newer unstamped fix: count 2, the fix owed, the round and the implement attempt\'s identity and hash shown', async () => {
    const world = await owedFixWorld()
    const tap = new TappedStore(wired.bench.db.db)
    const snapshot = snapshotOf(tap)
    // Two changes in the running execution, one narrowed attempt read each: count and newest facts in one statement.
    expectNoPayload(snapshot.statements, 2)
    expect(snapshot.statements.filter(attemptRead)).toEqual(sent(SUMMARY, SUMMARY))
    expect(snapshot.value.attempts.get(`${world.executionId}:ui`)).toBe(2)
    expect(planned(snapshot.value, 'ui')).toMatchObject({
      executionId: world.executionId, newestAttempt: { number: 2, kind: 'fix' }, newestAttemptOwed: true,
    })
    expect(planned(snapshot.value, 'ui').round).toMatchObject({ id: world.roundId, attemptId: world.implement.id, outcome: 'fail' })
    // The production planner schedules the owed dispatch from that snapshot, as the executor's tick does.
    expect(owedStep(snapshot.value)).toBe(true)
    const view = viewOf(tap, world.planId)
    // Each change's count, and the visible attempt of the one with a round.
    expectNoPayload(view.statements, 3)
    expect(changeView(view.value, 'ui')).toMatchObject({ attempts: 2, latestRound: { id: world.roundId, attemptId: world.implement.id, outcome: 'fail' } })
    expect(changeView(view.value, 'ui').attempt).toEqual({
      id: world.implement.id, number: world.implement.number, kind: 'implement', assignmentId: world.flight.assignmentId,
      manifestHash: world.implement.manifestHash, createdAt: world.implement.createdAt,
    })
  })

  test('owed status follows the newest row alone: a retry-only key leaves the fix owed, its exact key clears it, and a stamp clears a later row — the visible attempt stays the round\'s', async () => {
    const world = await owedFixWorld()
    const tap = new TappedStore(wired.bench.db.db)
    const ui = () => planned(snapshotOf(tap).value, 'ui')
    const owedStepNow = (): boolean => owedStep(snapshotOf(tap).value)
    const key = (requestKey: string) => wired.bench.assignmentStore.insert({
      teamId: wired.teamId, taskId: world.flight.taskId, requestKey, targetKind: 'session', targetId: 'dev', role: null,
      instruction: 'Resend the fix.', creator: { kind: 'human', sessionId: null },
    })
    expect(ui()).toMatchObject({ newestAttempt: { number: 2, kind: 'fix' }, newestAttemptOwed: true })
    expect(owedStepNow()).toBe(true)
    // A human Retry's re-send of the fix is not its own dispatch key.
    key(`exec:${world.executionId}:ui:attempt:${world.fix.number}:0:retry:1`)
    expect(owedStepNow()).toBe(true)
    // The crash window: the instruction went out under the exact key, and the stamp never landed.
    key(`exec:${world.executionId}:ui:attempt:${world.fix.number}:0`)
    expect(owedStepNow()).toBe(false)
    const later = wired.executions.insertAttempt({
      executionId: world.executionId, change: 'ui', kind: 'fix', assignmentId: null, manifestHash: 'mh-later',
      manifest: manifest(world.planId, world.executionId, world.flight.taskId),
    })
    expect(ui()).toMatchObject({ newestAttempt: { number: later.number, kind: 'fix' }, newestAttemptOwed: true })
    expect(owedStepNow()).toBe(true)
    wired.executions.setAttemptAssignment(later.id, 'assignment-later')
    expect(ui()).toMatchObject({ newestAttempt: { number: later.number, kind: 'fix' }, newestAttemptOwed: false })
    expect(owedStepNow()).toBe(false)
    const view = viewOf(tap, world.planId)
    expectNoPayload(view.statements, 3)
    expect(changeView(view.value, 'ui').attempt).toEqual({
      id: world.implement.id, number: world.implement.number, kind: 'implement', assignmentId: world.flight.assignmentId,
      manifestHash: world.implement.manifestHash, createdAt: world.implement.createdAt,
    })
  })

  test('a change with no attempt reads as zero: no newest attempt, nothing owed, and the view shows no count and no attempt', async () => {
    const { planId, executionId } = await wired.running()
    const tap = new TappedStore(wired.bench.db.db)
    const snapshot = snapshotOf(tap)
    expectNoPayload(snapshot.statements, 2)
    expect(snapshot.value.attempts.get(`${executionId}:api`)).toBe(0)
    expect(planned(snapshot.value, 'api')).toMatchObject({ state: 'waiting', newestAttempt: null, newestAttemptOwed: false, round: null })
    const view = viewOf(tap, planId)
    expectNoPayload(view.statements, 2)
    expect(changeView(view.value, 'api')).toMatchObject({ attempts: 0, attempt: null, latestRound: null })
  })

  test('poisoned manifest payloads: the snapshot and the view keep their results — the reads select no manifest, and do not merely skip decoding one', async () => {
    const world = await owedFixWorld()
    const tap = new TappedStore(wired.bench.db.db)
    const before = { snapshot: snapshotOf(tap).value, view: viewOf(tap, world.planId).value }
    poison(world.executionId)
    const after = { snapshot: snapshotOf(tap).value, view: viewOf(tap, world.planId).value }
    expect(after.snapshot).toEqual(before.snapshot)
    expect(after.view).toEqual(before.view)
  })

  test('the view\'s count is a count alone: with every stored manifest undecodable the view issues one COUNT per change and one metadata read for the change with a round', async () => {
    const world = await owedFixWorld()
    const tap = new TappedStore(wired.bench.db.db)
    poison(world.executionId)
    const view = viewOf(tap, world.planId)
    expect(changeView(view.value, 'ui')).toMatchObject({ attempts: 2, attempt: { id: world.implement.id } })
    expect(changeView(view.value, 'api')).toMatchObject({ attempts: 0, attempt: null })
    expect(view.statements.filter(attemptRead).map(sqlOf).sort()).toEqual([COUNT, COUNT, METADATA].sort())
  })

  test('the guard itself: it flags a wildcard — bare or qualified — a named manifest column, a CTE and a RETURNING, from every connection method, and passes a count, a projection and a write', async () => {
    const table: Array<[statement: string, loads: boolean]> = [
      [`prepare: ${FULL}`, true],
      ['query: select a.* from plan_execution_attempts a where a.execution_id = ?', true],
      [`exec: ${FULL}`, true],
      ['run: select a.manifest_json from plan_execution_attempts a', true],
      ['prepare: WITH rows AS (SELECT * FROM plan_execution_attempts) SELECT id FROM rows', true],
      ['prepare: SELECT e.id, a.* FROM plan_execution_attempts a JOIN plan_executions e ON e.id = a.execution_id', true],
      ['prepare: INSERT INTO plan_execution_attempts (id) VALUES (?) RETURNING *', true],
      [`prepare: ${COUNT}`, false],
      [`prepare: ${SUMMARY}`, false],
      [`prepare: ${FACTS}`, false],
      [`prepare: ${METADATA}`, false],
      ['prepare: INSERT INTO plan_execution_attempts (id, manifest_json) VALUES (?, ?)', false],
      ['prepare: UPDATE plan_execution_attempts SET assignment_id = ? WHERE id = ?', false],
      ['prepare: SELECT * FROM plan_execution_rounds WHERE execution_id = ?', false],
    ]
    expect(table.map(([statement]) => ({ statement, loads: loadsPayload(statement) }))).toEqual(table.map(([statement, loads]) => ({ statement, loads })))
    // The same reads through the tapped connection: one per method that carries SQL.
    const tap = new TappedStore(wired.bench.db.db)
    const live = tap.read(() => [
      tap.db.prepare('SELECT * FROM plan_execution_attempts WHERE id = ?').all('none'),
      tap.db.query('select a.* from plan_execution_attempts a where a.id = ?').all('none'),
      tap.db.exec("SELECT manifest_json FROM plan_execution_attempts WHERE id = 'none'"),
      tap.db.run("SELECT manifest_json FROM plan_execution_attempts WHERE id = 'none'"),
    ])
    expect(live.statements.filter(loadsPayload).map(statement => statement.split(':')[0])).toEqual(['prepare', 'query', 'exec', 'run'])
  })

  test('the count and the newest row are read alone: with every earlier payload undecodable the count is a COUNT, and the newest row equals the full reader\'s last row — the one manifest the read selects', async () => {
    const world = await owedFixWorld()
    const before = wired.executions.attempts(world.executionId, 'ui')
    poison(world.executionId, true)
    const tap = new TappedStore(wired.bench.db.db)
    const count = tap.read(store => store.attemptCount(world.executionId, 'ui'))
    const newest = tap.read(store => store.latestAttemptForChange(world.executionId, 'ui'))
    expect(count.value).toBe(before.length)
    expect(count.statements.filter(attemptRead)).toEqual(sent(COUNT))
    expect(newest.value).toEqual(before.at(-1) ?? null)
    expect(newest.statements.filter(attemptRead)).toEqual(sent(NEWEST))
    // An empty change: nothing to count, no newest row, and still no manifest selected.
    expect(tap.read(store => [store.attemptCount(world.executionId, 'api'), store.latestAttemptForChange(world.executionId, 'api')])).toEqual({
      value: [0, null], statements: sent(GATE, COUNT, GATE, NEWEST),
    })
  })

  test('the newest row\'s facts are read alone, with no count: with every stored payload undecodable they equal the full reader\'s last row\'s, and the statement counts no attempt and selects no manifest', async () => {
    const world = await owedFixWorld()
    const before = wired.executions.attempts(world.executionId, 'ui')
    const newest = before.at(-1)
    poison(world.executionId, false)
    const tap = new TappedStore(wired.bench.db.db)
    const facts = tap.read(store => store.latestAttemptFacts(world.executionId, 'ui'))
    expect(facts.value).toEqual(newest ? factsOf(newest) : null)
    expect(facts.statements.filter(attemptRead)).toEqual(sent(FACTS))
    expect(facts.statements.some(statement => /count\s*\(/i.test(sqlOf(statement)))).toBe(false)
    // A change with no attempt: no newest row, and still nothing counted or selected.
    expect(tap.read(store => store.latestAttemptFacts(world.executionId, 'api'))).toEqual({ value: null, statements: sent(GATE, FACTS) })
  })

  // @covers: plan-revision-apply › Each choice publishes or dispatches as recorded › A removed change is cancelled
  test('a removed and re-added change keeps its retired task\'s attempts and rounds as history: the snapshot and the view count the new task\'s row alone, beside the higher attempt number, and hide the earlier round', async () => {
    const { planId, executionId } = await wired.running()
    const flight = await wired.inFlight(executionId, 'ui', 'dev', 'claim', true)
    wired.bench.db.db.prepare("UPDATE team_tasks SET creator_kind = 'system', creator_session = NULL WHERE id = ?").run(flight.taskId)
    wired.executions.insertAttempt({ executionId, change: 'ui', kind: 'fix', assignmentId: null, manifestHash: 'mh-fix', manifest: manifest(planId, executionId, flight.taskId) })
    wired.answerNewestRow(executionId, 'ui', 1)
    // Removed and not yet added back: the cancelled row still carries its task, so every row of the change stays current.
    await wired.approveNext(planId, drop('ui'))
    const removed = ok(await wired.applyAs({ executionId }))
    expect(wired.executions.change(executionId, 'ui')).toMatchObject({ state: 'cancelled', owns: false })
    expect(publication(removed, 'ui')).toMatchObject({ class: 'removed', taskId: flight.taskId })
    expect(wired.tasks.store.get(flight.taskId)!.status).toBe('cancelled')
    expect(wired.executions.attempts(executionId, 'ui').map(row => row.number)).toEqual([1, 2])
    await wired.approveNext(planId, append({ ...base, change: 'ui' }))
    ok(await wired.applyAs({ executionId }))
    expect(wired.executions.change(executionId, 'ui')).toMatchObject({ state: 'waiting', owns: true, taskId: null })
    // The restored change dispatches again: a new task, and the next attempt number over the retired task's rows.
    fs.mkdirSync(path.join(wired.world.repo, 'openspec', 'changes', 'ui'), { recursive: true })
    const waiting = wired.executions.change(executionId, 'ui')!
    expect(wired.executions.transition(executionId, 'ui', waiting, { state: 'implementing', worktree: wired.world.repo, branch: 'ui', baselineCommit: 'base-sha' })).not.toBeNull()
    const linking = new TaskService(wired.bench.tasks, { getSession: id => wired.bench.records.get(id) ?? null, plans: wired.bench.plans })
    await dispatchImplementAttempt({
      team: wired.world.team, executions: wired.executions, plans: wired.bench.plans, tasks: linking, assignments: wired.assignments, results: {} as never,
      showFile: async (cwd, rev, file) => {
        expect({ cwd, rev, file }).toEqual({ cwd: wired.world.repo, rev: 'base-sha', file: DESIGN })
        return { ok: false, missing: true }
      },
    }, { executionId, change: 'ui', group: 'middle-devs' })
    const taskId = wired.executions.change(executionId, 'ui')!.taskId
    expect(taskId).not.toBeNull()
    expect(taskId).not.toBe(flight.taskId)
    const tap = new TappedStore(wired.bench.db.db)
    const snapshot = snapshotOf(tap)
    // The restored incarnation keeps the full reader — the conservative fallback I1 allows — so only its values are the narrowed reads' contract.
    expect(snapshot.statements.some(loadsPayload)).toBe(true)
    expect(snapshot.value.attempts.get(`${executionId}:ui`)).toBe(1)
    expect(planned(snapshot.value, 'ui')).toMatchObject({ taskId, newestAttempt: { number: 3, kind: 'implement' }, newestAttemptOwed: false, round: null })
    const view = viewOf(tap, planId)
    expect(changeView(view.value, 'ui')).toMatchObject({ attempts: 1, attempt: null, latestRound: null })
    // The retired task's two rows stay in the database as history.
    expect(rawAttempts(executionId)).toBe(3)
  })

  test('the narrowed reads equal the full reader: on the common path, on a removed change, and on a restored incarnation beside a legacy row', async () => {
    const { planId, executionId } = await wired.running()
    const flight = await wired.inFlight(executionId, 'ui', 'dev', 'claim', true)
    wired.bench.db.db.prepare("UPDATE team_tasks SET creator_kind = 'system', creator_session = NULL WHERE id = ?").run(flight.taskId)
    wired.executions.insertAttempt({ executionId, change: 'ui', kind: 'fix', assignmentId: null, manifestHash: 'mh-legacy', manifest: legacyManifest(planId, executionId) })
    const tap = new TappedStore(wired.bench.db.db)
    const ids = () => (wired.bench.db.db.prepare("SELECT id FROM plan_execution_attempts WHERE execution_id = ? AND change = 'ui' ORDER BY number").all(executionId) as Array<{ id: string }>).map(row => row.id)
    /**
     * Every narrowed read beside `attempts()`: the same count, newest facts — counted and alone — newest row and per-id rows.
     * On the common path the newest row's manifest is the one payload selected; off it each narrowed read is the full reader's own statement.
     */
    const expectNarrowed = (common: boolean) => {
      const all = ids()
      const read = tap.read(store => ({
        summary: store.attemptSummary(executionId, 'ui'), count: store.attemptCount(executionId, 'ui'), facts: store.latestAttemptFacts(executionId, 'ui'), newestRow: store.latestAttemptForChange(executionId, 'ui'),
        metadata: all.map(id => store.attemptMetadata(executionId, 'ui', id)),
      }))
      const current = wired.executions.attempts(executionId, 'ui')
      const newest = current.at(-1)
      expect(read.value.summary).toEqual({ count: current.length, newest: newest ? factsOf(newest) : null })
      expect(read.value.count).toBe(current.length)
      expect(read.value.facts).toEqual(newest ? factsOf(newest) : null)
      expect(read.value.newestRow).toEqual(newest ?? null)
      expect(read.value.metadata).toEqual(all.map(id => {
        const row = current.find(entry => entry.id === id)
        return row ? withoutManifest(row) : null
      }))
      // Off the common path each of the five reads, and every per-id metadata read, is the full reader's own statement.
      expect(read.statements.filter(loadsPayload)).toEqual(common ? sent(NEWEST) : sent(...Array.from({ length: 4 + all.length }, () => FULL)))
      return { count: current.length, numbers: current.map(row => row.number) }
    }
    expect(expectNarrowed(true)).toEqual({ count: 2, numbers: [1, 2] })
    await wired.approveNext(planId, drop('ui'))
    ok(await wired.applyAs({ executionId }))
    // Removed and not added back: the cancelled row still carries its task, so nothing is excluded.
    expect(expectNarrowed(false)).toEqual({ count: 2, numbers: [1, 2] })
    await wired.approveNext(planId, append({ ...base, change: 'ui' }))
    ok(await wired.applyAs({ executionId }))
    // Added back with no task: the retired task's row is history, and the legacy row — naming no task — stays current.
    expect(expectNarrowed(false)).toEqual({ count: 1, numbers: [2] })
  })
})

/** A full row's facts: the columns stored before its manifest. */
const factsOf = (row: AttemptRow) => ({
  id: row.id, executionId: row.executionId, change: row.change, number: row.number, kind: row.kind, assignmentId: row.assignmentId,
})
/** A full row as the view shows a visible attempt: everything but the manifest. */
const withoutManifest = (row: AttemptRow) => ({ ...factsOf(row), manifestHash: row.manifestHash, createdAt: row.createdAt })
/** How many attempt rows of `ui` the execution stores, history included. */
const rawAttempts = (executionId: string): number =>
  (wired.bench.db.db.prepare("SELECT COUNT(*) AS n FROM plan_execution_attempts WHERE execution_id = ? AND change = 'ui'").get(executionId) as { n: number }).n

type Applied = { applied: { changes: Array<{ change: string }> } }
const ok = <T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> => {
  if (!outcome.ok) throw new Error(`Apply refused: ${JSON.stringify(outcome)}`)
  return outcome as Extract<T, { ok: true }>
}
const publication = (outcome: Applied, change: string) => outcome.applied.changes.find(row => row.change === change)

const base = { dependsOn: [] as string[], group: 'middle-devs', acceptance: [] as string[], extraChecks: [], guidance: '', reviewGroup: null }
const drop = (change: string) => (content: PlanContent): PlanContent => ({ ...content, changes: content.changes.filter(entry => entry.change !== change) })
const append = (entry: PlanChange) => (content: PlanContent): PlanContent => ({ ...content, changes: [...content.changes, entry] })
/** The contract read's path inside the bench's temporary repository (no file of this repository). */
const DESIGN = ['openspec', 'changes', 'ui', 'design.md'].join('/')
