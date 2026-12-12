// Task results and findings (task-results-handoffs design D1/D4/D6). A
// result is one submission: summary, commit or diff reference, worktree,
// claimed tests, limitations, the task revision pinned at submission, and the
// submitter. The task's outstanding result is the newest one nothing
// supersedes — submission sets `supersedes_result_id` to the previous
// outstanding result in its own transaction, so there is never more than one,
// and earlier results stay readable with their findings. Findings bind to the
// exact result examined and never transfer. Needs re-evaluation is derived on
// every read as `task_revision < team_tasks.revision` (task-revision-
// publication D8's row rule): never stored, so nothing can miss an event.
// The store is policy-free; TaskResultService decides who may do what.
import type { ActingParty } from '../../shared/team'
import { actorFromRow, partyFromRow } from './actorRow'
import type { Database } from 'bun:sqlite'
import { compareCoverageMaps, validateCoverageMap, type CoverageMap, type ReviewerCoverageMap } from '../../shared/coverageMaps'
import type { LedgerItem, TaskActor, TaskFindings, TaskResult, TaskTestClaim } from '../../shared/teamTasks'
import { FindingStore, mapItem } from './findingStore'
import { effectiveVerdict, foldLedger } from '../../shared/findingsLedger'

export interface ResultInsert {
  teamId: string
  taskId: string
  summary: string
  commit: string | null
  diff: string | null
  worktree: string | null
  tests: TaskTestClaim[]
  limitations: string | null
  /** The submitter's validated coverage map (independent-verification D5); null when none was given. */
  coverage?: CoverageMap | null
  taskRevision: number
  submittedBy: TaskActor & { kind: 'agent' }
  /** The submitting session's profile id (starter-team-setup D5); null when unknown. */
  submittedByProfile?: string | null
}

/** One distinct author of a task's results, with the profile recorded at submission. */
export interface ResultAuthorRow {
  sessionId: string
  /** The profile snapshotted at submission; null for rows from before the snapshot. */
  profileId: string | null
}

export interface FindingsInsert {
  teamId: string
  taskId: string
  resultId: string
  handoffId: string | null
  kind: TaskFindings['kind']
  verdict: TaskFindings['verdict']
  findings: string
  author: TaskActor & { kind: 'agent' }
}

const nowIso = () => new Date().toISOString()
const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
const actorOf = actorFromRow

function parseTests(value: unknown): TaskTestClaim[] {
  try {
    const parsed: unknown = JSON.parse(String(value ?? '[]'))
    return Array.isArray(parsed)
      ? parsed.filter((row): row is TaskTestClaim => !!row && typeof row.description === 'string' && typeof row.outcome === 'string')
      : []
  } catch {
    // A corrupt list reads as none; the result itself stays readable.
    return []
  }
}

/** A stored map re-validated at read; tolerates and strips extra clause keys from earlier builds (D3), while a corrupt blob reads as no map. */
export function parseCoverage(value: unknown): CoverageMap | null {
  if (value === null || value === undefined) return null
  try {
    return validateCoverageMap(JSON.parse(String(value)), { allowUnknownKeys: true })
  } catch {
    return null
  }
}

export class TaskResultStore {
  constructor(private readonly db: Database) {}

  /** Insert a result, superseding the task's outstanding one in the same transaction (D1). */
  insert(input: ResultInsert, now = nowIso()): TaskResult {
    const id = `result-${crypto.randomUUID()}`
    this.db.transaction(() => {
      const previous = this.outstandingId(input.taskId)
      this.db.prepare(`INSERT INTO team_task_results
        (id, team_id, task_id, summary, commit_ref, diff_ref, worktree, tests, limitations, coverage, task_revision,
         submitted_by_kind, submitted_by_session, submitted_by_profile, supersedes_result_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, input.teamId, input.taskId, input.summary, input.commit, input.diff, input.worktree,
        JSON.stringify(input.tests), input.limitations,
        input.coverage === null || input.coverage === undefined ? null : JSON.stringify(input.coverage), input.taskRevision,
        input.submittedBy.kind, input.submittedBy.sessionId, input.submittedByProfile ?? null, previous, now,
      )
    })()
    return this.get(id)!
  }

  /**
   * Every agent that submitted a result on the task, once per session, with
   * the newest recorded profile (starter-team-setup D5): all rounds count,
   * since a fix round by another model leaves the first author's code.
   */
  authorsOf(taskId: string): ResultAuthorRow[] {
    const rows = this.db.prepare(`SELECT submitted_by_session AS session, submitted_by_profile AS profile
      FROM team_task_results WHERE task_id = ? AND submitted_by_kind = 'agent' ORDER BY created_at, rowid`)
      .all(taskId) as Array<{ session: string; profile: string | null }>
    const bySession = new Map<string, string | null>()
    for (const row of rows) bySession.set(row.session, row.profile ?? bySession.get(row.session) ?? null)
    return [...bySession].map(([sessionId, profileId]) => ({ sessionId, profileId }))
  }

  /** Findings bound to one result (D4). */
  insertFindings(input: FindingsInsert, now = nowIso()): TaskFindings {
    const id = `findings-${crypto.randomUUID()}`
    this.db.prepare(`INSERT INTO team_task_findings
      (id, team_id, task_id, result_id, handoff_id, kind, verdict, findings, author_kind, author_session, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, input.teamId, input.taskId, input.resultId, input.handoffId, input.kind, input.verdict, input.findings,
      input.author.kind, input.author.sessionId, now,
    )
    return this.findingsFor(input.resultId).find(row => row.id === id)!
  }

  /** Mark one result accepted (D5); runs inside the acceptance transaction. */
  markAccepted(resultId: string, actor: ActingParty, now = nowIso()): boolean {
    return this.db.prepare('UPDATE team_task_results SET accepted_by_kind = ?, accepted_by_session = ?, accepted_at = ? WHERE id = ?')
      .run(actor.kind, actor.sessionId, now, resultId).changes === 1
  }

  get(id: string): TaskResult | null {
    const row = this.db.prepare('SELECT * FROM team_task_results WHERE id = ?').get(id) as Record<string, unknown> | null
    return row ? this.map(row) : null
  }

  /**
   * One result of the task with its diff as a byte projection
   * (bounded-task-reads D8): the stored length, whether it is NULL, and the
   * first `diffCap` bytes. `result.diff` is null; the caller previews the bytes.
   * Null when the result is not the task's.
   */
  getWithDiffProjection(taskId: string, id: string, diffCap: number): { result: TaskResult; diffNull: boolean; diffBytes: number; diff: unknown } | null {
    const columns = (this.db.prepare('PRAGMA table_info(team_task_results)').all() as Array<{ name: string }>)
      .map(column => column.name).filter(name => name !== 'diff_ref').map(name => `"${name}"`).join(', ')
    const row = this.db.prepare(`SELECT ${columns}, diff_ref IS NULL AS kawai_diff_null, length(CAST(diff_ref AS BLOB)) AS kawai_diff_bytes,
      substr(CAST(diff_ref AS BLOB), 1, ${diffCap}) AS kawai_diff FROM team_task_results WHERE id = ? AND task_id = ?`)
      .get(id, taskId) as Record<string, unknown> | null
    if (!row) return null
    return {
      result: this.map({ ...row, diff_ref: null }), diffNull: Number(row.kawai_diff_null) === 1,
      diffBytes: Number(row.kawai_diff_bytes ?? 0), diff: row.kawai_diff,
    }
  }

  /** Every result of a task: the outstanding one first, then superseded ones newest first. */
  listByTask(taskId: string): TaskResult[] {
    return (this.db.prepare('SELECT * FROM team_task_results WHERE task_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(taskId) as Record<string, unknown>[]).map(row => this.map(row))
  }

  /** The task's outstanding result: the newest one nothing supersedes. */
  outstanding(taskId: string): TaskResult | null {
    const id = this.outstandingId(taskId)
    return id ? this.get(id) : null
  }

  /** The team's outstanding results submitted at or after `since` (morning summary, D8). */
  outstandingSince(teamId: string, since: string): TaskResult[] {
    return (this.db.prepare(`SELECT * FROM team_task_results r WHERE team_id = ? AND created_at >= ?
      AND NOT EXISTS (SELECT 1 FROM team_task_results s WHERE s.supersedes_result_id = r.id)
      ORDER BY created_at, rowid`).all(teamId, since) as Record<string, unknown>[]).map(row => this.map(row))
  }

  /** Whether the session submitted a result for the task (the finished-turn bucket's test). */
  submittedBy(taskId: string, sessionId: string): boolean {
    return this.db.prepare('SELECT 1 FROM team_task_results WHERE task_id = ? AND submitted_by_kind = ? AND submitted_by_session = ? LIMIT 1')
      .get(taskId, 'agent', sessionId) !== null
  }

  /** A result's effective review verdict (review-findings-ledger D5): the one every reader shows. */
  reviewVerdict(taskId: string, resultId: string): 'pass' | 'fail' | null {
    const ledger = new FindingStore(this.db)
    return effectiveVerdict(this.findingsFor(resultId), () => foldLedger(ledger.countedSubmissions(taskId), ledger.events(taskId)))
  }

  findingsFor(resultId: string): TaskFindings[] {
    return (this.db.prepare('SELECT * FROM team_task_findings WHERE result_id = ? ORDER BY created_at, rowid')
      .all(resultId) as Record<string, unknown>[]).map(row => ({
      id: String(row.id),
      taskId: String(row.task_id),
      resultId: String(row.result_id),
      handoffId: text(row.handoff_id),
      kind: row.kind === 'qa' ? 'qa' : 'review',
      verdict: row.verdict === 'pass' ? 'pass' : 'fail',
      findings: String(row.findings),
      author: actorOf(row.author_kind, row.author_session),
      createdAt: String(row.created_at),
      // review-findings-ledger D3: absent columns (a database before migration 24) read as a text row.
      structured: Number(row.structured ?? 0) === 1,
      counted: Number(row.counted ?? 0) === 1 && row.replaced_by === null,
      contractIdentity: text(row.contract_identity),
      ledgerSeq: row.ledger_seq === null || row.ledger_seq === undefined ? null : Number(row.ledger_seq),
      replacedBy: text(row.replaced_by),
      items: Number(row.structured ?? 0) === 1 ? this.itemsOf(String(row.id)) : [],
    }))
  }

  private itemsOf(submissionId: string): LedgerItem[] {
    return (this.db.prepare('SELECT * FROM team_task_finding_items WHERE submission_id = ? ORDER BY position')
      .all(submissionId) as Record<string, unknown>[]).map(mapItem)
  }

  /** The outstanding result's id: the newest result nothing supersedes; null when none. */
  outstandingId(taskId: string): string | null {
    const row = this.db.prepare(`SELECT id FROM team_task_results r WHERE task_id = ?
      AND NOT EXISTS (SELECT 1 FROM team_task_results s WHERE s.supersedes_result_id = r.id)
      ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(taskId) as { id: string } | null
    return row?.id ?? null
  }

  private map(row: Record<string, unknown>): TaskResult {
    const id = String(row.id)
    const superseding = this.db.prepare('SELECT id FROM team_task_results WHERE supersedes_result_id = ? ORDER BY created_at, rowid LIMIT 1')
      .get(id) as { id: string } | null
    // D6: the revision-published contract's row rule, at every read.
    const current = this.db.prepare('SELECT revision FROM team_tasks WHERE id = ?').get(String(row.task_id)) as { revision: number } | null
    const taskRevision = Number(row.task_revision)
    return {
      id,
      taskId: String(row.task_id),
      summary: String(row.summary),
      commit: text(row.commit_ref),
      diff: text(row.diff_ref),
      worktree: text(row.worktree),
      tests: parseTests(row.tests),
      limitations: text(row.limitations),
      coverage: parseCoverage(row.coverage),
      taskRevision,
      submittedBy: actorOf(row.submitted_by_kind, row.submitted_by_session),
      supersedesResultId: text(row.supersedes_result_id),
      supersededBy: superseding?.id ?? null,
      acceptedBy: row.accepted_at === null ? null : partyFromRow(row.accepted_by_kind, row.accepted_by_session),
      acceptedAt: text(row.accepted_at),
      needsReevaluation: current !== null && taskRevision < current.revision,
      findings: this.findingsFor(id),
      createdAt: String(row.created_at),
    }
  }

  /**
   * A result's reviewer maps as readers see them (D12): the newest map per
   * author session, each with its comparison against the submitter's map.
   * Derived at read time (D6), never stored. Sealing is the caller's
   * projection (TaskResultService): this is the always-complete view.
   */
  reviewerMapsOf(resultId: string, coverage: CoverageMap | null): ReviewerCoverageMap[] {
    const bySession = new Map<string, { authorSession: string; createdAt: string; coverage: CoverageMap }>()
    const rows = this.db.prepare('SELECT * FROM team_task_coverage_maps WHERE result_id = ? ORDER BY created_at, rowid')
      .all(resultId) as Array<Record<string, unknown>>
    for (const row of rows) {
      const parsed = parseCoverage(row.coverage)
      if (parsed === null) continue
      bySession.set(String(row.author_session), { authorSession: String(row.author_session), createdAt: String(row.created_at), coverage: parsed })
    }
    return [...bySession.values()].map(entry => ({
      ...entry, comparison: compareCoverageMaps(coverage, entry.coverage),
    }))
  }
}
