// SDK-free process report model (team-process-metrics D6): reports freeze the
// metric set they were written from; proposals name one target (a group's
// file or one shared memory file), an edit, a rationale, and expected
// effects; the human decides each once; implementation is an explicit link to
// one version change of the target; outcomes and unproposed changes are
// derived at read time. Shared by the store, the agent tools, the WS
// snapshot, and the Metrics tab.
import type { MetricId, MetricStat, MetricWindow, ProcessMetrics } from './processMetrics'
import type { AssessmentState, ProcessAssessment, RecommendationKind } from './processRecommendations'

export type ProposalKind = 'change' | 'revert'
export type ProposalTargetKind = 'group' | 'memory'
export type ProposalDirection = 'up' | 'down'

export interface ExpectedEffect {
  metric: MetricId
  direction: ProposalDirection
}

/**
 * What a 1d, 3d, and 7d report may propose (process-workflow-observability
 * D4, Table W): every window carries change and revert proposals, so a short
 * window never delays one. A window proves nothing: the frozen snapshot's
 * insufficient-sample flags stay visible, and target validation, reporting
 * rights, human-only decisions and explicit links are unchanged.
 */
export const WINDOW_PROPOSAL_KINDS: Record<MetricWindow, readonly ProposalKind[]> = {
  '1d': ['change', 'revert'],
  '3d': ['change', 'revert'],
  '7d': ['change', 'revert'],
}

export const WINDOW_RULES: Record<MetricWindow, string> = {
  '1d': 'A 1d report may carry change and revert proposals.',
  '3d': 'A 3d report may carry change and revert proposals.',
  '7d': 'A 7d report may carry change and revert proposals.',
}

/** One recorded version change of a target: a start whose hash differs from the previous start's. */
export interface VersionChange {
  targetKind: ProposalTargetKind
  /** The group id, or the memory file name. */
  target: string
  startId: string
  sessionId: string
  at: string
  hash: string | null
  previousHash: string | null
}

export interface ProposalDecision {
  decision: 'accepted' | 'rejected'
  reason: string | null
  targetHashAtDecision: string | null
  decidedAt: string
}

export type LinkAction = 'link' | 'replace' | 'unlink'

export interface ProposalActor {
  kind: 'human' | 'agent'
  sessionId: string | null
}

export interface ProposalLinkEvent {
  action: LinkAction
  changeStartId: string | null
  changeHash: string | null
  changeAt: string | null
  actor: ProposalActor
  at: string
}

/** The current link: the latest link event unless it is an unlink. */
export interface ProposalLink {
  changeStartId: string
  changeHash: string | null
  changeAt: string
  actor: ProposalActor
  at: string
}

export type OutcomeState = 'as-expected' | 'opposite' | 'unchanged' | 'undetermined'

export interface ProposalEffectOutcome {
  metric: MetricId
  direction: ProposalDirection
  before: MetricStat
  after: MetricStat
  /** False when the comparison is of equal team windows around the change. */
  attributed: boolean
  state: OutcomeState
}

export interface ProcessProposal {
  id: string
  reportId: string
  kind: ProposalKind
  targetKind: ProposalTargetKind
  target: string
  edit: string
  rationale: string
  expected: ExpectedEffect[]
  revertToHash: string | null
  decision: ProposalDecision | null
  link: ProposalLink | null
  linkHistory: ProposalLinkEvent[]
  /** Other proposals whose current link names the same version change. */
  sharedWith: string[]
  /** Version changes a link may name now (accepted proposals only). */
  candidates: VersionChange[]
  /** Present once implemented. */
  outcome?: ProposalEffectOutcome[]
}

export interface ProcessReport {
  id: string
  teamId: string
  authorSession: string
  window: MetricWindow
  periodStart: string
  periodEnd: string
  summary: string
  snapshot: ProcessMetrics
  createdAt: string
  proposals: ProcessProposal[]
  /** What the report cites (process-workflow-observability 6.3); empty for older reports. */
  references?: ReportReference[]
}

/** One reference as an agent submits it: exactly one id. */
export interface ReportReferenceInput {
  recommendation_id?: string
  /** The assessment version to cite; the current one when omitted. */
  version?: number
  digest_id?: string
  proposal_id?: string
}

/**
 * A stored reference as read now: an assessment frozen at its version beside
 * the recommendation's newest, a digest, or an earlier proposal with its live
 * decision and links. A reference grants no execution or approval right.
 */
export type ReportReference =
  | { kind: 'assessment'; recommendationId: string; recommendationKind: RecommendationKind; version: number; assessment: ProcessAssessment;
    currentVersion: number; currentState: AssessmentState }
  | { kind: 'digest'; digestId: string; localDate: string; digestKind: 'scheduled' | 'catch-up' }
  | { kind: 'proposal'; proposalId: string; proposal: ProcessProposal }

/** The newest report per window and its age at the read. */
export interface ReportFreshness {
  window: MetricWindow
  latestReportId: string | null
  latestAt: string | null
  ageHours: number | null
}
