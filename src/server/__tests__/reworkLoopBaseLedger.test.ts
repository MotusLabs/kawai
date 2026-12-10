// @reads: src/server/verification/resultChecks.ts
// Base facts (f), (g), (g2), (h), (j, server side) and (k) of
// rework-loop-metrics task 1.1, pinned against the unchanged code: finding
// items keep a `clause_id` only when they cite a contract clause (advisory
// items included); a replaced counted submission keeps `counted = 1` and gains
// `replaced_by`, and on a task with no plan a counted review can be replaced
// after its result has a successor; two results written in one millisecond
// keep their successor link whatever their ids' order; a result check row
// never stores a failed status and its `recorded` fact is pass, warn or
// unknown; the report reader passes a stored snapshot with an unknown metric
// id and bottleneck rule through; a stored proposal effect naming an unknown
// metric id makes the linked outcome read throw.
import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseContract } from '../../shared/implementationContract'
import type { TeamTask } from '../../shared/teamTasks'
import { MetricsReader } from '../metrics/computeMetrics'
import { ProcessReportService, type ReportCaller } from '../metrics/reportService'
import type { GroupDefinition } from '../team/groupFile'
import { AssignmentStore } from '../team/assignmentStore'
import { MailboxStore } from '../team/mailboxStore'
import { TaskFindingService } from '../team/TaskFindingService'
import { TaskStore } from '../team/taskStore'
import { ResultCheckStore } from '../verification/resultCheckStore'
import { freshTestDatabase } from './helpers/testDatabase'
import { END, HOUR, Seed, TEAM } from './metricsSeed'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-rework-base-ledger-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
let dbs = 0
const CONTRACT = ['## Implementation contract', '### Acceptance', '- A1: Lists tasks', '- A2: Pins revisions', '### Invariants', '- I1: Never twice',
  '### Scope', '- `src/**`', '### Verification', '- V1: check passes', '### Excluded', '- X1: No metrics'].join('\n')
const reviewer = { kind: 'agent' as const, sessionId: 'rev' }

function world() {
  const db = freshTestDatabase(path.join(root, `db-${++dbs}`, 'kawai.db'))
  const mail = new MailboxStore(db.db)
  const store = new TaskStore(db.db, mail, new AssignmentStore(db.db, mail))
  const findings = new TaskFindingService(store)
  const task = (contract: boolean) => store.create({ teamId: 'team', title: 'T', direction: 'd', creator: { kind: 'human', sessionId: null },
    contract: contract ? parseContract(CONTRACT).contract : null })
  const result = (taskId: string, session = 'dev', now?: string) => store.results.insert({ teamId: 'team', taskId, summary: 's', commit: 'c', diff: null,
    worktree: null, tests: [], limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: session } }, now)
  const review = (task: TeamTask, resultId: string, items: Array<{ level: 'P1' | 'P2'; clause: string }>,
    dispositions: Array<{ id: string; disposition: 'still-open' | 'resolved'; evidence?: string }> = []) => findings.submit({
    teamId: 'team', task: store.get(task.id)!, result: store.results.get(resultId)!, author: reviewer, handoffId: null, counted: true,
    submission: { kind: 'review', findings: items.map((i, n) => ({ ...i, evidence: `src/a.ts:${n + 1} wrong`, impact: 'breaks' })), dispositions },
  })
  return { db, store, task, result, review }
}

test('1.1(f): an item on a task without a contract has a null clause_id; an advisory item in a failing submission keeps its clause_id', () => {
  const w = world()
  const bare = w.task(false)
  const r1 = w.result(bare.id)
  const outcome = w.review(bare, r1.id, [{ level: 'P1', clause: w.store.get(bare.id)!.identity! }])
  expect(outcome.verdict).toBe('fail')
  expect(w.db.db.prepare('SELECT class, clause, clause_id FROM team_task_finding_items WHERE submission_id = ?').all(outcome.findings.id))
    .toEqual([{ class: 'accepted', clause: w.store.get(bare.id)!.identity!, clause_id: null }])
  const contracted = w.task(true)
  const r2 = w.result(contracted.id)
  const identity = w.store.get(contracted.id)!.identity!
  const mixed = w.review(contracted, r2.id, [{ level: 'P1', clause: `${identity} › A2` }, { level: 'P2', clause: `${identity} › A1` }])
  expect(mixed.verdict).toBe('fail')
  expect(w.db.db.prepare('SELECT class, clause_id FROM team_task_finding_items WHERE submission_id = ? ORDER BY position').all(mixed.findings.id))
    .toEqual([{ class: 'accepted', clause_id: 'A2' }, { class: 'advisory', clause_id: 'A1' }])
  w.db.close()
})

test('1.1(g): a replaced counted submission keeps counted = 1 and gains replaced_by, also after its result has a successor', () => {
  const w = world()
  const task = w.task(true)
  const identity = w.store.get(task.id)!.identity!
  const x = w.result(task.id)
  const q1 = w.review(task, x.id, [{ level: 'P1', clause: `${identity} › A1` }])
  const s = w.result(task.id)
  expect(s.supersedesResultId).toBe(x.id)
  expect(w.store.get(task.id)!.planId).toBeNull()
  const q2 = w.review(task, x.id, [{ level: 'P1', clause: `${identity} › A2` }])
  expect(q2.replaced).toBe(q1.findings.id)
  const rows = w.db.db.prepare('SELECT id, structured, counted, replaced_by, ledger_seq FROM team_task_findings WHERE task_id = ? ORDER BY ledger_seq').all(task.id)
  expect(rows).toEqual([
    { id: q1.findings.id, structured: 1, counted: 1, replaced_by: q2.findings.id, ledger_seq: 1 },
    { id: q2.findings.id, structured: 1, counted: 1, replaced_by: null, ledger_seq: 2 },
  ])
  expect(w.store.findings.countedSubmissionsEver(task.id).map(e => e.id)).toEqual([q1.findings.id, q2.findings.id])
  // Once the successor has a counted review, X's findings are final.
  w.review(task, s.id, [], [{ id: 'F2', disposition: 'still-open', evidence: 'src/a.ts:1 still wrong' }])
  expect(() => w.review(task, x.id, [{ level: 'P1', clause: `${identity} › A1` }])).toThrow('a review of a newer result already counts')
  w.db.close()
})

test('1.1(g2): two results written in one millisecond keep their successor link whatever their ids\' order', () => {
  const w = world()
  const instant = '2026-11-20T10:00:00.000Z'
  const orders = new Set<string>()
  for (let i = 0; i < 40 && orders.size < 2; i++) {
    const task = w.task(false)
    const x = w.result(task.id, 'a', instant)
    const s = w.result(task.id, 'b', instant)
    expect([x.createdAt, s.createdAt]).toEqual([instant, instant])
    expect(s.supersedesResultId).toBe(x.id)
    expect(w.store.results.outstanding(task.id)!.id).toBe(s.id)
    orders.add(s.id < x.id ? 'successor-first' : 'predecessor-first')
  }
  expect([...orders].sort()).toEqual(['predecessor-first', 'successor-first'])
  w.db.close()
})

test('1.1(h): a result check row has no failed status, and its recorded fact is pass, warn, or unknown', () => {
  const w = world()
  const task = w.task(false)
  const r = w.result(task.id)
  const checks = new ResultCheckStore(w.db.db)
  const { check } = checks.insertPending({ teamId: 'team', taskId: task.id, resultId: r.id, trigger: 'submit', requestedBy: { kind: 'human', sessionId: null } })
  expect(() => w.db.db.prepare("UPDATE team_task_result_checks SET status = 'failed' WHERE id = ?").run(check.id)).toThrow('CHECK constraint failed')
  expect(() => w.db.db.prepare("UPDATE team_task_result_checks SET status = 'fail' WHERE id = ?").run(check.id)).toThrow('CHECK constraint failed')
  // The recorded fact's type admits every fact status (`fail` included), but its one producer writes only these.
  const source = fs.readFileSync('src/server/verification/resultChecks.ts', 'utf8')
  const body = source.slice(source.indexOf('async function readRecorded('), source.indexOf('\n}\n', source.indexOf('async function readRecorded(')))
  expect([...new Set([...body.matchAll(/status: '([a-z]+)'/g)].map(m => m[1]))].sort()).toEqual(['pass', 'unknown', 'warn'])
  expect(source.match(/recorded: \{ status: '([a-z]+)'/g)).toEqual(["recorded: { status: 'unknown'"])
  w.db.close()
})

const lead: ReportCaller = {
  teamId: TEAM, sessionId: 'chat-lead', group: { id: 'lead', canReportProcess: true } as GroupDefinition, groupIds: new Set(['reviewers']),
}

/** A 7d report with one accepted proposal expecting first-pass yield up, linked to a reviewers version change. */
function linkedReport() {
  const s = new Seed()
  s.start('chat-r1', 200, { group: 'reviewers', groupFileHash: 'h-a' })
  let now = END - 100 * HOUR
  const reports = new ProcessReportService(s.db, new MetricsReader(s.db, () => now), { now: () => now })
  const report = reports.submit(lead, { window: '7d', summary: 'S.', proposals: [
    { kind: 'change', target_kind: 'group', target: 'reviewers', edit: 'E.', rationale: 'R.', expected: [{ metric: 'first_pass_yield', direction: 'up' }] },
  ] })
  const proposal = report.proposals[0]!.id
  reports.decide(TEAM, { proposalId: proposal, decision: 'accepted', commandId: 'd' })
  s.start('chat-r2', 48, { id: 'rev-b', group: 'reviewers', groupFileHash: 'h-b' })
  now = END
  reports.linkByHuman(TEAM, { proposalId: proposal, changeStartId: 'rev-b', commandId: 'l' })
  return { s, reports, report: report.id, proposal }
}

test('1.1(j): the report reader returns a stored snapshot holding an unknown metric id and an unknown bottleneck rule', () => {
  const { s, reports, report } = linkedReport()
  const row = s.db.prepare('SELECT snapshot FROM process_reports WHERE id = ?').get(report) as { snapshot: string }
  const snapshot = JSON.parse(row.snapshot)
  snapshot.definitionVersion = 3
  snapshot.metrics.push({ ...snapshot.metrics[0], id: 'future_loop_metric', value: 0.4 })
  snapshot.bottlenecks = [{ rule: 'future-rule', causes: ['fix'], share: 0.6, hours: 6, tasks: 12, insufficient: false, advice: 'a', fasterModel: 'none', form: 'x' }]
  s.db.prepare('UPDATE process_reports SET snapshot = ? WHERE id = ?').run(JSON.stringify(snapshot), report)
  const read = reports.report(TEAM, report)!
  expect(read.snapshot.metrics.at(-1)).toMatchObject({ id: 'future_loop_metric', value: 0.4 })
  expect(read.snapshot.bottlenecks).toEqual(snapshot.bottlenecks)
  expect(read.snapshot.definitionVersion).toBe(3)
  expect(reports.list(TEAM).reports.map(r => r.id)).toContain(report)
  s.db.close()
})

test('1.1(k): a stored proposal effect naming an unknown metric id makes the linked outcome read throw', () => {
  const { s, reports, report, proposal } = linkedReport()
  // Control: the effect on a known id reads.
  expect(reports.report(TEAM, report)!.proposals[0]!.outcome!.map(o => o.metric)).toEqual(['first_pass_yield'])
  s.db.prepare('UPDATE process_proposals SET expected = ? WHERE id = ?').run(JSON.stringify([{ metric: 'future_loop_metric', direction: 'down' }]), proposal)
  expect(() => reports.report(TEAM, report)).toThrow(TypeError)
  expect(() => reports.list(TEAM)).toThrow(TypeError)
  s.db.close()
})
