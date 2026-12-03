// Human advice decisions and intervention links (process-workflow-
// observability D3, Table H, property PP3). Both commands are the human's
// alone, addressed to the team the WebSocket resolved, and replay by command
// key through `process_commands` in the same transaction as their record:
// the same key and payload returns the stored outcome without a write (H2),
// a different payload is refused naming the field (H3). A decision binds to
// the recommendation's current assessment version — any other version is
// refused naming the current one (H4) — and to that assessment's action key;
// a later assessment recommending another action leaves the old decision
// visible but superseded, and the action needs a fresh decision (H6). An
// intervention links a recommendation (and optionally one of its decisions)
// to one assignment, agent start, settings observation, or experiment of the
// same team (H5). Recording either writes only its own row: nothing is
// dispatched, started, switched, compacted, interrupted or edited (H1, I1).
import type { Database } from 'bun:sqlite'
import {
  ADVICE_DECISIONS, INTERVENTION_TARGETS, adviceActionKey,
  type AdviceDecision, type AdviceDecisionKind, type Intervention, type InterventionTarget,
  type ProcessRecommendationDetail, type RecommendationWorkflow,
} from '../../../shared/processRecommendations'
import { firstDifferingField } from '../reportStore'

type Row = Record<string, unknown>
const str = (v: unknown) => (v === null || v === undefined ? null : String(v))

export interface DecideAdviceInput {
  recommendationId: string
  assessmentVersion: number
  decision: string
  reason?: string | null
  commandId: string
}

export interface LinkInterventionInput {
  recommendationId: string
  decisionId?: string | null
  targetKind: string
  targetId: string
  note?: string | null
  commandId: string
}

export interface WorkflowCommandResult<T> {
  replay: boolean
  outcome: T
}

/** Reads a team's recommendation with every assessment; null for another team's or an unknown id. */
export type RecommendationLookup = (teamId: string, id: string) => ProcessRecommendationDetail | null

/** One human command: replay check, apply, and its command row, in one transaction. */
export function workflowCommand<T>(db: Database, teamId: string, commandId: string, kind: string,
  payload: Record<string, string | number | null>, apply: () => T, now: () => number): WorkflowCommandResult<T> {
  if (!commandId.trim()) throw new Error('A command needs a command id.')
  return db.transaction(() => {
    const stored = db.prepare('SELECT kind, payload, outcome FROM process_commands WHERE team_id = ? AND command_id = ?')
      .get(teamId, commandId) as Row | null
    if (stored) {
      const field = String(stored.kind) !== kind ? 'kind' : firstDifferingField(JSON.parse(String(stored.payload)), payload)
      if (field) throw new Error(`Command key ${commandId} was already used with a different ${field}.`)
      return { replay: true, outcome: JSON.parse(String(stored.outcome)) as T }
    }
    const outcome = apply()
    db.prepare('INSERT INTO process_commands (team_id, command_id, kind, payload, outcome, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(teamId, commandId, kind, JSON.stringify(payload), JSON.stringify(outcome), new Date(now()).toISOString())
    return { replay: false, outcome }
  })()
}

export class AdviceDecisionService {
  constructor(
    private readonly db: Database,
    private readonly recommendation: RecommendationLookup,
    private readonly options: { now?: () => number; onCommit?: (teamId: string) => void } = {},
  ) {}

  private now() { return (this.options.now ?? Date.now)() }

  private recommendationOf(teamId: string, id: string): ProcessRecommendationDetail {
    const rec = this.recommendation(teamId, id)
    if (!rec) throw new Error(`Unknown recommendation: ${id}`)
    return rec
  }

  decide(teamId: string, input: DecideAdviceInput): WorkflowCommandResult<AdviceDecision> {
    const reason = input.reason?.trim() || null
    const payload = { recommendation: input.recommendationId, version: input.assessmentVersion, decision: input.decision, reason }
    const result = workflowCommand(this.db, teamId, input.commandId, 'advice-decide', payload, () => {
      if (!(ADVICE_DECISIONS as readonly string[]).includes(input.decision)) {
        throw new Error(`decision must be ${ADVICE_DECISIONS.join(', ')}, got "${input.decision}".`)
      }
      const rec = this.recommendationOf(teamId, input.recommendationId)
      const current = rec.current
      if (!current) throw new Error(`Recommendation ${rec.id} has no assessment to decide yet.`)
      if (input.assessmentVersion !== current.version) {
        throw new Error(`Assessment version ${input.assessmentVersion} is stale; the current version is ${current.version}. Review it and decide again.`)
      }
      const id = `advice-decision-${crypto.randomUUID()}`
      const decidedAt = new Date(this.now()).toISOString()
      const actionKey = adviceActionKey(current.advice)
      this.db.prepare(`INSERT INTO process_advice_decisions (id, team_id, recommendation_id, assessment_id, assessment_version,
        action_key, decision, reason, decided_at, command_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, teamId, rec.id, current.id, current.version, actionKey, input.decision, reason, decidedAt, input.commandId)
      const decision: AdviceDecision = {
        id, recommendationId: rec.id, assessmentId: current.id, assessmentVersion: current.version, actionKey,
        decision: input.decision as AdviceDecisionKind, reason, decidedAt, superseded: false,
      }
      return decision
    }, () => this.now())
    if (!result.replay) this.options.onCommit?.(teamId)
    return result
  }

  link(teamId: string, input: LinkInterventionInput): WorkflowCommandResult<Intervention> {
    const note = input.note?.trim() || null
    const payload = { recommendation: input.recommendationId, decision: input.decisionId ?? null, target: `${input.targetKind}:${input.targetId}`, note }
    const result = workflowCommand(this.db, teamId, input.commandId, 'intervention-link', payload, () => {
      if (!(INTERVENTION_TARGETS as readonly string[]).includes(input.targetKind)) {
        throw new Error(`targetKind must be ${INTERVENTION_TARGETS.join(', ')}, got "${input.targetKind}".`)
      }
      const rec = this.recommendationOf(teamId, input.recommendationId)
      if (input.decisionId) {
        const owner = this.db.prepare('SELECT recommendation_id FROM process_advice_decisions WHERE id = ? AND team_id = ?')
          .get(input.decisionId, teamId) as Row | null
        if (!owner || owner.recommendation_id !== rec.id) throw new Error(`Unknown decision of recommendation ${rec.id}: ${input.decisionId}`)
      }
      const targetKind = input.targetKind as InterventionTarget
      if (!this.targetInTeam(teamId, targetKind, input.targetId)) {
        throw new Error(`Unknown ${targetKind} of this team: ${input.targetId}. Interventions link only this team's records.`)
      }
      const id = `intervention-${crypto.randomUUID()}`
      const linkedAt = new Date(this.now()).toISOString()
      this.db.prepare(`INSERT INTO process_interventions (id, team_id, recommendation_id, decision_id, target_kind, target_id, note,
        linked_at, command_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, teamId, rec.id, input.decisionId ?? null, targetKind, input.targetId, note, linkedAt, input.commandId)
      const intervention: Intervention = {
        id, recommendationId: rec.id, decisionId: input.decisionId ?? null, targetKind, targetId: input.targetId, note, linkedAt, expired: false,
      }
      return intervention
    }, () => this.now())
    if (!result.replay) this.options.onCommit?.(teamId)
    return result
  }

  /** Whether `id` names a record of this team; settings name a settings observation by its source key. */
  targetInTeam(teamId: string, kind: InterventionTarget, id: string): boolean {
    const sql: Record<InterventionTarget, string> = {
      assignment: 'SELECT 1 FROM team_task_assignments WHERE id = ? AND team_id = ?',
      start: 'SELECT 1 FROM agent_starts WHERE id = ? AND team_id = ?',
      settings: `SELECT 1 FROM process_observations WHERE source_key = ? AND team_id = ? AND kind = 'settings'`,
      experiment: 'SELECT 1 FROM process_experiments WHERE id = ? AND team_id = ?',
    }
    return this.db.prepare(sql[kind]).get(id, teamId) !== null
  }

  /** A recommendation's decisions and interventions as of now (H6: superseded decisions stay visible). */
  workflow(teamId: string, rec: ProcessRecommendationDetail): RecommendationWorkflow {
    const actionKey = rec.current ? adviceActionKey(rec.current.advice) : null
    const rows = this.db.prepare('SELECT * FROM process_advice_decisions WHERE team_id = ? AND recommendation_id = ? ORDER BY decided_at, rowid')
      .all(teamId, rec.id) as Row[]
    const latest = rows.at(-1)
    const decisions = rows.map((row): AdviceDecision => ({
      id: String(row.id), recommendationId: rec.id, assessmentId: String(row.assessment_id),
      assessmentVersion: Number(row.assessment_version), actionKey: String(row.action_key),
      decision: String(row.decision) as AdviceDecisionKind, reason: str(row.reason), decidedAt: String(row.decided_at),
      superseded: row !== latest || String(row.action_key) !== actionKey,
    }))
    const interventions = (this.db.prepare('SELECT * FROM process_interventions WHERE team_id = ? AND recommendation_id = ? ORDER BY linked_at, rowid')
      .all(teamId, rec.id) as Row[]).map((row): Intervention => ({
      id: String(row.id), recommendationId: rec.id, decisionId: str(row.decision_id),
      targetKind: String(row.target_kind) as InterventionTarget, targetId: String(row.target_id), note: str(row.note),
      linkedAt: String(row.linked_at),
      expired: !this.targetInTeam(teamId, String(row.target_kind) as InterventionTarget, String(row.target_id)),
    }))
    const current = decisions.find(d => !d.superseded) ?? null
    return { recommendationId: rec.id, actionKey, current, decisions, interventions }
  }
}
