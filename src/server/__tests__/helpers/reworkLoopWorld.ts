// A production-path world for rework-loop-metrics (tasks.md preamble): tasks,
// status changes, assignments with their instruction mail, mailbox
// transitions, results, findings, and turn ends are written by the real
// stores into a `freshTestDatabase` at fixed instants — the mailbox's own
// transitions stamp `nowIso()`, so each write runs under `setSystemTime` —
// and windows are read through `loadMetricsInputs` and `computeMetrics`.
// Times are ISO strings or epoch ms; `at('09:00')` is that time on DAY0.
import { setSystemTime } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MetricWindow, ProcessMetrics } from '../../../shared/processMetrics'
import type { TaskHandoffKind, TaskStatus, TeamTask } from '../../../shared/teamTasks'
import type { SessionDatabase } from '../../db'
import { ChatTurnUsageStore } from '../../chat/chatTurnUsageStore'
import { computeMetrics } from '../../metrics/computeMetrics'
import { loadMetricsInputs, type MetricsInputs } from '../../metrics/metricsQuery'
import { WINDOW_MS } from '../../../shared/processMetrics'
import { AssignmentStore } from '../../team/assignmentStore'
import { MailboxStore } from '../../team/mailboxStore'
import { TaskFindingService } from '../../team/TaskFindingService'
import { TaskStore } from '../../team/taskStore'
import { freshTestDatabase } from './testDatabase'

export const TEAM = '/repo/.git'
export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR
export const DAY0 = '2026-11-02'
const human = { kind: 'human' as const, sessionId: null }

/** Epoch ms of `hh:mm` on DAY0 (or a full ISO string / ms passed through). */
export function ms(time: string | number): number {
  if (typeof time === 'number') return time
  return /^\d\d:\d\d$/.test(time) ? Date.parse(`${DAY0}T${time}:00.000Z`) : Date.parse(time)
}
export const iso = (time: string | number) => new Date(ms(time)).toISOString()

let roots: string[] = []
/** Remove every world directory created so far (call from afterAll). */
export function removeWorlds() {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
  roots = []
}

export class ReworkWorld {
  readonly db: SessionDatabase
  readonly mail: MailboxStore
  readonly assignments: AssignmentStore
  readonly tasks: TaskStore
  readonly findings: TaskFindingService
  readonly usage: ChatTurnUsageStore
  private turns = 0

  constructor() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-rework-world-'))
    roots.push(root)
    this.db = freshTestDatabase(path.join(root, 'kawai.db'))
    this.mail = new MailboxStore(this.db.db)
    this.assignments = new AssignmentStore(this.db.db, this.mail)
    this.tasks = new TaskStore(this.db.db, this.mail, this.assignments)
    this.findings = new TaskFindingService(this.tasks)
    this.usage = new ChatTurnUsageStore(this.db.db, () => ms('00:00'))
  }

  /** Run `write` with the system clock at `time` (the mailbox stamps its own transitions). */
  at<T>(time: string | number, write: () => T): T {
    setSystemTime(new Date(ms(time)))
    try { return write() } finally { setSystemTime() }
  }

  task(created: string | number, title = 'task'): TeamTask {
    return this.tasks.create({ teamId: TEAM, title, direction: 'd', creator: human }, iso(created))
  }

  status(taskId: string, status: TaskStatus, time: string | number): void {
    this.at(time, () => this.tasks.setStatus(taskId, status, undefined, undefined, iso(time)))
  }

  /**
   * An assignment with its instruction mail, both written at `time` (`sent` event at `time`); `overLimit` sends past the
   * hop limit, so the send itself is the dead-letter; `noMessage` records an assignment that names no instruction.
   */
  dispatch(taskId: string, time: string | number, kind: TaskHandoffKind | null = null, resultId: string | null = null,
    options: { overLimit?: boolean; noMessage?: boolean } = {}): { id: string; messageId: string } {
    return this.at(time, () => {
      const message = this.mail.enqueue({ teamId: TEAM, toKind: 'group', toId: 'devs', fromSession: null, fromGroup: null, originPath: '/repo',
        body: 'instruction', taskId, ...(options.overLimit ? { hopLimit: 0 } : {}) }, iso(time))
      const outcome = this.assignments.insert({ teamId: TEAM, taskId, requestKey: `k-${message.id}`, targetKind: 'group', targetId: 'devs',
        role: 'devs', instruction: 'i', creator: human, messageId: options.noMessage ? null : message.id,
        ...(kind ? { handoff: { kind, resultId: resultId ?? '', expectedResponse: null } } : {}) }, iso(time))
      return { id: outcome.assignment.id, messageId: message.id }
    })
  }

  claim(messageId: string, time: string | number, session = 'dev') { this.at(time, () => this.mail.claim(messageId, session, iso(time))) }
  deliver(messageId: string, time: string | number) { this.at(time, () => this.mail.markDelivered(messageId, iso(time))) }
  push(messageId: string, time: string | number) { this.at(time, () => this.mail.markPushed(messageId, iso(time))) }
  /** Claim and delivery at the same instant (the fixtures' "delivered at its claim"). */
  claimDeliver(messageId: string, time: string | number, session = 'dev') { this.claim(messageId, time, session); this.deliver(messageId, time) }
  requeue(messageId: string, time: string | number) { this.at(time, () => this.mail.requeue(messageId)) }
  release(messageId: string, time: string | number) { this.at(time, () => this.mail.release(messageId, 'devs')) }
  park(messageId: string, time: string | number) { this.at(time, () => this.mail.park(messageId, '2099-01-01T00:00:00.000Z', `resume-${messageId}`)) }
  unpark(messageId: string, time: string | number) { this.at(time, () => this.mail.unpark(messageId)) }
  holdUncertain(messageId: string, time: string | number) { this.at(time, () => this.mail.holdUncertain(messageId, 'lost')) }
  retry(messageId: string, time: string | number) { this.at(time, () => this.mail.retry(messageId)) }
  forward(messageId: string, time: string | number) { this.at(time, () => this.mail.markForwarded(messageId, 'next')) }
  cancel(messageId: string, time: string | number) { this.at(time, () => this.mail.cancel(messageId, { kind: 'human' })) }
  /** The store's own dead-letter: of a delivered (or uncertain) message, else of an undelivered one; the claimant is kept. */
  deadLetter(messageId: string, time: string | number) {
    this.at(time, () => {
      const state = this.mail.get(messageId)!.state
      return state === 'delivered' || state === 'uncertain' ? this.mail.deadLetterDelivered(messageId, 'context-exhausted') : this.mail.deadLetter(messageId, 'gone')
    })
  }

  result(taskId: string, time: string | number, session = 'dev', revision = 1) {
    return this.tasks.results.insert({ teamId: TEAM, taskId, summary: 's', commit: 'c', diff: null, worktree: null, tests: [], limitations: null,
      taskRevision: revision, submittedBy: { kind: 'agent', sessionId: session } }, iso(time))
  }

  /** A text findings row answering `handoffId` (the review's semantic stop). */
  textFindings(taskId: string, resultId: string, handoffId: string | null, time: string | number, verdict: 'pass' | 'fail' = 'fail', session = 'rev') {
    return this.tasks.results.insertFindings({ teamId: TEAM, taskId, resultId, handoffId, kind: 'review', verdict, findings: 'f',
      author: { kind: 'agent', sessionId: session } }, iso(time))
  }

  turn(taskId: string | null, ended: string | number, session = 'dev') {
    this.usage.record({ sessionId: session, turnId: `turn-${++this.turns}`, teamId: TEAM, groupId: 'devs', profileId: 'p', model: null, taskId,
      startId: null, ok: true, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 }, numTurns: 1, endedAt: iso(ended) })
  }

  /** Mail about a task that is not its instruction (a reminder), delivered at `time`. */
  reminder(taskId: string, time: string | number) {
    this.at(time, () => {
      const message = this.mail.enqueue({ teamId: TEAM, toKind: 'group', toId: 'devs', fromSession: null, fromGroup: null, originPath: '/repo',
        body: 'reminder', taskId }, iso(time))
      this.mail.claim(message.id, 'dev', iso(time))
      this.mail.markDelivered(message.id, iso(time))
    })
  }

  /** The production load and computation of the window ending at `end`. */
  read(window: MetricWindow, end: string | number): { inputs: MetricsInputs; metrics: ProcessMetrics } {
    const to = ms(end)
    const inputs = loadMetricsInputs(this.db.db, TEAM, to - 2 * WINDOW_MS[window], to)
    return { inputs, metrics: computeMetrics(inputs, window, null, to) }
  }

  /** Delete exactly the named event rows of a message (the tests' only hand edit, for gap fixtures). */
  removeEvents(messageId: string, seqs: number[]) {
    for (const seq of seqs) this.db.db.prepare('DELETE FROM team_message_events WHERE message_id = ? AND seq = ?').run(messageId, seq)
  }

  /** The `seq` of each event of `kind`, in order. */
  seqs(messageId: string, kind: string): number[] {
    return this.mail.eventsFor(messageId).filter(e => e.kind === kind).map(e => e.seq)
  }

  events(messageId: string) {
    return this.mail.eventsFor(messageId).map(e => `${e.seq}:${e.kind}`)
  }

  close() {
    this.assignments.close()
    this.db.close()
  }
}
