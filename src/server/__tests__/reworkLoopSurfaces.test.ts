// rework-loop-metrics task 3.6 (D7, A5): the four loop metrics through the
// Metrics tab's reader and `team_metrics`, as production composes the tools
// (`metricsDrillHarness`: a real MetricsReader and report service called
// through the Claude team MCP server and the Codex dynamic tools). Fixture:
// 120 tasks, each with one result and one counted structured review inside
// the 7d window, so the sessions metrics and the unreviewed share each stand
// on 120 tasks. A report frozen under definition version 2 keeps its values
// and version and has no loop metric; a full read equals the tab's; a compact
// read keeps every number within the 32,000-byte budget and marks the cut
// list with its total; `team_metrics_drill` pages the whole list, live at the
// issuing read's end and from a frozen report.
import { expect, test } from 'bun:test'
import { LOOP_METRIC_IDS, type MetricValue, type ProcessMetrics } from '../../shared/processMetrics'
import { ReportStore } from '../metrics/reportStore'
import { FindingStore } from '../team/findingStore'
import { useMetricsTools, type MetricsToolFixture, type ToolCall } from './metricsDrillHarness'
import { END, TEAM, ago } from './metricsSeed'

const make = useMetricsTools()
const TASKS = 120
const SESSIONS = 'writer_sessions_per_reviewed_task'
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const numerics = ({ id, value, n, insufficient, baseline, approximate, partial, notSliceable, uncited }: MetricValue) =>
  ({ id, value, n, insufficient, baseline, approximate, partial, notSliceable, uncited })
const loopOf = (metrics: ProcessMetrics) => metrics.metrics.filter(metric => LOOP_METRIC_IDS.includes(metric.id))
const taskId = (i: number) => `loop-${String(i).padStart(3, '0')}`

function seedLoop(f: MetricsToolFixture) {
  const findings = new FindingStore(f.seed.db)
  f.seed.db.transaction(() => {
    for (let i = 0; i < TASKS; i++) {
      const id = f.seed.task(taskId(i), 160)
      const result = f.seed.result(id, i % 2 ? 'chat-dev' : 'chat-lead', 30 + (i % 40))
      findings.insertSubmission({ teamId: TEAM, taskId: id, resultId: result, handoffId: null, kind: 'review', verdict: 'pass', notes: 'ok',
        author: { kind: 'agent', sessionId: 'chat-rev' }, counted: true, contractIdentity: 'r1#000000000000', ledgerSeq: 1, items: [] }, ago(29 + (i % 40)))
    }
  })()
}

const REPEAT = 'repeat_finding_share'
const UNREVIEWED = 'unreviewed_result_share'

/** A failing counted review with one accepted finding on clause A1. */
function failing(findings: FindingStore, taskId: string, resultId: string, findingId: string, ledgerSeq: number, hoursAgo: number) {
  findings.insertSubmission({ teamId: TEAM, taskId, resultId, handoffId: null, kind: 'review', verdict: 'fail', notes: 'no',
    author: { kind: 'agent', sessionId: 'chat-rev' }, counted: true, contractIdentity: 'r1#000000000000', ledgerSeq,
    items: [{ findingId, itemKind: 'finding', level: 'P1', clause: 'r1#000000000000 › A1', clauseId: 'A1', evidence: 'src/a.ts:1 wrong',
      impact: 'breaks', reproduction: null, locus: 'src/a.ts', class: 'accepted', reason: null, disposition: null, regressed: false }] }, ago(hoursAgo))
}

/** Three tasks with known loop data: a repeat on `loop-rep`; `loop-rev` and `loop-unk` each replaced unreviewed. */
function seedReplacements(f: MetricsToolFixture) {
  const findings = new FindingStore(f.seed.db)
  const supersede = (id: string, earlier: string, revision: number) =>
    f.seed.db.prepare('UPDATE team_task_results SET supersedes_result_id = ?, task_revision = ? WHERE id = ?').run(earlier, revision, id)
  f.seed.db.transaction(() => {
    const rep = f.seed.task('loop-rep', 60)
    const a = f.seed.result(rep, 'chat-dev', 50)
    failing(findings, rep, a, 'F1', 1, 49)
    const b = f.seed.result(rep, 'chat-dev', 40)
    supersede(b, a, 1)
    failing(findings, rep, b, 'F2', 2, 39)
    for (const [task, revision] of [['loop-rev', 2], ['loop-unk', 1]] as const) {
      const id = f.seed.task(task, 60)
      const first = f.seed.result(id, 'chat-dev', 45)
      supersede(f.seed.result(id, 'chat-dev', 44), first, revision)
      f.seed.db.prepare('UPDATE team_tasks SET revision = ? WHERE id = ?').run(revision, id)
    }
  })()
}

async function walk(call: ToolCall, first: unknown) {
  let outcome = await call('chat-lead', 'team_metrics_drill', first)
  const entries: Array<{ id: string }> = [], totals = new Set<number>()
  for (let pages = 1; ; pages++) {
    if (outcome.error !== null) throw new Error(outcome.error)
    totals.add(outcome.value.total)
    entries.push(...outcome.value.entries)
    if (outcome.value.next === null) break
    if (pages > 10) throw new Error('walk did not end')
    outcome = await call('chat-lead', 'team_metrics_drill', { cursor: outcome.value.next })
  }
  return { ids: entries.map(entry => entry.id), totals: [...totals] }
}

const expectedIds = Array.from({ length: TASKS }, (_, i) => taskId(i))

// @covers: team-process-metrics › Loop metrics follow the quality family's rules › A report frozen before the change
test('a report frozen under definition version 2 keeps its values and version, and carries no loop metric', async () => {
  const f = make()
  try {
    seedLoop(f)
    const now = f.reader.read(TEAM, '7d', null)
    const v2: ProcessMetrics = { ...roundTrip(now), definitionVersion: 2, metrics: roundTrip(now.metrics).filter(m => !LOOP_METRIC_IDS.includes(m.id)) }
    const stored = new ReportStore(f.seed.db).insertReport({ teamId: TEAM, authorSession: 'chat-lead', window: '7d', periodStart: v2.periodStart,
      periodEnd: v2.periodEnd, summary: 'Before the loop metrics.', snapshot: v2, proposals: [] }, new Date(END).toISOString())
    for (const { runtime, call } of f.runtimes) {
      const full = await call('chat-lead', 'process_report_get', { report_id: stored.id, detail: 'full' })
      expect(full.error, runtime).toBeNull()
      expect(full.value.snapshot, runtime).toEqual(v2)
      expect(full.value.snapshot.definitionVersion, runtime).toBe(2)
      const compact = await call('chat-lead', 'process_report_get', { report_id: stored.id })
      expect(compact.value.snapshot.metrics.map((m: MetricValue) => numerics(m)), runtime).toEqual(v2.metrics.map(numerics))
      expect(compact.value.snapshot.metrics.some((m: MetricValue) => LOOP_METRIC_IDS.includes(m.id)), runtime).toBe(false)
    }
    // The live read carries all four.
    expect(loopOf(now).map(m => m.id)).toEqual([...LOOP_METRIC_IDS])
  } finally { f.close() }
})

// @covers: team-process-metrics › Loop metrics follow the quality family's rules › Full detail equals the tab
test('a full team_metrics read in the tab\'s cache period equals the tab on every loop metric, drill and breakdown included', async () => {
  const f = make()
  try {
    seedLoop(f)
    seedReplacements(f)
    // The known data, from the fixture alone: 124 decided results (120 reviewed, loop-rep's two reviewed, one unreviewed
    // after a revision, one with no recorded cause; the two successors pending), and one repeat of one item.
    const decided = TASKS + 4
    const expected = {
      repeat: { value: 1, n: 1, tasks: ['loop-rep'] },
      unreviewed: { value: 2 / decided, n: decided, rows: [['task-revision', 1 / decided, decided], ['unknown', 1 / decided, decided]] },
    }
    const known = (metrics: ProcessMetrics) => {
      const repeat = metrics.metrics.find(m => m.id === REPEAT)!
      const unreviewed = metrics.metrics.find(m => m.id === UNREVIEWED)!
      return {
        repeat: { value: repeat.value, n: repeat.n, tasks: repeat.drill.tasks.map(t => t.id) },
        unreviewed: { value: unreviewed.value, n: unreviewed.n, rows: (unreviewed.breakdown ?? []).map(row => [row.key, row.value, row.n]).sort() },
      }
    }
    for (const { runtime, call } of f.runtimes) {
      const tab = f.reader.read(TEAM, '7d', null)
      const full = await call('chat-lead', 'team_metrics', { window: '7d', detail: 'full' })
      expect(full.error, runtime).toBeNull()
      expect(known(tab), runtime).toEqual(expected)
      expect(known(full.value), runtime).toEqual(expected)
      expect(loopOf(full.value), runtime).toEqual(roundTrip(loopOf(tab)))
      expect(loopOf(tab).find(m => m.id === SESSIONS)!.drill.tasks, runtime).toHaveLength(TASKS + 1)
    }
  } finally { f.close() }
})

// @covers: team-process-metrics › Loop metrics follow the quality family's rules › A compact read of a long drill list
test('a compact read keeps the loop metrics\' numbers, cuts the 120-task list with its total, and stays under 32,000 bytes', async () => {
  const f = make()
  try {
    seedLoop(f)
    for (const { runtime, call } of f.runtimes) {
      const tab = f.reader.read(TEAM, '7d', null)
      const compact = await call('chat-lead', 'team_metrics', { window: '7d' })
      expect(compact.error, runtime).toBeNull()
      const c = compact.value as ProcessMetrics
      expect(bytes(c), runtime).toBeLessThan(32000)
      expect(loopOf(c).map(numerics), runtime).toEqual(roundTrip(loopOf(tab).map(numerics)))
      const sessions = c.metrics.find(m => m.id === SESSIONS)!
      expect(sessions.drill.tasks.length, runtime).toBeLessThan(TASKS)
      expect(sessions.drill.tasksTotal, runtime).toBe(TASKS)
      expect(c.projectionTruncated, runtime).toBe(true)
      expect([sessions.value, sessions.n], runtime).toEqual([1, TASKS])
    }
  } finally { f.close() }
})

// @covers: team-process-metrics › Loop metrics follow the quality family's rules › Paging a loop metric's drill list
test('team_metrics_drill pages all 120 refs once in id order, live at the issuing read\'s end and from a frozen report, in both runtimes', async () => {
  const f = make()
  try {
    seedLoop(f)
    for (const { runtime, call } of f.runtimes) {
      const issuing = await call('chat-lead', 'team_metrics', { window: '7d' })
      const live = await walk(call, { window: '7d', end: issuing.value.periodEnd, metric: SESSIONS, list: 'tasks', limit: 50 })
      expect(live, runtime).toEqual({ ids: expectedIds, totals: [TASKS] })
      const report = await call('chat-lead', 'process_report_submit', { window: '7d', summary: 'Loop metrics.' })
      expect(report.error, runtime).toBeNull()
      const frozen = await walk(call, { report_id: report.value.id, metric: SESSIONS, list: 'tasks', limit: 50 })
      expect(frozen, runtime).toEqual({ ids: expectedIds, totals: [TASKS] })
    }
  } finally { f.close() }
})
