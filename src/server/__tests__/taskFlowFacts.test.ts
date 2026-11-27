// Tables R, ST, and S of team-workspace-redesign/design.md (D4, D5): rework
// rounds counted from the real result and finding stores' effective
// verdicts (R1–R7), the stage clock replayed from recorded boundaries
// (ST1–ST3, through the pure replay and through the real stores), and the
// rework-stuck source's raise rule (S1–S10).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SessionDatabase } from '../db'
import { MailboxStore } from '../team/mailboxStore'
import { TaskStore } from '../team/taskStore'
import { AssignmentStore } from '../team/assignmentStore'
import { taskFlow } from '../team/workspaceFlow'
import { stageSinceOf, type FlowFacts } from '../team/taskFlowFacts'
import { reworkStuckItems, type ReworkStuckFact } from '../team/reworkStuck'
import { ReworkStore } from '../team/reworkStore'
import type { TeamTaskStage } from '../../shared/teamWorkspace'
import type { LedgerItem } from '../../shared/findingsLedger'
import { freshTestDatabase } from './helpers/testDatabase'

let dir: string
let db: SessionDatabase
let store: TaskStore
let mail: MailboxStore
let assignments: AssignmentStore

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-task-flow-'))
  db = freshTestDatabase(path.join(dir, 'db.sqlite'))
  mail = new MailboxStore(db.db)
  assignments = new AssignmentStore(db.db, mail)
  store = new TaskStore(db.db, mail, assignments)
})
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const dev = { kind: 'agent' as const, sessionId: 'dev-1' }
const createTask = () => store.create({ teamId: 'team', title: 'Export', direction: 'CSV', creator: { kind: 'human', sessionId: null } }, '2026-10-14T00:00:00.000Z')
const submit = (taskId: string, at: string) => store.results.insert({ teamId: 'team', taskId, summary: 's', commit: null, diff: null,
  worktree: null, tests: [], limitations: null, taskRevision: 1, submittedBy: dev }, at)
const findings = (taskId: string, resultId: string, verdict: 'pass' | 'fail', at: string, kind: 'review' | 'qa' = 'review') =>
  store.results.insertFindings({ teamId: 'team', taskId, resultId, handoffId: null, kind, verdict, findings: verdict,
    author: { kind: 'agent', sessionId: 'reviewer' } }, at)
const flowOf = (taskId: string) => taskFlow(store, 'team', store.list('team').filter(row => row.id === taskId)).fields.get(taskId)!

describe('R — reworkRounds over the real stores', () => {
  type Step = ['result'] | ['findings', number, 'pass' | 'fail', ('review' | 'qa')?]
  const ROWS: Array<[id: string, steps: Step[], rounds: number]> = [
    ['R1', [], 0],
    ['R2', [['result'], ['findings', 0, 'fail']], 1],
    ['R3', [['result'], ['findings', 0, 'fail'], ['result'], ['findings', 1, 'fail'], ['result'], ['findings', 2, 'pass']], 2],
    ['R4', [['result'], ['findings', 0, 'fail'], ['findings', 0, 'pass']], 0],
    ['R5', [['result'], ['result'], ['findings', 1, 'fail']], 1],
    ['R6', [['result'], ['findings', 0, 'fail', 'review'], ['findings', 0, 'pass', 'qa']], 0],
    ['R7', [['result'], ['findings', 0, 'fail'], ['findings', 0, 'fail']], 1],
  ]
  const check = (id: string) => {
    const [, steps, rounds] = ROWS.find(row => row[0] === id)!
    const task = createTask()
    const results: string[] = []
    steps.forEach((step, index) => {
      const at = new Date(Date.UTC(2026, 9, 14, 1, index)).toISOString()
      if (step[0] === 'result') results.push(submit(task.id, at).id)
      else findings(task.id, results[step[1]]!, step[2], at, step[3])
    })
    expect([id, flowOf(task.id).reworkRounds]).toEqual([id, rounds])
  }
  test('R1: a task with no results has 0 rework rounds', () => check('R1'))
  test('R2: one failed result is 1 rework round', () => check('R2'))
  // @covers: team-workspace › Task rows report time in stage and rework rounds › Two failed results and a passing one
  test('R3: two failed results and a passing third are 2 rework rounds', () => check('R3'))
  // @covers: team-workspace › Task rows report time in stage and rework rounds › Re-review that passes does not count
  test('R4: a failed result re-reviewed to pass is 0 rework rounds', () => check('R4'))
  test('R5: a result with no findings, then a failed one, is 1 rework round', () => check('R5'))
  test('R6: a review fail then a QA pass on one result is 0 rework rounds', () => check('R6'))
  test('R7: one result failed twice is 1 rework round', () => check('R7'))
  test('every R row has its own test', () => { expect(ROWS.map(row => row[0])).toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7']) })

  // Lead decision-d571d2ff: rounds read the newest stored record, not the
  // ledger-folded `reviewVerdict`, which skips an uncounted structured row.
  test('R8: an uncounted structured failing record still counts as a round (newest stored record, not reviewVerdict)', () => {
    const task = createTask()
    const result = submit(task.id, '2026-10-14T01:00:00.000Z')
    const record = findings(task.id, result.id, 'fail', '2026-10-14T02:00:00.000Z')
    db.db.prepare('UPDATE team_task_findings SET structured = 1, counted = 0 WHERE id = ?').run(record.id)
    expect(store.results.reviewVerdict(task.id, result.id)).toBeNull()
    expect(flowOf(task.id).reworkRounds).toBe(1)
  })
})

describe('ST — the stage clock', () => {
  const base: FlowFacts = { createdAt: '2026-10-14T00:00:00.000Z', statusEvents: [], assignments: [], results: [], findings: [] }
  test('ST1: an unstarted task\'s stage started at creation (pure and through the real stores)', () => {
    expect(stageSinceOf(base, 'unstarted')).toBe('2026-10-14T00:00:00.000Z')
    const task = createTask()
    expect(flowOf(task.id).stageSince).toBe(task.createdAt)
  })

  // @covers: team-workspace › Task rows report time in stage and rework rounds › Unchanged stage keeps its oldest wait
  test('ST2–ST3: a review handoff starts the clock; a claim or failing finding inside the stage leaves it', () => {
    const review = { createdAt: '2026-10-14T03:00:00.000Z', claimedAt: null, supersededAt: null, handoffKind: 'review' as const }
    const facts: FlowFacts = {
      ...base,
      assignments: [{ createdAt: '2026-10-14T01:00:00.000Z', claimedAt: '2026-10-14T01:30:00.000Z', supersededAt: '2026-10-14T03:00:00.000Z', handoffKind: null }, review],
      results: [{ id: 'r1', createdAt: '2026-10-14T02:00:00.000Z', acceptedAt: null }],
    }
    expect(stageSinceOf(facts, 'in-review')).toBe('2026-10-14T03:00:00.000Z')
    // ST3: the reviewer claims, then records failing findings — still in review.
    const later: FlowFacts = {
      ...facts,
      assignments: [facts.assignments[0]!, { ...review, claimedAt: '2026-10-14T04:00:00.000Z' }],
      findings: [{ resultId: 'r1', createdAt: '2026-10-14T05:00:00.000Z', verdict: 'fail' }],
    }
    expect(stageSinceOf(later, 'in-review')).toBe('2026-10-14T03:00:00.000Z')
    // The implementation run before it had its own clock.
    expect(stageSinceOf({ ...facts, assignments: [{ ...facts.assignments[0]!, supersededAt: null }], results: [] }, 'implementing'))
      .toBe('2026-10-14T01:30:00.000Z')
  })

  test('a stage the replay cannot reach falls back to the newest boundary; a closed task carries its closing time', () => {
    expect(stageSinceOf({ ...base, results: [{ id: 'r1', createdAt: '2026-10-14T02:00:00.000Z', acceptedAt: null }] }, 'implementing'))
      .toBe('2026-10-14T02:00:00.000Z')
    expect(stageSinceOf({ ...base, statusEvents: [{ to: 'active', at: '2026-10-14T01:00:00.000Z' }, { to: 'done', at: '2026-10-14T06:00:00.000Z' }] }, null))
      .toBe('2026-10-14T06:00:00.000Z')
  })

  // The Sol advisory (note-3c3455ae): a dispute decision can flip the effective
  // verdict with no new findings record; its ledger event is a boundary.
  test('a ledger event that flips the effective verdict bounds the fallback clock', () => {
    const facts: FlowFacts = { ...base, results: [{ id: 'r1', createdAt: '2026-10-14T01:00:00.000Z', acceptedAt: null }] }
    expect(stageSinceOf({ ...facts, ledgerEvents: ['2026-10-14T03:00:00.000Z'] }, 'fixes-requested')).toBe('2026-10-14T03:00:00.000Z')
    expect(stageSinceOf(facts, 'fixes-requested')).toBe('2026-10-14T01:00:00.000Z')
  })

  // The Sol advisory's D4 counterexample (note-3c3455ae): a queued review
  // handoff masks failing findings until its mail is cancelled; the clock
  // starts at the cancellation, and a later finding in the same stage keeps it.
  test('a cancelled queued review handoff ends review at its cancellation, not at its last write or a later finding (real stores)', () => {
    const task = createTask()
    const result = submit(task.id, '2026-10-14T01:00:00.000Z')
    const message = mail.enqueue({ teamId: 'team', toKind: 'group', toId: 'reviewers', fromKind: 'human', fromSession: null, fromGroup: null,
      originPath: '/repo', body: 'review it', taskId: task.id }, '2026-10-14T02:00:00.000Z')
    assignments.insert({ teamId: 'team', taskId: task.id, requestKey: 'review-1', targetKind: 'group', targetId: 'reviewers', role: 'reviewers',
      instruction: 'review it', creator: { kind: 'human', sessionId: null }, messageId: message.id,
      handoff: { kind: 'review', resultId: result.id, expectedResponse: null } }, '2026-10-14T02:00:00.000Z')
    findings(task.id, result.id, 'fail', '2026-10-14T03:00:00.000Z')
    expect(flowOf(task.id).stageSince).toBe('2026-10-14T02:00:00.000Z')
    expect(mail.cancel(message.id, { kind: 'human' }, 'not now')).toBe(true)
    const cancelledAt = mail.eventsFor(message.id).at(-1)!.createdAt
    const later = new Date(Date.parse(cancelledAt) + 3_600_000).toISOString()
    findings(task.id, result.id, 'fail', later)
    // The assignment row's own update time moves too; the clock must not follow it.
    db.db.prepare('UPDATE team_task_assignments SET updated_at = ? WHERE task_id = ?').run(later, task.id)
    expect(store.list('team').find(row => row.id === task.id)!.assignment).toBeNull()
    expect(flowOf(task.id).stageSince).toBe(cancelledAt)
  })

  // The Sol advisory's G3 reproductions (note-b102f952): each boundary reads
  // the newest result by then and its effective verdict as of then, as the
  // live store does — findings on a superseded result, an uncounted
  // structured row, and a row replaced later never move the clock.
  test('ST4: a later failing finding on a superseded result leaves the successor\'s acceptance clock (real stores)', () => {
    const task = createTask()
    const first = submit(task.id, '2026-10-14T01:00:00.000Z')
    findings(task.id, first.id, 'fail', '2026-10-14T02:00:00.000Z')
    const second = submit(task.id, '2026-10-14T03:00:00.000Z')
    findings(task.id, first.id, 'fail', '2026-10-14T04:00:00.000Z')
    expect(store.list('team').find(row => row.id === task.id)!.outstandingResult).toMatchObject({ id: second.id, reviewVerdict: null })
    expect(flowOf(task.id).stageSince).toBe('2026-10-14T03:00:00.000Z')
  })

  test('ST5: an uncounted structured fail leaves the acceptance clock unchanged (real stores)', () => {
    const task = createTask()
    const result = submit(task.id, '2026-10-14T01:00:00.000Z')
    const row = findings(task.id, result.id, 'fail', '2026-10-14T02:00:00.000Z')
    db.db.prepare('UPDATE team_task_findings SET structured = 1, counted = 0 WHERE id = ?').run(row.id)
    expect(store.list('team').find(entry => entry.id === task.id)!.outstandingResult).toMatchObject({ id: result.id, reviewVerdict: null })
    expect(flowOf(task.id).stageSince).toBe('2026-10-14T01:00:00.000Z')
  })

  test('ST6: a blocking structured row replaced later fails until its replacement, whose time starts the new run (real stores)', () => {
    const task = createTask()
    const result = submit(task.id, '2026-10-14T01:00:00.000Z')
    const structured = (verdict: 'pass' | 'fail', ledgerSeq: number, items: LedgerItem[], at: string) => store.findings.insertSubmission({
      teamId: 'team', taskId: task.id, resultId: result.id, handoffId: null, kind: 'review', verdict, notes: verdict,
      author: { kind: 'agent', sessionId: 'reviewer' }, counted: true, contractIdentity: 'r1#c', ledgerSeq, items }, at)
    const blocking: LedgerItem = { findingId: 'F1', itemKind: 'finding', level: 'P1', clause: null, clauseId: null, evidence: 'e',
      impact: 'i', reproduction: 'r', locus: 'src/a.ts:1', class: 'accepted', reason: null, disposition: null, regressed: false }
    const failing = structured('fail', 1, [blocking], '2026-10-14T02:00:00.000Z')
    expect(flowOf(task.id).stageSince).toBe('2026-10-14T02:00:00.000Z')
    const replacing = structured('pass', 2, [], '2026-10-14T03:00:00.000Z')
    store.findings.markReplaced(failing, replacing)
    expect(store.list('team').find(entry => entry.id === task.id)!.outstandingResult).toMatchObject({ reviewVerdict: 'pass' })
    expect(flowOf(task.id).stageSince).toBe('2026-10-14T03:00:00.000Z')
  })

  test('a failing finding moves an awaiting result to fixes requested and the clock with it (real stores)', () => {
    const task = createTask()
    const result = submit(task.id, '2026-10-14T01:00:00.000Z')
    expect(flowOf(task.id).stageSince).toBe('2026-10-14T01:00:00.000Z')
    findings(task.id, result.id, 'fail', '2026-10-14T02:00:00.000Z')
    expect(flowOf(task.id).stageSince).toBe('2026-10-14T02:00:00.000Z')
    // A comment is not a boundary.
    store.appendJournal(task.id, { kind: 'human', sessionId: null }, 'looked at it', '2026-10-14T03:00:00.000Z')
    expect(flowOf(task.id).stageSince).toBe('2026-10-14T02:00:00.000Z')
  })
})

describe('S — rework-stuck items', () => {
  const ROWS: Array<[id: string, open: boolean, stage: TeamTaskStage | null, rounds: number, threshold: number, ack: number | null, raised: boolean]> = [
    ['S1', true, 'in-review', 3, 3, null, true],
    ['S2', true, 'in-review', 2, 3, null, false],
    ['S3', true, 'fixes-requested', 4, 3, null, true],
    ['S4', true, 'awaiting-acceptance', 5, 3, null, false],
    // A closed task in any stage (the row's `*`): a rework stage and rounds past the threshold still raise nothing.
    ['S5', false, 'in-review', 5, 3, null, false],
    ['S6', true, 'implementing', 3, 3, 3, false],
    ['S7', true, 'implementing', 4, 3, 3, true],
    ['S8', true, 'unstarted', 3, 3, null, false],
    ['S9', true, 'ready-for-qa', 3, 3, null, false],
    ['S10', true, 'in-review', 2, 2, 3, false],
  ]
  // @covers: team-workspace › A task stuck in rework needs the human › Third send-back raises the item
  // @covers: team-workspace › A task stuck in rework needs the human › Normal rework stays quiet
  // @covers: team-workspace › A task stuck in rework needs the human › Letting it continue until the next round
  // @covers: team-workspace › A task stuck in rework needs the human › Convergence clears the item
  // @covers: team-workspace › A task stuck in rework needs the human › Rework acknowledgement survives a lower count
  test('S1–S10: raised exactly when open, in a rework stage, at the threshold, and past every acknowledgement', () => {
    const facts: ReworkStuckFact[] = ROWS.map(([id, open, stage, rounds, threshold, ackedRounds]) =>
      ({ taskId: id, title: `Task ${id}`, open, stage, rounds, threshold, ackedRounds }))
    expect(reworkStuckItems(facts).map(item => item.id)).toEqual(ROWS.filter(row => row[6]).map(row => `rework-stuck:${row[0]}`))
  })

  // @covers: team-workspace › A task stuck in rework needs the human › Stuck actions address the task
  test('a raised item is the human\'s: Make the call, linked to its task', () => {
    const [item] = reworkStuckItems([{ taskId: 't1', title: 'Export', open: true, stage: 'in-review', rounds: 3, threshold: 3, ackedRounds: null }])
    expect(item).toEqual({
      id: 'rework-stuck:t1', kind: 'rework-stuck', cause: 'Sent back 3 times (alert at 3): Export',
      owner: { kind: 'human', id: null, label: 'You' }, impact: { taskId: 't1', taskTitle: 'Export' },
      nextAction: 'Make the call', link: { kind: 'task', id: 't1' }, requiresHuman: true,
    })
  })

  test('through the real stores: three failing results raise the row, an ack covers it, a fourth round raises it again', () => {
    const task = createTask()
    for (let round = 0; round < 3; round++) {
      const result = submit(task.id, new Date(Date.UTC(2026, 9, 14, round, 0)).toISOString())
      findings(task.id, result.id, 'fail', new Date(Date.UTC(2026, 9, 14, round, 30)).toISOString())
    }
    expect(flowOf(task.id)).toMatchObject({ reworkRounds: 3, reworkStuck: true })
    const rework = new ReworkStore(db.db)
    rework.record({ teamId: 'team', commandId: 'c1', taskId: task.id, rounds: 3, note: null, response: { ok: true } })
    expect(flowOf(task.id)).toMatchObject({ reworkRounds: 3, reworkStuck: false })
    const fourth = submit(task.id, '2026-10-14T05:00:00.000Z')
    findings(task.id, fourth.id, 'fail', '2026-10-14T05:30:00.000Z')
    expect(flowOf(task.id)).toMatchObject({ reworkRounds: 4, reworkStuck: true })
    // Raising the threshold quiets it.
    rework.setThreshold('team', 5)
    expect(flowOf(task.id)).toMatchObject({ reworkRounds: 4, reworkStuck: false })
  })
})
