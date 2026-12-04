// The Plans area's detail layout (team-workspace-redesign D7, AH2): it leads
// with the open decisions, then the change pipeline; in-page section links
// scroll to each section (buttons, since the hash is the Team page's route);
// and usage reads by provider — a plan with two providers' turns shows two
// usage rows and no total across them.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import { normalizePlanContent } from '@shared/plans'
import { planUsage, type PlanUsageTurn } from '@shared/planUsage'
import TeamPlansView from '../components/team/TeamPlansView'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { planDetail, planSummary } from './planViewFixtures'

const renderers: TestRenderer.ReactTestRenderer[] = []
afterEach(() => {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  useTeamPlanStore.setState({ views: {}, reveal: null })
})

const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const turn = (profileId: string, groupId: string, inputTokens: number): PlanUsageTurn => ({
  taskId: `task-${profileId}-${groupId}`, groupId, profileId, numTurns: 1, change: 'api', fix: null,
  usage: { inputTokens, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 },
})

function mount() {
  const plan = planSummary('plan-1', { state: 'in-progress', currentApprovedRevision: 1 })
  const detail = planDetail(plan, {
    revisions: [{ revision: 1, status: 'approved', content: normalizePlanContent({ goal: 'Ship', changes: [{ change: 'api' }] }),
      contentHash: 'hash-1', pin: null, author: { kind: 'agent', sessionId: 'lead' }, createdAt: '2026-10-14T00:00:00.000Z' }],
    // Two providers: Claude turns from two groups, and one Z.AI turn.
    usage: planUsage([turn('claude', 'senior-devs', 1000), turn('claude', 'reviewers', 500), turn('glm', 'middle-devs', 2000)], ['api']),
  })
  useTeamPlanStore.getState().open('/repo', 'plan-1')
  act(() => {
    useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath: '/repo', teamId: 't', plans: [plan] })
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail })
  })
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<TeamPlansView teamPath="/repo" view={useTeamPlanStore.getState().views['/repo']!}
      sendMessage={() => {}} connected connectionEpoch={0} sessions={[]} />,
    { createNodeMock: () => ({ focus: () => {}, closest: () => null }) })
  })
  renderers.push(renderer)
  return { renderer }
}

test('AH2: a plan with two providers’ turns shows two usage rows and no total', () => {
  const { renderer } = mount()
  const rows = renderer.root.findAllByProps({ 'data-testid': 'plan-usage-provider' })
  expect(rows.map(row => row.props['data-profile'])).toEqual(['claude', 'glm'])
  // Groups of one provider fold into its row; the providers are never added together.
  expect(textOf(rows[0]!)).toBe('claude: 2 turns · 2 steps · in 1,500 · out 20 · cache read 0 · cache write 0')
  expect(textOf(rows[1]!)).toBe('glm: 1 turn · 1 steps · in 2,000 · out 10 · cache read 0 · cache write 0')
  // No total row across providers; the per-change rows (plan-supervision's
  // requirement, unchanged here) are the only place the plan's turns meet.
  const byProvider = textOf(renderer.root.findByProps({ 'data-testid': 'plan-usage-by-provider' }))
  expect(byProvider).not.toContain('3,500')
  expect(renderer.root.findAllByProps({ 'data-testid': 'plan-usage-total' })).toHaveLength(0)
  expect(textOf(renderer.root.findByProps({ 'data-testid': 'plan-usage-section' }))).not.toContain('All roles and profiles')
})

test('the detail leads with decisions, then the pipeline, and section links name each section', () => {
  const { renderer } = mount()
  const order = renderer.root.findAll(node => typeof node.props.id === 'string' && node.props.id.startsWith('plan-section-'))
    .map(node => node.props.id)
  expect(order).toEqual(['plan-section-decisions', 'plan-section-pipeline', 'plan-section-changes', 'plan-section-usage',
    'plan-section-workspace', 'plan-section-revisions'])
  const links = renderer.root.findByProps({ 'data-testid': 'plan-section-links' })
    .findAll(node => node.type === 'button').map(node => node.props['data-testid'])
  expect(links).toEqual(['decisions', 'pipeline', 'changes', 'usage', 'workspace', 'revisions'].map(key => `plan-section-link-${key}`))
  // Every link targets a section the detail renders.
  for (const link of links) expect(order).toContain(link.replace('plan-section-link-', 'plan-section-'))
})
