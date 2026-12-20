// team-pending-feedback: the Metrics fixtures the change's test files share —
// one report with three proposals (new, decided and open to link, linked), an
// incident recommendation with two assessments, the recorded experiment and
// the workflow snapshot that carries it, and the repository that owns the two
// team keys. Pure data: nothing here touches a store, the router or the
// network.
import type { WorkspaceRepository } from '@shared/workspace'
import type { ProcessAssessment, ProcessExperiment, ProcessRecommendationDetail, WorkflowSnapshot } from '@shared/processRecommendations'
import type { ProcessProposal, ProcessReport, VersionChange } from '@shared/processReports'
import { windowMetrics } from './pendingMetricsSnapshot'

/** The main checkout: the team key the reports, recommendations and experiments name. */
export const TEAM = '/repo'
/** A linked worktree of the same repository: its own team key until the workspace snapshot reports the repository. */
export const WORKTREE = '/repo/worktree'
export const AT = '2026-12-19T10:00:00.000Z'

/** The `kind` the server's `process-proposal-result` carries for each command (`metricsConnections.ts`, the workflow handlers). */
export const RESULT_KIND = {
  'process-proposal-decide': 'decide', 'process-proposal-link': 'link', 'process-advice-decide': 'advice-decide',
  'process-intervention-link': 'intervention-link', 'process-workflow-settings': 'workflow-settings', 'process-experiment': 'experiment',
} as const
/** A metrics command the page sent. */
export type Command = { type: keyof typeof RESULT_KIND; commandId: string }

/** The discovered repository: `TEAM` is its main checkout and `WORKTREE` a linked worktree, so the view migration maps the worktree's key to `TEAM`. */
export const REPOSITORY = {
  id: 'r', name: 'repo', commonDir: `${TEAM}/.git`, branches: [],
  worktrees: [{ path: TEAM, isMain: true }, { path: WORKTREE, isMain: false }],
} as unknown as WorkspaceRepository

export const change = (startId: string, hash: string, previousHash = 'aaaaaaaaaaaa'): VersionChange => ({
  targetKind: 'group', target: 'reviewers', startId, sessionId: 'chat-rev', at: '2026-10-15T10:00:00.000Z', hash, previousHash,
})
export const proposal = (id: string, extra: Partial<ProcessProposal> = {}): ProcessProposal => ({
  id, reportId: 'r-1', kind: 'change', targetKind: 'group', target: 'reviewers', edit: 'Ask for tests first.', rationale: 'Fail rate rose.',
  expected: [{ metric: 'finding_fail_rate', direction: 'down' }], revertToHash: null, decision: null, link: null, linkHistory: [],
  sharedWith: [], candidates: [], ...extra,
})
export const accepted = { decision: 'accepted' as const, reason: null, targetHashAtDecision: 'aaaaaaaaaaaa', decidedAt: '2026-10-14T10:00:00.000Z' }
export const humanLink = { changeStartId: 's-b', changeHash: 'bbbbbbbbbbbb', changeAt: '2026-10-15T10:00:00.000Z', actor: { kind: 'agent' as const, sessionId: 'chat-1' }, at: '2026-10-15T11:00:00.000Z' }
export const report: ProcessReport = {
  id: 'r-1', teamId: `${TEAM}/.git`, authorSession: 'chat-1', window: '7d',
  periodStart: '2026-10-09T12:00:00.000Z', periodEnd: '2026-10-16T12:00:00.000Z', summary: 'Review fail rate rose; ask reviewers for tests first.',
  snapshot: windowMetrics(TEAM, AT), createdAt: '2026-10-16T12:00:00.000Z',
  proposals: [
    proposal('p-new'),
    proposal('p-open', { decision: accepted, candidates: [change('s-b', 'bbbbbbbbbbbb'), change('s-c', 'cccccccccccc')] }),
    proposal('p-done', {
      decision: accepted, link: humanLink, candidates: [change('s-b', 'bbbbbbbbbbbb'), change('s-c', 'cccccccccccc')],
      linkHistory: [{ action: 'link', changeStartId: 's-b', changeHash: 'bbbbbbbbbbbb', changeAt: humanLink.changeAt, actor: humanLink.actor, at: humanLink.at }],
    }),
  ],
}

export const assessment = (version: number, recommendationId: string): ProcessAssessment => ({
  id: `asm-${version}`, recommendationId, version, evaluatorVersion: 'test', evidenceHash: `h${version}`,
  state: version === 1 ? 'new' : 'revised', cutoff: '2026-06-01T12:00:00.000Z', createdAt: '2026-06-01T12:00:01.000Z', evidence: [],
  advice: {
    choice: version === 1 ? 'wait' : 'switch', provisional: true, summary: 'Advice.', facts: [], assumptions: [], unknowns: [], alternatives: [],
    comparison: { wait: { until: null, basis: 'unknown' }, switchCosts: { handoff: 'unknown', contextRebuild: 'unknown', execution: 'unknown', rework: 'unknown' }, savingsMs: null },
    sample: { comparisons: 0, threshold: 10, small: true },
  },
})
/** One quota incident on `glm` with two assessments; the current advice (v2) says switch. */
export const recommendation = (id: string): ProcessRecommendationDetail => ({
  id, teamId: `${TEAM}/.git`, kind: 'quota', episodeKey: 'e', sessionId: null, taskId: null, groupId: null, profileId: 'glm', providerId: 'zai',
  attentionId: null, cutoff: '2026-06-01T12:00:00.000Z', snapshotBasis: 'incident', createdAt: '2026-06-01T12:00:00.000Z',
  current: assessment(2, id), versions: 2, assessments: [assessment(1, id), assessment(2, id)],
})
export const incident: ProcessRecommendationDetail = recommendation('rec-1')

export const experiment: ProcessExperiment = {
  id: 'exp-1', teamId: `${TEAM}/.git`, version: 1, state: 'recorded', recommendationId: null, recordedAt: '2026-06-03T09:00:00.000Z', history: [], members: [],
  definition: { title: 'Lower threshold', kind: 'compaction', hypothesis: 'Sooner.', baseline: { label: 'current', settings: {} },
    treatment: { label: 'lower', settings: {} }, scope: { groups: ['devs'], taskIds: [] }, objective: 'acceptance-time',
    guardrails: { maxTokensPerAcceptedTask: null, minFirstPassYield: null }, stopping: { maxDays: null, minAcceptedPerArm: 10 } },
  outcome: { observational: true, verdict: 'undetermined', reason: 'Undetermined: each arm needs 10 accepted tasks.',
    confounded: ['t-9'], arms: (['baseline', 'treatment'] as const).map(arm => ({ arm, accepted: 3, acceptanceHoursP50: 4, tokensPerAcceptedTask: null,
      firstPassYield: null, fixIterations: null, reopened: 0, unfinished: 0, unfinishedAgeHoursMax: null })) },
}
export const workflow: WorkflowSnapshot = {
  settings: { teamId: `${TEAM}/.git`, timeZone: 'UTC', localTime: '09:00', cadence: 'daily', usageRetentionDays: 90, detailRetentionDays: 14, version: 0, updatedAt: null },
  digests: [], digestFreshness: { latestId: null, latestAt: null, ageHours: null }, misses: [],
  workflows: [{ recommendationId: 'rec-1', actionKey: 'switch:', current: null, decisions: [], interventions: [] }],
  experiments: [experiment],
  compaction: { measured: false, compactions: 0, medianPostTokens: null, thresholds: [], advice: 'No post-compaction size was observed.' },
}
