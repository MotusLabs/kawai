// Base fact (j) of rework-loop-metrics task 1.1, client side, pinned against
// the unchanged build: the Metrics tab's store and view, a report's frozen
// snapshot, and the digest view take a stored snapshot holding a metric id
// and a bottleneck rule this build does not know without error — the
// condition for rolling back to the version-2 reader once a later build has
// written such snapshots (design D7, Migration Plan).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { SendClientMessage, Session } from '@shared/types'
import {
  COVERAGE_CAVEAT, METRIC_DEFS, USAGE_CAVEAT, unknownToolMeasurement, type MetricValue, type ProcessMetrics,
} from '@shared/processMetrics'
import type { ProcessReport } from '@shared/processReports'
import type { ProcessDigest, WorkflowSnapshot } from '@shared/processRecommendations'
import TeamWorkspaceView from '../components/team/TeamWorkspaceView'
import SystemDigests from '../components/team/metrics/SystemDigests'
import { handleMetricsMessage } from '../protocol/metricsMessages'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { useMetricsStore } from '../stores/metricsStore'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import type { TeamLocation } from '../utils/teamLocation'

const sendMessage: SendClientMessage = () => {}
const active: TestRenderer.ReactTestRenderer[] = []
const stat = (value: number | null, n: number) => ({ value, n, insufficient: n < 10 })
const metric = (id: string, value: number | null = null): MetricValue => ({
  id, ...stat(value, 12), baseline: stat(null, 0), approximate: false, partial: false, drill: { tasks: [], messages: [] },
} as MetricValue)
const FUTURE_RULE = { rule: 'future-rule', causes: ['fix'], share: 0.6, hours: 6, tasks: 12, insufficient: true, advice: 'a', fasterModel: 'none', form: 'x' }

/** A version-3 snapshot as a later build would store it: every known metric, one unknown id, and an unknown rule. */
const later: ProcessMetrics = {
  toolMeasurement: unknownToolMeasurement(), teamId: '/repo/.git', window: '7d', slice: null,
  periodStart: '2026-10-09T12:00:00.000Z', periodEnd: '2026-10-16T12:00:00.000Z', baselineStart: '2026-10-02T12:00:00.000Z',
  computedAt: '2026-10-16T12:00:00.000Z', minSample: 10,
  metrics: [...METRIC_DEFS.map(def => metric(def.id, def.id === 'first_pass_yield' ? 0.5 : null)), metric('future_loop_metric', 0.4)],
  usageCaveat: USAGE_CAVEAT, coverageCaveat: COVERAGE_CAVEAT, definitionVersion: 3,
  bottlenecks: [FUTURE_RULE as never],
}
const report: ProcessReport = {
  id: 'r-1', teamId: '/repo/.git', authorSession: 'chat-1', window: '7d', periodStart: later.periodStart, periodEnd: later.periodEnd,
  summary: 'Later build.', snapshot: later, createdAt: '2026-10-16T12:00:00.000Z', proposals: [],
}

const find = (root: TestRenderer.ReactTestRenderer, testId: string) =>
  root.root.findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string')
const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const mountPage = (location: TeamLocation) => {
  useTeamLocationStore.setState({ location })
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<TeamWorkspaceView teamKey={location.teamKey} location={location} sendMessage={sendMessage}
      connected connectionEpoch={0} />)
  })
  active.push(renderer)
  return renderer
}

beforeEach(() => {
  useSessionStore.setState({ sessions: [{ id: 'chat-1', name: 'lead', tmuxWindow: '', projectPath: '/repo', status: 'waiting', lastActivity: '',
    createdAt: '', source: 'managed', kind: 'chat' } as unknown as Session], hasLoaded: true })
  useTeamWorkspaceStore.setState({ views: {} })
  useMetricsStore.setState({ views: {} })
  resetTeamLocationForTests()
})
afterEach(() => {
  for (const renderer of active.splice(0)) act(() => { renderer.unmount() })
  useMetricsStore.setState({ views: {} })
  useSessionStore.setState({ sessions: [], hasLoaded: false })
  resetTeamLocationForTests()
})

test('1.1(j): the Metrics tab\'s store and view take a snapshot with an unknown metric id and bottleneck rule', () => {
  const page = mountPage({ teamKey: '/repo', tab: 'insights', window: '7d' })
  act(() => {
    handleMetricsMessage({ type: 'process-metrics-snapshot', teamPath: '/repo', teamId: later.teamId, window: '7d', slice: null,
      computedAt: later.computedAt, metrics: later, reports: [report], freshness: [], unproposed: [], recommendations: [] })
  })
  const stored = useMetricsStore.getState().views['/repo']!.metrics!
  expect(stored.metrics.at(-1)!.id).toBe('future_loop_metric' as never)
  expect(stored.bottlenecks).toEqual([FUTURE_RULE as never])
  // Known rows render; the unknown id has none.
  expect(page.root.findAll(node => node.props['data-metric-id'] === 'first_pass_yield' && typeof node.type === 'string')).toHaveLength(1)
  expect(page.root.findAll(node => node.props['data-metric-id'] === 'future_loop_metric')).toHaveLength(0)
})

test('1.1(j): a report\'s frozen snapshot with an unknown metric id opens and lists it by its id', () => {
  const page = mountPage({ teamKey: '/repo', tab: 'insights', window: '7d', id: 'r-1' })
  act(() => {
    handleMetricsMessage({ type: 'process-metrics-snapshot', teamPath: '/repo', teamId: later.teamId, window: '7d', slice: null,
      computedAt: later.computedAt, metrics: later, reports: [report], freshness: [], unproposed: [], recommendations: [] })
  })
  act(() => { find(page, 'report-snapshot-toggle')[0]!.props.onClick() })
  expect(textOf(find(page, 'report-snapshot')[0]!)).toContain('future_loop_metric0.4n 12')
})

test('1.1(j): the digest view lists an unknown bottleneck rule by rule and sufficiency', () => {
  const digest: ProcessDigest = {
    id: 'dg-1', teamId: '/repo/.git', localDate: '2026-06-02', kind: 'scheduled', source: 'system', scheduledAt: '2026-06-02T09:00:00.000Z',
    generatedAt: '2026-06-02T09:00:00.000Z', timeZone: 'UTC', localTime: '09:00', noChange: false,
    content: { periodStart: 'x', periodEnd: '2026-06-02T09:00:00.000Z', evidenceHash: 'h', noChange: false, unchangedFrom: null,
      recommendations: [], bottlenecks: [FUTURE_RULE as never], experiments: [] },
  }
  const workflow = {
    settings: { teamId: '/repo/.git', timeZone: 'UTC', localTime: '09:00', cadence: 'daily', usageRetentionDays: 90, detailRetentionDays: 14, version: 0, updatedAt: null },
    digests: [digest], digestFreshness: { latestId: 'dg-1', latestAt: digest.generatedAt, ageHours: 1 }, misses: [], workflows: [], experiments: [],
    compaction: { measured: false, compactions: 0, medianPostTokens: null, thresholds: [], advice: '' },
  } as WorkflowSnapshot
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<SystemDigests workflow={workflow} />) })
  active.push(renderer)
  expect(textOf(find(renderer, 'digest-bottlenecks')[0]!)).toBe('Bottlenecks: future-rule (insufficient sample)')
})
