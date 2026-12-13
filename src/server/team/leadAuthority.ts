// The plan Lead's publication right (plan-lead-task-publication D1–D4). A
// task Kawai created (a plan change's task, or a plan's fix or correction
// task) has no owner; a session whose group is the Lead role of that plan's
// current approved revision may still publish its revision while the plan is
// open, with a rationale, inside the Lead bounds (`src/shared/leadPublication.ts`),
// pinned to the revision it was checked against. The plan comes from
// `planOfTask` and the Lead group from `leadOf` — the same reads decision
// cards use — so the two never disagree.
import type { ChatSessionRecord } from '../db'
import type { TeamTask } from '../../shared/teamTasks'
import type { ImplementationContract } from '../../shared/implementationContract'
import { leadBoundsRefusal, leadBoundsViolations } from '../../shared/leadPublication'
import type { PlanStore } from '../plans/planStore'
import { leadOf, planOfTask } from '../plans/decisions/decisionScope'
import type { TaskStore } from './taskStore'

/** The Lead right holds: the plan it was granted on and the revision it checks against. */
export interface LeadGrant {
  planId: string
  baseRevision: number
}

/** The right does not hold; `refusal` replaces the owner-or-human text when the caller is the Lead but the plan is closed. */
export interface LeadDenied {
  refusal: string | null
}

/** The plan of a fix or correction task (`plan_fix_tasks`), else null. */
export function fixPlanOf(store: TaskStore) {
  return (teamId: string, taskId: string): string | null => {
    const row = store.db.prepare('SELECT plan_id FROM plan_fix_tasks WHERE task_id = ? AND team_id = ?').get(taskId, teamId) as { plan_id: string } | null
    return row?.plan_id ?? null
  }
}

/**
 * D1: whether `session` publishes `task` under the Lead right. Checked in
 * order: Kawai created the task; it belongs to a plan of its team; the
 * session's group is that plan's current Lead role; the plan is open. Only
 * the last check names itself — everyone else meets the owner-or-human text.
 */
export function leadAuthority(task: TeamTask, session: ChatSessionRecord | null | undefined, plans: PlanStore | undefined, store: TaskStore): LeadGrant | LeadDenied {
  if (!plans || !session || task.creator.kind !== 'system') return { refusal: null }
  const source = planOfTask(task, fixPlanOf(store))
  if (!source) return { refusal: null }
  const plan = plans.forTeam(task.teamId, source.planId)
  if (!plan) return { refusal: null }
  const lead = leadOf(plans, plan.id)
  if (lead === null || session.groupId !== lead) return { refusal: null }
  if (plan.lifecycle !== 'open') {
    return { refusal: `Plan "${plan.title}" is ${plan.lifecycle}; the Lead role publishes only the tasks of an open plan. Nothing was published.` }
  }
  return { planId: plan.id, baseRevision: task.revision }
}

export function isGrant(value: LeadGrant | LeadDenied): value is LeadGrant {
  return 'planId' in value
}

/** D4: checked right after authority and before bounds. */
export function checkLeadRationale(input: { rationale?: string | null }): void {
  if (!input.rationale?.trim()) throw new Error('A Lead publication needs a rationale saying why; nothing was published.')
}

/** D2: the bounds against the task's current revision, before anything is written. */
export function checkLeadBounds(task: TeamTask, input: { acceptance?: string | null }, contract: ImplementationContract | null | undefined): void {
  const violations = leadBoundsViolations(
    { acceptance: task.acceptance ?? null, contract: task.contract ?? null },
    { ...(input.acceptance !== undefined ? { acceptance: input.acceptance } : {}), ...(contract ? { contract } : {}) },
  )
  if (violations.length > 0) throw new Error(leadBoundsRefusal(violations))
}

/** D3: the store's stale refusal, worded for an agent that has no draft. */
export function leadStaleRefusal(error: unknown, base: number): Error {
  const message = error instanceof Error ? error.message : String(error)
  const match = /^Stale: revision (\d+) was published since revision \d+/.exec(message)
  if (!match) return error instanceof Error ? error : new Error(message)
  return new Error(`Stale: revision ${match[1]} was published since revision ${base}, which this Lead publication was checked against; nothing was published. Read revision ${match[1]} and call task_amend again.`)
}
