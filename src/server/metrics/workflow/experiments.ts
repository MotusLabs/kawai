// Human-scoped experiments (process-workflow-observability D6, Table X,
// 8.1). The human records a model or compaction comparison — hypothesis,
// baseline and treatment settings, scope, the acceptance-time objective,
// token/quality guardrails and stopping criteria — then links actual
// assignments and agent starts to an arm. Every change is a new immutable
// definition version (record, revise, stop, complete); membership links are
// immutable too. All commands replay by key. A member must be this team's
// record (X-1). Recording, stopping or completing writes rows only: no chat
// is started, switched, compacted or interrupted and no routing changes
// (X-2, I1); the configuration a treatment needs is applied, if ever, on the
// existing authorized paths.
import type { Database } from 'bun:sqlite'
import {
  EXPERIMENT_KINDS,
  type ExperimentArm, type ExperimentDefinition, type ExperimentMember, type ExperimentState, type ProcessExperiment,
} from '../../../shared/processRecommendations'
import { workflowCommand, type WorkflowCommandResult } from './decisions'
import { experimentOutcome } from './experimentOutcome'

type Row = Record<string, unknown>

export type ExperimentCommand =
  | { action: 'record'; definition: unknown; recommendationId?: string | null; commandId: string }
  | { action: 'revise'; experimentId: string; definition: unknown; commandId: string }
  | { action: 'stop' | 'complete'; experimentId: string; commandId: string }
  | { action: 'link'; experimentId: string; arm: string; targetKind: string; targetId: string; commandId: string }

const text = (v: unknown, field: string, max = 2000): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${field} is required.`)
  if (v.length > max) throw new Error(`${field} is longer than ${max} characters.`)
  return v.trim()
}
const strings = (v: unknown, field: string): string[] => {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !x.trim())) throw new Error(`${field} must be a list of names.`)
  return [...new Set((v as string[]).map(x => x.trim()))].sort()
}
const settings = (v: unknown, field: string): Record<string, string> => {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`${field} must map setting names to values.`)
  const out: Record<string, string> = {}
  for (const [k, value] of Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${field}.${k} must be a string or number.`)
    out[k] = String(value)
  }
  return out
}
const optionalNumber = (v: unknown, field: string, min: number, max: number): number | null => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`${field} must be a number from ${min} to ${max}.`)
  return v
}

/** A validated definition; refuses anything malformed. */
export function parseDefinition(input: unknown): ExperimentDefinition {
  if (typeof input !== 'object' || input === null) throw new Error('An experiment needs a definition.')
  const d = input as Record<string, unknown>
  if (!(EXPERIMENT_KINDS as readonly unknown[]).includes(d.kind)) throw new Error(`kind must be ${EXPERIMENT_KINDS.join(' or ')}.`)
  const arm = (v: unknown, name: string) => {
    const a = (v ?? {}) as Record<string, unknown>
    return { label: text(a.label, `${name}.label`, 200), settings: settings(a.settings, `${name}.settings`) }
  }
  const scope = (d.scope ?? {}) as Record<string, unknown>
  const guard = (d.guardrails ?? {}) as Record<string, unknown>
  const stop = (d.stopping ?? {}) as Record<string, unknown>
  const definition: ExperimentDefinition = {
    title: text(d.title, 'title', 200), kind: d.kind as ExperimentDefinition['kind'], hypothesis: text(d.hypothesis, 'hypothesis'),
    baseline: arm(d.baseline, 'baseline'), treatment: arm(d.treatment, 'treatment'),
    scope: { groups: strings(scope.groups, 'scope.groups'), taskIds: strings(scope.taskIds, 'scope.taskIds') },
    objective: 'acceptance-time',
    guardrails: {
      maxTokensPerAcceptedTask: optionalNumber(guard.maxTokensPerAcceptedTask, 'guardrails.maxTokensPerAcceptedTask', 1, 1e10),
      minFirstPassYield: optionalNumber(guard.minFirstPassYield, 'guardrails.minFirstPassYield', 0, 1),
    },
    stopping: {
      maxDays: optionalNumber(stop.maxDays, 'stopping.maxDays', 1, 365),
      minAcceptedPerArm: optionalNumber(stop.minAcceptedPerArm, 'stopping.minAcceptedPerArm', 1, 10_000) ?? 10,
    },
  }
  if (definition.scope.groups.length === 0 && definition.scope.taskIds.length === 0) throw new Error('Name the scope: groups, tasks, or both.')
  return definition
}

export class ExperimentService {
  constructor(
    private readonly db: Database,
    private readonly options: { now?: () => number; onCommit?: (teamId: string) => void } = {},
  ) {}

  private now() { return (this.options.now ?? Date.now)() }

  private latestRow(teamId: string, id: string): Row {
    const row = this.db.prepare('SELECT * FROM process_experiments WHERE team_id = ? AND id = ? ORDER BY version DESC LIMIT 1').get(teamId, id) as Row | null
    if (!row) throw new Error(`Unknown experiment: ${id}`)
    return row
  }

  private insertVersion(teamId: string, id: string, version: number, state: ExperimentState, definition: ExperimentDefinition,
    recommendationId: string | null, commandId: string) {
    this.db.prepare(`INSERT INTO process_experiments (id, version, team_id, kind, state, definition_json, recommendation_id, recorded_at, command_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, version, teamId, definition.kind, state, JSON.stringify(definition), recommendationId,
      new Date(this.now()).toISOString(), commandId)
  }

  /** One human experiment command; returns the experiment as of its commit. */
  command(teamId: string, input: ExperimentCommand): WorkflowCommandResult<{ experimentId: string; version: number }> {
    const payload: Record<string, string | null> = { action: input.action }
    if ('experimentId' in input) payload.experiment = input.experimentId
    if ('definition' in input) payload.definition = JSON.stringify(input.definition ?? null)
    if (input.action === 'record') payload.recommendation = input.recommendationId ?? null
    if (input.action === 'link') payload.member = `${input.arm}:${input.targetKind}:${input.targetId}`
    const result = workflowCommand(this.db, teamId, input.commandId, 'experiment', payload, () => {
      switch (input.action) {
        case 'record': {
          const definition = parseDefinition(input.definition)
          if (input.recommendationId && !this.db.prepare('SELECT 1 FROM process_recommendations WHERE id = ? AND team_id = ?').get(input.recommendationId, teamId)) {
            throw new Error(`Unknown recommendation of this team: ${input.recommendationId}`)
          }
          this.checkScope(teamId, definition)
          const id = `experiment-${crypto.randomUUID()}`
          this.insertVersion(teamId, id, 1, 'recorded', definition, input.recommendationId ?? null, input.commandId)
          return { experimentId: id, version: 1 }
        }
        case 'revise': case 'stop': case 'complete': {
          const row = this.latestRow(teamId, input.experimentId)
          if (row.state !== 'recorded') throw new Error(`Experiment ${input.experimentId} is ${String(row.state)}; it can no longer change.`)
          const definition = input.action === 'revise' ? parseDefinition(input.definition) : JSON.parse(String(row.definition_json)) as ExperimentDefinition
          if (input.action === 'revise') this.checkScope(teamId, definition)
          const state: ExperimentState = input.action === 'revise' ? 'recorded' : input.action === 'stop' ? 'stopped' : 'completed'
          const version = Number(row.version) + 1
          this.insertVersion(teamId, input.experimentId, version, state, definition, row.recommendation_id === null ? null : String(row.recommendation_id), input.commandId)
          return { experimentId: input.experimentId, version }
        }
        case 'link': {
          const row = this.latestRow(teamId, input.experimentId)
          if (row.state !== 'recorded') throw new Error(`Experiment ${input.experimentId} is ${String(row.state)}; it takes no new members.`)
          if (input.arm !== 'baseline' && input.arm !== 'treatment') throw new Error('arm must be baseline or treatment.')
          if (input.targetKind !== 'assignment' && input.targetKind !== 'start') throw new Error('A member is an assignment or an agent start.')
          const table = input.targetKind === 'assignment' ? 'team_task_assignments' : 'agent_starts'
          if (!this.db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND team_id = ?`).get(input.targetId, teamId)) {
            throw new Error(`Unknown ${input.targetKind} of this team: ${input.targetId}. Experiments link only this team's records.`)
          }
          this.db.prepare(`INSERT INTO process_experiment_members (experiment_id, team_id, arm, target_kind, target_id, linked_at, command_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(input.experimentId, teamId, input.arm, input.targetKind, input.targetId,
            new Date(this.now()).toISOString(), input.commandId)
          return { experimentId: input.experimentId, version: Number(row.version) }
        }
      }
    }, () => this.now())
    if (!result.replay) this.options.onCommit?.(teamId)
    return result
  }

  /** Scoped tasks must be this team's (X-1); groups are names and need no row. */
  private checkScope(teamId: string, definition: ExperimentDefinition) {
    for (const taskId of definition.scope.taskIds) {
      if (!this.db.prepare('SELECT 1 FROM team_tasks WHERE id = ? AND team_id = ?').get(taskId, teamId)) {
        throw new Error(`Unknown task of this team: ${taskId}. An experiment's scope names only this team's tasks.`)
      }
    }
  }

  list(teamId: string, limit = 20): ProcessExperiment[] {
    const ids = (this.db.prepare(`SELECT id, MIN(recorded_at) AS first FROM process_experiments WHERE team_id = ? GROUP BY id ORDER BY first DESC LIMIT ?`)
      .all(teamId, limit) as Row[]).map(r => String(r.id))
    return ids.flatMap(id => this.get(teamId, id) ?? [])
  }

  get(teamId: string, id: string): ProcessExperiment | null {
    const versions = this.db.prepare('SELECT * FROM process_experiments WHERE team_id = ? AND id = ? ORDER BY version').all(teamId, id) as Row[]
    const latest = versions.at(-1)
    if (!latest) return null
    const members = (this.db.prepare('SELECT * FROM process_experiment_members WHERE experiment_id = ? AND team_id = ? ORDER BY linked_at, rowid')
      .all(id, teamId) as Row[]).map((m): ExperimentMember => ({
      arm: String(m.arm) as ExperimentArm, targetKind: String(m.target_kind) as ExperimentMember['targetKind'],
      targetId: String(m.target_id), linkedAt: String(m.linked_at),
    }))
    const definition = JSON.parse(String(latest.definition_json)) as ExperimentDefinition
    return {
      id, teamId, version: Number(latest.version), state: String(latest.state) as ExperimentState, definition,
      recommendationId: latest.recommendation_id === null ? null : String(latest.recommendation_id),
      recordedAt: String(latest.recorded_at),
      history: versions.map(v => ({ version: Number(v.version), state: String(v.state) as ExperimentState, recordedAt: String(v.recorded_at) })),
      members, outcome: experimentOutcome(this.db, teamId, definition, members, this.now()),
    }
  }
}
