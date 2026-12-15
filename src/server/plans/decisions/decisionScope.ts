// Where a decision card belongs (plan-supervision design D4), resolved from
// the asking session — never from a task id the caller supplies, so nobody
// attaches a card to someone else's work:
// 1. a task linked to a plan: that plan, the task's change, and the revision
//    the task works from (its Kawai execution's, else the current approved);
// 2. a fix or correction task (`plan_fix_tasks`): that plan, no change;
// 3. else the Lead role naming `plan_id`: no task, no change, no revision.
// Anything else is refused with D4's message; another team's plan reads as
// not found. `leadOf` reads the Lead role off the current approved revision;
// `planOfTask` (rules 1–2) is shared with the Lead's publication right.
import type { Database } from 'bun:sqlite'
import type { ChatSessionRecord } from '../../db'
import type { Plan, PlanDelegate } from '../../../shared/plans'
import type { PlanStore } from '../planStore'
import type { TaskStore } from '../../team/taskStore'
import type { DecisionStore } from './decisionStore'
import { DecisionRefusal } from './decisionInputs'

export const NEEDS_PLAN_WORK = 'decision_ask needs plan work: a task linked to a plan, a plan\'s fix or correction task, or the Lead role naming plan_id'

export interface CardScope {
  plan: Plan
  revision: number | null
  change: string | null
  taskId: string | null
}

export interface ScopeDeps {
  db: Database
  plans: PlanStore
  taskStore: TaskStore
  decisions: DecisionStore
}

/** The current approved revision's Lead group, or null. */
export function leadOf(plans: PlanStore, planId: string): string | null {
  return plans.approvedRevision(planId)?.content.leadGroup ?? null
}

/** plan-lead-delegation D1: the current approved revision's Lead role and grant, or null. Nothing caches it. */
export function delegationOf(plans: PlanStore, planId: string): { revision: number; lead: string | null; delegate: PlanDelegate } | null {
  const approved = plans.approvedRevision(planId)
  return approved ? { revision: approved.revision, lead: approved.content.leadGroup ?? null, delegate: approved.content.delegate ?? {} } : null
}

/**
 * plan-lead-delegation D1/D6: why a session of `group` holds no grant from
 * the current approved revision — `switches` names the switch it needs
 * (`any` for any) — or null when it holds one. Read inside the committing
 * transaction by the decide and assess paths (AU).
 */
export function leadGrantRefusal(plans: PlanStore, planId: string, group: string | null, needs: keyof PlanDelegate | 'any'): string | null {
  const grant = delegationOf(plans, planId)
  if (!grant) return 'No delegation: the plan has no approved revision, and only approved content delegates to the Lead role.'
  if (!grant.lead) return `No Lead role: approved revision ${grant.revision} names no leadGroup, so nothing is delegated.`
  if (grant.lead !== group) return `Not the Lead role: approved revision ${grant.revision} delegates to group "${grant.lead}", not "${group ?? 'none'}".`
  const on = needs === 'any' ? Object.keys(grant.delegate).length > 0 : grant.delegate[needs] === true
  return on ? null : `No delegation: approved revision ${grant.revision} does not delegate ${needs === 'any' ? 'anything' : needs}.`
}

/** Where a task's plan comes from: its plan link, else its fix or correction row. */
export type TaskPlanSource = { planId: string; via: 'link' | 'fix' }

/**
 * The plan a task belongs to (D4 rules 1–2; plan-lead-task-publication D1):
 * its own `planId`, else the plan of its `plan_fix_tasks` row, else null.
 * Decision cards and the Lead's publication right both read it here, so the
 * two never disagree on a task's plan.
 */
export function planOfTask(task: { id: string; teamId: string; planId?: string | null }, fixPlanOf: (teamId: string, taskId: string) => string | null): TaskPlanSource | null {
  if (task.planId) return { planId: task.planId, via: 'link' }
  const fixPlan = fixPlanOf(task.teamId, task.id)
  return fixPlan ? { planId: fixPlan, via: 'fix' } : null
}

/** A plan of the team, or a not-found refusal. */
export function teamPlan(plans: PlanStore, teamId: string, planId: string): Plan {
  const plan = plans.forTeam(teamId, planId)
  if (!plan) throw new DecisionRefusal('not-found', `Plan not found in this team: ${planId}`)
  return plan
}

/** The revision a Kawai execution task works from: its newest execution's. */
function executionRevision(db: Database, taskId: string): number | null {
  const row = db.prepare(`SELECT e.revision AS revision FROM plan_execution_changes c JOIN plan_executions e ON e.id = c.execution_id
    WHERE c.task_id = ? ORDER BY e.started_at DESC, e.rowid DESC LIMIT 1`).get(taskId) as { revision: number } | null
  return row?.revision ?? null
}

function refuseOtherPlan(own: string, taskId: string, planId: string | undefined) {
  if (planId && planId !== own) {
    throw new DecisionRefusal('invalid', `This session works on task ${taskId} of plan ${own}; plan_id ${planId} names another plan. Omit plan_id or name ${own}.`)
  }
}

/** A plan change task's own scope (review-findings-ledger D6): a dispute card belongs to the disputed task, not the asker's. */
export function taskScope(deps: ScopeDeps, teamId: string, task: { id: string; teamId: string; planId?: string | null; planChange?: string | null }): CardScope {
  if (task.teamId !== teamId || !task.planId) throw new DecisionRefusal('forbidden', NEEDS_PLAN_WORK)
  const plan = teamPlan(deps.plans, teamId, task.planId)
  return { plan, revision: executionRevision(deps.db, task.id) ?? plan.currentApprovedRevision, change: task.planChange ?? null, taskId: task.id }
}

export function cardScope(deps: ScopeDeps, teamId: string, session: ChatSessionRecord, planId: string | undefined): CardScope {
  const task = session.taskId ? deps.taskStore.get(session.taskId) : null
  if (task && task.teamId === teamId) {
    const source = planOfTask(task, (team, id) => deps.decisions.fixTask(team, id)?.planId ?? null)
    if (source) {
      refuseOtherPlan(source.planId, task.id, planId)
      const plan = teamPlan(deps.plans, teamId, source.planId)
      return source.via === 'link'
        ? { plan, revision: executionRevision(deps.db, task.id) ?? plan.currentApprovedRevision, change: task.planChange ?? null, taskId: task.id }
        : { plan, revision: plan.currentApprovedRevision, change: null, taskId: task.id }
    }
  }
  if (planId) {
    const plan = teamPlan(deps.plans, teamId, planId)
    const lead = leadOf(deps.plans, plan.id)
    if (lead !== null && session.groupId === lead) return { plan, revision: null, change: null, taskId: null }
  }
  throw new DecisionRefusal('forbidden', NEEDS_PLAN_WORK)
}
