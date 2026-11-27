// The Strategy area's banner and document (team-workspace-redesign D7, AH3):
// the revision in review leads as a banner naming its proposer, the sections
// it changes, and its impact on plans; **Approve** sends the review's own
// `strategy-approve` command (same type, hash and expected-revision guards,
// one command id per revision so a retry replays); **Review changes** opens
// the review, where the banner yields and the changed sections are
// highlighted; the overview reads as a document with an outline.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { ProductStrategy, StrategyDetail } from '@shared/productStrategy'
import { normalizeStrategyContent } from '@shared/productStrategy'
import ProductStrategyView from '../components/team/ProductStrategyView'
import { changedSections } from '../components/team/StrategyBanner'
import { useStrategyStore } from '../stores/strategyStore'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import type { StrategySubView } from '../utils/teamLocation'
import { planSummary } from './planViewFixtures'

afterEach(() => {
  useStrategyStore.setState({ views: {} })
  useTeamPlanStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
})

const strategy: ProductStrategy = {
  id: 'strategy-1', productId: 'kawai', title: 'Kawai', owner: { kind: 'human', sessionId: null }, lifecycle: 'active',
  currentApprovedRevision: 2, repoBindings: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z',
}
const body = (purpose: string, primaryUsers = 'Small teams') => normalizeStrategyContent({ purpose, primaryUsers, needsOutcomes: 'Ship', productApproach: 'One operator' })
const revision = (number: number, status: StrategyDetail['revisions'][number]['status'], content = body('v2')) => ({
  revision: number, status, content, contentHash: `h-${number}`,
  author: { kind: 'agent' as const, sessionId: 'chat-dev' }, impactProposal: null, createdAt: '2026-10-13T00:00:00.000Z',
})
const detail: StrategyDetail = {
  strategy, revisions: [revision(2, 'approved'), revision(3, 'in_review', body('v3', 'Platform teams'))],
  drafts: [], evidence: [], decisions: [], impactReviews: [],
}

const PIN = { strategyId: 'strategy-1', revision: 2, hash: 'h-2' }
const byId = (renderer: TestRenderer.ReactTestRenderer, id: string) => renderer.root.findAll(node => node.props['data-testid'] === id)
const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')

function mount(sub: StrategySubView = 'overview', revisionId?: string) {
  useStrategyStore.getState().open('dev')
  act(() => {
    useStrategyStore.getState().applySnapshot({ type: 'strategy-snapshot', teamPath: 'dev', teamId: 't', strategy })
    useStrategyStore.getState().applyDetail({ type: 'strategy-detail', teamPath: 'dev', teamId: 't', detail })
  })
  const sent: ClientMessage[] = []
  const navigated: { sub: StrategySubView; revision?: number }[] = []
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<ProductStrategyView teamPath="dev" view={useStrategyStore.getState().views.dev!}
      sendMessage={message => sent.push(message)} connected sub={sub} {...(revisionId ? { revision: revisionId } : {})}
      onNavigate={next => navigated.push(next)} />)
  })
  return { renderer, sent, navigated }
}

test('the banner names the revision in review, its proposer, the sections it changes, and its impact on plans', () => {
  useTeamPlanStore.getState().open('dev')
  act(() => {
    useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath: 'dev', teamId: 't', plans: [
      planSummary('p1', { pin: PIN }),
      planSummary('p2', { pin: PIN, lifecycle: 'completed' }),
      planSummary('p3'),
    ] })
  })
  const { renderer } = mount()
  const banner = byId(renderer, 'strategy-banner')[0]!
  expect(banner.props['data-revision']).toBe(3)
  expect(textOf(byId(renderer, 'strategy-banner-proposer')[0]!)).toBe('Proposed by chat-dev')
  expect(textOf(byId(renderer, 'strategy-banner-sections')[0]!)).toBe('Changes: Purpose, Primary users')
  expect(textOf(byId(renderer, 'strategy-banner-impact')[0]!)).toBe('Impact on plans: approval opens an impact review of 1 open plan')
  act(() => renderer.unmount())
})

test('AH3: the banner’s Approve sends the existing approval message with the review’s guards', () => {
  const { renderer, sent } = mount()
  act(() => { byId(renderer, 'strategy-banner-approve')[0]!.props.onClick() })
  act(() => { useStrategyStore.setState({ views: { dev: { ...useStrategyStore.getState().views.dev!, pending: {} } } }) })
  act(() => { byId(renderer, 'strategy-banner-approve')[0]!.props.onClick() })
  expect(sent.map(message => message.type)).toEqual(['strategy-approve', 'strategy-approve'])
  const [first, retry] = sent as Extract<ClientMessage, { type: 'strategy-approve' }>[]
  expect(first).toMatchObject({ teamPath: 'dev', revision: 3, contentHash: 'h-3', expectedCurrentRevision: 2 })
  // One command id per revision: a retry replays instead of approving twice.
  expect(retry!.commandId).toBe(first!.commandId)
  expect(retry!.requestId).not.toBe(first!.requestId)
  act(() => renderer.unmount())
  // The review's own Approve sends the same message type with the same guards.
  const review = mount('review', '3')
  act(() => { byId(review.renderer, 'approve-3')[0]!.props.onClick() })
  const fromReview = review.sent.at(-1) as Extract<ClientMessage, { type: 'strategy-approve' }>
  expect(Object.keys(fromReview).sort()).toEqual(Object.keys(first!).sort())
  expect({ ...fromReview, requestId: '', commandId: '' }).toEqual({ ...first!, requestId: '', commandId: '' })
  act(() => review.renderer.unmount())
})

test('Review changes opens the review, where the banner yields and the changed sections are highlighted', () => {
  const { renderer, navigated } = mount()
  act(() => { byId(renderer, 'strategy-banner-review')[0]!.props.onClick() })
  expect(navigated).toEqual([{ sub: 'review', revision: 3 }])
  act(() => renderer.unmount())
  const review = mount('review', '3')
  expect(byId(review.renderer, 'strategy-banner')).toHaveLength(0)
  const changed = review.renderer.root.findAll(node => node.type === 'div' && node.props['data-changed'] === 'true')
  expect(changed.map(node => textOf(node.findByType('h5')))).toEqual(['Purpose (changed)', 'Primary users (changed)'])
  act(() => review.renderer.unmount())
})

test('the overview reads as a document with an outline of its sections', () => {
  const { renderer } = mount()
  const outline = byId(renderer, 'strategy-outline')[0]!.findAll(node => node.type === 'button').map(node => node.props['data-testid'])
  for (const link of outline) {
    const target = link.replace('strategy-outline-', 'strategy-doc-')
    expect(renderer.root.findAll(node => node.props.id === target).length).toBeGreaterThan(0)
  }
  expect(outline).toContain('strategy-outline-purpose')
  act(() => renderer.unmount())
})

test('changed sections: every section without an approved revision, none for an identical one', () => {
  const same = revision(4, 'in_review')
  expect(changedSections(revision(2, 'approved'), same)).toEqual([])
  expect(changedSections(null, same)).toContain('Purpose')
})
