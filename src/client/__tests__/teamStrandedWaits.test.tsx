// The D7 controls' reconnect releases (team-pending-feedback D7, tasks 7.1
// and 7.3): table K's rows K1, K2, K5 and K6 committed verbatim. Each row
// mounts the real controls, makes a request pending by clicking, and then
// runs the app's own reconnect: `releaseStrandedWaits` on the status change
// away from connected, the hosts' `connected` prop falling and rising with a
// new epoch, and the re-opens' frames delivered through the production
// protocol router (hazard M1).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ReactElement } from 'react'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { MessageCursor, TeamMessage } from '@shared/team'
import ConversationsView from '../components/team/ConversationsView'
import TeamApprovalDefaultControl from '../components/team/TeamApprovalDefaultControl'
import TeamSetupControl from '../components/team/TeamSetupControl'
import ReworkThresholdControl from '../components/team/flow/ReworkThresholdControl'
import type { ConversationSubView } from '../utils/teamLocation'
import { releaseStrandedWaits } from '../protocol/connectionWaits'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { useTeamSetupStore } from '../stores/teamSetupStore'
import { useTeamReworkStore } from '../stores/teamReworkStore'
import { useMetricsStore } from '../stores/metricsStore'
import { createRouterHarness, message, resetCommandStores, textOf, workspaceSnapshot } from './support/teamCommandHarness'
import { snapshotFrame } from './support/pendingMetricsSnapshot'

// Table K (design.md "K — the D7 controls (F7)"), the reconnect and ToolDrill rows, verbatim.
const K = [
  { id: 'K1', control: 'Routing reload', given: 'reload pending; connection drops and reconnects', expected: 'Reload is enabled and reads "Reload routing rules"' },
  { id: 'K2', control: 'Approval default, Team setup, Rework threshold', given: 'pending; connection drops and reconnects', expected: 'each control is enabled (existing releases, kept as regression rows)' },
  { id: 'K5', control: 'Load more', given: 'pending; connection drops and reconnects', expected: 'Load more is enabled' },
  { id: 'K6', control: 'ToolDrill', given: 'a page whose cursor differs from the in-flight one arrives', expected: 'dropped (existing `applyToolPage` check, kept as a regression row)' },
] as const

type RowId = (typeof K)[number]['id']
const ran = new Set<RowId>()
const exercise = (id: RowId) => {
  expect(ran.has(id)).toBe(false)
  ran.add(id)
  return K.find(row => row.id === id)!
}

let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null
beforeEach(() => {
  resetCommandStores()
  useTeamWorkspaceStore.setState({ views: {} })
  useTeamSetupStore.setState({ setups: {} })
  useTeamReworkStore.setState({ thresholds: {} })
  useMetricsStore.setState({ views: {} })
  h = createRouterHarness(); sent = []; renderer = null
})
afterEach(() => { if (renderer) act(() => renderer!.unmount()) })

/** The app's reconnect: release on the drop, then the hosts re-render connected with a new epoch. */
function reconnect(render: (connected: boolean, epoch: number) => ReactElement) {
  act(() => { releaseStrandedWaits('disconnected'); renderer!.update(render(false, 0)) })
  act(() => { releaseStrandedWaits('connected'); renderer!.update(render(true, 1)) })
}

const conversations = (sub: ConversationSubView) => (connected: boolean, epoch: number) =>
  <ConversationsView teamKey="dev" sub={sub} selectedId={undefined} sendMessage={next => sent.push(next)}
    connected={connected} connectionEpoch={epoch} sessions={[]} groups={[{ id: 'devs', label: 'Devs' }]} navigate={() => {}} />
function mount(render: (connected: boolean, epoch: number) => ReactElement) {
  act(() => {
    useTeamWorkspaceStore.getState().open('dev')
    renderer = TestRenderer.create(render(true, 0))
  })
}
const buttonByText = (text: string) => renderer!.root.findAll(node => node.type === 'button' && textOf(node) === text)

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases routing reload
test('K1: Reload routing rules pending, then the connection drops and reconnects: Reload is enabled and reads "Reload routing rules"', () => {
  exercise('K1')
  const render = conversations('delivery')
  mount(render)
  const delivery = (): ServerMessage => ({ type: 'team-mailbox-snapshot', teamPath: 'dev', teamId: 'team', messages: [] })
  h.push(delivery())
  // Routing starts collapsed: expand it, as the human does.
  const toggle = renderer!.root.findByProps({ 'data-testid': 'mailbox-section-toggle-Routing' })
  if (toggle.props['aria-expanded'] === false) act(() => { toggle.props.onClick() })
  act(() => { buttonByText('Reload routing rules')[0]!.props.onClick() })
  expect(sent.at(-1)).toEqual({ type: 'team-mailbox-reload-rules', teamPath: 'dev' })
  expect(buttonByText('Reloading…')[0]!.props.disabled).toBe(true)
  reconnect(render)
  // The reconnect's re-open answers with Delivery's snapshot; the reload's result never comes.
  expect(sent.filter(frame => frame.type === 'team-mailbox-open')).toHaveLength(2)
  h.push(delivery())
  const reload = buttonByText('Reload routing rules')
  expect(reload).toHaveLength(1)
  expect(reload[0]!.props.disabled).toBe(false)
})

test('K2: Approval default, Team setup and Rework threshold pending, then the connection drops and reconnects: each control is enabled', () => {
  exercise('K2')
  const render = (connected: boolean) => <div>
    <TeamApprovalDefaultControl teamPath="dev" value="manual" connected={connected} sendMessage={next => sent.push(next)} />
    <TeamSetupControl teamPath="dev" available connected={connected} sendMessage={next => sent.push(next)} />
    <ReworkThresholdControl teamPath="dev" value={3} connected={connected} sendMessage={next => sent.push(next)} />
  </div>
  act(() => { useTeamWorkspaceDataStore.getState().open('dev') })
  mount(render)
  const approval = () => renderer!.root.findByProps({ 'data-testid': 'team-approval-default-auto' })
  const setup = () => renderer!.root.findByProps({ 'data-testid': 'team-setup-open' })
  const threshold = () => renderer!.root.findByProps({ 'data-testid': 'rework-threshold-select' })
  act(() => { approval().props.onClick() })
  act(() => { setup().props.onClick() })
  act(() => { threshold().props.onChange({ target: { value: '5' } }) })
  expect(sent.map(frame => frame.type)).toEqual(['team-workspace-approval-default-set', 'team-workspace-setup-preview', 'team-workspace-rework-threshold-set'])
  expect([approval(), setup(), threshold()].map(node => node.props.disabled)).toEqual([true, true, true])
  reconnect(render)
  // The rework threshold's release is the reconnect's fresh workspace snapshot (D7).
  h.push({ type: 'team-workspace-snapshot', teamPath: 'dev', teamId: 'team', ...workspaceSnapshot([]) })
  expect([approval(), setup(), threshold()].map(node => node.props.disabled)).toEqual([false, false, false])
})

const CURSOR: MessageCursor = { createdAt: '2026-10-13T10:00:01.000Z', rowid: 7 }
const row = (id: string, second: number): TeamMessage =>
  message(id, 'delivered', { threadId: `t-${id}`, createdAt: `2026-10-13T10:00:0${second}.000Z` })

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases Load more
test('K5: Load more pending, then the connection drops and reconnects: Load more is enabled while the re-open\'s snapshot is still held', () => {
  exercise('K5')
  const render = conversations('threads')
  mount(render)
  const first = sent.filter((frame): frame is Extract<ClientMessage, { type: 'team-messages-open' }> => frame.type === 'team-messages-open').at(-1)!
  h.push({
    type: 'team-messages-snapshot', teamPath: 'dev', teamId: 'team', filters: {}, messages: [row('a', 3)], nextCursor: CURSOR,
    directory: [], tasks: [], threadSizes: {}, requestId: first.requestId!,
  })
  const loadMore = () => renderer!.root.findAll(node => node.type === 'button' && node.props['data-testid'] === 'messages-load-more')[0]!
  act(() => { loadMore().props.onClick() })
  expect(loadMore().props.disabled).toBe(true)
  const paging = useTeamMessageStore.getState().views.dev!.openRequestId
  expect(paging).toEqual(expect.any(String))
  // The drop alone (findings F2): the pending page's id is gone at once, and
  // its wait with it; `loading` is left as it was (note-6cd3ab21).
  act(() => { releaseStrandedWaits('disconnected'); renderer!.update(render(false, 0)) })
  expect(useTeamMessageStore.getState().views.dev).toMatchObject({ openRequestId: null, loadingMore: false, loading: false })
  // The reconnect: the mounted view sends a fresh keyed open, held unanswered.
  act(() => { releaseStrandedWaits('connected'); renderer!.update(render(true, 1)) })
  const opens = sent.filter((frame): frame is Extract<ClientMessage, { type: 'team-messages-open' }> => frame.type === 'team-messages-open')
  expect(opens).toHaveLength(3)
  const reopen = opens.at(-1)!
  expect(reopen.cursor).toBeUndefined()
  expect(reopen.requestId).toEqual(expect.any(String))
  expect([first.requestId, paging]).not.toContain(reopen.requestId)
  expect(useTeamMessageStore.getState().views.dev).toMatchObject({ openRequestId: reopen.requestId, loading: true })
  // The re-open is not answered: only `dropPending` can have released the page wait.
  expect(loadMore().props.disabled).toBe(false)
  expect(loadMore().props['aria-busy']).toBeUndefined()
  expect(textOf(loadMore())).toBe('Load more')
})

test('K6: a ToolDrill page whose cursor differs from the in-flight one is dropped', () => {
  exercise('K6')
  const metrics = useMetricsStore.getState()
  act(() => { metrics.request('dev', { window: '3d', slice: null }) })
  // The drill follows the snapshot on display: the open is answered first, as the server answers it.
  h.push(snapshotFrame('dev', '2026-10-13T10:00:00.000Z', { window: '3d' }))
  const request = useMetricsStore.getState().requestToolPage('dev', null)
  expect(request).toMatchObject({ type: 'process-tool-drill-page', cursor: null })
  const page = (cursor: string | null): ServerMessage => ({
    type: 'process-tool-drill-page', teamPath: 'dev', teamId: 'team', window: '3d', slice: null, pageSize: 50, cursor,
    entries: [], total: 0, nextCursor: null,
  } as unknown as ServerMessage)
  const before = useMetricsStore.getState().views.dev!.toolDrill
  h.push(page('other-cursor'))
  expect(useMetricsStore.getState().views.dev!.toolDrill).toBe(before)
  expect(before).toMatchObject({ loading: true, cursor: null })
  // The control: the in-flight page itself is applied.
  h.push(page(null))
  expect(useMetricsStore.getState().views.dev!.toolDrill).toMatchObject({ loading: false, total: 0 })
})

test('every K reconnect and ToolDrill row is exercised', () => {
  expect([...ran].sort()).toEqual(K.map(entry => entry.id).sort())
})
