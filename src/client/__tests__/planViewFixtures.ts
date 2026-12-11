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

/** A plan body with two changes (api, then ui, which depends on it) for the detail's sections. */
export const planContent = (overrides: Record<string, unknown> = {}) => normalizePlanContent({
  goal: 'Ship plans', successCriteria: ['Plans approved in the UI'], approach: 'Mirror strategy',
  alignment: { statement: 'Serves supervised autonomy', refs: ['UC1'] },
  changes: [
    { change: 'api', group: 'middle-devs', acceptance: ['Store lands'], guidance: 'Pin the hash' },
    { change: 'ui', dependsOn: ['api'], group: 'middle-devs', extraChecks: [{ name: 'a11y', description: 'Axe clean', command: 'bun run axe' }] },
  ],
  extraChecks: [{ name: 'perf', description: 'Under 50 ms' }], acceptanceRules: ['Docs updated'],
  landing: { mode: 'integration-branch', branch: 'wave-c' }, roles: [{ group: 'middle-devs', profiles: ['default', 'glm'] }], reviewGroup: 'reviewers',
  ...overrides,
})

/** A revision of `planContent` (or `body`), pinned to strategy revision 3 unless `pin` says otherwise. */
export const planRevision = (number: number, status: PlanRevision['status'], body = planContent(), pin: PlanRevision['pin'] = { strategyId: 's1', revision: 3, hash: 'abcdef0123456789abcdef' }): PlanRevision => ({
  revision: number, status, content: body, contentHash: `hash-${number}-0123456789`, pin, author: { kind: 'agent', sessionId: 'lead' }, createdAt: '2026-10-14T00:00:00.000Z',
})

/** The detail of p1: approved and in progress, a second revision in review, a draft, two linked tasks. */
export const approvedPlanDetail = () => {
  const plan = planSummary('p1', { currentApprovedRevision: 1, state: 'in-progress', linkedTaskCount: 2, pin: planRevision(1, 'approved').pin })
  return planDetail(plan, {
    revisions: [planRevision(1, 'approved'), planRevision(2, 'in_review', planContent({ goal: 'Ship plans faster', changes: [planContent().changes[1]!, planContent().changes[0]!, { ...planContent().changes[0]!, change: 'cli' }] }))],
    drafts: [{ draftId: 'lead', baseRevision: 1, author: { kind: 'agent', sessionId: 'lead' }, content: planContent(), contentHash: 'draft-hash-0123456789', updatedAt: '2026-10-14T01:00:00.000Z' }],
    events: [
      { id: 'e1', kind: 'created', revision: null, contentHash: null, actor: { kind: 'agent', sessionId: 'lead' }, reason: null, commandId: null, draftId: null, createdAt: '2026-10-14T00:00:00.000Z' },
      { id: 'e2', kind: 'approved', revision: 1, contentHash: 'hash-1', actor: { kind: 'human', sessionId: null }, reason: null, commandId: 'c1', draftId: null, createdAt: '2026-10-14T00:10:00.000Z' },
    ],
    linkedTasks: [{ id: 't1', title: 'Build API', status: 'active', planChange: 'api' }, { id: 't9', title: 'Old docs', status: 'open', planChange: 'docs' }],
    progress: {
      changes: [
        { change: 'api', status: 'in-progress', tasks: [{ id: 't1', title: 'Build API', status: 'active', planChange: 'api' }], waitsOn: [] },
        { change: 'ui', status: 'not-started', tasks: [], waitsOn: ['api'] },
      ],
      outsideRevision: [{ id: 't9', title: 'Old docs', status: 'open', planChange: 'docs' }],
    },
  })
}
