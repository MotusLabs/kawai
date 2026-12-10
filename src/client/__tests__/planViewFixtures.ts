// Plan list and detail fixtures for the Plans view tests (durable-plans 8.x,
// plans-list-filter): summary, state and detail builders.
import type { PlanDetail, PlanRevision, PlanSummary } from '@shared/plans'
import { normalizePlanContent } from '@shared/plans'

export const planSummary = (id: string, extra: Partial<PlanSummary> = {}): PlanSummary => ({
  id, teamId: '/repo/.git', title: `Plan ${id}`, lifecycle: 'open', currentApprovedRevision: null,
  creator: { kind: 'agent', sessionId: 'lead' }, createdAt: '2026-10-14T00:00:00.000Z', updatedAt: '2026-10-14T00:00:00.000Z',
  state: 'draft', pin: null, linkedTaskCount: 0, ...extra,
})

/** A plan shown in the state `state`, titled as given; a closed state closes the lifecycle too (plans-list-filter D1). */
export const planInState = (id: string, state: PlanSummary['state'], title = `Plan ${id}`): PlanSummary =>
  planSummary(id, { state, title, ...(state === 'completed' || state === 'cancelled' ? { lifecycle: state } : {}) })

export const planDetail = (plan: PlanSummary, extra: Partial<PlanDetail> = {}): PlanDetail => ({
  plan, revisions: [{ revision: 1, status: 'in_review', content: normalizePlanContent({ goal: 'Ship' }), contentHash: 'hash-1', pin: null,
    author: { kind: 'agent', sessionId: 'lead' }, createdAt: '2026-10-14T00:00:00.000Z' }],
  drafts: [], events: [], linkedTasks: [], progress: null, ...extra,
})
