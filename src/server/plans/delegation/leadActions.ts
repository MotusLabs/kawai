// The Lead role's delegated plan actions (plan-lead-delegation D7, D8),
// attached to the composed PlanService the way revision control's services
// are (`revisionControlServices.ts`): `composePlanServices` builds them
// beside the PlanService it returns, and the plan tools read them through
// `leadActionsOf`. A side table keeps the session manager untouched; built
// without them, the tools refuse and write nothing. Each action binds the
// calling session id; its service reads the grant from immutable content
// and leaves currency to the base checks at commit (AU).
import type { ChatSessionRecord } from '../../db'
import { loadTeamGroups } from '../../team/teamGroups'
import type { PlanService } from '../PlanService'
import type { PlanCommandOutcome } from '../planCommands'
import type { ExecutionService, StartInput, StartOutcome } from '../execution/ExecutionService'
import type { PlanStore } from '../planStore'
import { publishOperational, type PublishInput } from './operationalPublication'

export interface LeadActions {
  /** `plan_publish_operational`: approve an inheriting revision as the Lead role. */
  publish: (sessionId: string, input: PublishInput) => Promise<PlanCommandOutcome>
  /** `plan_start`: start the requested revision when its content delegates start. */
  start: (sessionId: string, input: StartInput) => Promise<StartOutcome>
  /** Race seams (P11): awaited between the publication's approval pre-reads and its transaction; unset in production. */
  seams: { publishAfterPrepare?: () => Promise<void> | void }
}

const attached = new WeakMap<PlanService, LeadActions>()

/** Build the Lead actions over the composed services. */
export function composeLeadActions(deps: {
  plans: PlanService
  store: PlanStore
  executions: ExecutionService
  getSession: (id: string) => ChatSessionRecord | null | undefined
  homeDir?: string
}): LeadActions {
  const seams: LeadActions['seams'] = {}
  return {
    seams,
    publish: (sessionId, input) => publishOperational({
      plans: deps.plans, store: deps.store, getSession: deps.getSession,
      ...(deps.homeDir ? { homeDir: deps.homeDir } : {}),
      seams: { afterPrepare: () => seams.publishAfterPrepare?.() },
    }, sessionId, input),
    start: async (sessionId, input) => {
      const session = deps.getSession(sessionId)
      if (!session) throw new Error(`Unknown calling session: ${sessionId}`)
      const { team } = await loadTeamGroups(session.projectPath, deps.homeDir)
      return deps.executions.start({ kind: 'lead', team, sessionId, groupId: session.groupId ?? null }, input)
    },
  }
}

/** Attach the composed Lead actions to their PlanService (the composition's one call). */
export function attachLeadActions(plans: PlanService, actions: LeadActions): void {
  attached.set(plans, actions)
}

/** The Lead actions composed beside this PlanService; null when it was built outside `composePlanServices`. */
export function leadActionsOf(plans: PlanService | null | undefined): LeadActions | null {
  return plans ? attached.get(plans) ?? null : null
}
