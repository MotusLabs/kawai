// Workflow records against observation retention (process-workflow-observability
// 7.1, 6.4, "Workflow records outlive observation detail"): a team whose
// settings retain more days keeps its facts and interval detail until its own
// cutoff while other teams prune at the defaults; the settings never shorten
// retention; and once an older digest's evidence is pruned the digest stays
// readable and a link to the pruned record states that it expired.
import { expect, test } from 'bun:test'
import { MetricsReader } from '../metrics/computeMetrics'
import { ObservationStore } from '../metrics/observations/store'
import { RecommendationStore } from '../metrics/recommendations/store'
import { ProcessWorkflow } from '../metrics/workflow/processWorkflow'
import { advice, appendAssessment, seedRecommendation } from './helpers/workflowFixtures'
import { Seed } from './metricsSeed'

const DAY = 86_400_000
const A = '/a/.git'
const B = '/b/.git'

function setup() {
  const s = new Seed()
  let now = Date.parse('2026-06-01T00:00:00.000Z')
  const clock = () => now
  const store = new ObservationStore(s.db, clock)
  const advice = new RecommendationStore(s.db, clock)
  const workflow = new ProcessWorkflow({ db: s.db, metrics: new MetricsReader(s.db, clock), advice: () => advice, teams: () => [A, B], now: clock })
  const observe = (team: string, kind: string, daysAgo: number, key = `${kind}:${team}:${daysAgo}`) => {
    const at = new Date(now - daysAgo * DAY).toISOString()
    s.db.prepare(`INSERT INTO process_observations (source_key, kind, observed_at, recorded_at, version, team_id, data) VALUES (?, ?, ?, ?, 1, ?, '{}')`)
      .run(key, kind, at, at, team)
    return key
  }
  const kept = () => (s.db.prepare('SELECT source_key FROM process_observations ORDER BY source_key').all() as Array<{ source_key: string }>).map(r => r.source_key)
  return { s, store, workflow, observe, kept, advance: (days: number) => { now += days * DAY } }
}

test('a team that retains longer keeps its facts and detail until its own cutoff; other teams prune at the defaults', () => {
  const { s, store, workflow, observe, kept, advance } = setup()
  workflow.settings.update(B, { timeZone: 'UTC', localTime: '09:00', cadence: 'daily', usageRetentionDays: 120, detailRetentionDays: 30, commandId: 'k' })
  for (const team of [A, B]) {
    observe(team, 'settings', 100)
    observe(team, 'context', 20)
    observe(team, 'settings', 10)
  }
  store.prune()
  expect(kept()).toEqual(['context:/b/.git:20', 'settings:/a/.git:10', 'settings:/b/.git:10', 'settings:/b/.git:100'])
  advance(21)
  store.prune()
  expect(kept()).toEqual(['settings:/a/.git:10', 'settings:/b/.git:10'])
  expect(() => workflow.settings.update(A, { timeZone: 'UTC', localTime: '09:00', cadence: 'daily', usageRetentionDays: 60, detailRetentionDays: 14, commandId: 'k2' }))
    .toThrow('from 90 to 365')
  s.db.close()
})

// @covers: process-recommendations › Workflow records outlive observation detail › Digest after pruning
test('after the observations behind an older digest are pruned, the digest stays readable and the link states the record expired', () => {
  const { s, store, workflow, observe, advance } = setup()
  const rec = seedRecommendation(s.db, A)
  appendAssessment(s.db, rec, advice('switch', ['codex']), { at: '2026-05-31T00:00:00.000Z' })
  const settingsKey = observe(A, 'settings', 0)
  const { outcome: decision } = workflow.decisions.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'd' })
  workflow.decisions.link(A, { recommendationId: rec, decisionId: decision.id, targetKind: 'settings', targetId: settingsKey, commandId: 'l' })
  workflow.digests.startup()
  advance(0.5)
  workflow.digests.tick()
  const before = workflow.snapshot(A, [workflow.recommendation(A, rec)!])
  expect(before.digests).toHaveLength(1)
  expect(before.workflows[0]!.interventions.map(i => i.expired)).toEqual([false])
  advance(100)
  store.prune()
  expect(s.db.prepare('SELECT COUNT(*) AS c FROM process_observations WHERE source_key = ?').get(settingsKey)).toEqual({ c: 0 })
  const after = workflow.snapshot(A, [workflow.recommendation(A, rec)!])
  expect(after.digests.find(d => d.id === before.digests[0]!.id)).toEqual(before.digests[0])
  expect(after.workflows[0]!.interventions).toEqual([{ ...before.workflows[0]!.interventions[0]!, expired: true }])
  expect(after.workflows[0]!.current).toEqual(before.workflows[0]!.current)
  s.db.close()
})
