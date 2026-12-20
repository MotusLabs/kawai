// Keyed messages opens, client half (team-pending-feedback D7b, task 7.3):
// table K's Threads rows K3, K4, K7, K9 and K12–K15, and table P's row P13,
// committed verbatim, plus K13's and K14's first-page variants (findings
// F1, F2). Every row mounts the real `ConversationsView` (and so the real
// `TeamMessagesView`) and delivers server frames through the production
// protocol router (hazard M1); each snapshot answers an open the view
// actually sent, echoing its `requestId` the way the server does.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { MessageCursor, MessageState, TeamMessage } from '@shared/team'
import ConversationsView from '../components/team/ConversationsView'
import type { ConversationSubView } from '../utils/teamLocation'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { createRouterHarness, message, resetCommandStores, textOf } from './support/teamCommandHarness'

// Table K (design.md "K — the D7 controls (F7)"), the Threads rows, verbatim.
const K = [
  { id: 'K3', control: 'Threads filters', given: 'open with filters A (id a), change to filters B, the view sends the open for B (id b); the snapshot for a arrives', expected: 'dropped: filters stay B, the list is unchanged, still loading' },
  { id: 'K4', control: 'Load more', given: 'Load more (id c) pending; filters change, the open for B is sent (id d); the snapshot for c arrives, then d\'s', expected: 'c\'s is dropped; d\'s replaces the list with filters B' },
  { id: 'K7', control: 'Threads filters, before the effect', given: 'open for A (id a) sent; `setFilters(B)` with no effect run yet (no open for B sent); the snapshot for a arrives', expected: 'dropped: filters are B, no A row is shown, `openRequestId` is null' },
  { id: 'K9', control: 'Threads, unkeyed snapshot', given: 'a `team-messages-snapshot` without `requestId` arrives for an open view', expected: 'dropped' },
  { id: 'K12', control: 'client, superseded', given: 'Load more (id c) pending, then a filter change and the open for B (id d); no answer to c ever arrives; d\'s snapshot arrives', expected: 'the view applies d\'s snapshot; `loading` and `loadingMore` are false; Load more is enabled' },
  { id: 'K13', control: 'client, refused', given: 'Load more (id c) pending; `error` with `requestId` c arrives through the real router / `error` with another id', expected: '`loadingMore` false, Load more enabled, the error shown in the view, `openRequestId` null / nothing in the view changes' },
  { id: 'K14', control: 'client, closed and reopened', given: '`ConversationsView` on Threads; Load more (id c) pending; the human switches to Delivery (Threads unmounts and sends `team-messages-close`) and back to Threads on the same socket, which sends the open (id e); no answer to c ever arrives; e\'s first page arrives', expected: 'the rows are e\'s first page alone, with no row kept from before the close; `loading` and `loadingMore` are false; Load more is enabled' },
  { id: 'K15', control: 'client, reply after the close', given: 'Load more (id c) pending; the human switches to Delivery; c\'s page arrives, sent before the server read the close', expected: 'dropped: the view\'s rows are unchanged and `openRequestId` is null; back on Threads only the reopen\'s snapshot is applied' },
] as const
// Table P (design.md D8), row P13, verbatim.
const P13 = { id: 'P13', control: 'Messages Load more (`TeamMessagesView.tsx:196-197`)', signal: '`loadingMore`', label: '"Loading more…" (as today, now with `aria-busy`)' } as const

type RowId = (typeof K)[number]['id'] | 'P13'
const ran = new Set<RowId>()
const exercise = (id: RowId) => {
  expect(ran.has(id)).toBe(false)
  ran.add(id)
  return id === 'P13' ? P13 : K.find(row => row.id === id)!
}

type Open = Extract<ClientMessage, { type: 'team-messages-open' }>
type Snapshot = Extract<ServerMessage, { type: 'team-messages-snapshot' }>

let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null
beforeEach(() => {
  resetCommandStores()
  useTeamWorkspaceStore.setState({ views: {} })
  h = createRouterHarness(); sent = []; renderer = null
})
afterEach(() => { if (renderer) act(() => renderer!.unmount()) })

const view = (sub: ConversationSubView) => <ConversationsView teamKey="dev" sub={sub} selectedId={undefined}
  sendMessage={next => sent.push(next)} connected connectionEpoch={0}
  sessions={[]} groups={[{ id: 'devs', label: 'Devs' }]} navigate={() => {}} />
function mount(): TestRenderer.ReactTestRenderer {
  act(() => {
    useTeamWorkspaceStore.getState().open('dev')
    renderer = TestRenderer.create(view('threads'))
  })
  return renderer!
}
const show = (sub: ConversationSubView) => act(() => renderer!.update(view(sub)))

const opens = () => sent.filter((frame): frame is Open => frame.type === 'team-messages-open')
const lastOpen = () => opens().at(-1)!
const row = (id: string, second: number, state: MessageState = 'delivered'): TeamMessage =>
  message(id, state, { threadId: `t-${id}`, createdAt: `2026-10-13T10:00:${String(second).padStart(2, '0')}.000Z` })
const CURSOR: MessageCursor = { createdAt: '2026-10-13T10:00:01.000Z', rowid: 7 }
/** The server's answer to one open the view sent: its filters and id echoed. */
const answer = (open: Open, rows: TeamMessage[], nextCursor: MessageCursor | null = null): Snapshot => ({
  type: 'team-messages-snapshot', teamPath: open.teamPath, teamId: 'team', filters: open.filters ?? {},
  messages: rows, nextCursor, directory: [], tasks: [], threadSizes: {},
  ...(open.requestId !== undefined ? { requestId: open.requestId } : {}),
})
const state = () => useTeamMessageStore.getState().views.dev!
const shownThreads = () => renderer!.root.findAllByProps({ 'data-testid': 'thread-row' }).map(node => node.props['data-thread-id'] as string)
const loadMore = () => renderer!.root.findAllByProps({ 'data-testid': 'messages-load-more' }).find(node => node.type === 'button')
const loadMoreState = () => {
  const button = loadMore()!
  return { label: button.children.join(''), disabled: button.props.disabled === true, busy: button.props['aria-busy'] === 'true' }
}
const chooseState = (value: string) => act(() => {
  renderer!.root.findByProps({ 'aria-label': 'Filter by delivery state' }).props.onChange({ target: { value } })
})
const clickLoadMore = () => act(() => { loadMore()!.props.onClick() })
const ENABLED = { label: 'Load more', disabled: false, busy: false }

/** Threads mounted with a first page of two rows and a next cursor. */
function firstPage() {
  mount()
  const a = lastOpen()
  expect(a.requestId).toEqual(expect.any(String))
  h.push(answer(a, [row('a1', 3), row('a2', 2)], CURSOR))
  expect(shownThreads()).toEqual(['t-a1', 't-a2'])
  return a
}

// @covers: team-command-feedback › A stale messages page is dropped › An old page after a filter change
test('K3: the snapshot for open a arriving after the open for filters B is dropped: filters stay B, the list unchanged, still loading', () => {
  exercise('K3')
  mount()
  const a = lastOpen()
  chooseState('queued')
  const b = lastOpen()
  expect(b).toMatchObject({ filters: { state: 'queued' } })
  expect(b.requestId).not.toBe(a.requestId)
  h.push(answer(a, [row('old', 1)]))
  expect(state()).toMatchObject({ filters: { state: 'queued' }, messages: [], loading: true })
  expect(shownThreads()).toEqual([])
  // The control: b's own answer is applied.
  h.push(answer(b, [row('new', 2, 'queued')]))
  expect(state()).toMatchObject({ filters: { state: 'queued' }, loading: false })
  expect(shownThreads()).toEqual(['t-new'])
})

// @covers: team-command-feedback › A stale messages page is dropped › An old page after a filter change
test('K4: a Load more page c arriving after the open for filters B (d) is dropped, and d\'s snapshot replaces the list with filters B', () => {
  exercise('K4')
  firstPage()
  clickLoadMore()
  const c = lastOpen()
  expect(c).toMatchObject({ cursor: CURSOR })
  chooseState('queued')
  const d = lastOpen()
  h.push(answer(c, [row('page', 1)]))
  expect(state().filters).toEqual({ state: 'queued' })
  expect(shownThreads()).toEqual([])
  h.push(answer(d, [row('b1', 4, 'queued')]))
  expect(state()).toMatchObject({ filters: { state: 'queued' }, loading: false, loadingMore: false })
  expect(shownThreads()).toEqual(['t-b1'])
})

// @covers: team-command-feedback › A stale messages page is dropped › An old page before the new open is sent
test('K7: setFilters(B) with no effect run, then the snapshot for a: dropped, filters B, no A row, openRequestId null', () => {
  exercise('K7')
  mount()
  const a = lastOpen()
  const before = opens().length
  let between!: ReturnType<typeof state>
  let sentBetween = -1
  act(() => {
    // Inside one act: the view's effect cannot run until the callback returns.
    useTeamMessageStore.getState().setFilters('dev', { state: 'queued' })
    h.push(answer(a, [row('a-row', 1)]))
    between = state()
    sentBetween = opens().length
  })
  expect(sentBetween).toBe(before)
  expect(between.filters).toEqual({ state: 'queued' })
  expect(between.messages).toEqual([])
  expect(between.openRequestId).toBeNull()
  // After the effect: the open for B was sent, and no A row ever showed.
  expect(lastOpen()).toMatchObject({ filters: { state: 'queued' } })
  expect(shownThreads()).toEqual([])
})

test('K9: a snapshot without requestId for an open view is dropped', () => {
  exercise('K9')
  mount()
  const { requestId: _dropped, ...unkeyed } = answer(lastOpen(), [row('x', 1)])
  const before = state()
  h.push(unkeyed)
  expect(state()).toBe(before)
  expect(shownThreads()).toEqual([])
})

// @covers: team-command-feedback › A stale messages page is dropped › A superseded open ends its wait with the newer answer
test('K12: Load more c superseded by the open for B (d), with no answer to c: d\'s snapshot is applied, loading and loadingMore false, Load more enabled', () => {
  exercise('K12')
  firstPage()
  clickLoadMore()
  expect(loadMoreState()).toEqual({ label: 'Loading more…', disabled: true, busy: true })
  chooseState('queued')
  const d = lastOpen()
  h.push(answer(d, [row('b1', 4, 'queued')], CURSOR))
  expect(state()).toMatchObject({ loading: false, loadingMore: false, filters: { state: 'queued' } })
  expect(shownThreads()).toEqual(['t-b1'])
  expect(loadMoreState()).toEqual(ENABLED)
})

// @covers: team-command-feedback › A stale messages page is dropped › A refused keyed open ends its wait
test('K13: an error carrying c ends the Load more wait and shows the error; an error with another id changes nothing', () => {
  exercise('K13')
  firstPage()
  clickLoadMore()
  const c = lastOpen()
  // Another id first: nothing in the view changes.
  const before = state()
  h.push({ type: 'error', message: 'Unknown team', requestId: 'not-c' })
  expect(state()).toBe(before)
  expect(loadMoreState()).toEqual({ label: 'Loading more…', disabled: true, busy: true })
  h.push({ type: 'error', message: 'Unknown team: /gone', requestId: c.requestId! })
  expect(state()).toMatchObject({ loadingMore: false, openRequestId: null, error: 'Unknown team: /gone' })
  expect(loadMoreState()).toEqual(ENABLED)
  const alert = renderer!.root.findAll(node => node.type === 'p' && node.props.role === 'alert')
  expect(alert.map(node => node.children.join(''))).toContain('Unknown team: /gone')
  // The router still shows it as the transient banner, as today.
  expect(h.transientErrors).toEqual(['Unknown team', 'Unknown team: /gone'])
})

// A refused first open (findings F1): the first page's wait ends too.
// @covers: team-command-feedback › A stale messages page is dropped › A refused keyed open ends its wait
test('K13: an error carrying the first open\'s id before any snapshot ends the first-page wait: loading false, openRequestId null, the refusal shown', () => {
  mount()
  const a = lastOpen()
  expect(state()).toMatchObject({ loading: true, openRequestId: a.requestId })
  expect(textOf(renderer!.root)).toContain('Loading messages')
  h.push({ type: 'error', message: 'Unknown team: /gone', requestId: a.requestId! })
  expect(state()).toMatchObject({ loading: false, loadingMore: false, openRequestId: null, error: 'Unknown team: /gone' })
  const alert = renderer!.root.findAll(node => node.type === 'p' && node.props.role === 'alert')
  expect(alert.map(node => node.children.join(''))).toContain('Unknown team: /gone')
  expect(textOf(renderer!.root)).not.toContain('Loading messages')
})

// @covers: team-command-feedback › A stale messages page is dropped › Leaving Threads ends its paging wait
test('K14: Threads → Delivery → Threads with Load more c pending and never answered: the reopen\'s first page alone, loading and loadingMore false, Load more enabled', () => {
  exercise('K14')
  firstPage()
  clickLoadMore()
  show('delivery')
  expect(sent.filter(frame => frame.type === 'team-messages-close')).toHaveLength(1)
  show('threads')
  const e = lastOpen()
  expect(e.cursor).toBeUndefined()
  h.push(answer(e, [row('e1', 9), row('e2', 8)], CURSOR))
  expect(shownThreads()).toEqual(['t-e1', 't-e2'])
  expect(state()).toMatchObject({ loading: false, loadingMore: false })
  expect(loadMoreState()).toEqual(ENABLED)
})

// Leaving Threads while the first page is held (findings F2): its wait ends on close.
// @covers: team-command-feedback › A stale messages page is dropped › Leaving Threads ends its paging wait
test('K14: leaving Threads while the first page is held: on Delivery, before the remount, loading is false and openRequestId null', () => {
  mount()
  const a = lastOpen()
  expect(state()).toMatchObject({ loading: true, openRequestId: a.requestId })
  show('delivery')
  expect(sent.filter(frame => frame.type === 'team-messages-close')).toHaveLength(1)
  expect(state()).toMatchObject({ loading: false, loadingMore: false, openRequestId: null })
  // The held page, arriving late, is dropped.
  h.push(answer(a, [row('late', 1)]))
  expect(state().messages).toEqual([])
})

test('K15: c\'s page arriving after the switch to Delivery is dropped (rows unchanged, openRequestId null); back on Threads only the reopen\'s snapshot applies', () => {
  exercise('K15')
  firstPage()
  clickLoadMore()
  const c = lastOpen()
  show('delivery')
  const rows = state().messages
  h.push(answer(c, [row('late', 1)]))
  expect(state().messages).toBe(rows)
  expect(state().openRequestId).toBeNull()
  show('threads')
  const e = lastOpen()
  h.push(answer(c, [row('late', 1)]))
  expect(state().messages).toBe(rows)
  h.push(answer(e, [row('e1', 9)]))
  expect(shownThreads()).toEqual(['t-e1'])
})

test('P13: Load more reads "Loading more…", disabled with aria-busy while its page is in flight, and its plain label after', () => {
  exercise('P13')
  firstPage()
  expect(loadMoreState()).toEqual(ENABLED)
  clickLoadMore()
  expect(loadMoreState()).toEqual({ label: 'Loading more…', disabled: true, busy: true })
  h.push(answer(lastOpen(), [row('a3', 1)], CURSOR))
  expect(shownThreads()).toEqual(['t-a1', 't-a2', 't-a3'])
  expect(loadMoreState()).toEqual(ENABLED)
})

test('every K Threads row and P13 is exercised', () => {
  expect([...ran].sort()).toEqual([...K.map(entry => entry.id as RowId), 'P13' as const].sort())
})
