// A digest's content (process-workflow-observability D5, 7.2): the daily
// reassessment of the team's open advice, decisions, intervention links,
// experiments and bottlenecks as of the scheduled instant. Recommendations
// are referenced by id and assessment version — never copied — and sorted
// into changed (a new version since the previous digest), resolved, and
// unchanged; the bottlenecks come from the 1d metrics read at the instant.
// The evidence hash covers exactly those references and rule outcomes: when
// it equals the previous digest's, the digest says "no change" and repeats
// no item (DG-5). Reads only stores and the metrics reader — no lead
// session, no Prometheus.
import { createHash } from 'node:crypto'
import type { BottleneckAssessment } from '../../../shared/processMetrics'
import type {
  DigestContent, DigestExperimentRef, DigestRecommendationRef, ProcessRecommendationDetail, RecommendationWorkflow,
} from '../../../shared/processRecommendations'
import type { DigestStore } from './digestStore'

export interface DigestComposerDeps {
  store: DigestStore
  /** The team's recommendations with every assessment, newest first. */
  recommendations: (teamId: string) => ProcessRecommendationDetail[]
  workflow: (teamId: string, rec: ProcessRecommendationDetail) => RecommendationWorkflow
  /** Bottleneck assessments of the 1d window ending at `at`. */
  bottlenecks: (teamId: string, at: number) => BottleneckAssessment[]
  experiments: (teamId: string) => DigestExperimentRef[]
}

const DAY = 86_400_000

export function composeDigest(deps: DigestComposerDeps, teamId: string, date: string, at: number): DigestContent {
  const previous = deps.store.previous(teamId, date)
  const before = new Map((previous?.content.recommendations ?? []).map(r => [r.id, r]))
  const cutoff = new Date(at).toISOString()
  const refs: DigestRecommendationRef[] = []
  for (const rec of deps.recommendations(teamId)) {
    const versions = rec.assessments.filter(a => a.createdAt <= cutoff)
    const current = versions.at(-1)
    if (!current) continue
    const workflow = deps.workflow(teamId, rec)
    const prior = before.get(rec.id)
    const resolved = current.state === 'resolved' || current.state === 'withdrawn'
    // A recommendation resolved before the previous digest and unchanged since drops out.
    if (resolved && prior?.resolved && prior.version === current.version) continue
    refs.push({
      id: rec.id, kind: rec.kind, version: current.version, state: current.state, choice: current.advice.choice,
      resolved, changed: !prior || prior.version !== current.version,
      decisionNeeded: !resolved && workflow.current === null, interventions: workflow.interventions.length,
    })
  }
  const bottlenecks = deps.bottlenecks(teamId, at)
  const experiments = deps.experiments(teamId)
  const evidenceHash = createHash('sha256').update(JSON.stringify({
    recs: refs.map(r => [r.id, r.version, r.decisionNeeded, r.interventions]),
    bottlenecks: bottlenecks.map(b => [b.rule, b.insufficient]),
    experiments: experiments.map(e => [e.id, e.version, e.state, e.outcome]),
  })).digest('hex')
  const noChange = previous !== null && previous.content.evidenceHash === evidenceHash
  return {
    periodStart: previous?.scheduledAt ?? new Date(at - DAY).toISOString(),
    periodEnd: cutoff,
    evidenceHash,
    noChange,
    // No change: the earlier digest stands; nothing is repeated.
    recommendations: noChange ? [] : refs,
    unchangedFrom: noChange ? previous!.id : null,
    bottlenecks: noChange ? [] : bottlenecks,
    experiments: noChange ? [] : experiments,
  }
}
