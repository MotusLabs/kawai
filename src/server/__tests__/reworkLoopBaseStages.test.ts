// @reads: src/server/**, src/client/**
// Base facts (a), (b), (c), (c1)–(c3), (d), (e), and (i) of rework-loop-metrics
// task 1.1, pinned against the unchanged code before any edit: the four
// bottleneck rules over `stage_elapsed_hours` (thresholds 25/25/50/50, floor
// 10, independent); the legacy stage cohort losing a past window's task once
// it is closed; `loadStageRows` reading mutable mail copies with no cutoff;
// the status-event migration's synthetic close row and `setStatus`'s real
// ones; re-acceptance overwriting `accepted_at`; `stageIntervals`' stops; the
// assessment's two callers; the digest's evidence hash parts and stored
// shapes; and a turn usage row's task and end time. Rows are written by the
// production stores at fixed times and read through `readMetrics`.
import { afterAll, afterEach, expect, setSystemTime, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MIN_SAMPLE, type BottleneckAssessment, type MetricValue, type ProcessMetrics } from '../../shared/processMetrics'
import type { SessionDatabase } from '../db'
import { ChatTurnUsageStore } from '../chat/chatTurnUsageStore'
import { readMetrics } from '../metrics/computeMetrics'
import { loadMetricsInputs } from '../metrics/metricsQuery'
import { BOTTLENECK_SHARE, assessStageBottlenecks } from '../metrics/stages/bottlenecks'
import { loadStageRows, stageIntervals, type StageRows } from '../metrics/stages/stageFacts'
import { ProcessWorkflow } from '../metrics/workflow/processWorkflow'
import { AssignmentStore } from '../team/assignmentStore'
import { MailboxStore } from '../team/mailboxStore'
import { migrateTaskStatusEvents } from '../team/taskStatusEventsSchema'
import { TaskStore } from '../team/taskStore'
import { freshTestDatabase } from './helpers/testDatabase'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-rework-base-stages-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
afterEach(() => setSystemTime())
let dbs = 0
const TEAM = '/repo/.git'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const E = Date.parse('2026-11-20T12:00:00.000Z')
const at = (ms: number) => new Date(ms).toISOString()
const human = { kind: 'human' as const, sessionId: null }

function world() {
  const db: SessionDatabase = freshTestDatabase(path.join(root, `db-${++dbs}`, 'kawai.db'))
  const mail = new MailboxStore(db.db)
  const assignments = new AssignmentStore(db.db, mail)
  const tasks = new TaskStore(db.db, mail, assignments)
  const task = (title: string, created: number) => tasks.create({ teamId: TEAM, title, direction: 'd', creator: human }, at(created))
  const close = () => { assignments.close(); db.close() }
  return { db, mail, assignments, tasks, task, close }
}

const elapsedValue = (rows: Record<string, number>, tasks: number): MetricValue => ({
  id: 'stage_elapsed_hours', value: 0, n: 0, insufficient: false, baseline: { value: null, n: 0, insufficient: true },
  approximate: false, partial: false, drill: { tasks: Array.from({ length: tasks }, (_, i) => ({ id: `t${i}`, title: '' })), messages: [] },
  breakdown: Object.entries(rows).map(([key, value]) => ({ key, value, n: 1, insufficient: true, baseline: { value: null, n: 0, insufficient: true } })),
})
const rules = (b: BottleneckAssessment[]) => b.map(e => e.rule)
const EXISTING_RULES: string[] = ['queue-investigation', 'intentional-wait', 'execution', 'insufficient-coverage']

test('1.1(a): four rules over stage_elapsed_hours alone, thresholds 25/25/50/50, floor 10, judged independently', () => {
  expect(BOTTLENECK_SHARE).toEqual({ queue: 0.25, wait: 0.25, execution: 0.5, unknown: 0.5 })
  expect(MIN_SAMPLE).toBe(10)
  // Every rule at its threshold exactly: all four fire together (independent, `>=`).
  const all = assessStageBottlenecks(elapsedValue({ unknown: 100, 'review-queued': 25, dependency: 25, execution: 50 }, 10))
  expect(rules(all)).toEqual(['insufficient-coverage', 'queue-investigation', 'intentional-wait', 'execution'])
  expect(all.map(e => [e.share, e.hours, e.tasks, e.insufficient])).toEqual([[0.5, 100, 10, false], [0.25, 25, 10, false], [0.25, 25, 10, false], [0.5, 50, 10, false]])
  // Just below each threshold, that rule alone stays silent. 9 tasks marks an entry insufficient.
  expect(rules(assessStageBottlenecks(elapsedValue({ unknown: 49.9, execution: 50.1 }, 10)))).toEqual(['execution'])
  expect(rules(assessStageBottlenecks(elapsedValue({ 'review-queued': 24.9, execution: 75.1 }, 10)))).toEqual(['execution'])
  expect(rules(assessStageBottlenecks(elapsedValue({ hold: 12.4, dependency: 12.5, execution: 75.1 }, 10)))).toEqual(['execution'])
  expect(rules(assessStageBottlenecks(elapsedValue({ execution: 49.9, 'review-queued': 50.1 }, 10)))).toEqual(['queue-investigation'])
  expect(assessStageBottlenecks(elapsedValue({ execution: 1 }, 9))[0]).toMatchObject({ rule: 'execution', insufficient: true, tasks: 9 })
  // The task count is the drill total when the list was cut.
  const cut = { ...elapsedValue({ execution: 1 }, 1), drill: { tasks: [], tasksTotal: 12, messages: [] } }
  expect(assessStageBottlenecks(cut as MetricValue)[0]!.tasks).toBe(12)
  // The execution rule reads execution, fix and review-running; wait reads hold and dependency.
  expect(assessStageBottlenecks(elapsedValue({ fix: 3, 'review-running': 3, hold: 2, dependency: 2 }, 12)).map(e => [e.rule, e.causes]))
    .toEqual([['intentional-wait', ['hold', 'dependency']], ['execution', ['execution', 'fix', 'review-running']]])
})

/** A task created 20 days before E and blocked 16 days before it: no event in the 7d read's [E − 14 d, E). */
function oldBlocked(w: ReturnType<typeof world>, title: string) {
  const t = w.task(title, E - 20 * DAY)
  w.tasks.setStatus(t.id, 'blocked', undefined, undefined, at(E - 16 * DAY))
  return t.id
}
const stage = (m: ProcessMetrics, id = 'stage_elapsed_hours') => m.metrics.find(v => v.id === id)!

test('1.1(a)(b): a past window loses its old blocked task once the task is closed; until then it decides the assessment', () => {
  const w = world()
  const id = oldBlocked(w, 'old')
  const before = readMetrics(w.db.db, TEAM, '7d', null, E)
  // Legacy control: the open task is loaded because it is open now, and its dependency wait fires intentional waiting.
  expect(stage(before).drill.tasks.map(t => t.id)).toEqual([id])
  expect(stage(before).breakdown!.map(r => [r.key, r.value])).toEqual([['dependency', 168]])
  expect(assessStageBottlenecks(stage(before))).toEqual([expect.objectContaining({ rule: 'intentional-wait', share: 1, hours: 168, tasks: 1, insufficient: true })])
  // Since task 2.1 the read's assessment no longer comes from the stage metric: the task is idle, so no existing rule fires.
  expect(before.bottlenecks!.filter(b => EXISTING_RULES.includes(b.rule))).toEqual([])
  w.tasks.setStatus(id, 'done', undefined, undefined, at(E + DAY))
  const after = readMetrics(w.db.db, TEAM, '7d', null, E)
  expect(stage(after).drill.tasks).toEqual([])
  expect(stage(after).breakdown ?? []).toEqual([])
  expect(assessStageBottlenecks(stage(after))).toEqual([])
  expect(after.bottlenecks!.filter(b => EXISTING_RULES.includes(b.rule))).toEqual([])
  expect(loadMetricsInputs(w.db.db, TEAM, E - 14 * DAY, E).tasks.has(id)).toBe(false)
  w.close()
})

test('1.1(c): loadStageRows reads the mail\'s current delivery, else the assignment\'s claim, with no cutoff', () => {
  const w = world()
  const t = w.task('t', E - 2 * DAY)
  const message = w.mail.enqueue({ teamId: TEAM, toKind: 'group', toId: 'devs', fromSession: null, fromGroup: null, originPath: '/r', body: 'b', taskId: t.id }, at(E - DAY))
  w.assignments.insert({ teamId: TEAM, taskId: t.id, requestKey: 'k', targetKind: 'group', targetId: 'devs', role: 'devs', instruction: 'i',
    creator: human, messageId: message.id }, at(E - DAY))
  const started = () => loadStageRows(w.db.db, [t.id]).assignments[0]!.startedAt
  expect(started()).toBeNull()
  w.mail.claim(message.id, 'dev', at(E - 2 * HOUR))
  expect(started()).toBe(at(E - 2 * HOUR))
  // A delivery after the read's end is read all the same.
  w.mail.markDelivered(message.id, at(E + HOUR))
  expect(started()).toBe(at(E + HOUR))
  const metrics = readMetrics(w.db.db, TEAM, '7d', null, E)
  expect(stage(metrics, 'agent_execution_hours').breakdown ?? []).toEqual([])
  // A release forgets both copies: the started time is gone.
  w.mail.release(message.id, 'devs')
  expect(started()).toBeNull()
  w.close()
})

test('1.1(c1): the status-event migration writes one synthetic close per closed task; setStatus never writes a null from_status', () => {
  const w = world()
  const closed = w.task('closed', E - 10 * DAY)
  w.tasks.setStatus(closed.id, 'done', undefined, undefined, at(E - 5 * DAY))
  const open = w.task('open', E - 9 * DAY)
  // The database as it stood before migration 4: no status events.
  w.db.db.exec('DROP TABLE team_task_status_events')
  migrateTaskStatusEvents(w.db.db)
  expect(w.db.db.prepare('SELECT task_id, from_status, to_status, actor_kind, at FROM team_task_status_events').all())
    .toEqual([{ task_id: closed.id, from_status: null, to_status: 'done', actor_kind: 'system', at: at(E - 5 * DAY) }])
  // Every real change names the status it left (team_tasks.status is NOT NULL).
  for (const status of ['blocked', 'active', 'done', 'open', 'cancelled', 'open'] as const) w.tasks.setStatus(open.id, status)
  w.tasks.setStatus(open.id, 'open')
  const rows = w.db.db.prepare('SELECT from_status, to_status FROM team_task_status_events WHERE task_id = ? ORDER BY id').all(open.id) as Array<Record<string, string | null>>
  expect(rows.map(r => `${r.from_status}>${r.to_status}`)).toEqual(['open>blocked', 'blocked>active', 'active>done', 'done>open', 'open>cancelled', 'cancelled>open'])
  const statusColumn = (w.db.db.prepare('PRAGMA table_info(team_tasks)').all() as Array<{ name: string; notnull: number }>).find(c => c.name === 'status')!
  expect(statusColumn.notnull).toBe(1)
  w.close()
})

test('1.1(c2): a status change writes its event in its own transaction; re-accepting a result overwrites accepted_at', () => {
  const w = world()
  const t = w.task('t', E - DAY)
  expect(() => w.tasks.setStatus(t.id, 'blocked', () => { throw new Error('refused') })).toThrow('refused')
  expect(w.tasks.get(t.id)!.status).toBe('open')
  expect(w.tasks.statusEvents(t.id)).toEqual([])
  w.tasks.setStatus(t.id, 'blocked', undefined, undefined, at(E - HOUR))
  expect(w.tasks.statusEvents(t.id).map(e => e.at)).toEqual([at(E - HOUR)])
  const result = w.tasks.results.insert({ teamId: TEAM, taskId: t.id, summary: 's', commit: 'c', diff: null, worktree: null, tests: [], limitations: null,
    taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'dev' } }, at(E - 3 * HOUR))
  w.tasks.results.markAccepted(result.id, human, at(E - 2 * HOUR))
  w.tasks.results.markAccepted(result.id, human, at(E + HOUR))
  expect(w.tasks.results.get(result.id)!.acceptedAt).toBe(at(E + HOUR))
  w.close()
})

test('1.1(c3): stageIntervals stops a review at its findings, supersessions or settlement, and a fix or execution at the next result', () => {
  const T = Date.parse('2026-11-01T00:00:00.000Z')
  const h = (n: number) => at(T + n * HOUR)
  const rows = (assignment: Partial<StageRows['assignments'][number]>, findings: StageRows['findings'] = []): StageRows => ({
    tasks: new Map([['t', { taskId: 't', createdAt: h(0), status: 'open', planId: null, planChange: null }]]),
    assignments: [{ id: 'a', taskId: 't', handoffKind: null, createdAt: h(1), startedAt: h(2), supersededAt: null, resultSupersededAt: null, ...assignment }],
    holds: new Map(), findings,
  })
  const task = (results: Array<[number, number | null]> = [], closes: number[] = []) => ({
    results: results.map(([c, a]) => ({ createdAt: h(c), acceptedAt: a === null ? null : h(a) })),
    statusEvents: closes.map(c => ({ fromStatus: 'open', toStatus: 'done', at: h(c) })),
  })
  const of = (r: StageRows, t: ReturnType<typeof task>) => stageIntervals(r, 't', t, T + 100 * HOUR).map(i => [i.cause, (i.start - T) / HOUR, (i.end - T) / HOUR])
  const review = { handoffKind: 'review' }
  expect(of(rows(review, [{ assignmentId: 'a', taskId: 't', at: h(5) }, { assignmentId: 'a', taskId: 't', at: h(4) }]), task()))
    .toEqual([['review-queued', 1, 2], ['review-running', 2, 4]])
  expect(of(rows({ ...review, supersededAt: h(6) }), task())).toEqual([['review-queued', 1, 2], ['review-running', 2, 6]])
  expect(of(rows({ ...review, resultSupersededAt: h(7) }), task())).toEqual([['review-queued', 1, 2], ['review-running', 2, 7]])
  expect(of(rows(review), task([[0, 8]]))).toEqual([['review-queued', 1, 2], ['review-running', 2, 8]])
  expect(of(rows(review), task([], [9]))).toEqual([['review-queued', 1, 2], ['review-running', 2, 9]])
  expect(of(rows({ ...review, startedAt: null }), task())).toEqual([['review-queued', 1, 100]])
  // Fix and execution: from the start to the next result after it (one at the start does not stop it), supersession, or settlement.
  expect(of(rows({ handoffKind: 'fix' }), task([[2, null], [5, null]]))).toEqual([['fix', 2, 5]])
  expect(of(rows({ supersededAt: h(4) }), task([[5, null]]))).toEqual([['execution', 2, 4]])
  expect(of(rows({}), task([], [3]))).toEqual([['execution', 2, 3]])
  expect(of(rows({ startedAt: null }), task())).toEqual([])
})

test("1.1(d): computeMetrics is the only caller of the assessment; the digest consumes the read's (task 1.4)", () => {
  const callers = (name: RegExp) => {
    const found: string[] = []
    for (const dir of ['src/server', 'src/client', 'src/shared']) {
      for (const file of new Bun.Glob('**/*.{ts,tsx}').scanSync(dir)) {
        if (file.includes('__tests__')) continue
        if (name.test(fs.readFileSync(path.join(dir, file), 'utf8'))) found.push(`${dir}/${file}`)
      }
    }
    return found.sort()
  }
  // On the base the digest (processWorkflow.ts) also called it; since task 1.4 it reads the Metrics read's assessment.
  expect(callers(/\bassessBottlenecks\(/)).toEqual(['src/server/metrics/computeMetrics.ts', 'src/server/metrics/stages/bottlenecks.ts'])
  // Since task 2.1 the base rule over the stage metric survives only as the tests' control: no reader calls it.
  expect(callers(/\bassessStageBottlenecks\(/)).toEqual(['src/server/metrics/stages/bottlenecks.ts'])
})

test('1.1(e): the digest hash has recommendation, experiment and bottleneck parts; bottlenecks enter by rule and sufficiency only', () => {
  const w = world()
  let now = Date.parse('2026-11-01T08:00:00.000Z')
  let entries: Record<string, number> = { dependency: 10 }
  let taskCount = 3
  const workflow = new ProcessWorkflow({
    db: w.db.db, advice: () => null, teams: () => [TEAM], now: () => now,
    // The read's own assessment, as computeMetrics publishes it (the digest consumes it since task 1.4).
    metrics: { readAt: (_team, _window, _slice, end) => ({ metrics: [elapsedValue(entries, taskCount)], bottlenecks: assessStageBottlenecks(elapsedValue(entries, taskCount)),
      periodEnd: at(end) }) as unknown as ProcessMetrics },
  })
  const digestAt = (day: number) => {
    now = Date.parse(`2026-11-${String(day).padStart(2, '0')}T09:00:30.000Z`)
    workflow.digests.tick()
    return workflow.digests.store.digests(TEAM, 1)[0]!
  }
  workflow.digests.startup()
  const first = digestAt(1)
  expect(first.content.noChange).toBe(false)
  // A changed digest stores the whole entries, values included.
  expect(first.content.bottlenecks).toEqual(assessStageBottlenecks(elapsedValue(entries, taskCount)))
  expect(first.content.bottlenecks[0]).toMatchObject({ rule: 'intentional-wait', hours: 10, tasks: 3, share: 1, insufficient: true })
  // Hours and task count change, rule and sufficiency do not: stored as no change, empty lists, the first's id.
  entries = { dependency: 50 }
  taskCount = 7
  const second = digestAt(2)
  expect(second.content).toMatchObject({ noChange: true, recommendations: [], bottlenecks: [], experiments: [], unchangedFrom: first.id, evidenceHash: first.content.evidenceHash })
  // Sufficiency changes the hash.
  taskCount = 12
  const third = digestAt(3)
  expect(third.content.noChange).toBe(false)
  expect(third.content.evidenceHash).not.toBe(first.content.evidenceHash)
  // A new rule changes it.
  entries = { dependency: 50, execution: 60 }
  const fourth = digestAt(4)
  expect(fourth.content.noChange).toBe(false)
  expect(fourth.content.bottlenecks.map(b => b.rule)).toEqual(['intentional-wait', 'execution'])
  // The experiment part: a recorded experiment changes the hash with bottlenecks fixed.
  workflow.experiments.command(TEAM, { action: 'record', commandId: 'cmd-1', definition: {
    title: 'X', kind: 'compaction', hypothesis: 'h', baseline: { label: 'a', settings: { autoCompactWindow: 200000 } },
    treatment: { label: 'b', settings: { autoCompactWindow: 150000 } }, scope: { groups: ['devs'] }, guardrails: {}, stopping: {},
  } } as never)
  const fifth = digestAt(5)
  expect(fifth.content.noChange).toBe(false)
  expect(fifth.content.experiments).toHaveLength(1)
  expect(fifth.content.bottlenecks).toEqual(fourth.content.bottlenecks)
  // The view renders rule and sufficiency only (src/client/components/team/metrics/SystemDigests.tsx).
  const view = fs.readFileSync('src/client/components/team/metrics/SystemDigests.tsx', 'utf8')
  expect(view).toContain("content.bottlenecks.map(b => `${b.rule}${b.insufficient ? ' (insufficient sample)' : ''}`)")
  w.close()
})

test('1.1(i): a turn usage row carries its task id and end time into the metrics read', () => {
  const w = world()
  const t = w.task('t', E - DAY)
  new ChatTurnUsageStore(w.db.db, () => E).record({ sessionId: 'dev', turnId: 'turn-1', teamId: TEAM, groupId: 'devs', profileId: 'p', model: null,
    taskId: t.id, startId: null, ok: true, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 }, numTurns: 1, endedAt: at(E - HOUR) })
  const usage = loadMetricsInputs(w.db.db, TEAM, E - 2 * DAY, E).usage
  expect(usage.map(u => [u.taskId, u.endedAt])).toEqual([[t.id, at(E - HOUR)]])
  w.close()
})
