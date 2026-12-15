// The Lead role's operational publication (plan-lead-delegation D7), the
// `plan_publish_operational` tool's service path:
// - identity: the caller's session and team, the plan in that team, a
//   non-blank command id;
// - grant, fresh writes only, from immutable inputs: a rationale, a
//   revision N that records `inherits_from`, and that base revision's
//   content naming the caller's group as `leadGroup` and delegating
//   `operationalRevisions`. N inheriting nothing is refused naming the grant
//   the current approved revision lacks, else each operational-diff
//   violation against it. A
//   recorded command id skips the grant and goes straight to replay;
// - then the human's approval commit (`approvalCommit.ts`): replay first,
//   compared over the human payload plus the rationale and the agent actor,
//   then every approval precondition with `expectedApprovedRevision =
//   N.inherits_from`, so `approved-revision-unchanged` holds the base that
//   granted it current at commit (AU). The caller's session and group are
//   re-read inside that transaction, right after replay, so a session removed
//   or moved out of the base's Lead group during the pre-reads is refused
//   with nothing written (AU). The event records the agent actor.
//   A recorded command id replays through `runPlanCommand` alone, before the
//   grant and the approval pre-reads (I6: replay precedes every mutable check).
import type { ChatSessionRecord } from '../../db'
import { loadTeamGroups } from '../../team/teamGroups'
import { inheritanceViolations } from '../../../shared/planDelegation'
import { leadGrantRefusal } from '../decisions/decisionScope'
import type { PlanService } from '../PlanService'
import type { PlanStore } from '../planStore'
import { PlanRefusal, requireCommandId, runPlanCommand, type PlanCommandOutcome } from '../planCommands'
import { commitApproval } from '../approvalCommit'

export interface PublishInput {
  planId: string
  revision: number
  contentHash: string
  rationale: string
  commandId: string
}

export interface PublicationDeps {
  plans: PlanService
  store: PlanStore
  getSession: (id: string) => ChatSessionRecord | null | undefined
  homeDir?: string
  /** A race seam between the approval pre-reads and the transaction (P11); unset in production. */
  seams?: { afterPrepare?: () => Promise<void> | void }
}

const refused = (reason: 'forbidden' | 'invalid' | 'not-found', message: string): PlanCommandOutcome => ({ ok: false, reason, message })

export async function publishOperational(deps: PublicationDeps, sessionId: string, input: PublishInput): Promise<PlanCommandOutcome> {
  const session = deps.getSession(sessionId)
  if (!session) throw new Error(`Unknown calling session: ${sessionId}`)
  const { team } = await loadTeamGroups(session.projectPath, deps.homeDir)
  const plan = deps.store.forTeam(team.teamId, input.planId)
  if (!plan) return refused('not-found', `Plan not found in this team: ${input.planId}`)
  const commandId = requireCommandId(input.commandId)
  if (typeof commandId !== 'string') return commandId
  const rationale = typeof input.rationale === 'string' ? input.rationale.trim() : ''
  const revision = deps.store.revision(plan.id, input.revision)
  const recorded = deps.store.eventByCommand(plan.id, commandId)
  if (!recorded) {
    if (!rationale) return refused('invalid', 'A Lead publication needs its rationale; an empty rationale is refused and nothing is written.')
    if (!revision) return refused('not-found', `Revision ${input.revision} does not exist.`)
    if (revision.inheritsFrom === undefined) {
      // No base grants anything, so the refusal first names the grant the
      // current approved revision lacks (G2, G3, G5), then the diff.
      const grant = leadGrantRefusal(deps.store, plan.id, session.groupId ?? null, 'operationalRevisions')
      if (grant) return refused('forbidden', `${grant} Revision ${input.revision} inherits nothing, so only the human approves it. Nothing was written.`)
      const violations = inheritanceViolations(deps.store.approvedRevision(plan.id), revision.content, revision.pin)
      return refused('forbidden', `Revision ${input.revision} inherits nothing, so it is not operational: ${violations.join(', ')}. Only the human approves it. Nothing was written.`)
    }
    const base = deps.store.revision(plan.id, revision.inheritsFrom)!
    if (base.content.leadGroup !== session.groupId) {
      return refused('forbidden', `Not the Lead role: revision ${base.revision} names group "${base.content.leadGroup ?? 'none'}" as the Lead role, not "${session.groupId ?? 'none'}". Nothing was written.`)
    }
    if (base.content.delegate?.operationalRevisions !== true) {
      return refused('forbidden', `No delegation: revision ${base.revision} does not delegate operationalRevisions. Nothing was written.`)
    }
  }
  const expectedApprovedRevision = revision?.inheritsFrom ?? null
  const actor = { kind: 'agent' as const, sessionId }
  const payload = { command: 'approve' as const, revision: input.revision, contentHash: input.contentHash, expectedApprovedRevision, rationale, actor }
  const request = { planId: plan.id, revision: input.revision, contentHash: input.contentHash, expectedApprovedRevision, commandId }
  // A recorded command replays (or is refused naming the first differing
  // field) before any mutable read: no grant, no approval pre-reads (P8, P8d).
  if (recorded) return runPlanCommand(deps.store, plan.id, commandId, payload, () => { throw new PlanRefusal('state', 'The recorded command vanished; nothing was written.') })
  const leadGroup = deps.store.revision(plan.id, revision!.inheritsFrom!)!.content.leadGroup ?? null
  const authorize = () => {
    const live = deps.getSession(sessionId)?.groupId ?? null
    if (live === null || live !== leadGroup) {
      throw new PlanRefusal('forbidden', `Not the Lead role: revision ${revision!.inheritsFrom} names group "${leadGroup ?? 'none'}" as the Lead role, and the calling session is now ${live === null ? 'gone or in no group' : `in "${live}"`}. Nothing was written.`)
    }
  }
  return commitApproval(deps.plans.approvalRun(), plan, request, payload, actor, deps.seams?.afterPrepare, authorize)
}
