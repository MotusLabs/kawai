// Task flow facts (team-workspace-redesign D4, D5), projected at read time —
// nothing here is stored. `reworkRoundsOf` counts the task's results whose
// newest stored findings record — review or QA, in (created_at, rowid)
// order — is fail, superseded results included, one round per result (D5;
// Lead decision-d571d2ff: not the store's `reviewVerdict`, which refolds
// structured rows against today's ledger and would erase earlier rounds
// once a later pass resolves them). `stageSinceOf` replays the task's recorded boundaries — creation,
// status events, assignments created, claimed and superseded, results
// submitted and accepted, findings recorded — through `teamTaskStage`'s
// precedence and returns the start of the current stage's contiguous run, so
// an event that leaves the stage unchanged (a comment is not a boundary at
// all; a same-stage claim or finding is) never resets the clock. When the
// replay cannot reach the stage the live projection reports (a delivery the
// rows do not time), the newest boundary stands in. A closed task carries
// its closing event's time.
import type { TaskHandoffKind, TaskStatus } from '../../shared/teamTasks'
import type { TeamTaskStage } from '../../shared/teamWorkspace'
import { teamTaskStage } from '../../shared/teamTaskStage'

export interface FlowAssignmentFact {
  createdAt: string
  claimedAt: string | null
  /** When it stopped standing — a later assignment replaced it, or its mail failed; null while it stands. */
  supersededAt: string | null
  handoffKind: TaskHandoffKind | null
}

export interface FlowResultFact {
  id: string
  createdAt: string
  acceptedAt: string | null
}

export interface FlowFindingFact {
  resultId: string
  createdAt: string
  verdict: 'pass' | 'fail'
}

export interface FlowFacts {
  createdAt: string
  statusEvents: Array<{ to: TaskStatus; at: string }>
  assignments: FlowAssignmentFact[]
  results: FlowResultFact[]
  findings: FlowFindingFact[]
  /**
   * Findings-ledger event times (disputes and their decisions). They can
   * change a result's effective verdict with no new record, which the replay
   * cannot evaluate as of an instant, so they count only as boundaries: when
   * the replay cannot reach the live stage, the fallback is at least the
   * dispute decision that produced it.
   */
  ledgerEvents?: string[]
}

/** D5: one round per result whose newest stored findings record (ordered by the caller) is fail. */
export function reworkRoundsOf(results: readonly { id: string }[], findingsOf: (resultId: string) => readonly { verdict: 'pass' | 'fail' }[]): number {
  return results.filter(result => findingsOf(result.id).at(-1)?.verdict === 'fail').length
}

const at = (iso: string) => Date.parse(iso)

/** The stage the recorded facts give at time `t` (boundaries at `t` included). */
export function stageAt(facts: FlowFacts, t: number): TeamTaskStage | null {
  const status = facts.statusEvents.filter(event => at(event.at) <= t).at(-1)?.to ?? 'open'
  const live = facts.assignments.filter(row => at(row.createdAt) <= t && (row.supersededAt === null || at(row.supersededAt) > t)).at(-1) ?? null
  const assignment = live && {
    handoffKind: live.handoffKind,
    state: live.claimedAt !== null && at(live.claimedAt) <= t ? 'claimed' as const : 'queued' as const,
  }
  const result = facts.results.filter(row => at(row.createdAt) <= t).at(-1) ?? null
  const verdict = result ? facts.findings.filter(row => row.resultId === result.id && at(row.createdAt) <= t).at(-1)?.verdict ?? null : null
  return teamTaskStage({ status }, assignment,
    result && { accepted: result.acceptedAt !== null && at(result.acceptedAt) <= t, reviewVerdict: verdict })
}

/** Every boundary time of the facts, ascending and unique. */
function boundaries(facts: FlowFacts): number[] {
  const times = [
    facts.createdAt,
    ...facts.statusEvents.map(event => event.at),
    ...facts.assignments.flatMap(row => [row.createdAt, row.claimedAt, row.supersededAt]),
    ...facts.results.flatMap(row => [row.createdAt, row.acceptedAt]),
    ...facts.findings.map(row => row.createdAt),
    ...(facts.ledgerEvents ?? []),
  ].filter((value): value is string => value !== null).map(at).filter(Number.isFinite)
  return [...new Set(times)].sort((a, b) => a - b)
}

export function stageSinceOf(facts: FlowFacts, current: TeamTaskStage | null): string {
  const times = boundaries(facts)
  if (current === null) {
    const closing = facts.statusEvents.filter(event => event.to === 'done' || event.to === 'cancelled').at(-1)
    return closing?.at ?? new Date(times.at(-1) ?? at(facts.createdAt)).toISOString()
  }
  let since: number | null = null
  for (const t of times) {
    if (stageAt(facts, t) === current) since ??= t
    else since = null
  }
  return new Date(since ?? times.at(-1) ?? at(facts.createdAt)).toISOString()
}
