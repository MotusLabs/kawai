// The 9.6 export families (process-workflow-observability D7, I3): a quota
// observation fanned out to several teams is one series per account alias,
// provider and window, with its original value and time; a newer
// status-only or failed report changes neither the value nor its freshness;
// for one alias the routed account wins over a host login, then the newest
// window, and the account scope is never a label. Canonical incidents count
// recommendation episodes; a first acceptance folds the task's Table P
// partition into the stage histogram; open and blocked gauges carry each
// task's current cause; and the exported label sets match the Metrics and
// incident contracts.
import { expect, test } from 'bun:test'
import { RECOMMENDATION_KINDS } from '../../shared/processRecommendations'
import { MetricsSnapshot } from '../metrics/export/snapshot'
import { ENUMS } from '../metrics/export/registry'
import { quotaSamples } from '../metrics/export/workflowGauges'
import { ProcessObservationService } from '../metrics/observations/service'
import { QuotaObservationStore } from '../metrics/observations/quotaObservations'
import { PRIMARY_CAUSES } from '../metrics/stages/partition'
import { seedRecommendation } from './helpers/workflowFixtures'
import { schemaDb } from './schemaDb'

const T0 = Date.parse('2026-10-18T00:00:00Z')
const MIN = 60_000

function harness() {
  const db = schemaDb()
  let now = T0
  const service = new ProcessObservationService(db, () => ({}), () => now)
  const quota = new QuotaObservationStore(db, () => now)
  const write = (opts: { teams?: string[]; alias?: string; scope?: string; basis?: 'routed' | 'host-login'; percent?: number | null; outcome?: 'supported' | 'failed' }) => quota.record({
    teams: opts.teams ?? ['team-a'], providerId: 'zai', accountAlias: opts.alias ?? 'zai@zai.test', accountScope: opts.scope ?? 'scope-1',
    accountBasis: opts.basis ?? 'routed', reason: 'worker', outcome: opts.outcome ?? 'supported', observedAt: new Date(now).toISOString(),
    report: opts.percent === null || opts.percent === undefined ? null
      : { status: 'allowed', source: 'provider', receivedAt: new Date(now).toISOString(), windows: [{ key: 'zai:time_limit', label: 'Tool calls', percentUsed: opts.percent, resetsAt: null }] },
  })
  let snapshot = new MetricsSnapshot(service)
  const lines = (family: string) => {
    snapshot = new MetricsSnapshot(service)
    return snapshot.read().split('\n').filter(l => l.startsWith(`kawai_${family}{`) && !l.includes('="other"'))
  }
  return { db, service, write, lines, advance: (ms: number) => { now += ms } }
}

test('I3: a quota observation fanned out to two teams is one series with its original value and time', () => {
  const h = harness()
  h.write({ teams: ['team-a', 'team-b'], percent: 40 })
  expect(h.db.prepare('SELECT COUNT(*) AS c FROM process_quota_observations').get()).toEqual({ c: 2 })
  expect(quotaSamples(h.db)).toHaveLength(1)
  const ratio = h.lines('provider_quota_used_ratio')
  expect(ratio).toHaveLength(1)
  expect(ratio[0]).toMatch(/^kawai_provider_quota_used_ratio\{account="account_1",provider="provider_1",window="window_1",model="unknown"\} 0\.4$/)
  expect(h.lines('provider_quota_observed_timestamp_seconds')[0]).toEndWith(` ${T0 / 1000}`)
  expect(h.lines('provider_quota_fresh')[0]).toEndWith(' 1')
  expect(ratio[0]).not.toContain('team')
  h.db.close()
})

test('I3: a newer status-only or failed report keeps the value and does not freshen it; freshness is the window’s own age', () => {
  const h = harness()
  h.write({ teams: ['team-a', 'team-b'], percent: 40 })
  h.advance(11 * MIN)
  h.write({ teams: ['team-a'], percent: null, outcome: 'failed' })
  h.write({ teams: ['team-b'], percent: null })
  expect(h.lines('provider_quota_used_ratio').map(l => l.split(' ').at(-1))).toEqual(['0.4'])
  expect(h.lines('provider_quota_observed_timestamp_seconds')[0]).toEndWith(` ${T0 / 1000}`)
  expect(h.lines('provider_quota_fresh')[0]).toEndWith(' 0')
  h.db.close()
})

test('I3: under one alias the routed account wins over a newer host login, then the newest window; scope is never a label', () => {
  const h = harness()
  h.write({ scope: 'scope-1', percent: 30 })
  h.advance(MIN)
  h.write({ scope: 'host', basis: 'host-login', percent: 90 })
  expect(h.lines('provider_quota_used_ratio').map(l => l.split(' ').at(-1))).toEqual(['0.3'])
  h.advance(MIN)
  h.write({ scope: 'scope-2', percent: 55 })
  const ratio = h.lines('provider_quota_used_ratio')
  expect(ratio.map(l => l.split(' ').at(-1))).toEqual(['0.55'])
  expect(ratio[0]).not.toContain('scope')
  // A second alias is its own series.
  h.write({ alias: 'zai@other.test', percent: 10 })
  expect(h.lines('provider_quota_used_ratio')).toHaveLength(2)
  h.db.close()
})

test('canonical incidents count recommendation episodes by team, provider and kind; the label sets match the contracts', () => {
  const h = harness()
  seedRecommendation(h.db, 'team-a')
  seedRecommendation(h.db, 'team-a')
  h.db.prepare(`UPDATE process_recommendations SET provider_id = 'zai'`).run()
  expect(h.lines('limit_incidents_total')).toEqual(['kawai_limit_incidents_total{team="team_1",provider="provider_1",model="unknown",kind="quota"} 2'])
  expect(ENUMS.stage).toEqual([...PRIMARY_CAUSES])
  expect(RECOMMENDATION_KINDS.every(kind => ENUMS.kind!.includes(kind))).toBe(true)
  expect(ENUMS.reason).toEqual(expect.arrayContaining(['hold', 'dependency', 'unknown']))
  h.db.close()
})

test('a first acceptance folds its Table P partition into the stage histogram; open and blocked gauges carry the current cause', () => {
  const h = harness()
  const iso = (m: number) => new Date(T0 + m * MIN).toISOString()
  h.db.prepare(`INSERT INTO team_tasks (id, team_id, title, status, creator_kind, revision, created_at, updated_at) VALUES (?, 'team-a', 't', ?, 'human', 1, ?, ?)`)
    .run('t-done', 'done', iso(0), iso(0))
  h.db.prepare(`INSERT INTO team_tasks (id, team_id, title, status, creator_kind, revision, created_at, updated_at) VALUES (?, 'team-a', 't', ?, 'human', 1, ?, ?)`)
    .run('t-blocked', 'blocked', iso(0), iso(0))
  h.db.prepare(`INSERT INTO team_task_status_events (task_id, team_id, from_status, to_status, actor_kind, at) VALUES ('t-blocked', 'team-a', 'open', 'blocked', 'human', ?)`).run(iso(5))
  h.db.prepare(`INSERT INTO team_task_results (id, team_id, task_id, summary, tests, task_revision, submitted_by_kind, submitted_by_session, accepted_at, created_at)
    VALUES ('r1', 'team-a', 't-done', 's', '[]', 1, 'agent', 'chat-1', ?, ?)`).run(iso(60), iso(50))
  h.advance(60 * MIN)
  h.service.store.record({ sourceKey: 'acceptance:t-done', teamId: 'team-a', taskId: 't-done', kind: 'acceptance', observedAt: iso(60),
    data: { first: true, durationSeconds: 3600, mechanism: 'manual' } })
  const stage = h.lines('task_stage_duration_seconds_sum')
  expect(stage).toEqual(['kawai_task_stage_duration_seconds_sum{team="team_1",stage="unknown",state="accepted"} 3600'])
  expect(h.lines('tasks_blocked')).toEqual(['kawai_tasks_blocked{team="team_1",reason="dependency"} 1'])
  expect(h.lines('tasks_open')).toEqual(['kawai_tasks_open{team="team_1",stage="dependency"} 1'])
  expect(h.lines('tasks_oldest_age_seconds')).toEqual(['kawai_tasks_oldest_age_seconds{team="team_1",stage="dependency"} 3600'])
  h.db.close()
})
