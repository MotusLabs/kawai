// Incident advice records (process-quota-history-and-incident-advice D4–D6),
// shared by the server stores, the read-only agent tools and the Metrics
// view. A recommendation is one incident episode of a team (a final quota
// limit, or a context-exhausted flag); its assessments are immutable numbered
// versions, each with the alternatives frozen at its cutoff and the evidence
// summaries it used. Advice is always provisional here: no outcome baseline
// demonstrates a saving, and every unknown cost stays unknown (no number).
// Nothing in these records approves, applies or routes anything (X3).

import type { BottleneckAssessment } from './processMetrics'

export const RECOMMENDATION_KINDS = ['quota', 'context'] as const
export type RecommendationKind = (typeof RECOMMENDATION_KINDS)[number]

export const ASSESSMENT_STATES = ['new', 'strengthened', 'revised', 'withdrawn', 'resolved'] as const
export type AssessmentState = (typeof ASSESSMENT_STATES)[number]

/** Why an alternative is excluded at the cutoff (Table E rows E2–E5). */
export type ExclusionKind = 'shared-window' | 'cooling' | 'worker-choice' | 'review-restriction' | 'group-cap' | 'profile-cap' | 'writer-slot'

/** What an assessment advises: switch to a listed alternative, wait, recover context, or nothing left to do. */
export type AdviceChoice = 'switch' | 'wait' | 'no-alternative' | 'fresh-context' | 'resolved'

export interface FrozenWindow {
  key: string
  percentUsed: number
  resetsAt: string | null
  /** Age at the cutoff, by the window's own observation time. */
  ageMs: number
}

export interface FrozenAlternative {
  profileId: string
  providerId: string
  listed: boolean
  exclusion: { kind: ExclusionKind; detail: string } | null
  /** `known` only for Table F row F1 evidence at the cutoff (E1); otherwise unknown (E6). */
  headroom: 'known' | 'unknown'
  /** The headroom reason (`fresh`, `stale`, `none`, `host-login`, …). */
  headroomReason: string
  observationId: string | null
  windows: FrozenWindow[]
}

export interface AdviceComparison {
  /** When waiting ends: the limited window's reset or the cooldown end; null when unknown. */
  wait: { until: string | null; basis: 'reset' | 'cooldown' | 'unknown' }
  /** Switch costs; unknown until outcome evidence exists. */
  switchCosts: { handoff: 'unknown'; contextRebuild: 'unknown'; execution: 'unknown'; rework: 'unknown' }
  /** A numeric saving is never claimed while a material cost is unknown. */
  savingsMs: null
}

export interface AdviceSample {
  /** Earlier observed comparisons (successful handoffs) the advice may draw on. */
  comparisons: number
  /** The statistical metrics' sample threshold. */
  threshold: number
  /** True below the threshold: the comparative metric stays insufficient. */
  small: boolean
}

export interface ProcessAdvice {
  choice: AdviceChoice
  /** Always true: no demonstrated baseline backs incident advice yet. */
  provisional: true
  summary: string
  facts: string[]
  assumptions: string[]
  unknowns: string[]
  alternatives: FrozenAlternative[]
  comparison: AdviceComparison
  sample: AdviceSample
}

export interface EvidenceSummary {
  ordinal: number
  kind: 'observation' | 'limit'
  /** The quota observation it summarizes; null for limit evidence. */
  observationId: string | null
  /** The detailed observation was pruned; this summary stays (R9). */
  expired: boolean
  providerId: string
  accountAlias: string | null
  outcome: string | null
  at: string
  windows: Array<{ key: string; percentUsed: number; resetsAt: string | null }>
}

export interface ProcessAssessment {
  id: string
  recommendationId: string
  version: number
  evaluatorVersion: string
  evidenceHash: string
  state: AssessmentState
  cutoff: string
  createdAt: string
  advice: ProcessAdvice
  evidence: EvidenceSummary[]
}

export interface ProcessRecommendation {
  id: string
  teamId: string
  kind: RecommendationKind
  episodeKey: string
  sessionId: string | null
  taskId: string | null
  groupId: string | null
  profileId: string | null
  providerId: string | null
  /** The existing attention item this advice attaches to (context-exhaustion or plan-stall), if any. */
  attentionId: string | null
  /** The incident time. */
  cutoff: string
  /** `reconstructed` when the incident's routing facts were rebuilt at startup. */
  snapshotBasis: 'incident' | 'reconstructed'
  createdAt: string
  current: ProcessAssessment | null
  versions: number
}

export interface ProcessRecommendationDetail extends ProcessRecommendation {
  /** Every assessment, oldest first. */
  assessments: ProcessAssessment[]
}

export const ADVICE_CHOICE_LABELS: Record<AdviceChoice, string> = {
  switch: 'Switch to an alternative',
  wait: 'Wait for the reset',
  'no-alternative': 'No usable alternative',
  'fresh-context': 'Recover context',
  resolved: 'Resolved',
}

export const EXCLUSION_LABELS: Record<ExclusionKind, string> = {
  'shared-window': 'shares the limited account',
  cooling: 'cooling',
  'worker-choice': 'outside the worker choice',
  'review-restriction': 'review restriction',
  'group-cap': 'group cap reached',
  'profile-cap': 'worker cap reached',
  'writer-slot': 'writer slot occupied',
}

// ---- Workflow records (process-workflow-observability D3/D5/D6) ----
// Human decisions bind to one assessment version and its action; an
// intervention is an explicit link to what was actually done; digests and
// experiments are typed system records. None of them dispatches, starts,
// switches, compacts or interrupts anything (I1).

export const ADVICE_DECISIONS = ['accepted', 'rejected', 'deferred'] as const
export type AdviceDecisionKind = (typeof ADVICE_DECISIONS)[number]

export interface AdviceDecision {
  id: string
  recommendationId: string
  assessmentId: string
  assessmentVersion: number
  /** The recommended action this decision covers (choice and eligible alternatives). */
  actionKey: string
  decision: AdviceDecisionKind
  reason: string | null
  decidedAt: string
  /** True once a newer decision exists or the current assessment recommends another action (H6). */
  superseded: boolean
}

export const INTERVENTION_TARGETS = ['assignment', 'start', 'settings', 'experiment'] as const
export type InterventionTarget = (typeof INTERVENTION_TARGETS)[number]

export interface Intervention {
  id: string
  recommendationId: string
  decisionId: string | null
  targetKind: InterventionTarget
  targetId: string
  note: string | null
  linkedAt: string
  /** The linked record was pruned or is gone; the link stays and says so. */
  expired: boolean
}

/** A recommendation's human workflow: its decisions (newest last) and interventions. */
export interface RecommendationWorkflow {
  recommendationId: string
  /** The current assessment's action key; null without an assessment. */
  actionKey: string | null
  /** The decision covering the current action, if any; null means a fresh decision is needed. */
  current: AdviceDecision | null
  decisions: AdviceDecision[]
  interventions: Intervention[]
}

/** The recommended action of an advice: what a decision approves. */
export function adviceActionKey(advice: ProcessAdvice): string {
  const eligible = advice.alternatives.filter(a => a.listed && a.exclusion === null).map(a => a.profileId).sort()
  return `${advice.choice}:${eligible.join(',')}`
}

/** Per-team digest schedule and collection retention (7.1). */
export interface WorkflowSettings {
  teamId: string
  timeZone: string
  localTime: string
  cadence: 'daily'
  usageRetentionDays: number
  detailRetentionDays: number
  /** 0 while the defaults apply. */
  version: number
  updatedAt: string | null
}

export interface DigestRecommendationRef {
  id: string
  kind: RecommendationKind
  version: number
  state: AssessmentState
  choice: AdviceChoice
  /** A new assessment version since the previous digest (or no previous digest). */
  changed: boolean
  resolved: boolean
  /** The current action has no covering human decision. */
  decisionNeeded: boolean
  interventions: number
}

export interface DigestExperimentRef {
  id: string
  version: number
  state: ExperimentState
  title: string
  outcome: ExperimentVerdict
}

export interface DigestContent {
  periodStart: string
  periodEnd: string
  evidenceHash: string
  /** The evidence equals the previous digest's: nothing is repeated (DG-5). */
  noChange: boolean
  recommendations: DigestRecommendationRef[]
  /** The digest a no-change digest defers to. */
  unchangedFrom: string | null
  bottlenecks: BottleneckAssessment[]
  experiments: DigestExperimentRef[]
}

/** A typed system digest: server-generated, never an agent's report. */
export interface ProcessDigest {
  id: string
  teamId: string
  localDate: string
  kind: 'scheduled' | 'catch-up'
  source: 'system'
  scheduledAt: string
  generatedAt: string
  timeZone: string
  localTime: string
  noChange: boolean
  content: DigestContent
}

export interface DigestMiss {
  id: string
  teamId: string
  downFrom: string
  downUntil: string
  /** Due dates in the downtime other than the caught-up latest; never backfilled. */
  skippedDates: string[]
  catchUpDigestId: string | null
}

/** Digest freshness: the newest digest's age at the read. */
export interface DigestFreshness {
  latestId: string | null
  latestAt: string | null
  ageHours: number | null
}

export const EXPERIMENT_KINDS = ['model', 'compaction'] as const
export type ExperimentKind = (typeof EXPERIMENT_KINDS)[number]
export type ExperimentState = 'recorded' | 'stopped' | 'completed'
export type ExperimentArm = 'baseline' | 'treatment'
export type ExperimentVerdict = 'undetermined' | 'treatment-sooner' | 'baseline-sooner' | 'no-difference' | 'guard-degraded'

/** A human-recorded experiment definition (D6): recording it executes nothing. */
export interface ExperimentDefinition {
  title: string
  kind: ExperimentKind
  hypothesis: string
  baseline: { label: string; settings: Record<string, string> }
  treatment: { label: string; settings: Record<string, string> }
  /** Eligible scope: groups and/or tasks of this team. */
  scope: { groups: string[]; taskIds: string[] }
  /** The objective is always time to an accepted result. */
  objective: 'acceptance-time'
  guardrails: { maxTokensPerAcceptedTask: number | null; minFirstPassYield: number | null }
  stopping: { maxDays: number | null; minAcceptedPerArm: number }
}

export interface ExperimentMember {
  arm: ExperimentArm
  targetKind: 'assignment' | 'start'
  targetId: string
  linkedAt: string
}

export interface ArmOutcome {
  arm: ExperimentArm
  /** Accepted member tasks: the acceptance-time sample. */
  accepted: number
  acceptanceHoursP50: number | null
  tokensPerAcceptedTask: number | null
  firstPassYield: number | null
  fixIterations: number | null
  /** Member tasks reopened or reworked after their first acceptance (later reopens revise quality). */
  reopened: number
  unfinished: number
  unfinishedAgeHoursMax: number | null
}

export interface ExperimentOutcome {
  /** Always observational: membership is recorded, not randomized. */
  observational: true
  verdict: ExperimentVerdict
  reason: string
  arms: ArmOutcome[]
  /** Member tasks that appear in both arms: the cohorts are confounded. */
  confounded: string[]
}

export interface CompactionSuggestion {
  /** False without observed post-compaction sizes: no measured optimum can be established (X-4). */
  measured: boolean
  compactions: number
  medianPostTokens: number | null
  thresholds: Array<{ tokens: number; source: string; count: number }>
  advice: string
}

export interface ProcessExperiment {
  id: string
  teamId: string
  version: number
  state: ExperimentState
  definition: ExperimentDefinition
  recommendationId: string | null
  recordedAt: string
  /** Every version, oldest first. */
  history: Array<{ version: number; state: ExperimentState; recordedAt: string }>
  members: ExperimentMember[]
  outcome: ExperimentOutcome
}

/**
 * The process workflow's part of the Metrics snapshot (7.3, 6.4, 8.4): the
 * team's schedule, its newest typed system digests with freshness and the
 * downtime records, the decision state of each recommendation in the
 * snapshot, and the newest experiments. Read from the stores at send time.
 */
export interface WorkflowSnapshot {
  settings: WorkflowSettings
  digests: ProcessDigest[]
  digestFreshness: DigestFreshness
  misses: DigestMiss[]
  workflows: RecommendationWorkflow[]
  experiments: ProcessExperiment[]
  /** What the team's chats loaded and did around compaction; a measured optimum only with observed post sizes. */
  compaction: CompactionSuggestion
}

export const DIGESTS_IN_SNAPSHOT = 14
export const MISSES_IN_SNAPSHOT = 10
export const EXPERIMENTS_IN_SNAPSHOT = 20
