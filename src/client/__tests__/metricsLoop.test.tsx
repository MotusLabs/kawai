// rework-loop-metrics task 3.6 (D7), client side: the four loop metrics in
// the Metrics tab's Quality family — the repeat share with its guard and
// uncited marker, the unreviewed share's replacement-cause breakdown, the
// sessions metrics as context — and a report frozen under definition
// version 2, which shows its own metrics and version and no loop metric.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import {
  COVERAGE_CAVEAT, LOOP_METRIC_IDS, METRIC_DEFS, METRIC_DEF_BY_ID, USAGE_CAVEAT, unknownToolMeasurement,
  type MetricId, type MetricValue, type ProcessMetrics,
} from '@shared/processMetrics'
import type { ProcessReport } from '@shared/processReports'
import MetricFamily from '../components/team/metrics/MetricFamily'
import ReportDetail from '../components/team/metrics/ReportDetail'

const active: TestRenderer.ReactTestRenderer[] = []
afterEach(() => { for (const renderer of active.splice(0)) act(() => renderer.unmount()) })

const stat = (value: number | null, n: number) => ({ value, n, insufficient: n < 10 })
const metric = (id: string, value: number | null, n: number, extra: Partial<MetricValue> = {}): MetricValue => ({
  id: id as MetricId, ...stat(value, n), baseline: stat(null, 0), approximate: false, partial: false, drill: { tasks: [], messages: [] }, ...extra,
})
const find = (root: TestRenderer.ReactTestRenderer, testId: string) =>
  root.root.findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string')
const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const mount = (element: React.ReactElement) => {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element) })
  active.push(renderer)
  return renderer
}

test('the Quality family shows the loop metrics with the repeat share\'s guard and uncited count and the replacement causes', () => {
  const metrics = new Map<MetricId, MetricValue>([
    ['first_pass_yield', metric('first_pass_yield', 0.5, 12)],
    ['repeat_finding_share', metric('repeat_finding_share', 5 / 12, 4, { uncited: 3 })],
    ['writer_sessions_per_reviewed_task', metric('writer_sessions_per_reviewed_task', 2, 12)],
    ['reviewer_sessions_per_reviewed_task', metric('reviewer_sessions_per_reviewed_task', 1.5, 12)],
    ['unreviewed_result_share', metric('unreviewed_result_share', 0.25, 12, {
      breakdown: [{ key: 'task-revision', ...stat(1 / 12, 12), baseline: stat(null, 0) }, { key: 'unknown', ...stat(2 / 12, 12), baseline: stat(null, 0) }],
    })],
  ])
  const page = mount(<MetricFamily family="quality" metrics={metrics} caveat={COVERAGE_CAVEAT} collapsed={false} expanded={[]}
    onToggleCollapsed={() => {}} onToggleDrill={() => {}} onOpenTask={() => {}} onOpenThread={() => {}} />)
  const rows = find(page, 'metric-row')
  expect(rows.map(row => row.props['data-metric-id'])).toEqual(['first_pass_yield', ...LOOP_METRIC_IDS])
  const row = (id: string) => rows.find(r => r.props['data-metric-id'] === id)!
  const within = (id: string, testId: string) => row(id).findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string').map(textOf)
  expect(within('repeat_finding_share', 'metric-markers')[0]).toContain('3 uncited (no contract clause)')
  expect(within('repeat_finding_share', 'metric-guard')).toEqual(['Guard: First-pass review yield 50% (n=12)'])
  expect(within('unreviewed_result_share', 'metric-guard')).toEqual(['Guard: First-pass review yield 50% (n=12)'])
  expect(within('writer_sessions_per_reviewed_task', 'metric-guard')).toEqual([])
  expect(textOf(row('unreviewed_result_share'))).toContain('Unreviewed, by replacement cause')
  expect(row('unreviewed_result_share').findAll(n => n.props['data-testid'] === 'metric-breakdown-row' && typeof n.type === 'string')
    .map(n => n.props['data-key'])).toEqual(['task-revision', 'unknown'])
  // The family definitions agree: quality, with the two shares' guard.
  for (const id of LOOP_METRIC_IDS) expect(METRIC_DEF_BY_ID.get(id)!.family).toBe('quality')
})

// @covers: team-process-metrics › Loop metrics follow the quality family's rules › A report frozen before the change
test('a report frozen under definition version 2 shows its own metrics and version, with no loop metric', () => {
  const v2: ProcessMetrics = {
    toolMeasurement: unknownToolMeasurement(), teamId: '/repo/.git', window: '7d', slice: null,
    periodStart: '2026-10-09T12:00:00.000Z', periodEnd: '2026-10-16T12:00:00.000Z', baselineStart: '2026-10-02T12:00:00.000Z',
    computedAt: '2026-10-16T12:00:00.000Z', minSample: 10,
    metrics: METRIC_DEFS.filter(def => !LOOP_METRIC_IDS.includes(def.id)).map(def => metric(def.id, def.id === 'first_pass_yield' ? 0.5 : null, 12)),
    usageCaveat: USAGE_CAVEAT, coverageCaveat: COVERAGE_CAVEAT, definitionVersion: 2,
  }
  const report: ProcessReport = {
    id: 'r-2', teamId: '/repo/.git', authorSession: 'chat-1', window: '7d', periodStart: v2.periodStart, periodEnd: v2.periodEnd,
    summary: 'Before the loop metrics.', snapshot: v2, createdAt: v2.computedAt, proposals: [],
  }
  const page = mount(<ReportDetail teamPath="/repo" report={report} sendMessage={() => {}} connected nameOf={id => id} onBack={() => {}} />)
  const toggle = find(page, 'report-snapshot-toggle')[0]!
  expect(textOf(toggle)).toContain('definition version 2')
  act(() => { toggle.props.onClick() })
  const labels = find(page, 'report-snapshot')[0]!.findAll(node => node.type === 'tr').map(tr => textOf(tr.children[0] as TestRenderer.ReactTestInstance))
  expect(labels).toEqual(v2.metrics.map(m => METRIC_DEF_BY_ID.get(m.id)!.label))
  for (const id of LOOP_METRIC_IDS) expect(labels).not.toContain(METRIC_DEF_BY_ID.get(id)!.label)
  expect(textOf(find(page, 'report-snapshot')[0]!)).toContain('50%')
})
