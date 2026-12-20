// team-pending-feedback table W rows W1a–W4 and table P row P3 (design.md D6
// and D8): the strategy Withdraw's armed command id and the strategy
// controls' pending labels. `ProductStrategyView` renders from its store
// view, and every server frame goes through the real protocol router. Rows
// W1a–W1c end in "one decision row", so their server is the real
// `StrategyConnections` over a fresh database (`strategyWithdrawSeam`): a
// frame that never reached the server is swallowed before it, and a result
// lost with the connection after it. The last test mounts the Team page
// host itself, so the reopen and the resubscription after a reconnect are
// the production effect's, not the test's.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage, ServerMessage, Session } from '@shared/types'
import ProductStrategyView from '../components/team/ProductStrategyView'
import TeamWorkspaceView from '../components/team/TeamWorkspaceView'
import { closedStrategyView, draftTarget, revisionTarget, useStrategyStore, type StrategyView } from '../stores/strategyStore'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { SEAM_TEAM_PATH, openStrategyWithdrawSeam, type StrategyWithdrawSeam } from '../../server/__tests__/helpers/strategyWithdrawSeam'
import { buttonState, createRouterHarness, findButton, textOf, type ButtonState } from './support/teamCommandHarness'

type WithdrawFrame = Extract<ClientMessage, { type: 'strategy-withdraw' }>
const KEY = SEAM_TEAM_PATH
const IDLE_WITHDRAW = { label: 'Withdraw', disabled: false, busy: false }
const IDLE_WITHDRAW_DRAFT = { label: 'Withdraw draft', disabled: false, busy: false }
const PENDING_WITHDRAW = { label: 'Withdrawing…', disabled: true, busy: true }

let seam: StrategyWithdrawSeam
beforeAll(async () => { seam = await openStrategyWithdrawSeam() })
afterAll(() => seam.close())

const renderers: TestRenderer.ReactTestRenderer[] = []
let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
/** The host's subscription frames that the seam is answering; awaited before their frames are read. */
let forwarded: Promise<void>[] = []

/** No view, no frames and no renderer: the state before the page opens Strategy. */
const reset = () => {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  useStrategyStore.setState({ views: {} })
  seam.messages.length = 0
  forwarded = []
  sent = []
  h = createRouterHarness()
}
beforeEach(reset)
afterEach(() => {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  // The host test's stores: nothing it opened leaks into the next test.
  useTeamWorkspaceStore.setState({ views: {} })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
})

/** The Strategy area over its store view, as the Team page mounts it. */
function StrategyHost({ sub }: { sub: 'history' | 'draft' }) {
  const view = useStrategyStore(state => state.views[KEY]) ?? closedStrategyView()
  return <ProductStrategyView teamPath={KEY} view={view} sub={sub} connected sendMessage={next => { sent.push(next) }} />
}

const root = () => renderers[0]!.root
const button = (testId: string) => {
  const found = findButton(root(), testId)
  if (!found) throw new Error(`No button ${testId}`)
  return found
}
/** Whether the area shows an element with this test id: a control's, or another's (an expanded article's content). */
const has = (testId: string) => root().findAll(node => node.props['data-testid'] === testId).length > 0
const state = (testId: string) => buttonState(button(testId))
/** The handler runs whatever its disabled state (a stale click, or a second target the DOM already disabled). */
const click = (testId: string) => act(() => { button(testId).props.onClick() })
const go = (sub: string) => click(`strategy-sub-${sub}`)
const view = () => useStrategyStore.getState().views[KEY] as StrategyView
const withdraws = () => sent.filter((next): next is WithdrawFrame => next.type === 'strategy-withdraw')
const statusOf = (n: number) => textOf(root().findByProps({ 'data-testid': `revision-status-${n}` }))
const alerts = () => root().findAll(node => node.props['data-testid'] === 'strategy-error').map(textOf)
/** Expand a revision's article in the history, where its Withdraw control lives (one article is open at a time). */
const expand = (n: number) => act(() => {
  root().find(node => node.type === 'article' && node.props['data-revision'] === n).findByType('button').props.onClick()
})

/** The page's `strategy-open`; the frames the server answered start at the returned index. */
const subscribe = async () => {
  const from = seam.messages.length
  await seam.send({ type: 'strategy-open', teamPath: KEY })
  return from
}
/** Deliver the server's frames from `from` to the client's router, except those `lost` drops. */
const deliver = (from: number, lost: (frame: ServerMessage) => boolean = () => false) => {
  h.push(...seam.messages.slice(from).filter(frame => !lost(frame)))
}
/** Enter the Strategy area: the view opens, the server answers the subscription, the frames reach the router, the area mounts. */
const mount = async (sub: 'history' | 'draft' = 'history') => {
  act(() => { useStrategyStore.getState().open(KEY) })
  const from = await subscribe()
  deliver(from)
  act(() => { renderers.push(TestRenderer.create(<StrategyHost sub={sub} />)) })
}
/**
 * The connection dropped and came back: the page effect closes the view's
 * waits and reopens it, and the server answers the fresh subscription. The
 * frames of that answer stay held, for the tests that click before them.
 */
const reconnect = async () => {
  h.reconnect()
  act(() => { useStrategyStore.getState().open(KEY) })
  return subscribe()
}
/** One client frame reaches the server; everything it answered reaches the client, except what `lost` drops. */
const round = async (frame: ClientMessage, lost?: (frame: ServerMessage) => boolean) => {
  const from = seam.messages.length
  await seam.send(frame)
  deliver(from, lost)
}
/** The server's success (`error` omitted) or refusal for the newest frame of `type`. */
const settle = (type: WithdrawFrame['type'] | 'strategy-save-draft' | 'strategy-submit', error?: string) => {
  const request = sent.filter(next => next.type === type).at(-1)
  const requestId = request && 'requestId' in request ? request.requestId : undefined
  if (typeof requestId !== 'string') throw new Error(`No ${type} frame to answer`)
  h.push(error === undefined
    ? { type: 'strategy-result', teamPath: KEY, requestId }
    : { type: 'strategy-result', teamPath: KEY, requestId, error })
}
const IN_REVIEW = 'In review'
const WITHDRAWN = 'Withdrawn'

// @covers: team-command-feedback › Withdraw and reference Add reuse one armed command id › A Withdraw that never arrived is sent again with its id
test('W1a: Withdraw revision N: click (the frame never reaches the server), reconnect, fresh detail shows N in review, click — both frames carry K; one decision row', async () => {
  const n = await seam.submitRevision()
  await mount()
  expand(n)
  click(`withdraw-revision-${n}`)
  const [first] = withdraws()
  // The first frame never reached the server: nothing was decided, and its id stays armed.
  expect({ decided: seam.withdrawDecisions(n), armed: view().withdrawCommands })
    .toEqual({ decided: 0, armed: { [`revision:${n}`]: first!.commandId } })
  const fresh = await reconnect()
  deliver(fresh)
  expect({ status: statusOf(n), control: state(`withdraw-revision-${n}`) })
    .toEqual({ status: expect.stringContaining(IN_REVIEW), control: IDLE_WITHDRAW })
  click(`withdraw-revision-${n}`)
  const [again] = withdraws().slice(1)
  expect(again!.commandId).toBe(first!.commandId)
  await round(again!)
  expect({ decided: seam.withdrawDecisions(n), armed: view().withdrawCommands }).toEqual({ decided: 1, armed: {} })
  expect({ status: statusOf(n), control: has(`withdraw-revision-${n}`) })
    .toEqual({ status: expect.stringContaining(WITHDRAWN), control: false })
})

// @covers: team-command-feedback › Withdraw and reference Add reuse one armed command id › A committed Withdraw shows after reconnect
test('W1b: Withdraw revision N: click (committed, result lost), reconnect, fresh detail shows N withdrawn — no Withdraw button for N; the armed entry is deleted', async () => {
  const n = await seam.submitRevision()
  await mount()
  expand(n)
  click(`withdraw-revision-${n}`)
  const [first] = withdraws()
  // It committed; its pushes and its result were lost with the connection.
  await round(first!, () => true)
  expect(seam.withdrawDecisions(n)).toBe(1)
  const fresh = await reconnect()
  // Until the fresh detail the view is the stale one: N in review, its id still armed.
  expect({ status: statusOf(n), armed: view().withdrawCommands })
    .toEqual({ status: expect.stringContaining(IN_REVIEW), armed: { [`revision:${n}`]: first!.commandId } })
  deliver(fresh)
  expect({ status: statusOf(n), article: has(`revision-content-${n}`), control: has(`withdraw-revision-${n}`), armed: view().withdrawCommands })
    .toEqual({ status: expect.stringContaining(WITHDRAWN), article: true, control: false, armed: {} })
})

// @covers: team-command-feedback › Withdraw and reference Add reuse one armed command id › A same-key Withdraw replays at the server
test('W1c: Withdraw revision N: click (committed, result lost), reconnect, click before the fresh detail — the frame carries K; success with no alert; one decision row', async () => {
  const n = await seam.submitRevision()
  await mount()
  expand(n)
  click(`withdraw-revision-${n}`)
  const [first] = withdraws()
  await round(first!, () => true)
  expect(seam.withdrawDecisions(n)).toBe(1)
  const fresh = await reconnect()
  expect(state(`withdraw-revision-${n}`)).toEqual(IDLE_WITHDRAW)
  click(`withdraw-revision-${n}`)
  const [again] = withdraws().slice(1)
  expect(again!.commandId).toBe(first!.commandId)
  const from = seam.messages.length
  await seam.send(again!)
  // In wire order: the held frames of the fresh open (N withdrawn), then the replay's pushes and answer.
  h.push(...seam.messages.slice(fresh, from))
  const answers = seam.messages.slice(from).filter(frame => frame.type === 'strategy-result')
  expect(answers).toEqual([{ type: 'strategy-result', teamPath: KEY, requestId: again!.requestId }])
  h.push(...seam.messages.slice(from))
  expect({ alerts: alerts(), decided: seam.withdrawDecisions(n), armed: view().withdrawCommands, pending: view().pending })
    .toEqual({ alerts: [], decided: 1, armed: {}, pending: {} })
  expect(statusOf(n)).toContain(WITHDRAWN)
})

// @covers: team-command-feedback › Withdraw and reference Add reuse one armed command id › A settled Withdraw mints a new id
test('W2: Withdraw revision N: click, result (ok or refused), click — K, then K′ ≠ K', async () => {
  const n = await seam.submitRevision()
  const rows = [
    { outcome: 'ok', error: undefined },
    { outcome: 'refused', error: 'Revision is pinned by an open plan.' },
  ]
  for (const row of rows) {
    reset()
    await mount()
    expand(n)
    click(`withdraw-revision-${n}`)
    const [first] = withdraws()
    settle('strategy-withdraw', row.error)
    // The view's detail is still the one before the Withdraw: the control is offered again.
    expect({ outcome: row.outcome, control: state(`withdraw-revision-${n}`) }).toEqual({ outcome: row.outcome, control: IDLE_WITHDRAW })
    click(`withdraw-revision-${n}`)
    const [again] = withdraws().slice(1)
    expect(again!.commandId).not.toBe(first!.commandId)
    expect(view().withdrawCommands).toEqual({ [`revision:${n}`]: again!.commandId })
  }
})

test('W3: Withdraw: click on N, click on N′ — K, K′ ≠ K', async () => {
  const n = await seam.submitRevision()
  const next = await seam.submitRevision()
  await mount()
  expand(n)
  const withdrawN = button(`withdraw-revision-${n}`).props.onClick as () => void
  expand(next)
  const withdrawNext = button(`withdraw-revision-${next}`).props.onClick as () => void
  act(() => withdrawN())
  // Only the control that sent the request reads its label; N′'s stays disabled without it.
  expect(state(`withdraw-revision-${next}`)).toEqual({ label: 'Withdraw', disabled: true, busy: false })
  act(() => withdrawNext())
  const [forN, forNext] = withdraws()
  expect({ forN: forN!.revision, forNext: forNext!.revision }).toEqual({ forN: n, forNext: next })
  expect(forN!.commandId).not.toBe(forNext!.commandId)
  expect(view().withdrawCommands).toEqual({ [`revision:${n}`]: forN!.commandId, [`revision:${next}`]: forNext!.commandId })
  expect(state(`withdraw-revision-${next}`)).toEqual(PENDING_WITHDRAW)
})

test('a repeat activation of a Withdraw in flight sends no second frame, from either of a revision\'s controls or the draft\'s; the first request keeps its target, so its result retires the armed id', async () => {
  const n = await seam.submitRevision()
  const revision = revisionTarget(n)
  const rows = [
    { where: 'the history article', target: revision, idle: IDLE_WITHDRAW,
      open: async () => { await mount(); expand(n); return `withdraw-revision-${n}` } },
    { where: 'the review footer', target: revision, idle: IDLE_WITHDRAW,
      open: async () => { await mount(); go(`review-${n}`); return `withdraw-${n}` } },
    { where: 'the draft sub-view', target: draftTarget('human'), idle: IDLE_WITHDRAW_DRAFT,
      open: async () => { await mount('draft'); return 'strategy-withdraw-draft' } },
  ]
  for (const row of rows) {
    reset()
    const control = await row.open()
    // One handler answers three activations, as a double click or a held key holds it.
    const handler = button(control).props.onClick as () => void
    act(() => { handler(); handler(); handler() })
    const [first] = withdraws()
    expect({ where: row.where, frames: withdraws().length, control: state(control), requests: view().withdrawRequests, armed: view().withdrawCommands })
      .toEqual({ where: row.where, frames: 1, control: PENDING_WITHDRAW, requests: { [first!.requestId]: row.target }, armed: { [row.target]: first!.commandId } })
    settle('strategy-withdraw')
    // The request the result answers is the one that named the target: no later request replaced it.
    expect({ where: row.where, armed: view().withdrawCommands, requests: view().withdrawRequests, pending: view().pending, control: state(control) })
      .toEqual({ where: row.where, armed: {}, requests: {}, pending: {}, control: row.idle })
  }
  // A revision's other control is the same target: a handler held there from before the first activation sends nothing either.
  reset()
  await mount()
  go(`review-${n}`)
  const held = button(`withdraw-${n}`).props.onClick as () => void
  go('history')
  expand(n)
  click(`withdraw-revision-${n}`)
  act(() => held())
  expect({ frames: withdraws().length, requests: view().withdrawRequests }).toEqual({ frames: 1, requests: { [withdraws()[0]!.requestId]: revision } })
})

test('W4: Withdraw draft: click (never reached), reconnect, click — K, K', async () => {
  await mount('draft')
  click('strategy-withdraw-draft')
  const [first] = withdraws()
  expect(first).toMatchObject({ type: 'strategy-withdraw', teamPath: KEY, draftId: 'human' })
  const fresh = await reconnect()
  deliver(fresh)
  expect(state('strategy-withdraw-draft')).toEqual({ label: 'Withdraw draft', disabled: false, busy: false })
  click('strategy-withdraw-draft')
  const [again] = withdraws().slice(1)
  expect(again!.commandId).toBe(first!.commandId)
})

test('a committed draft Withdraw retires its armed id with the detail that shows the draft gone', async () => {
  await mount('draft')
  expect(view().withdrawCommands).toEqual({})
  click('strategy-withdraw-draft')
  const [first] = withdraws()
  expect(view().withdrawCommands).toEqual({ 'draft:human': first!.commandId })
  await round(first!)
  // The withdrawal deletes the draft: the pushed detail shows the target settled and the control with it.
  expect({ armed: view().withdrawCommands, pending: view().pending, control: has('strategy-withdraw-draft') })
    .toEqual({ armed: {}, pending: {}, control: false })
})

test('P3: strategy Save, Submit, Withdraw and Withdraw draft read "Saving…", "Submitting…" and "Withdrawing…" (disabled and busy) while their own request is pending, and their plain label once it settles', async () => {
  const n = await seam.submitRevision()
  await mount('draft')
  const idle = {
    save: { label: 'Save draft', disabled: false, busy: false },
    submit: { label: 'Submit draft for review', disabled: false, busy: false },
    withdrawDraft: { label: 'Withdraw draft', disabled: false, busy: false },
  }
  const controls = () => ({ save: state('draft-save'), submit: state('strategy-submit'), withdrawDraft: state('strategy-withdraw-draft') })
  expect(controls()).toEqual(idle)
  const rows = [
    { control: 'save', click: 'draft-save', pending: { label: 'Saving…', disabled: true, busy: true }, settle: 'strategy-save-draft' as const },
    { control: 'submit', click: 'strategy-submit', pending: { label: 'Submitting…', disabled: true, busy: true }, settle: 'strategy-submit' as const },
    { control: 'withdrawDraft', click: 'strategy-withdraw-draft', pending: PENDING_WITHDRAW, settle: 'strategy-withdraw' as const },
  ]
  for (const row of rows) {
    click(row.click)
    // The control that sent the request reads its pending label; the others keep their plain label, disabled.
    const others = (Object.keys(idle) as Array<keyof typeof idle>).filter(key => key !== row.control)
    const expected = {
      ...Object.fromEntries(others.map(key => [key, { ...idle[key], disabled: true }])),
      [row.control]: row.pending,
    } as Record<keyof typeof idle, ButtonState>
    expect(controls()).toEqual(expected)
    settle(row.settle)
    expect(controls()).toEqual(idle)
  }
  // Withdraw of a revision: its control in the history, then in the review's footer.
  go('history')
  expand(n)
  click(`withdraw-revision-${n}`)
  expect(state(`withdraw-revision-${n}`)).toEqual(PENDING_WITHDRAW)
  settle('strategy-withdraw')
  expect(state(`withdraw-revision-${n}`)).toEqual(IDLE_WITHDRAW)
  go(`review-${n}`)
  expect(state(`withdraw-${n}`)).toEqual(IDLE_WITHDRAW)
  click(`withdraw-${n}`)
  expect({ withdraw: state(`withdraw-${n}`), approve: buttonState(button(`approve-${n}`)) }).toEqual({
    withdraw: PENDING_WITHDRAW, approve: { label: `Approve revision ${n}`, disabled: true, busy: false },
  })
  settle('strategy-withdraw')
  expect(state(`withdraw-${n}`)).toEqual(IDLE_WITHDRAW)
})

// The Team page host, as App mounts it: its own effect opens the strategy
// view and sends `strategy-open` on every connection.
const HOST_CHAT: Session = {
  id: 'chat-repo', name: 'dev', projectPath: KEY, status: 'waiting', lastActivity: '', lastActivityAt: '', createdAt: '',
  source: 'managed', kind: 'chat',
} as Session
/** The host's `sendMessage`: every frame is recorded; its strategy subscriptions reach the seam. */
const hostSend: SendClientMessage = message => {
  sent.push(message)
  if (message.type === 'strategy-open' || message.type === 'strategy-close') forwarded.push(seam.send(message))
}
/** Unmount everything and let the frames their cleanups sent reach the seam. */
const unmountAll = async () => {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  await Promise.all(forwarded.splice(0))
}
/** The host at Strategy › History, connected: its effect's subscription is answered and those frames reach the router. */
const mountHost = async () => {
  // What the host reads to know the team and its chats: one live chat at the team's key, no workspace snapshot.
  useSessionStore.setState({ sessions: [HOST_CHAT], hasLoaded: true, selectedSessionId: null, selectedHibernatingSessionId: null, selectionEpoch: 0 })
  useWorkspaceStore.setState({ snapshot: null, lastError: null, operationResults: [], collapsedSectionIds: [] })
  useTeamWorkspaceStore.setState({ views: {} })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  const element = (connected: boolean, connectionEpoch: number) => <TeamWorkspaceView teamKey={KEY}
    location={{ teamKey: KEY, tab: 'strategy', sub: 'history' }} sendMessage={hostSend} connected={connected} connectionEpoch={connectionEpoch} />
  const from = seam.messages.length
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element(true, 0)) })
  renderers.push(renderer)
  await Promise.all(forwarded.splice(0))
  deliver(from)
  return {
    /** The host renders the connection's new state; its effect's frames are answered, and the ones they drew are held from the returned index. */
    render: async (connected: boolean, connectionEpoch: number) => {
      const at = seam.messages.length
      act(() => { renderer.update(element(connected, connectionEpoch)) })
      await Promise.all(forwarded.splice(0))
      return at
    },
  }
}

test('through the Team page host: a reconnect reopens the view and resubscribes by the host\'s own effect, and the Withdraw sent again before the fresh detail keeps its id — one decision row', async () => {
  const rows = ['the first frame never reached the server', 'the first frame committed and its result was lost']
  for (const row of rows) {
    reset()
    const n = await seam.submitRevision()
    const host = await mountHost()
    expand(n)
    click(`withdraw-revision-${n}`)
    const [first] = withdraws()
    if (row.startsWith('the first frame committed')) await round(first!, () => true)
    // The socket drops and comes back on a new epoch. Only the host renders: its effect is what reopens the view.
    h.reconnect()
    await host.render(false, 0)
    const fresh = await host.render(true, 1)
    expect({ opens: sent.filter(next => next.type === 'strategy-open').length, control: state(`withdraw-revision-${n}`), armed: view().withdrawCommands })
      .toEqual({ opens: 2, control: IDLE_WITHDRAW, armed: { [`revision:${n}`]: first!.commandId } })
    click(`withdraw-revision-${n}`)
    const [again] = withdraws().slice(1)
    expect({ frames: withdraws().length, commandId: again?.commandId }).toEqual({ frames: 2, commandId: first!.commandId })
    // In wire order: the held frames of the fresh subscription, then the resend's pushes and answer.
    const from = seam.messages.length
    await seam.send(again!)
    h.push(...seam.messages.slice(fresh, from))
    const answers = seam.messages.slice(from).filter(frame => frame.type === 'strategy-result')
    expect(answers).toEqual([{ type: 'strategy-result', teamPath: KEY, requestId: again!.requestId }])
    h.push(...seam.messages.slice(from))
    expect({ row, alerts: alerts(), decided: seam.withdrawDecisions(n), armed: view().withdrawCommands, pending: view().pending })
      .toEqual({ row, alerts: [], decided: 1, armed: {}, pending: {} })
    expect(statusOf(n)).toContain(WITHDRAWN)
    await unmountAll()
  }
})
