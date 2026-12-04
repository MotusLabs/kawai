// The Metrics tab's process workflow (process-workflow-observability 6.4,
// 7.1, 7.3): system digests read as Kawai's, apart from agent reports, with
// freshness, catch-up, no-change, and downtime records that never backfill;
// an opened recommendation shows its decision state — a changed action needs
// a fresh decision, superseded ones stay visible — sends keyed decisions and
// intervention links, and states expired links; the settings form sends a
// keyed command and shows a refusal; the store keeps the workflow snapshot.
import { afterEach, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ProcessAssessment, ProcessDigest, ProcessRecommendationDetail, WorkflowSnapshot } from '@shared/processRecommendations'
import type { ClientMessage } from '@shared/types'
import IncidentAdvice from '../components/team/metrics/IncidentAdvice'
import SystemDigests from '../components/team/metrics/SystemDigests'
import WorkflowSettingsForm from '../components/team/metrics/WorkflowSettingsForm'
import Experiments from '../components/team/metrics/Experiments'
import { closedMetricsView, useMetricsStore } from '../stores/metricsStore'

const active: TestRenderer.ReactTestRenderer[] = []
afterEach(() => {
  for (const renderer of active.splice(0)) act(() => renderer.unmount())
  useMetricsStore.setState({ views: {} })
})

const TEAM = '/repo'
const assessment = (version: number): ProcessAssessment => ({
  id: `asm-${version}`, recommendationId: 'rec-1', version, evaluatorVersion: 'test', evidenceHash: `h${version}`,
  state: version === 1 ? 'new' : 'revised', cutoff: '2026-06-01T12:00:00.000Z', createdAt: '2026-06-01T12:00:01.000Z', evidence: [],
  advice: {
    choice: version === 1 ? 'wait' : 'switch', provisional: true, summary: 'Advice.', facts: [], assumptions: [], unknowns: [], alternatives: [],
    comparison: { wait: { until: null, basis: 'unknown' }, switchCosts: { handoff: 'unknown', contextRebuild: 'unknown', execution: 'unknown', rework: 'unknown' }, savingsMs: null },
    sample: { comparisons: 0, threshold: 10, small: true },
  },
})
const incident: ProcessRecommendationDetail = {
  id: 'rec-1', teamId: '/repo/.git', kind: 'quota', episodeKey: 'e', sessionId: null, taskId: null, groupId: null, profileId: 'glm', providerId: 'zai',
  attentionId: null, cutoff: '2026-06-01T12:00:00.000Z', snapshotBasis: 'incident', createdAt: '2026-06-01T12:00:00.000Z',
  current: assessment(2), versions: 2, assessments: [assessment(1), assessment(2)],
}
const digest = (localDate: string, extra: Partial<ProcessDigest> = {}, content: Partial<ProcessDigest['content']> = {}): ProcessDigest => ({
  id: `dg-${localDate}`, teamId: '/repo/.git', localDate, kind: 'scheduled', source: 'system', scheduledAt: `${localDate}T09:00:00.000Z`,
  generatedAt: `${localDate}T09:00:00.000Z`, timeZone: 'UTC', localTime: '09:00', noChange: false, ...extra,
  content: { periodStart: 'x', periodEnd: `${localDate}T09:00:00.000Z`, evidenceHash: 'h', noChange: false, unchangedFrom: null,
    recommendations: [{ id: 'rec-1', kind: 'quota', version: 2, state: 'revised', choice: 'switch', changed: true, resolved: false, decisionNeeded: true, interventions: 0 }],
    bottlenecks: [], experiments: [], ...content },
})
const workflow: WorkflowSnapshot = {
  settings: { teamId: '/repo/.git', timeZone: 'UTC', localTime: '09:00', cadence: 'daily', usageRetentionDays: 90, detailRetentionDays: 14, version: 0, updatedAt: null },
  digests: [digest('2026-06-03', { kind: 'catch-up' }), digest('2026-06-02', {}, { noChange: true, recommendations: [], unchangedFrom: 'dg-2026-06-01' })],
  digestFreshness: { latestId: 'dg-2026-06-03', latestAt: '2026-06-03T09:00:00.000Z', ageHours: 5.5 },
  misses: [{ id: 'm1', teamId: '/repo/.git', downFrom: '2026-05-31T20:00:00.000Z', downUntil: '2026-06-03T10:00:00.000Z', skippedDates: ['2026-06-01', '2026-06-02'], catchUpDigestId: 'dg-2026-06-03' }],
  workflows: [{
    recommendationId: 'rec-1', actionKey: 'switch:', current: null,
    decisions: [{ id: 'd1', recommendationId: 'rec-1', assessmentId: 'asm-1', assessmentVersion: 1, actionKey: 'wait:', decision: 'accepted', reason: null, decidedAt: '2026-06-01T12:30:00.000Z', superseded: true }],
    interventions: [{ id: 'i1', recommendationId: 'rec-1', decisionId: 'd1', targetKind: 'settings', targetId: 'obs-9', note: null, linkedAt: '2026-06-01T13:00:00.000Z', expired: true }],
  }],
  experiments: [],
  compaction: { measured: false, compactions: 0, medianPostTokens: null, thresholds: [], advice: 'No post-compaction size was observed.' },
}

const byId = (r: TestRenderer.ReactTestRenderer, id: string) => r.root.findAll(n => n.props['data-testid'] === id && typeof n.type === 'string')
const flatten = (node: TestRenderer.ReactTestInstance | string): string => (typeof node === 'string' ? node : node.children.map(flatten).join(''))
function render(element: React.ReactElement) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element) })
  active.push(renderer)
  return renderer
}

test('system digests read as generated by Kawai, with freshness, catch-up, no-change, and downtime without backfill', () => {
  const r = render(<SystemDigests workflow={workflow} />)
  expect(flatten(byId(r, 'system-digests')[0]!)).toContain('generated by Kawai, not an agent report')
  expect(flatten(byId(r, 'digest-freshness')[0]!)).toContain('Daily at 09:00 UTC · latest 5 h old')
  expect(byId(r, 'system-digest').map(n => [n.props['data-digest'], n.props['data-kind']])).toEqual([['dg-2026-06-03', 'catch-up'], ['dg-2026-06-02', 'scheduled']])
  expect(byId(r, 'digest-catch-up')).toHaveLength(1)
  expect(flatten(byId(r, 'digest-no-change')[0]!)).toContain('No material change')
  expect(flatten(byId(r, 'digest-decision-needed')[0]!)).toBe('needs a decision')
  expect(flatten(byId(r, 'digest-miss')[0]!)).toContain('; one catch-up digest; skipped 2026-06-01, 2026-06-02 (not backfilled)')
})

test('an opened recommendation needs a fresh decision after its action changed, sends keyed commands, and states expired links', () => {
  useMetricsStore.setState({ views: { [TEAM]: { ...closedMetricsView(), open: true } } })
  const sent: ClientMessage[] = []
  const send = mock((m: ClientMessage) => { sent.push(m) })
  const r = render(<IncidentAdvice recommendations={[incident]} decisions={{ teamPath: TEAM, workflows: workflow.workflows, sendMessage: send, connected: true }} />)
  act(() => byId(r, 'advice-row')[0]!.findByType('button').props.onClick())
  expect(flatten(byId(r, 'advice-decision-needed')[0]!)).toBe('The recommended action changed: a fresh decision is needed.')
  expect(byId(r, 'advice-decision-history')[0]!.findAllByType('li').map(li => li.props['data-superseded'])).toEqual([true])
  expect(flatten(byId(r, 'advice-intervention-expired')[0]!)).toContain('record expired')
  act(() => byId(r, 'advice-decide-accepted')[0]!.props.onClick())
  expect(sent).toEqual([{ type: 'process-advice-decide', teamPath: TEAM, recommendationId: 'rec-1', assessmentVersion: 2, decision: 'accepted',
    reason: null, commandId: expect.any(String) }])
  const commandId = (sent[0] as { commandId: string }).commandId
  expect(byId(r, 'advice-decide-rejected')[0]!.props.disabled).toBe(true)
  act(() => useMetricsStore.getState().applyResult({ type: 'process-proposal-result', teamPath: TEAM, commandId, kind: 'advice-decide',
    error: 'Assessment version 2 is stale; the current version is 3. Review it and decide again.' }))
  expect(flatten(byId(r, 'advice-decide-error')[0]!)).toContain('the current version is 3')
  // A resend with the same payload reuses the key (a lost result replays).
  act(() => byId(r, 'advice-decide-accepted')[0]!.props.onClick())
  expect((sent[1] as { commandId: string }).commandId).toBe(commandId)
})

test('without the workflow the advice panel offers no decision controls', () => {
  const r = render(<IncidentAdvice recommendations={[incident]} />)
  act(() => byId(r, 'advice-row')[0]!.findByType('button').props.onClick())
  expect(byId(r, 'advice-decisions')).toHaveLength(0)
})

test('the settings form sends a keyed settings command and shows a refusal', () => {
  useMetricsStore.setState({ views: { [TEAM]: { ...closedMetricsView(), open: true } } })
  const sent: ClientMessage[] = []
  const r = render(<WorkflowSettingsForm teamPath={TEAM} settings={workflow.settings} sendMessage={m => { sent.push(m) }} connected />)
  act(() => byId(r, 'workflow-time-zone')[0]!.props.onChange({ target: { value: 'Europe/Berlin' } }))
  act(() => byId(r, 'workflow-usage-retention')[0]!.props.onChange({ target: { value: '120' } }))
  act(() => r.root.findByType('form').props.onSubmit({ preventDefault() {} }))
  expect(sent).toEqual([{ type: 'process-workflow-settings', teamPath: TEAM, timeZone: 'Europe/Berlin', localTime: '09:00', cadence: 'daily',
    usageRetentionDays: 120, detailRetentionDays: 14, commandId: expect.any(String) }])
  act(() => useMetricsStore.getState().applyResult({ type: 'process-proposal-result', teamPath: TEAM, commandId: (sent[0] as { commandId: string }).commandId,
    kind: 'workflow-settings', error: 'Unknown time zone. Nothing was stored.' }))
  expect(flatten(byId(r, 'workflow-settings-error')[0]!)).toContain('Nothing was stored.')
})

test('the store keeps the snapshot’s workflow and a closed view has none', () => {
  expect(closedMetricsView().workflow).toBeNull()
  useMetricsStore.getState().request(TEAM, { window: '1d', slice: null })
  useMetricsStore.getState().applySnapshot({ type: 'process-metrics-snapshot', teamPath: TEAM, teamId: '/repo/.git', window: '1d', slice: null,
    computedAt: 'x', metrics: {} as never, reports: [], freshness: [], unproposed: [], recommendations: [], workflow })
  expect(useMetricsStore.getState().views[TEAM]!.workflow).toBe(workflow)
})

test('experiments read as observational, name confounded tasks, record a definition, and stop by key', () => {
  useMetricsStore.setState({ views: { [TEAM]: { ...closedMetricsView(), open: true } } })
  const experiment = {
    id: 'exp-1', teamId: '/repo/.git', version: 1, state: 'recorded' as const, recommendationId: null, recordedAt: 'x', history: [], members: [],
    definition: { title: 'Lower threshold', kind: 'compaction' as const, hypothesis: 'Sooner.', baseline: { label: 'current', settings: {} },
      treatment: { label: 'lower', settings: {} }, scope: { groups: ['devs'], taskIds: [] }, objective: 'acceptance-time' as const,
      guardrails: { maxTokensPerAcceptedTask: null, minFirstPassYield: null }, stopping: { maxDays: null, minAcceptedPerArm: 10 } },
    outcome: { observational: true as const, verdict: 'undetermined' as const, reason: 'Undetermined: 3 baseline and 3 treatment accepted tasks; each arm needs 10.',
      confounded: ['t-9'], arms: (['baseline', 'treatment'] as const).map(arm => ({ arm, accepted: 3, acceptanceHoursP50: 4, tokensPerAcceptedTask: null,
        firstPassYield: null, fixIterations: null, reopened: 0, unfinished: 0, unfinishedAgeHoursMax: null })) },
  }
  const sent: ClientMessage[] = []
  const r = render(<Experiments teamPath={TEAM} workflow={{ ...workflow, experiments: [experiment] }} sendMessage={m => { sent.push(m) }} connected />)
  expect(byId(r, 'compaction-suggestion')[0]!.props['data-measured']).toBe(false)
  expect(flatten(byId(r, 'experiment-outcome')[0]!)).toBe('Observational — Undetermined: 3 baseline and 3 treatment accepted tasks; each arm needs 10.')
  expect(flatten(byId(r, 'experiment-confounded')[0]!)).toContain('t-9')
  for (const [key, value] of [['title', 'Model trial'], ['hypothesis', 'Faster.'], ['baseline', 'opus'], ['treatment', 'sonnet'],
    ['treatmentSettings', 'model=sonnet'], ['groups', 'devs, qa']] as const) {
    act(() => byId(r, `experiment-${key}`)[0]!.props.onChange({ target: { value } }))
  }
  act(() => r.root.findAllByType('form')[0]!.props.onSubmit({ preventDefault() {} }))
  expect(sent[0]).toMatchObject({ type: 'process-experiment', teamPath: TEAM, action: 'record', definition: {
    title: 'Model trial', kind: 'compaction', hypothesis: 'Faster.', baseline: { label: 'opus', settings: {} },
    treatment: { label: 'sonnet', settings: { model: 'sonnet' } }, scope: { groups: ['devs', 'qa'] } } })
  act(() => byId(r, 'experiment-stop')[0]!.props.onClick())
  expect(sent[1]).toEqual({ type: 'process-experiment', teamPath: TEAM, experimentId: 'exp-1', action: 'stop', commandId: expect.any(String) })
})
