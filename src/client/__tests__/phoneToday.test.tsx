// Phone Today and the decision undo window (team-workspace-redesign D9,
// N2–N6), through the real stores: Send schedules the answer in
// teamPendingAnswerStore; it goes out once at 10 s with the command id minted
// at scheduling; Undo stops it and returns the choice; leaving the answer
// view keeps the deadline and the Undo (the App-level bar); a disconnect or
// the card answered elsewhere cancels it with the draft kept and a notice.
import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { AttentionItem } from '@shared/teamWorkspace'
import type { DecisionCard, PlanDecisionCardView } from '@shared/planDecisions'
import type { PlanSummary } from '@shared/plans'
import type { TeamLocation } from '../utils/teamLocation'
import PhoneToday, { pausedPlans, phoneSections } from '../components/team/today/PhoneToday'
import PendingAnswerBar from '../components/team/today/PendingAnswerBar'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { UNDO_WINDOW_MS, resetPendingAnswerForTests, useTeamPendingAnswerStore } from '../stores/teamPendingAnswerStore'
import { planDetail, planSummary } from './planViewFixtures'

const card = (id: string): DecisionCard => ({
  id, kind: 'question', teamId: 't', planId: 'plan-1', revision: 1, change: null, taskId: null,
  question: `Question ${id}?`, options: ['keep v1', 'drop v1'], context: null,
  askedBy: { session: 'dev-1', group: 'middle-devs', profile: 'glm' },
  addressedTo: 'owner', addressedGroup: null, messageId: null, createdAt: '2026-10-14T00:00:00.000Z',
})
const openCard = (id: string): PlanDecisionCardView => ({ card: card(id), state: 'open', decisions: [], current: null, fixes: [], commits: [] })
const decidedCard = (id: string): PlanDecisionCardView => ({ ...openCard(id), state: 'decided' })
const item = (id: string, kind: AttentionItem['kind'], link: AttentionItem['link'], requiresHuman = true): AttentionItem => ({
  id: `${kind}:${id}`, kind, cause: `Cause ${id}`, owner: { kind: 'human', id: null, label: 'Human' }, impact: {},
  nextAction: 'Act', link, requiresHuman,
})
const items: AttentionItem[] = [
  item('card-1', 'decision-question', { kind: 'card', id: 'card-1', planId: 'plan-1' }),
  item('card-2', 'decision-question', { kind: 'card', id: 'card-2', planId: 'plan-1' }),
  item('t-1', 'pending-acceptance', { kind: 'task', id: 't-1' }),
  item('m-1', 'uncertain-delivery', { kind: 'message', id: 'm-1' }),
  item('x', 'outbound-violation', { kind: 'audit', id: 'x' }),
  item('w', 'pending-acceptance', { kind: 'task', id: 'w' }, false),
]

const sent: ClientMessage[] = []
const decides = () => sent.filter(message => message.type === 'team-plan-decide') as Extract<ClientMessage, { type: 'team-plan-decide' }>[]
const mounted: TestRenderer.ReactTestRenderer[] = []
const byId = (renderer: TestRenderer.ReactTestRenderer, id: string) => renderer.root.findAll(node => node.props['data-testid'] === id)
const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })

function applyCards(cards: PlanDecisionCardView[]) {
  useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't',
    detail: planDetail(planSummary('plan-1', { title: 'Ship v2', state: 'in-progress', currentApprovedRevision: 1 }), { decisions: cards }) })
}
const navigated: TeamLocation[] = []
function mountToday(plans: PlanSummary[] = [planSummary('plan-1', { title: 'Ship v2' })]) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<PhoneToday teamKey="/repo" items={items} loaded plans={plans}
      navigate={location => { navigated.push(location) }} renderControl={entry => <p data-testid="control">{entry.id}</p>}
      connected connectionEpoch={0} sendMessage={message => sent.push(message)} />)
  })
  act(() => applyCards([openCard('card-1'), openCard('card-2')]))
  mounted.push(renderer)
  return renderer
}
const openDecision = (renderer: TestRenderer.ReactTestRenderer, cardId: string) => act(() => {
  renderer.root.findAll(node => node.props['data-testid'] === 'phone-item' && node.props['data-item-id'] === `decision-question:${cardId}`)[0]!
    .findByType('button').props.onClick()
})
const pick = (renderer: TestRenderer.ReactTestRenderer, index: number) => act(() => { byId(renderer, 'phone-decision-option')[index]!.props.onClick() })
const send = (renderer: TestRenderer.ReactTestRenderer) => act(() => { byId(renderer, 'phone-decision-send')[0]!.props.onClick() })

beforeEach(() => {
  sent.length = 0
  navigated.length = 0
  jest.useFakeTimers()
  useSessionStore.setState({ connectionStatus: 'connected' })
  useTeamPlanStore.getState().open('/repo', 'plan-1')
  // A Promote link's reveal (A5) is not another test's to consume.
  useTeamPlanStore.setState({ reveal: null })
})
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
  resetPendingAnswerForTests()
  jest.useRealTimers()
  useTeamPlanStore.setState({ views: {}, reveal: null })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  useSessionStore.setState({ connectionStatus: 'connecting' })
})

test('phone Today: the paused-plans banner, then Unblocks a plan, then Quick yes or no', () => {
  const renderer = mountToday()
  expect(textOf(byId(renderer, 'phone-paused-banner')[0]!)).toBe('Plan waiting on you: Ship v2')
  const section = (id: string) => byId(renderer, id)[0]!.findAll(node => node.props['data-testid'] === 'phone-item').map(node => node.props['data-item-id'])
  expect(section('phone-unblocks')).toEqual(['decision-question:card-1', 'decision-question:card-2'])
  expect(section('phone-quick')).toEqual(['pending-acceptance:t-1', 'uncertain-delivery:m-1'])
  expect(section('phone-other')).toEqual(['outbound-violation:x'])
  // An agent wait is not the human's.
  expect(phoneSections(items).quick.map(entry => entry.id)).not.toContain('pending-acceptance:w')
  expect(pausedPlans(items)).toEqual(['plan-1'])
  // A quick item expands in place to Today's own control.
  act(() => { renderer.root.findAll(node => node.props['data-item-id'] === 'pending-acceptance:t-1')[0]!.findByType('button').props.onClick() })
  expect(byId(renderer, 'control').map(node => textOf(node))).toEqual(['pending-acceptance:t-1'])
})

// @covers: team-workspace › The workspace supports one-handed list and detail navigation › Answer a decision on a phone
test('N2: a decision is sent once at 10 s with the command id minted when scheduled, and the next blocking item is offered', () => {
  const renderer = mountToday()
  openDecision(renderer, 'card-1')
  pick(renderer, 1)
  send(renderer)
  const { commandId, deadline } = useTeamPendingAnswerStore.getState().pending!
  expect(deadline).toBe(Date.now() + UNDO_WINDOW_MS)
  expect(textOf(byId(renderer, 'phone-decision-next')[0]!)).toBe('Next: Cause card-2')
  advance(UNDO_WINDOW_MS - 1)
  expect(decides()).toHaveLength(0)
  advance(1)
  expect(decides()).toEqual([{ type: 'team-plan-decide', teamPath: '/repo', requestId: decides()[0]!.requestId, planId: 'plan-1',
    cardId: 'card-1', choice: null, optionIndex: 2, rationale: null, commandId }])
  advance(UNDO_WINDOW_MS * 3)
  expect(decides()).toHaveLength(1)
  expect(useTeamPendingAnswerStore.getState().pending).toBeNull()
})

// @covers: team-workspace › The workspace supports one-handed list and detail navigation › Undo stops the send
test('N3: Undo within 10 s sends nothing and returns the view with the choice kept', () => {
  const renderer = mountToday()
  openDecision(renderer, 'card-1')
  pick(renderer, 0)
  send(renderer)
  advance(5_000)
  act(() => { byId(renderer, 'phone-decision-undo')[0]!.props.onClick() })
  advance(UNDO_WINDOW_MS * 2)
  expect(decides()).toHaveLength(0)
  expect(byId(renderer, 'phone-decision-send')).toHaveLength(1)
  expect(byId(renderer, 'phone-decision-option').map(node => node.props['aria-pressed'])).toEqual([true, false])
})

// @covers: team-workspace › The workspace supports one-handed list and detail navigation › Navigation preserves the undo window
test('N4: leaving for a chat after 2 s keeps Undo for the remaining 8 s and sends nothing early', () => {
  const renderer = mountToday()
  openDecision(renderer, 'card-1')
  pick(renderer, 0)
  send(renderer)
  advance(2_000)
  // Navigate away: the answer view and Today unmount; the App-level bar stays.
  act(() => renderer.unmount())
  mounted.splice(mounted.indexOf(renderer), 1)
  let bar!: TestRenderer.ReactTestRenderer
  act(() => { bar = TestRenderer.create(<PendingAnswerBar />) })
  mounted.push(bar)
  expect(textOf(byId(bar, 'pending-answer-bar')[0]!)).toContain('sends in 8 s')
  expect(byId(bar, 'pending-answer-undo')).toHaveLength(1)
  advance(7_999)
  expect(decides()).toHaveLength(0)
  advance(1)
  expect(decides()).toHaveLength(1)
  expect(byId(bar, 'pending-answer-bar')).toHaveLength(0)
})

test('N4: Undo from the bar after navigating stops the send and keeps the draft', () => {
  const renderer = mountToday()
  openDecision(renderer, 'card-2')
  pick(renderer, 1)
  send(renderer)
  act(() => renderer.unmount())
  mounted.splice(mounted.indexOf(renderer), 1)
  let bar!: TestRenderer.ReactTestRenderer
  act(() => { bar = TestRenderer.create(<PendingAnswerBar />) })
  mounted.push(bar)
  act(() => { byId(bar, 'pending-answer-undo')[0]!.props.onClick() })
  advance(UNDO_WINDOW_MS * 2)
  expect(decides()).toHaveLength(0)
  expect(useTeamPendingAnswerStore.getState().kept).toMatchObject({ cardId: 'card-2', optionIndex: 2 })
})

test('N5: a disconnect before the deadline cancels the send, keeps the draft, and shows a notice', () => {
  const renderer = mountToday()
  openDecision(renderer, 'card-1')
  pick(renderer, 1)
  send(renderer)
  advance(3_000)
  act(() => { useSessionStore.setState({ connectionStatus: 'disconnected' }) })
  expect(useTeamPendingAnswerStore.getState().pending).toBeNull()
  act(() => { useSessionStore.setState({ connectionStatus: 'connected' }) })
  advance(UNDO_WINDOW_MS * 2)
  expect(decides()).toHaveLength(0)
  expect(textOf(byId(renderer, 'phone-decision-notice')[0]!)).toContain('Disconnected')
  expect(byId(renderer, 'phone-decision-option').map(node => node.props['aria-pressed'])).toEqual([false, true])
})

test('N5: another client answering the card before the deadline cancels the send with a notice', () => {
  const renderer = mountToday()
  openDecision(renderer, 'card-1')
  pick(renderer, 0)
  send(renderer)
  advance(4_000)
  act(() => applyCards([decidedCard('card-1'), openCard('card-2')]))
  advance(UNDO_WINDOW_MS * 2)
  expect(decides()).toHaveLength(0)
  expect(useTeamPendingAnswerStore.getState()).toMatchObject({ pending: null, kept: { cardId: 'card-1', optionIndex: 1 } })
  expect(textOf(byId(renderer, 'phone-decision-notice')[0]!)).toContain('answered elsewhere')
  expect(byId(renderer, 'phone-decision-closed')).toHaveLength(1)
})

test('N5: after the answer view is left, the card leaving the team snapshot cancels the send with a notice', () => {
  const workspace = useTeamWorkspaceDataStore.getState()
  workspace.open('/repo')
  const frame = (attention: AttentionItem[]) => ({ type: 'team-workspace-snapshot' as const, teamPath: '/repo', teamId: 't', tasks: [], attention, members: [],
    approvalDefault: null, autoRequestedBy: [], directory: [], summary: null as never })
  act(() => { workspace.apply(frame(items)) })
  const renderer = mountToday()
  openDecision(renderer, 'card-1')
  pick(renderer, 0)
  send(renderer)
  // Leave for another area: the plan detail is no longer held, so only the snapshot can tell.
  act(() => renderer.unmount())
  mounted.splice(mounted.indexOf(renderer), 1)
  act(() => { useTeamPlanStore.setState({ views: {}, reveal: null }) })
  advance(2_000)
  expect(useTeamPendingAnswerStore.getState().pending).not.toBeNull()
  // Another client answers it: the next snapshot no longer lists the card's item.
  act(() => { workspace.apply(frame(items.filter(entry => entry.link.id !== 'card-1'))) })
  advance(UNDO_WINDOW_MS * 2)
  expect(decides()).toHaveLength(0)
  expect(useTeamPendingAnswerStore.getState()).toMatchObject({ pending: null, kept: { cardId: 'card-1', optionIndex: 1 } })
  expect(useTeamPendingAnswerStore.getState().notice).toContain('answered elsewhere')
})

test('N6: the pending view states that closing or reloading the tab cancels the answer, and nothing is persisted', () => {
  const renderer = mountToday()
  openDecision(renderer, 'card-1')
  pick(renderer, 0)
  send(renderer)
  expect(textOf(byId(renderer, 'phone-decision-pending')[0]!)).toContain('Closing or reloading this browser tab cancels it.')
  // The store is plain memory: no persist middleware, nothing in web storage.
  const stored = typeof localStorage === 'undefined' ? [] : Object.keys(localStorage)
  expect(stored.filter(key => key.toLowerCase().includes('answer'))).toEqual([])
  expect('persist' in useTeamPendingAnswerStore).toBe(false)
})

// N1 (≥ 44×44 px action targets): every button phone Today and the decision
// view render carries the 44 px minimum; full-width rows need only the height.
test('N1: every phone Today and decision-view action target is at least 44 px tall, and the decision view\'s at least 44 px wide', () => {
  const classes = (node: TestRenderer.ReactTestInstance) => String(node.props.className ?? '').split(/\s+/)
  const renderer = mountToday()
  const rows = renderer.root.findAll(node => node.type === 'button')
  expect(rows.length).toBeGreaterThan(0)
  for (const button of rows) expect([textOf(button), classes(button).includes('min-h-[44px]')]).toEqual([textOf(button), true])
  openDecision(renderer, 'card-1')
  pick(renderer, 1)
  const decisionTargets = () => byId(renderer, 'phone-decision')[0]!.findAll(node => node.type === 'button')
  const sized = (button: TestRenderer.ReactTestInstance) => classes(button).includes('min-h-[44px]') && classes(button).includes('min-w-[44px]')
  expect(decisionTargets().map(button => button.props['data-testid'])).toEqual(expect.arrayContaining(['phone-decision-close', 'phone-decision-option', 'phone-decision-send']))
  for (const button of decisionTargets()) expect([button.props['data-testid'], sized(button)]).toEqual([button.props['data-testid'], true])
  send(renderer)
  expect(byId(renderer, 'phone-decision-undo')).toHaveLength(1)
  for (const button of decisionTargets()) expect([button.props['data-testid'], sized(button)]).toEqual([button.props['data-testid'], true])
})

// N1 for expanded items (round-2 F1): the control an item expands to is the
// desktop one, so its container carries `phone-targets`, the index.css rule
// that holds every target in it to 44×44 px (teamTokens.test.ts reads it).
test('N1: an expanded phone item mounts its control inside the 44 px target container', () => {
  const renderer = mountToday()
  act(() => {
    renderer.root.findAll(node => node.props['data-testid'] === 'phone-item' && node.props['data-item-id'] === 'pending-acceptance:t-1')[0]!
      .findByType('button').props.onClick()
  })
  const containers = byId(renderer, 'phone-item-control')
  expect(containers).toHaveLength(1)
  expect(String(containers[0]!.props.className).split(/\s+/)).toContain('phone-targets')
  expect(textOf(containers[0]!.findByProps({ 'data-testid': 'control' }))).toBe('pending-acceptance:t-1')
})

// A5 (today-promotion-reminder): phone Today shows the same Awaiting promotion rows as the desktop, after its attention lists, with the same Promote action.
// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › A plan awaiting promotion is listed
test('phone Today lists the plans awaiting promotion after the attention lists, each titled with a Promote link that opens its plan', () => {
  const owed = (id: string) => planSummary(id, { title: `Ship ${id}`, state: 'awaiting-promotion', currentApprovedRevision: 1 })
  const plans = [planSummary('run', { title: 'Billing', state: 'in-progress' }), owed('v2'), planSummary('draft', { title: 'Legacy' }), owed('v3')]
  const element = (plans: PlanSummary[] | null) => <PhoneToday teamKey="/repo" items={items} loaded plans={plans}
    navigate={location => navigated.push(location)} renderControl={entry => <p data-testid="control">{entry.id}</p>}
    connected connectionEpoch={0} sendMessage={message => sent.push(message)} />
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element(plans)) })
  mounted.push(renderer)
  const sections = () => renderer.root.findAll(node => node.type === 'section').map(node => String(node.props['data-testid']))
  // After the attention lists.
  expect(sections().slice(sections().indexOf('phone-other'))).toEqual(['phone-other', 'today-awaiting-promotion'])
  const rows = byId(renderer, 'today-awaiting-promotion')[0]!.findAll(node => node.type === 'li')
  expect(rows.map(textOf)).toEqual(['Ship v2Promote', 'Ship v3Promote'])
  const links = rows.map(row => row.findByType('button'))
  expect(links.map(link => [link.props['aria-label'], link.props['data-testid']])).toEqual([['Promote Ship v2', 'today-promote'], ['Promote Ship v3', 'today-promote']])
  // N1: each link is a 44 px target.
  for (const link of links) expect(String(link.props.className).split(/\s+/)).toEqual(expect.arrayContaining(['min-h-[44px]', 'min-w-[44px]']))
  act(() => links[1]!.props.onClick())
  // The same action as the desktop's (D3): the `plan-promote` reveal, then the plan in the Plans area.
  expect(useTeamPlanStore.getState().reveal).toEqual({ teamKey: '/repo', planId: 'v3', anchor: 'plan-promote' })
  expect(navigated).toEqual([{ teamKey: '/repo', tab: 'plans', id: 'v3' }])
  // Today commands nothing (X2): the Plans area owns the promotion.
  expect(sent).toEqual([])
  // No plan awaiting, or no list yet: no section.
  for (const without of [[plans[0]!, plans[2]!], null]) {
    act(() => { renderer.update(element(without)) })
    expect(byId(renderer, 'today-awaiting-promotion')).toHaveLength(0)
  }
})
