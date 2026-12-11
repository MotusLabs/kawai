// A production-path world for the loop metrics (rework-loop-metrics D5, D6):
// a git-backed team whose results and findings go through the real
// TaskResultService (`submit`, `submitFindings`: the manual structured path,
// its ledger counting, replacement and pinning), with the system clock set to
// each write's instant and, where a fixture needs it, the result's random id
// forced (`ids`), so equal-time successors can sort before their
// predecessors. Tasks carry an implementation contract whose clauses A1–A4
// and I1–I2 are cited by id; `bare` tasks have none, so their items cite only
// the revision. Windows are read through `loadMetricsInputs` and
// `computeMetrics`, optionally by slice.
import { setSystemTime, spyOn } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseContract } from '../../../shared/implementationContract'
import { WINDOW_MS, type MetricSlice, type MetricValue, type MetricWindow, type ProcessMetrics } from '../../../shared/processMetrics'
import type { TaskResult, TeamTask } from '../../../shared/teamTasks'
import type { ChatSessionRecord, SessionDatabase } from '../../db'
import { cleanGitEnv } from '../../git/gitCommand'
import { computeMetrics } from '../../metrics/computeMetrics'
import { loadMetricsInputs, type MetricsInputs } from '../../metrics/metricsQuery'
import { ProvenanceRecorder } from '../../metrics/provenanceRecorder'
import { AssignmentStore } from '../../team/assignmentStore'
import { MailboxStore } from '../../team/mailboxStore'
import { TaskResultService } from '../../team/TaskResultService'
import { TaskService } from '../../team/TaskService'
import { TaskStore } from '../../team/taskStore'
import { clearTeamCache, resolveTeam, type TeamIdentity } from '../../team/teamIdentity'
import { freshTestDatabase } from './testDatabase'

export const HOUR = 3_600_000
export const DAY = 24 * HOUR
/** The fixtures' reference instant: windows end here unless a test says otherwise. */
export const END = Date.parse('2026-11-30T00:00:00.000Z')
export const at = (ms: number) => new Date(ms).toISOString()

const CONTRACT = ['## Implementation contract', '### Acceptance', '- A1: One', '- A2: Two', '- A3: Three', '- A4: Four',
  '### Invariants', '- I1: Never', '- I2: Always', '### Scope', '- `src/**`', '### Verification', '- V1: check passes',
  '### Excluded', '- X1: Nothing else'].join('\n')

/** A cited item: its level, clause id (`null` cites the revision alone), and evidence file (its locus; `src/a.ts` by default). */
export type Item = { level: 'P0' | 'P1' | 'P2'; clause: string | null; file?: string }
export type Disposition = { id: string; disposition: 'resolved' | 'still-open' | 'regressed'; evidence?: string }

const roots: string[] = []
export function removeLedgerWorlds() {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
}

function git(args: string[], cwd: string) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
}

/** A version-4 UUID whose first hex digit is `lead`, so forced ids sort as a fixture needs; `n` keeps several apart. */
export const uuidStarting = (lead: string, n = 0) => `${lead}${n.toString(16).padStart(7, '0')}-0000-4000-8000-000000000000`

export class LedgerWorld {
  private constructor(readonly db: SessionDatabase, readonly team: TeamIdentity, readonly store: TaskStore,
    readonly mail: MailboxStore, readonly tasks: TaskService, readonly results: TaskResultService, private readonly repo: string) {}

  /** Record an agent start for `session` at `time` under profile `profile-<session>`, so the profile slice separates writers. */
  start(session: string, time: number): void {
    new ProvenanceRecorder(this.db.db).record({ sessionId: session, teamId: this.team.teamId, groupId: 'devs', profileId: `profile-${session}`,
      model: null, effort: null, cwd: this.repo, groupFile: null, promptAppend: '', mainCheckout: this.repo, worktreeRoot: this.repo, env: {} }, at(time))
  }

  /** Writers `dev-a`, `dev-b`, `dev-c` and reviewers `rev-1`, `rev-2`, `qa-1`; every session belongs to the team's repo. */
  static async create(): Promise<LedgerWorld> {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-loop-world-')))
    roots.push(root)
    const repo = path.join(root, 'repo')
    git(['init', '-q', repo], root)
    git(['-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init'], repo)
    fs.mkdirSync(path.join(repo, '.kawai', 'groups'), { recursive: true })
    for (const id of ['devs', 'reviewers']) fs.writeFileSync(path.join(repo, '.kawai', 'groups', `${id}.md`), `${id}.`)
    clearTeamCache()
    const team = await resolveTeam(repo)
    const record = (sessionId: string, groupId: string): ChatSessionRecord => ({
      sessionId, groupId, projectPath: repo, name: sessionId, sdkSessionId: null, status: 'waiting', createdAt: '', lastActivityAt: '',
    })
    const records = new Map<string, ChatSessionRecord>()
    for (const id of ['dev-a', 'dev-b', 'dev-c']) records.set(id, record(id, 'devs'))
    for (const id of ['rev-1', 'rev-2', 'qa-1']) records.set(id, record(id, 'reviewers'))
    const db = freshTestDatabase(path.join(root, 'kawai.db'))
    const mail = new MailboxStore(db.db)
    const store = new TaskStore(db.db, mail, new AssignmentStore(db.db, mail))
    const tasks = new TaskService(store, { getSession: id => records.get(id) })
    return new LedgerWorld(db, team, store, mail, tasks, new TaskResultService(tasks, { getSession: id => records.get(id) }), repo)
  }

  /** Run `write` with the system clock at `ms`. */
  async at<T>(ms: number, write: () => Promise<T> | T): Promise<T> {
    setSystemTime(new Date(ms))
    try { return await write() } finally { setSystemTime() }
  }

  task(created: number, options: { bare?: boolean; title?: string } = {}): TeamTask {
    return this.store.create({ teamId: this.team.teamId, title: options.title ?? 'task', direction: 'd', creator: { kind: 'human', sessionId: null },
      contract: options.bare ? null : parseContract(CONTRACT).contract }, at(created))
  }

  /** Publish the task's next revision (its contract carries over). */
  revise(taskId: string, time: number): void {
    const outcome = this.store.publish(taskId, { direction: `d at ${time}`, notify: false }, { kind: 'human', sessionId: null }, at(time))
    if (!outcome) throw new Error('publish failed')
  }

  /** A result through the real service; `id` forces its random id. */
  async result(taskId: string, time: number, session = 'dev-a', id?: string): Promise<TaskResult> {
    return this.at(time, async () => {
      const spy = id ? spyOn(crypto, 'randomUUID').mockReturnValueOnce(id as `${string}-${string}-${string}-${string}-${string}`) : null
      try {
        return await this.results.submit({ kind: 'agent', sessionId: session }, taskId, { summary: 's', commit: 'c' })
      } finally { spy?.mockRestore() }
    })
  }

  /** The cited clause text of an item on `result` (its pinned revision's identity). */
  private clauseText(result: TaskResult, clause: string | null): string {
    const identity = this.store.revisions(result.taskId).find(entry => entry.revision === result.taskRevision)!.identity!
    return clause === null ? identity : `${identity} › ${clause}`
  }

  /** A structured submission through the manual findings path (no handoff); returns its stored row id and outcome. */
  async review(taskId: string, resultId: string, time: number, items: Item[], options: {
    session?: string; dispositions?: Disposition[]; kind?: 'review' | 'qa'; uuid?: string
  } = {}) {
    const result = this.store.results.get(resultId)!
    return this.at(time, async () => {
      const spy = options.uuid ? spyOn(crypto, 'randomUUID').mockReturnValueOnce(options.uuid as `${string}-${string}-${string}-${string}-${string}`) : null
      try {
        return await this.results.submitFindings({ kind: 'agent', sessionId: options.session ?? 'rev-1' }, taskId, {
          resultId, kind: options.kind ?? 'review',
          items: items.map((item, n) => ({ level: item.level, clause: this.clauseText(result, item.clause), evidence: `${item.file ?? 'src/a.ts'}:${n + 1} wrong`, impact: 'breaks' })),
          dispositions: (options.dispositions ?? []).map(d => ({ evidence: 'src/a.ts:1 still', ...d })),
        })
      } finally { spy?.mockRestore() }
    })
  }

  /** A QA handoff on `resultId` claimed by `session` (the assignment the next QA submission answers). */
  qaHandoff(taskId: string, resultId: string, time: number, session = 'qa-1'): string {
    setSystemTime(new Date(time))
    try {
      const message = this.mail.enqueue({ teamId: this.team.teamId, toKind: 'group', toId: 'reviewers', fromSession: null, fromGroup: null,
        originPath: this.repo, body: 'qa', taskId }, at(time))
      const outcome = this.store.assignments!.insert({ teamId: this.team.teamId, taskId, requestKey: `qa-${message.id}`, targetKind: 'group',
        targetId: 'reviewers', role: 'reviewers', instruction: 'qa', creator: { kind: 'human', sessionId: null }, messageId: message.id,
        handoff: { kind: 'qa', resultId, expectedResponse: null } }, at(time))
      this.mail.claim(message.id, session, at(time))
      return outcome.assignment.id
    } finally { setSystemTime() }
  }

  /** Drop every recorded successor link of the task (a history written before links were recorded). */
  unlink(taskId: string): void {
    this.db.db.prepare('UPDATE team_task_results SET supersedes_result_id = NULL WHERE task_id = ?').run(taskId)
  }

  /** A text verdict through the same path. */
  async textReview(taskId: string, resultId: string, time: number, verdict: 'pass' | 'fail', session = 'rev-1') {
    return this.at(time, () => this.results.submitFindings({ kind: 'agent', sessionId: session }, taskId, { resultId, kind: 'review', verdict, findings: 'text' }))
  }

  /** The production load and computation of the window ending at `end`. */
  read(window: MetricWindow, end: number, slice: MetricSlice | null = null): { inputs: MetricsInputs; metrics: ProcessMetrics } {
    const inputs = loadMetricsInputs(this.db.db, this.team.teamId, end - 2 * WINDOW_MS[window], end)
    return { inputs, metrics: computeMetrics(inputs, window, slice, end) }
  }

  metric(id: string, window: MetricWindow, end: number, slice: MetricSlice | null = null): MetricValue {
    return this.read(window, end, slice).metrics.metrics.find(metric => metric.id === id)!
  }

  close() {
    this.db.close()
  }
}
