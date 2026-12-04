// Observational experiment outcomes (process-workflow-observability 8.2):
// per arm, the member tasks — an assignment's task, or every task whose
// results a member start's session submitted from that start on — with
// time to first acceptance (p50), tokens up to acceptance, first-pass yield,
// fix iterations up to acceptance, reopens after acceptance (a later reopen
// revises the quality evidence), and unfinished tasks with their ages.
// Membership is recorded, never randomized, so every outcome is labeled
// observational; a task in both arms is a confounded member. Fewer than
// `MIN_SAMPLE` (or the stopping criterion's) accepted tasks on an arm is
// undetermined (X-3); a treatment breaking a guardrail reads guard-degraded,
// which changes the advice and stops no work. Reads only.
import type { Database } from 'bun:sqlite'
import { MIN_SAMPLE, nearestRank } from '../../../shared/processMetrics'
import type {
  ArmOutcome, ExperimentArm, ExperimentDefinition, ExperimentMember, ExperimentOutcome,
} from '../../../shared/processRecommendations'

type Row = Record<string, unknown>
const HOUR = 3_600_000

function armTasks(db: Database, teamId: string, members: ExperimentMember[], arm: ExperimentArm): Set<string> {
  const tasks = new Set<string>()
  for (const m of members.filter(x => x.arm === arm)) {
    if (m.targetKind === 'assignment') {
      const row = db.prepare('SELECT task_id FROM team_task_assignments WHERE id = ? AND team_id = ?').get(m.targetId, teamId) as Row | null
      if (row) tasks.add(String(row.task_id))
    } else {
      const start = db.prepare('SELECT session_id, started_at FROM agent_starts WHERE id = ? AND team_id = ?').get(m.targetId, teamId) as Row | null
      if (!start) continue
      for (const r of db.prepare('SELECT DISTINCT task_id FROM team_task_results WHERE team_id = ? AND submitted_by_session = ? AND created_at >= ?')
        .all(teamId, String(start.session_id), String(start.started_at)) as Row[]) tasks.add(String(r.task_id))
    }
  }
  return tasks
}

function armOutcome(db: Database, teamId: string, arm: ExperimentArm, tasks: Set<string>, now: number): ArmOutcome {
  const hours: number[] = [], tokens: number[] = [], yields: number[] = [], fixes: number[] = []
  let reopened = 0, unfinished = 0
  let oldest: number | null = null
  for (const taskId of tasks) {
    const task = db.prepare('SELECT created_at, status FROM team_tasks WHERE id = ? AND team_id = ?').get(taskId, teamId) as Row | null
    if (!task) continue
    const results = db.prepare('SELECT id, created_at, accepted_at FROM team_task_results WHERE task_id = ? ORDER BY created_at, id').all(taskId) as Row[]
    const first = results.filter(r => r.accepted_at !== null).sort((a, b) => String(a.accepted_at).localeCompare(String(b.accepted_at)))[0]
    if (!first) {
      if (!['done', 'cancelled'].includes(String(task.status))) {
        unfinished++
        const age = (now - Date.parse(String(task.created_at))) / HOUR
        oldest = Math.max(oldest ?? 0, age)
      }
      continue
    }
    const at = String(first.accepted_at)
    hours.push((Date.parse(at) - Date.parse(String(task.created_at))) / HOUR)
    const upTo = results.filter(r => String(r.created_at) <= at)
    fixes.push(Math.max(0, upTo.length - 1))
    const usage = db.prepare(`SELECT COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens + cache_creation_tokens), 0) AS t
      FROM chat_turn_usage WHERE task_id = ? AND ended_at <= ?`).get(taskId, at) as Row
    tokens.push(Number(usage.t))
    if (upTo[0]) {
      const verdicts = (db.prepare('SELECT verdict FROM team_task_findings WHERE result_id = ? AND created_at <= ?').all(String(upTo[0].id), at) as Row[]).map(r => String(r.verdict))
      if (verdicts.length > 0) yields.push(verdicts.includes('fail') ? 0 : 1)
    }
    const reopen = db.prepare(`SELECT 1 FROM team_task_status_events WHERE task_id = ? AND at > ? AND from_status IN ('done', 'cancelled')
      AND to_status NOT IN ('done', 'cancelled') LIMIT 1`).get(taskId, at)
    const later = results.some(r => String(r.created_at) > at)
    if (reopen || later) reopened++
  }
  const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null)
  return {
    arm, accepted: hours.length, acceptanceHoursP50: nearestRank(hours, 50), tokensPerAcceptedTask: mean(tokens),
    firstPassYield: mean(yields), fixIterations: mean(fixes), reopened, unfinished, unfinishedAgeHoursMax: oldest,
  }
}

export function experimentOutcome(db: Database, teamId: string, definition: ExperimentDefinition, members: ExperimentMember[], now: number): ExperimentOutcome {
  const baseTasks = armTasks(db, teamId, members, 'baseline')
  const treatTasks = armTasks(db, teamId, members, 'treatment')
  const confounded = [...baseTasks].filter(t => treatTasks.has(t)).sort()
  const baseline = armOutcome(db, teamId, 'baseline', baseTasks, now)
  const treatment = armOutcome(db, teamId, 'treatment', treatTasks, now)
  const arms = [baseline, treatment]
  const need = Math.max(MIN_SAMPLE, definition.stopping.minAcceptedPerArm)
  const out = (verdict: ExperimentOutcome['verdict'], reason: string): ExperimentOutcome => ({ observational: true, verdict, reason, arms, confounded })
  const g = definition.guardrails
  if (g.minFirstPassYield !== null && treatment.firstPassYield !== null && treatment.firstPassYield < g.minFirstPassYield) {
    return out('guard-degraded', `Treatment first-pass yield ${treatment.firstPassYield.toFixed(2)} is below the guardrail ${g.minFirstPassYield}; work continues, the advice changes.`)
  }
  if (g.maxTokensPerAcceptedTask !== null && treatment.tokensPerAcceptedTask !== null && treatment.tokensPerAcceptedTask > g.maxTokensPerAcceptedTask) {
    return out('guard-degraded', `Treatment tokens per accepted task exceed the guardrail ${g.maxTokensPerAcceptedTask}; work continues, the advice changes.`)
  }
  if (baseline.accepted < need || treatment.accepted < need) {
    return out('undetermined', `Undetermined: ${baseline.accepted} baseline and ${treatment.accepted} treatment accepted tasks; each arm needs ${need}. Results stay visible; no improvement is claimed.`)
  }
  const b = baseline.acceptanceHoursP50!, t = treatment.acceptanceHoursP50!
  const note = confounded.length ? ` ${confounded.length} task(s) are in both arms (confounded).` : ''
  if (t < b) return out('treatment-sooner', `Observational: treatment accepted sooner (p50 ${t.toFixed(1)} h vs ${b.toFixed(1)} h).${note}`)
  if (t > b) return out('baseline-sooner', `Observational: baseline accepted sooner (p50 ${b.toFixed(1)} h vs ${t.toFixed(1)} h).${note}`)
  return out('no-difference', `Observational: equal p50 time to acceptance.${note}`)
}
