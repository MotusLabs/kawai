import { normalizePlanContent, type PlanDetail } from '@shared/plans'
import type { DecisionCard, PlanDecisionCardView } from '@shared/planDecisions'
import type { PlanExecutionView } from '@shared/planExecution'
import type { AttentionItem } from '@shared/teamWorkspace'
import { planSummary } from '../planViewFixtures'

export const item = (id: string, extra: Partial<AttentionItem> = {}): AttentionItem => ({
  id, kind: id.split(':')[0]!, cause: `cause of ${id}`, owner: { kind: 'session', id: 'dev-1', label: 'Dev one' },
  impact: {}, nextAction: 'Act', link: { kind: 'chat', id: 'dev-1' }, requiresHuman: true, ...extra,
})
export const approval = item('approval:dev-1:req-1', { detail: { kind: 'approval', sessionId: 'dev-1', requestId: 'req-1', tool: 'Bash', command: 'bun run check', truncated: false } })
export const question = item('question:dev-1:req-2', { detail: { kind: 'question', sessionId: 'dev-1', requestId: 'req-2',
  questions: [{ question: 'Which library?', header: 'Library', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] } })

export const flowTask = { id: 't-1', title: 'Export', status: 'open', stage: 'implementing', accountable: null, groupId: null, worktree: null,
  waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false,
  stageSince: '2026-10-14T00:00:00.000Z', reworkRounds: 0, planId: null, reworkStuck: false } as never
export const flowGroup = { id: 'devs', label: 'Developers', members: [{ sessionId: 'dev-1', name: 'Dev one', spawned: true, profile: 'opus',
  status: 'working', taskId: 't-1' }] } as never

export const card = (over: Partial<DecisionCard> = {}): DecisionCard => ({
  id: 'card-1', kind: 'question', teamId: 't', planId: 'plan-1', revision: 1, change: 'api', taskId: 'task-1',
  question: 'Keep the v1 endpoint?', options: ['keep v1', 'drop v1'], context: 'Callers may still use it.',
  askedBy: { session: 'dev-1', group: 'middle-devs', profile: 'glm' },
  addressedTo: 'owner', addressedGroup: null, messageId: null, createdAt: '2026-10-14T00:00:00.000Z', ...over,
})
export const changeRow = (state: string): PlanExecutionView['changes'][number] => ({
  change: 'api', position: 0, state, step: null, waiting: null, stopReason: state === 'stopped' ? 'task-closed' : null, stopDetail: null,
  taskId: 'task-1', worktree: '/w', branch: 'api', baselineCommit: 'b', prNumber: null, prUrl: null,
  fixRounds: 0, generation: 1, passedAt: null, attempts: 1, attempt: null, instruction: null, latestRound: null, landing: null, effects: [],
} as PlanExecutionView['changes'][number])
export const planDetail = (decisions: PlanDecisionCardView[], changes: PlanExecutionView['changes'] = []): PlanDetail => ({
  plan: planSummary('plan-1', { state: 'in-progress', currentApprovedRevision: 1 }),
  revisions: [{ revision: 1, status: 'approved', content: normalizePlanContent({ goal: 'Ship', changes: [{ change: 'api' }] }),
    contentHash: 'hash-1', pin: null, author: { kind: 'agent', sessionId: 'lead' }, createdAt: '2026-10-14T00:00:00.000Z' }],
  drafts: [], events: [], linkedTasks: [], progress: null, decisions,
  executions: [{ id: 'exec-1', planId: 'plan-1', revision: 1, contentHash: 'h', reportId: 'r', inputHash: 'i', landingMode: 'direct',
    baseBranch: 'master', baseCommit: 'abc', floor: { version: 1, map: {} }, maxParallel: 2, mergeMethod: 'merge',
    state: 'running', outcome: null, stopReason: null, startedAt: '', finishedAt: null, changes } as unknown as PlanExecutionView],
})
