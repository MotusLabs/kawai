// The Metrics tab's bottleneck section (rework-loop-metrics task 2.4, D7):
// one component test per entry kind with its share, hours, task count,
// sufficiency, form and median age; the whole live assessment rendered
// through the tab in the read's order; a stored version-2 snapshot renders
// its own entries and values with no new entry; the definition version is 3.
// The digest view (unchanged, task 2.5) lists a stored digest's new entries
// by rule and sufficiency only.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { SendClientMessage, Session } from '@shared/types'
import type { ProcessDigest, WorkflowSnapshot } from '@shared/processRecommendations'
import {
  COVERAGE_CAVEAT, METRIC_DEFINITION_VERSION, USAGE_CAVEAT, unknownToolMeasurement, type BottleneckAssessment, type ProcessMetrics,
} from '@shared/processMetrics'
import TeamWorkspaceView from '../components/team/TeamWorkspaceView'
import Bottlenecks from '../components/team/metrics/Bottlenecks'
import SystemDigests from '../components/team/metrics/SystemDigests'
import { formatAge } from '../components/team/metrics/metricFormat'
import { handleMetricsMessage } from '../protocol/metricsMessages'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { useMetricsStore } from '../stores/metricsStore'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'

const sendMessage: SendClientMessage = () => {}
const active: TestRenderer.ReactTestRenderer[] = []

const execution: BottleneckAssessment = { rule: 'execution', causes: ['execution', 'fix', 'review-running'], share: 560 / 800, hours: 560, tasks: 12,
  insufficient: false, advice: 'Agent execution dominates.', fasterModel: 'guarded' }
const rework: BottleneckAssessment = { rule: 'rework', causes: ['fix'], share: 474 / 563, hours: 474, tasks: 20, insufficient: false,
  advice: 'Read first-pass review yield and fix iterations.', fasterModel: 'none', form: 'execution' }
const fallback: BottleneckAssessment = { ...rework, share: 100 / 165, hours: 100, tasks: 15, form: 'all-agent-time' }
const thin: BottleneckAssessment = { ...rework, share: 0.75, hours: 30, tasks: 4, insufficient: true }
const idle: BottleneckAssessment = { rule: 'idle-backlog', causes: [], share: 7224 / 8224, hours: 7224, tasks: 43, insufficient: false,
  advice: 'Open tasks with no activity in the window.', fasterModel: 'none', ageP50Hours: 33 * 24 }

const find = (root: TestRenderer.ReactTestRenderer, testId: string) =>
  root.root.findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string')
const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
/** Each rendered entry as [rule, its facts line]. */
const rows = (root: TestRenderer.ReactTestRenderer) =>
  find(root, 'metrics-bottleneck').map(row => [row.props['data-rule'], textOf(row.findAll(n => n.props['data-testid'] === 'metrics-bottleneck-facts')[0]!)])

function render(entries: BottleneckAssessment[]) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<Bottlenecks entries={entries} />) })
  active.push(renderer)
  return renderer
}

const snapshotOf = (version: number, bottlenecks: BottleneckAssessment[]): ProcessMetrics => ({
  toolMeasurement: unknownToolMeasurement(), teamId: '/repo/.git', window: '7d', slice: null,
  periodStart: '2026-11-23T00:00:00.000Z', periodEnd: '2026-11-30T00:00:00.000Z', baselineStart: '2026-11-16T00:00:00.000Z',
  computedAt: '2026-11-30T00:00:00.000Z', minSample: 10, metrics: [], usageCaveat: USAGE_CAVEAT, coverageCaveat: COVERAGE_CAVEAT,
  definitionVersion: version, bottlenecks,
})
function mountTab(snapshot: ProcessMetrics) {
  useTeamLocationStore.setState({ location: { teamKey: '/repo', tab: 'insights', window: '7d' } })
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<TeamWorkspaceView teamKey="/repo" location={{ teamKey: '/repo', tab: 'insights', window: '7d' }}
      sendMessage={sendMessage} connected connectionEpoch={0} />)
  })
  active.push(renderer)
  act(() => {
    handleMetricsMessage({ type: 'process-metrics-snapshot', teamPath: '/repo', teamId: snapshot.teamId, window: '7d', slice: null,
      computedAt: snapshot.computedAt, metrics: snapshot, reports: [], freshness: [], unproposed: [], recommendations: [] })
  })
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

test('the definition version is 3', () => {
  expect(METRIC_DEFINITION_VERSION).toBe(3)
})

test('a rework entry shows its share, hours, task count, sufficiency, and form', () => {
  expect(rows(render([rework]))).toEqual([['rework', '84.2% share · 474 h · 20 tasks · fix over fix and execution time · sufficient sample']])
  expect(rows(render([fallback]))).toEqual([['rework', '60.6% share · 100 h · 15 tasks · fix over all agent time · sufficient sample']])
  expect(rows(render([thin]))).toEqual([['rework', '75% share · 30 h · 4 tasks · fix over fix and execution time · insufficient sample']])
})

test('an idle-backlog entry shows its share, hours, task count, median age, and sufficiency', () => {
  expect(rows(render([idle]))).toEqual([['idle-backlog', '87.8% share · 7224 h · 43 tasks · median age 33 d · sufficient sample']])
  expect([formatAge(47), formatAge(48), formatAge(60)]).toEqual(['47 h', '2 d', '2.5 d'])
})

test('the live assessment renders whole through the tab, in the read\'s order, each entry with its advice', () => {
  const page = mountTab(snapshotOf(3, [execution, rework, idle]))
  expect(rows(page)).toEqual([
    ['execution', '70% share · 560 h · 12 tasks · sufficient sample'],
    ['rework', '84.2% share · 474 h · 20 tasks · fix over fix and execution time · sufficient sample'],
    ['idle-backlog', '87.8% share · 7224 h · 43 tasks · median age 33 d · sufficient sample'],
  ])
  expect(textOf(find(page, 'metrics-bottlenecks')[0]!)).toContain('Read first-pass review yield and fix iterations.')
})

test('a stored version-2 snapshot renders its own entries and values, and no new entry', () => {
  const legacy: BottleneckAssessment = { rule: 'intentional-wait', causes: ['hold', 'dependency'], share: 7344 / 8024, hours: 7344, tasks: 55,
    insufficient: false, advice: 'Holds and dependency waits are intentional.', fasterModel: 'none' }
  const page = mountTab(snapshotOf(2, [legacy]))
  expect(rows(page)).toEqual([['intentional-wait', '91.5% share · 7344 h · 55 tasks · sufficient sample']])
  expect(find(page, 'metrics-bottleneck').some(row => row.props['data-rule'] === 'rework' || row.props['data-rule'] === 'idle-backlog')).toBe(false)
})

test('no entry: the section says no rule fires', () => {
  const page = mountTab(snapshotOf(3, []))
  expect(rows(page)).toEqual([])
  expect(find(page, 'metrics-bottlenecks-empty')).toHaveLength(1)
})

test('the digest view lists stored rework and idle-backlog entries by rule and sufficiency only', () => {
  const digest: ProcessDigest = {
    id: 'dg-1', teamId: '/repo/.git', localDate: '2026-11-04', kind: 'scheduled', source: 'system', scheduledAt: '2026-11-04T09:00:00.000Z',
    generatedAt: '2026-11-04T09:00:30.000Z', timeZone: 'UTC', localTime: '09:00', noChange: false,
    content: { periodStart: '2026-11-03T09:00:00.000Z', periodEnd: '2026-11-04T09:00:00.000Z', evidenceHash: 'h', noChange: false, unchangedFrom: null,
      recommendations: [], bottlenecks: [execution, thin, idle], experiments: [] },
  }
  const workflow = {
    settings: { teamId: '/repo/.git', timeZone: 'UTC', localTime: '09:00', cadence: 'daily', usageRetentionDays: 90, detailRetentionDays: 14, version: 0, updatedAt: null },
    digests: [digest], digestFreshness: { latestId: 'dg-1', latestAt: digest.generatedAt, ageHours: 1 }, misses: [], workflows: [], experiments: [],
    compaction: { measured: false, compactions: 0, medianPostTokens: null, thresholds: [], advice: '' },
  } as WorkflowSnapshot
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<SystemDigests workflow={workflow} />) })
  active.push(renderer)
  const text = textOf(find(renderer, 'digest-bottlenecks')[0]!)
  expect(text).toBe('Bottlenecks: execution, rework (insufficient sample), idle-backlog')
  // No hours, share, count, form, or age reach the view.
  expect(text).not.toMatch(/\d|form|age|share/)
})
