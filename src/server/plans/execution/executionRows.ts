// Execution row types and mappers (plan-execution design D3): the stored
// shapes `executionStore` reads back. JSON columns parse here and nowhere
// else; booleans are SQLite integers. Pure: no SQL, no policy.
import type {
  AttemptKind,
  AttemptManifest,
  ChangeState,
  ChangeStep,
  CiCheck,
  EffectKind,
  EffectState,
  ExecutionOutcome,
  ExecutionState,
  FloorMap,
  MergeMethod,
  StopDetail,
  StopReason,
} from '../../../shared/planExecution'
import { DEFAULT_MAX_FAILED_FIX_ROUNDS } from '../../../shared/planExecutionProgress'
import type { ConflictRoundMetadata, PreReviewConflict } from './conflictMetadata'

export interface ExecutionRow {
  id: string
  teamId: string
  planId: string
  revision: number
  contentHash: string
  reportId: string
  inputHash: string
  landingMode: string
  baseBranch: string
  baseCommit: string
  floor: { version: number; map: FloorMap }
  maxParallel: number
  /** The backstop recorded at Start (review-convergence decision 3). */
  maxFailedFixRounds: number
  mergeMethod: MergeMethod
  state: ExecutionState
  outcome: ExecutionOutcome | null
  /** The human's Stop reason. */
  stopReason: string | null
  startedAt: string
  finishedAt: string | null
}

export interface ChangeRow {
  executionId: string
  change: string
  teamId: string
  position: number
  state: ChangeState
  step: ChangeStep | null
  stopReason: StopReason | null
  stopDetail: StopDetail | null
  taskId: string | null
  worktree: string | null
  branch: string | null
  baselineCommit: string | null
  prNumber: number | null
  prUrl: string | null
  prOpenedByKawai: boolean | null
  /** Consecutive failed fix rounds (D12). */
  fixRounds: number
  /** The group a Reassign outcome sent the change's fixes to; null for the plan revision's group (review-convergence decision 7). */
  groupOverride: string | null
  /** Whether this row holds the team's ownership of the change (D3). */
  owns: boolean
  passedAt: string | null
  generation: number
  updatedAt: string
}

export interface SlotRow {
  teamId: string
  holderKind: string
  holderId: string
  since: string
}

export interface AttemptRow {
  id: string
  executionId: string
  change: string
  number: number
  kind: AttemptKind
  assignmentId: string | null
  manifest: AttemptManifest
  manifestHash: string
  createdAt: string
}

/** An attempt's facts: the columns stored before its manifest — all that `attemptStatus` and the count, lineage and dispatch reads need. */
export type AttemptFacts = Pick<AttemptRow, 'id' | 'executionId' | 'change' | 'number' | 'kind' | 'assignmentId'>

/** An attempt row without its manifest payload: its facts and the two columns stored after the payload. */
export type AttemptMetadata = Omit<AttemptRow, 'manifest'>

/** The change's current attempts as its routine reads see them: how many, and the newest's facts. */
export interface AttemptSummary {
  count: number
  newest: AttemptFacts | null
}

export interface LandingRow {
  planId: string
  change: string
  executionId: string
  teamId: string
  mechanism: string
  prNumber: number | null
  prUrl: string | null
  headSha: string
  baseSha: string
  mergeSha: string
  landedAt: string
  treeVerified: boolean
  postCi: CiCheck[] | null
}

/** One gating round (D9/D10/D11): a result pushed, CI-read, reviewed, and decided. */
export interface RoundRow {
  id: string
  executionId: string
  change: string
  attemptId: string
  number: number
  resultId: string
  commitSha: string
  fixRound: boolean
  /** The round a clean base merge carried; a carried round keeps its attempt, result, and fix_round (D3). */
  carriedFrom: string | null
  pushedAt: string | null
  ciWindowFrom: string | null
  ci: CiCheck[] | null
  rerunAt: string | null
  reviewAssignmentId: string | null
  verdictFindingsId: string | null
  extra: Array<{ name: string; description: string; command: string | null; by: 'ci' | 'reviewer'; outcome: string | null }> | null
  preReviewConflict?: PreReviewConflict
  outcome: 'pass' | 'fail' | 'superseded' | null
  decidedAt: string | null
  /** review-findings-ledger D8: the failed round this one re-gated, and the finding ids a failed round failed on (null before the upgrade or for CI). */
  regateOf: string | null
  blockingIds: string[] | null
}

/** One recorded external step (D14): written before it runs, inspected before it repeats. */
export interface EffectRow {
  id: string
  executionId: string
  change: string | null
  roundId: string | null
  kind: EffectKind
  effectKey: string
  command: Record<string, unknown>
  state: EffectState
  tries: number
  nextAt: string | null
  outcome: unknown
  error: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

type Row = Record<string, unknown>
const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))
const int = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value))
const json = <T>(value: unknown): T | null => (value === null || value === undefined ? null : JSON.parse(String(value)) as T)
const flag = (value: unknown): boolean | null => (value === null || value === undefined ? null : Number(value) === 1)

export function mapExecution(row: Row): ExecutionRow {
  return {
    id: String(row.id),
    teamId: String(row.team_id),
    planId: String(row.plan_id),
    revision: Number(row.revision),
    contentHash: String(row.content_hash),
    reportId: String(row.report_id),
    inputHash: String(row.input_hash),
    landingMode: String(row.landing_mode),
    baseBranch: String(row.base_branch),
    baseCommit: String(row.base_commit),
    floor: json<ExecutionRow['floor']>(row.floor_json)!,
    maxParallel: Number(row.max_parallel),
    maxFailedFixRounds: row.max_failed_fix_rounds === undefined || row.max_failed_fix_rounds === null ? DEFAULT_MAX_FAILED_FIX_ROUNDS : Number(row.max_failed_fix_rounds),
    mergeMethod: String(row.merge_method) as MergeMethod,
    state: String(row.state) as ExecutionState,
    outcome: text(row.outcome) as ExecutionOutcome | null,
    stopReason: text(row.stop_reason),
    startedAt: String(row.started_at),
    finishedAt: text(row.finished_at),
  }
}

export function mapChange(row: Row): ChangeRow {
  return {
    executionId: String(row.execution_id),
    change: String(row.change),
    teamId: String(row.team_id),
    position: Number(row.position),
    state: String(row.state) as ChangeState,
    step: text(row.step) as ChangeStep | null,
    stopReason: text(row.stop_reason) as StopReason | null,
    stopDetail: json<StopDetail>(row.stop_detail_json),
    taskId: text(row.task_id),
    worktree: text(row.worktree),
    branch: text(row.branch),
    baselineCommit: text(row.baseline_commit),
    prNumber: int(row.pr_number),
    prUrl: text(row.pr_url),
    prOpenedByKawai: flag(row.pr_opened_by_kawai),
    fixRounds: Number(row.fix_rounds),
    groupOverride: row.group_override === undefined || row.group_override === null ? null : String(row.group_override),
    owns: Number(row.owns) === 1,
    passedAt: text(row.passed_at),
    generation: Number(row.generation),
    updatedAt: String(row.updated_at),
  }
}

export function mapSlot(row: Row): SlotRow {
  return { teamId: String(row.team_id), holderKind: String(row.holder_kind), holderId: String(row.holder_id), since: String(row.since) }
}

export function mapAttemptFacts(row: Row): AttemptFacts {
  return {
    id: String(row.id),
    executionId: String(row.execution_id),
    change: String(row.change),
    number: Number(row.number),
    kind: String(row.kind) as AttemptKind,
    assignmentId: text(row.assignment_id),
  }
}

/** The metadata of a row that selects every column but the manifest. */
export function mapAttemptMetadata(row: Row): AttemptMetadata {
  return { ...mapAttemptFacts(row), manifestHash: String(row.manifest_hash), createdAt: String(row.created_at) }
}

/** A full row's facts and metadata: the retired-incarnation fallback of the store's narrowed reads. */
export function attemptFacts({ id, executionId, change, number, kind, assignmentId }: AttemptRow): AttemptFacts {
  return { id, executionId, change, number, kind, assignmentId }
}

export function attemptMetadataOf(attempt: AttemptRow): AttemptMetadata {
  return { ...attemptFacts(attempt), manifestHash: attempt.manifestHash, createdAt: attempt.createdAt }
}

export function mapAttempt(row: Row): AttemptRow {
  return {
    ...mapAttemptFacts(row),
    manifest: json<AttemptManifest>(row.manifest_json)!,
    manifestHash: String(row.manifest_hash),
    createdAt: String(row.created_at),
  }
}

export function mapLanding(row: Row): LandingRow {
  return {
    planId: String(row.plan_id),
    change: String(row.change),
    executionId: String(row.execution_id),
    teamId: String(row.team_id),
    mechanism: String(row.mechanism),
    prNumber: int(row.pr_number),
    prUrl: text(row.pr_url),
    headSha: String(row.head_sha),
    baseSha: String(row.base_sha),
    mergeSha: String(row.merge_sha),
    landedAt: String(row.landed_at),
    treeVerified: Number(row.tree_verified) === 1,
    postCi: json<CiCheck[]>(row.post_ci_json),
  }
}

/** The slot holder id of a change (D3). */
export const changeHolderId = (executionId: string, change: string) => `${executionId}:${change}`

export function mapRound(row: Row): RoundRow {
  const metadata = json<RoundRow['extra'] | ConflictRoundMetadata>(row.extra_json)
  return {
    id: String(row.id),
    executionId: String(row.execution_id),
    change: String(row.change),
    attemptId: String(row.attempt_id),
    number: Number(row.number),
    resultId: String(row.result_id),
    commitSha: String(row.commit_sha),
    fixRound: Number(row.fix_round) === 1,
    carriedFrom: text(row.carried_from),
    pushedAt: text(row.pushed_at),
    ciWindowFrom: text(row.ci_window_from),
    ci: json<CiCheck[]>(row.ci_json),
    rerunAt: text(row.rerun_at),
    reviewAssignmentId: text(row.review_assignment_id),
    verdictFindingsId: text(row.verdict_findings_id),
    extra: Array.isArray(metadata) ? metadata : metadata?.extra ?? null,
    ...(metadata && !Array.isArray(metadata) ? { preReviewConflict: metadata.preReviewConflict } : {}),
    outcome: text(row.outcome) as RoundRow['outcome'],
    decidedAt: text(row.decided_at),
    regateOf: text(row.regate_of),
    blockingIds: json<string[]>(row.blocking_ids),
  }
}

export function mapEffect(row: Row): EffectRow {
  return {
    id: String(row.id),
    executionId: String(row.execution_id),
    change: text(row.change),
    roundId: text(row.round_id),
    kind: String(row.kind) as EffectKind,
    effectKey: String(row.effect_key),
    command: json<Record<string, unknown>>(row.command_json) ?? {},
    state: String(row.state) as EffectState,
    tries: Number(row.tries ?? 0),
    nextAt: text(row.next_at),
    outcome: json<unknown>(row.outcome_json),
    error: text(row.error),
    createdAt: String(row.created_at),
    startedAt: text(row.started_at),
    finishedAt: text(row.finished_at),
  }
}
