// The process workflow through production composition
// (process-workflow-observability 7.3, 6.4, checkpoint 2): a real
// `ProcessWorkflow` over the metrics reader and the incident advice store,
// published through `MetricsConnections` exactly as the tab receives it.
// Digests are typed system records beside agent reports, written with no
// lead session and no message; an unchanged reassessment says so without
// copying recommendations; human commands run by key, republish the
// snapshot, and dispatch, edit, or start nothing (I1).
import { expect, test } from 'bun:test'
import type { ServerMessage } from '../../shared/types'
import type { WorkflowClientMessage } from '../../shared/metricsMessages'
import { MetricsReader } from '../metrics/computeMetrics'
import { MetricsConnections } from '../metrics/metricsConnections'
import { RecommendationStore } from '../metrics/recommendations/store'
import { ProcessReportService } from '../metrics/reportService'
import { ProcessWorkflow } from '../metrics/workflow/processWorkflow'
import { advice, appendAssessment, effectCounts, seedRecommendation } from './helpers/workflowFixtures'
import { Seed, TEAM } from './metricsSeed'

const at = (iso: string) => Date.parse(iso)
type Snapshot = Extract<ServerMessage, { type: 'process-metrics-snapshot' }>
type Result = Extract<ServerMessage, { type: 'process-proposal-result' }>

function setup(options: { workflow?: boolean } = {}) {
  const s = new Seed()
  let now = at('2026-01-01T08:00:00Z')
  const clock = () => now
  const metrics = new MetricsReader(s.db, clock)
  const reports = new ProcessReportService(s.db, metrics, { now: clock })
  const store = new RecommendationStore(s.db, clock)
  const teamScopes = { resolve: async (path: string) => (path === '/repo' ? { teamId: TEAM } : null) }
  let connections: MetricsConnections | null = null
  const workflow = options.workflow === false ? null : new ProcessWorkflow({
    db: s.db, metrics, advice: () => store, teams: () => [TEAM], now: clock, onChange: team => connections?.publish(team),
  })
  connections = new MetricsConnections({ teamScopes, metrics, reports, advice: { store } as never, workflow } as never)
  const messages: ServerMessage[] = []
  const connection = { send: (m: ServerMessage) => messages.push(m) } as never
  const snapshots = () => messages.filter((m): m is Snapshot => m.type === 'process-metrics-snapshot')
  const results = () => messages.filter((m): m is Result => m.type === 'process-proposal-result')
  const open = () => connections!.handle(connection, { type: 'process-metrics-open', teamPath: '/repo', window: '1d', slice: null })
  const command = (m: WorkflowClientMessage) => connections!.handleWorkflow(connection, m)
  return { s, workflow, store, open, command, snapshots, results, set: (iso: string) => { now = at(iso) } }
}

// @covers: process-reports › Daily digests complement agent reports › Lead unavailable
test('with no lead running, the 09:00 digest appears as a system digest beside reports that keep their own freshness', async () => {
  const { s, workflow, open, snapshots, set } = setup()
  expect(s.db.prepare('SELECT COUNT(*) AS c FROM chat_sessions').get()).toEqual({ c: 0 })
  workflow!.digests.startup()
  set('2026-01-01T09:00:00Z')
  workflow!.digests.tick()
  set('2026-01-01T11:00:00Z')
  await open()
  const snap = snapshots().at(-1)!
  const digest = snap.workflow!.digests[0]!
  expect(digest).toMatchObject({ teamId: TEAM, localDate: '2026-01-01', kind: 'scheduled', source: 'system', timeZone: 'UTC', localTime: '09:00' })
  expect(snap.workflow!.digestFreshness).toEqual({ latestId: digest.id, latestAt: '2026-01-01T09:00:00.000Z', ageHours: 2 })
  // Agent reports are separate and keep their own (empty) freshness.
  expect(snap.reports).toEqual([])
  expect(snap.freshness.map(f => [f.window, f.latestReportId, f.ageHours])).toEqual([['1d', null, null], ['3d', null, null], ['7d', null, null]])
  // Nothing impersonates an agent or messages a lead.
  expect(s.db.prepare('SELECT COUNT(*) AS c FROM process_reports').get()).toEqual({ c: 0 })
  expect(s.db.prepare('SELECT COUNT(*) AS c FROM team_messages').get()).toEqual({ c: 0 })
  s.db.close()
})

// @covers: process-recommendations › Each team receives one daily reassessment digest › No new evidence
test('an unchanged reassessment yields a no-change digest that copies no recommendation; a new version is reported as changed', async () => {
  const { s, workflow, open, snapshots, set } = setup()
  const rec = seedRecommendation(s.db, TEAM)
  appendAssessment(s.db, rec, advice('wait'), { at: '2026-01-01T07:00:00.000Z' })
  workflow!.digests.startup()
  for (const day of ['01', '02']) {
    set(`2026-01-${day}T09:00:00Z`)
    workflow!.digests.tick()
  }
  appendAssessment(s.db, rec, advice('switch', ['codex']), { at: '2026-01-03T08:00:00.000Z' })
  set('2026-01-03T09:00:00Z')
  workflow!.digests.tick()
  await open()
  const [third, second, first] = snapshots().at(-1)!.workflow!.digests
  expect(first!.content).toMatchObject({ noChange: false, recommendations: [{ id: rec, version: 1, changed: true, decisionNeeded: true }] })
  expect(second!.content).toMatchObject({ noChange: true, recommendations: [], unchangedFrom: first!.id })
  expect(third!.content).toMatchObject({ noChange: false, recommendations: [{ id: rec, version: 2, changed: true }] })
  s.db.close()
})

// @covers: process-recommendations › Each team receives one daily reassessment digest › Restart after scheduled time
test('a restart after the scheduled time writes one catch-up digest, records the missed interval, and never duplicates the date', async () => {
  const { s, workflow, open, snapshots, set } = setup()
  workflow!.digests.startup()
  set('2026-01-01T08:30:00Z')
  workflow!.stop()
  set('2026-01-02T10:00:00Z')
  workflow!.digests.startup()
  workflow!.digests.startup()
  await open()
  const snap = snapshots().at(-1)!.workflow!
  expect(snap.digests.map(d => [d.localDate, d.kind])).toEqual([['2026-01-02', 'catch-up']])
  // The repeated startup at the same instant saw no downtime: one record only.
  expect(snap.misses.map(m => [m.downFrom, m.downUntil, m.skippedDates, m.catchUpDigestId])).toEqual([
    ['2026-01-01T08:30:00.000Z', '2026-01-02T10:00:00.000Z', ['2026-01-01'], snap.digests[0]!.id],
  ])
  s.db.close()
})

test('human commands run by key through the connection, republish the snapshot, and dispatch or start nothing', async () => {
  const { s, open, command, snapshots, results } = setup()
  const rec = seedRecommendation(s.db, TEAM)
  appendAssessment(s.db, rec, advice('switch', ['codex']))
  await open()
  const effects = effectCounts(s.db)
  const decide = { type: 'process-advice-decide', teamPath: '/repo', recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' } as const
  await command(decide)
  expect(results().at(-1)).toEqual({ type: 'process-proposal-result', teamPath: '/repo', commandId: 'k1', kind: 'advice-decide', replayed: false })
  expect(snapshots()).toHaveLength(2)
  const flow = snapshots().at(-1)!.workflow!.workflows.find(w => w.recommendationId === rec)!
  expect(flow.current).toMatchObject({ decision: 'accepted', assessmentVersion: 1 })
  expect(effectCounts(s.db)).toEqual(effects)
  await command(decide)
  expect(results().at(-1)).toMatchObject({ commandId: 'k1', replayed: true })
  expect(snapshots()).toHaveLength(2)
  await command({ ...decide, decision: 'rejected' })
  expect(results().at(-1)!.error).toBe('Command key k1 was already used with a different decision.')
  await command({ type: 'process-workflow-settings', teamPath: '/repo', timeZone: 'Mars/Olympus', localTime: '09:00', cadence: 'daily',
    usageRetentionDays: 90, detailRetentionDays: 14, commandId: 'k2' })
  expect(results().at(-1)).toMatchObject({ kind: 'workflow-settings', error: expect.stringContaining('Unknown time zone') })
  await command({ type: 'process-workflow-settings', teamPath: '/repo', timeZone: 'Europe/Berlin', localTime: '07:30', cadence: 'daily',
    usageRetentionDays: 120, detailRetentionDays: 30, commandId: 'k3' })
  expect(snapshots().at(-1)!.workflow!.settings).toMatchObject({ timeZone: 'Europe/Berlin', localTime: '07:30', version: 1 })
  await command({ ...decide, teamPath: '/elsewhere', commandId: 'k4' })
  expect(results().at(-1)).toMatchObject({ commandId: 'k4', error: expect.stringContaining('/elsewhere') })
  s.db.close()
})

test('without the workflow service the snapshot carries none and a command is refused with nothing stored', async () => {
  const { s, open, command, snapshots, results } = setup({ workflow: false })
  await open()
  expect(snapshots().at(-1)!.workflow).toBeNull()
  await command({ type: 'process-workflow-settings', teamPath: '/repo', timeZone: 'UTC', localTime: '09:00', cadence: 'daily',
    usageRetentionDays: 90, detailRetentionDays: 14, commandId: 'k1' })
  expect(results().at(-1)!.error).toBe('The process workflow is not available on this server. Nothing was stored.')
  expect(s.db.prepare('SELECT COUNT(*) AS c FROM process_commands').get()).toEqual({ c: 0 })
  s.db.close()
})
