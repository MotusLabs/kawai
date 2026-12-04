// The task flow strip (team-workspace-redesign D4): a pure projection of the
// workspace's task rows into five stages — Planning, Writing, Review, QA,
// Accept — with each stage's count and oldest `stageSince`, Accept's rows
// waiting on the human, the bottleneck, and the rework and stuck rows.
// The bottleneck is the Planning…QA stage with the highest count among those
// holding at least two rows; ties go to the older oldest row, then the
// earlier stage. Accept is never the bottleneck: its human waits show as
// "You". `stuck` rows carry a raised rework-stuck item (D5's predicate,
// `reworkStuckRaised` below, with the threshold's bounds); `rework` is every
// other open row with rework rounds. Closed rows count nowhere.
import type { TeamTaskRow, TeamTaskStage } from './teamWorkspace'

export type FlowStage = 'planning' | 'writing' | 'review' | 'qa' | 'accept'

export const FLOW_STAGES: readonly FlowStage[] = ['planning', 'writing', 'review', 'qa', 'accept']

export const FLOW_STAGE_LABELS: Record<FlowStage, string> = {
  planning: 'Planning', writing: 'Writing', review: 'Review', qa: 'QA', accept: 'Accept',
}

/** D4's mapping; null (a closed row) maps to no stage. */
export function flowStageOf(stage: TeamTaskStage | null): FlowStage | null {
  switch (stage) {
    case 'unstarted': return 'planning'
    case 'implementing':
    case 'fixes-requested': return 'writing'
    case 'in-review': return 'review'
    case 'ready-for-qa': return 'qa'
    case 'awaiting-acceptance': return 'accept'
    default: return null
  }
}

/** The row stages each strip stage holds (the Tasks filter of a stage). */
export const FLOW_STAGE_ROWS: Record<FlowStage, readonly TeamTaskStage[]> = {
  planning: ['unstarted'],
  writing: ['implementing', 'fixes-requested'],
  review: ['in-review'],
  qa: ['ready-for-qa'],
  accept: ['awaiting-acceptance'],
}

export interface FlowStageCell {
  stage: FlowStage
  count: number
  /** The earliest `stageSince` of the stage's rows; null when empty. */
  oldestSince: string | null
}

export interface FlowStripModel {
  stages: FlowStageCell[]
  bottleneck: FlowStage | null
  /** Accept rows some human-required item blocks. */
  waitingOnYou: number
  /** Open rows with rework rounds and no raised stuck item. */
  rework: string[]
  /** Rows with a raised rework-stuck item. */
  stuck: string[]
}

export interface FlowRow {
  id: string
  stage: TeamTaskStage | null
  /** Null when the row carries no stage clock; such a row counts but never sets its stage's oldest wait. */
  stageSince: string | null
  reworkRounds: number
  requiresHuman: boolean
}

/** A task row as the strip reads it, absent flow fields at their neutral values (no clock, no rounds, not stuck). */
export function flowRowOf(row: TeamTaskRow): FlowRow & { reworkStuck: boolean; planId: string | null } {
  return {
    id: row.id, stage: row.stage, requiresHuman: row.requiresHuman, stageSince: row.stageSince ?? null,
    reworkRounds: row.reworkRounds ?? 0, reworkStuck: row.reworkStuck ?? false, planId: row.planId ?? null,
  }
}

export interface FlowSettings {
  reworkAlertRounds: number
  /**
   * The highest acknowledged round count of a row; null when none. The
   * server passes its ledger; the client, which has only the projected
   * `reworkStuck`, passes `ackedFromRow`.
   */
  ackedRounds: (row: FlowRow) => number | null
}

/** The client's acknowledgement view of a row: a row whose rounds reach the threshold in a rework stage but is not stuck is covered. */
export const ackedFromRow = (row: FlowRow & { reworkStuck: boolean }): number | null => row.reworkStuck ? null : row.reworkRounds

export function flowStrip(rows: readonly FlowRow[], _now: Date, settings: FlowSettings): FlowStripModel {
  const cells = new Map<FlowStage, FlowStageCell>(FLOW_STAGES.map(stage => [stage, { stage, count: 0, oldestSince: null }]))
  let waitingOnYou = 0
  const rework: string[] = []
  const stuck: string[] = []
  for (const row of rows) {
    const stage = flowStageOf(row.stage)
    if (stage === null) continue
    const cell = cells.get(stage)!
    cell.count += 1
    if (row.stageSince !== null && (cell.oldestSince === null || Date.parse(row.stageSince) < Date.parse(cell.oldestSince))) cell.oldestSince = row.stageSince
    if (stage === 'accept' && row.requiresHuman) waitingOnYou += 1
    if (row.reworkRounds > 0) {
      const raised = reworkStuckRaised({ stage: row.stage, rounds: row.reworkRounds, threshold: settings.reworkAlertRounds, ackedRounds: settings.ackedRounds(row) })
      ;(raised ? stuck : rework).push(row.id)
    }
  }
  const stages = FLOW_STAGES.map(stage => cells.get(stage)!)
  let bottleneck: FlowStageCell | null = null
  for (const cell of stages) {
    if (cell.stage === 'accept' || cell.count < 2) continue
    if (bottleneck === null || cell.count > bottleneck.count
      || (cell.count === bottleneck.count && cell.oldestSince !== null
        && (bottleneck.oldestSince === null || Date.parse(cell.oldestSince) < Date.parse(bottleneck.oldestSince)))) bottleneck = cell
  }
  return { stages, bottleneck: bottleneck?.stage ?? null, waitingOnYou, rework, stuck }
}

// Stuck in rework (team-workspace-redesign D5), the one predicate the server's
// `rework-stuck` attention source and the client's flow strip share: an open
// task in a rework stage (implementing, fixes requested, in review) whose
// rework rounds reached the team's threshold, unless an acknowledgement
// covers its current count — an ack of N covers counts up to N, so only a new
// round past N raises the item again, and a count that fell after an ack
// stays covered (S10).
/** The team setting's bounds and default (D5, MG2). */
export const REWORK_ALERT_MIN = 2
export const REWORK_ALERT_MAX = 10
export const DEFAULT_REWORK_ALERT_ROUNDS = 3

/** The stages a task can be stuck in: work still going around the review loop. */
export const REWORK_STAGES: readonly TeamTaskStage[] = ['implementing', 'fixes-requested', 'in-review']

/** Whether `value` is a threshold the setter accepts: an integer 2–10 (RC1). */
export function validReworkAlertRounds(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= REWORK_ALERT_MIN && value <= REWORK_ALERT_MAX
}

export function reworkStuckRaised(input: {
  stage: TeamTaskStage | null
  rounds: number
  threshold: number
  /** The highest acknowledged round count for the task; null when never acknowledged. */
  ackedRounds: number | null
}): boolean {
  if (input.stage === null || !REWORK_STAGES.includes(input.stage)) return false
  if (input.rounds < input.threshold) return false
  return input.ackedRounds === null || input.rounds > input.ackedRounds
}
