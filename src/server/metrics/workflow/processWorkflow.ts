// The process workflow composition (process-workflow-observability D3/D5/
// D6, invariant I4): one object the manager builds, starts and stops beside
// its incident advice. It owns the per-team settings, the human advice
// decisions and intervention links, the experiments, and the daily digest
// scheduler with its composer, all over the manager's database, the shared
// metrics reader and the advice store. Its only outward effect is
// `onChange(teamId)` after a commit, which republishes the Metrics snapshot;
// it holds no chat, mailbox, routing or dispatch handle (I1).
import type { Database } from 'bun:sqlite'
import {
  DIGESTS_IN_SNAPSHOT, EXPERIMENTS_IN_SNAPSHOT, MISSES_IN_SNAPSHOT,
  type DigestFreshness, type ProcessRecommendationDetail, type WorkflowSnapshot,
} from '../../../shared/processRecommendations'
import type { MetricsReader } from '../computeMetrics'
import type { RecommendationStore } from '../recommendations/store'
import { compactionSuggestion } from './compactionSuggestion'
import { AdviceDecisionService } from './decisions'
import { composeDigest } from './digestContent'
import { DigestScheduler } from './digestScheduler'
import { ExperimentService } from './experiments'
import { WorkflowSettingsStore } from './settings'

export interface ProcessWorkflowDeps {
  db: Database
  metrics: Pick<MetricsReader, 'readAt'>
  /** The incident advice store; absent leaves decisions with nothing to decide. */
  advice: () => Pick<RecommendationStore, 'list' | 'get'> | null
  /** The teams digests are due for; defaults to every team with a recorded session or task (`knownWorkflowTeams`). */
  teams?: () => string[]
  now?: () => number
  onChange?: (teamId: string) => void
}

export const RECOMMENDATIONS_IN_DIGEST = 50

/**
 * Every team Kawai has durable rows for — a directory session or a task — so
 * a digest is due whether or not any of its chats is running (Table D DG-1).
 */
export function knownWorkflowTeams(db: Database): string[] {
  return (db.prepare(`SELECT team_id FROM team_session_directory UNION SELECT team_id FROM team_tasks ORDER BY 1`).all() as Array<{ team_id: string }>)
    .map(row => row.team_id)
}

export class ProcessWorkflow {
  readonly settings: WorkflowSettingsStore
  readonly decisions: AdviceDecisionService
  readonly experiments: ExperimentService
  readonly digests: DigestScheduler

  constructor(private readonly deps: ProcessWorkflowDeps) {
    const now = deps.now ?? Date.now
    const onCommit = (teamId: string) => deps.onChange?.(teamId)
    this.settings = new WorkflowSettingsStore(deps.db, now, onCommit)
    this.decisions = new AdviceDecisionService(deps.db, (teamId, id) => deps.advice()?.get(teamId, id) ?? null, { now, onCommit })
    this.experiments = new ExperimentService(deps.db, { now, onCommit })
    this.digests = new DigestScheduler({
      db: deps.db, settings: this.settings, teams: deps.teams ?? (() => knownWorkflowTeams(deps.db)), now, onDigest: onCommit,
      compose: (teamId, date, at) => composeDigest({
        store: this.digests.store,
        recommendations: id => this.recommendations(id),
        workflow: (team, rec) => this.decisions.workflow(team, rec),
        // The Metrics read's own assessment (rework-loop-metrics D2): the digest never builds its own input.
        bottlenecks: (team, end) => deps.metrics.readAt(team, '1d', null, end).bottlenecks ?? [],
        experiments: team => this.experiments.list(team).map(e => ({
          id: e.id, version: e.version, state: e.state, title: e.definition.title, outcome: e.outcome.verdict,
        })),
      }, teamId, date, at),
    })
  }

  /** The team's newest recommendations with every assessment (team-bound). */
  recommendations(teamId: string, limit = RECOMMENDATIONS_IN_DIGEST): ProcessRecommendationDetail[] {
    const store = this.deps.advice()
    if (!store) return []
    return store.list(teamId, limit).flatMap(rec => store.get(teamId, rec.id) ?? [])
  }

  /** One recommendation of the team with every assessment; null for another team's or an unknown id. */
  recommendation(teamId: string, id: string): ProcessRecommendationDetail | null {
    return this.deps.advice()?.get(teamId, id) ?? null
  }

  /** The Metrics snapshot's workflow part for `recommendations` (already team-bound). */
  snapshot(teamId: string, recommendations: readonly ProcessRecommendationDetail[]): WorkflowSnapshot {
    const digests = this.digests.store.digests(teamId, DIGESTS_IN_SNAPSHOT)
    return {
      settings: this.settings.get(teamId),
      digests,
      digestFreshness: digestFreshness(digests[0] ?? null, this.now()),
      misses: this.digests.store.misses(teamId, MISSES_IN_SNAPSHOT),
      workflows: recommendations.map(rec => this.decisions.workflow(teamId, rec)),
      experiments: this.experiments.list(teamId, EXPERIMENTS_IN_SNAPSHOT),
      compaction: compactionSuggestion(this.deps.db, teamId),
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  start(): void {
    this.digests.start()
  }

  stop(): void {
    this.digests.stop()
  }
}

/** The newest digest's age; a team with none reads all null. */
export function digestFreshness(latest: { id: string; generatedAt: string } | null, now: number): DigestFreshness {
  if (!latest) return { latestId: null, latestAt: null, ageHours: null }
  return { latestId: latest.id, latestAt: latest.generatedAt, ageHours: Math.max(0, (now - Date.parse(latest.generatedAt)) / 3_600_000) }
}
