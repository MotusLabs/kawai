// Fixtures for the process workflow tests (process-workflow-observability
// D3/D5/D6): incident recommendations and assessment versions written as
// raw rows the production `RecommendationStore` reads, and counts of every
// table a chat lifecycle or dispatch effect would write (the I1 witness).
import type { Database } from 'bun:sqlite'
import type { AdviceChoice, AssessmentState, FrozenAlternative, ProcessAdvice } from '../../../shared/processRecommendations'

export function advice(choice: AdviceChoice, eligible: string[] = [], excluded: string[] = []): ProcessAdvice {
  const alt = (profileId: string, ok: boolean): FrozenAlternative => ({
    profileId, providerId: `${profileId}-provider`, listed: true,
    exclusion: ok ? null : { kind: 'cooling', detail: 'cooling' },
    headroom: 'unknown', headroomReason: 'none', observationId: null, windows: [],
  })
  return {
    choice, provisional: true, summary: `${choice} advice`, facts: [], assumptions: [], unknowns: [],
    alternatives: [...eligible.map(p => alt(p, true)), ...excluded.map(p => alt(p, false))],
    comparison: { wait: { until: null, basis: 'unknown' }, switchCosts: { handoff: 'unknown', contextRebuild: 'unknown', execution: 'unknown', rework: 'unknown' }, savingsMs: null },
    sample: { comparisons: 0, threshold: 10, small: true },
  }
}

let n = 0

export function seedRecommendation(db: Database, teamId: string, opts: { id?: string; at?: string } = {}): string {
  const id = opts.id ?? `rec-${++n}`
  const at = opts.at ?? '2026-01-01T00:00:00.000Z'
  db.prepare(`INSERT INTO process_recommendations (id, team_id, kind, episode_key, cutoff, snapshot_json, snapshot_basis, created_at)
    VALUES (?, ?, 'quota', ?, ?, '{}', 'incident', ?)`).run(id, teamId, `episode-${id}`, at, at)
  return id
}

/** Appends the next assessment version of a recommendation. */
export function appendAssessment(db: Database, recommendationId: string, a: ProcessAdvice,
  opts: { state?: AssessmentState; at?: string } = {}): { id: string; version: number } {
  const latest = db.prepare('SELECT MAX(version) AS v FROM process_assessments WHERE recommendation_id = ?').get(recommendationId) as { v: number | null }
  const version = (latest.v ?? 0) + 1
  const id = `asm-${recommendationId}-${version}`
  const at = opts.at ?? `2026-01-01T00:0${Math.min(version, 9)}:00.000Z`
  db.prepare(`INSERT INTO process_assessments (id, recommendation_id, version, evaluator_version, evidence_hash, source_position,
    state, cutoff, advice_json, created_at) VALUES (?, ?, ?, 'test', ?, ?, ?, ?, ?, ?)`)
    .run(id, recommendationId, version, `hash-${id}`, String(version).padStart(8, '0'), opts.state ?? (version === 1 ? 'new' : 'revised'), at, JSON.stringify(a), at)
  return { id, version }
}

/** Row counts of every table a dispatch, chat start/switch/compaction, or file edit would touch. */
export function effectCounts(db: Database): Record<string, number> {
  const out: Record<string, number> = {}
  for (const table of ['team_messages', 'team_task_assignments', 'chat_sessions', 'agent_starts', 'team_tasks', 'team_task_revisions',
    'process_proposal_decisions', 'process_proposal_link_events', 'process_workflow_settings']) {
    out[table] = (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c
  }
  return out
}
