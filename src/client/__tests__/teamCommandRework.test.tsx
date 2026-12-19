// team-pending-feedback tables RW and CM (design.md D1 `rework:`, D5, D7a)
// and OW2's Rework and composer part: ReworkControl's Send runs through
// `teamCommandStore`, and the Threads composer settles only its own sends.
// Today's stuck-rework item (TodayView, expanded and collapsed with its real
// toggle) is mounted beside the composer, reading its open Messages view; every
// `team-message-send-result` goes through the real protocol router
// (hazard M1), and a reconnect is the app's `releaseStrandedWaits`.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { AttentionItem, TeamTaskRow, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import TodayView from '../components/team/today/TodayView'
import TeamMessageComposer from '../components/team/TeamMessageComposer'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamCommandStore } from '../stores/teamCommandStore'
import { reworkTarget, reworkView, type ReworkCommandEntry } from '../stores/reworkCommand'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import { TEAM, buttonState, createRouterHarness, resetCommandStores, textOf, workspaceSnapshot } from './support/teamCommandHarness'

type Send = Extract<ClientMessage, { type: 'team-message-send' }>

const row = {
  id: 't-1', title: 'Export', status: 'active', stage: 'in-review', accountable: { kind: 'session', id: 'dev-1', label: 'Dev one' },
  groupId: null, worktree: null, waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null,
  requiresHuman: true, stageSince: '2026-10-14T00:00:00.000Z', reworkRounds: 3, planId: null, reworkStuck: true,
} as unknown as TeamTaskRow
const stuck = {
  id: 'rework-stuck:t-1', kind: 'rework-stuck', cause: 'Sent back 3 times', owner: { kind: 'human', id: null, label: 'You' },
  impact: {}, nextAction: 'Make the call', link: { kind: 'task', id: 't-1' }, requiresHuman: true,
} as unknown as AttentionItem
const snapshot: TeamWorkspaceSnapshot = { ...workspaceSnapshot([stuck]), tasks: [row] }

let h: ReturnType<typeof createRouterHarness>
let sent: ClientMessage[]
let renderer: TestRenderer.ReactTestRenderer | null
const originalFetch = globalThis.fetch
// The router's two consumers, restored after OW2 wraps them.
const { settle } = useTeamCommandStore.getState()
const { applyResult } = useTeamMessageStore.getState()

beforeEach(() => {
  resetCommandStores(); clearTeamKeyAliases(); h = createRouterHarness(); sent = []; renderer = null
  globalThis.fetch = (async () => Response.json({ groups: [], errors: [] })) as unknown as typeof fetch
})
afterEach(() => {
  if (renderer) act(() => renderer!.unmount())
  globalThis.fetch = originalFetch
  clearTeamKeyAliases()
  useTeamCommandStore.setState({ settle })
  useTeamMessageStore.setState({ applyResult })
})

/** Today's stuck item and, when `composer`, the Threads composer for the same team key. */
function Host({ teamKey, composer }: { teamKey: string; composer: boolean }) {
  const view = useTeamMessageStore(state => state.views[teamKey])
  const send = (next: ClientMessage) => { sent.push(next) }
  return <div>
    <TodayView teamKey={teamKey} snapshot={snapshot} navigate={() => {}} sendMessage={send} connected connectionEpoch={0} sessions={[]} groups={[]} />
    {composer && view && <TeamMessageComposer teamPath={teamKey} mode={{ kind: 'new' }} groups={[{ id: 'devs', label: 'Developers' }]}
      view={view} sendMessage={send} connected />}
  </div>
}
const mount = (composer = false, teamKey = TEAM) => {
  if (composer) act(() => { useTeamMessageStore.getState().open(teamKey) })
  act(() => { renderer = TestRenderer.create(<Host teamKey={teamKey} composer={composer} />) })
  toggle()
}
/** Today's real expand/collapse toggle for the stuck item. */
const toggle = () => act(() => {
  renderer!.root.find(node => node.props['data-item-id'] === stuck.id && typeof node.type === 'string')
    .findAll(node => node.props['data-testid'] === 'attention-expand')[0]!.props.onClick()
})
const byTestId = (id: string): ReactTestInstance | undefined =>
  renderer!.root.findAll(node => node.props['data-testid'] === id && typeof node.type === 'string')[0]
const reworkSend = () => byTestId('today-rework-send')!
const reworkAlert = () => byTestId('today-rework')!.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
const type = (text: string) => act(() => { byTestId('today-rework-note')!.props.onChange({ target: { value: text } }) })
const clickSend = (times = 1) => act(() => { const handler = reworkSend().props.onClick; for (let i = 0; i < times; i++) handler() })
const sends = () => sent.filter(next => next.type === 'team-message-send') as Send[]
const lastSend = () => sends().at(-1)!
const result = (requestId: string, error?: string, teamPath = TEAM) =>
  h.push({ type: 'team-message-send-result', teamPath, requestId, ...(error === undefined ? {} : { error }) })

const composer = () => byTestId('message-composer')!
const composerField = (label: string) => composer().find(node => node.props['aria-label'] === label && typeof node.type === 'string')
const composerButton = () => buttonState(composer().findByType('button'))
const composerErrors = () => composer().findAll(node => node.props['data-testid'] === 'composer-error').map(textOf)
const composerSend = (body: string) => {
  act(() => { composerField('Recipient').props.onChange({ target: { value: 'group:devs' } }) })
  act(() => { composerField('Message body').props.onChange({ target: { value: body } }) })
  act(() => { composer().props.onSubmit({ preventDefault: () => {} }) })
  return lastSend()
}

// @covers: team-command-feedback › ReworkControl Send is keyed and shows its state › A double click sends one message
test('RW1: double click Send → one team-message-send frame', () => {
  mount()
  type('Split the export')
  clickSend(2)
  expect(sends()).toHaveLength(1)
  expect(lastSend()).toMatchObject({ teamPath: TEAM, body: 'Split the export', taskId: 't-1', to: { kind: 'session', id: 'dev-1' } })
  expect(typeof lastSend().commandId).toBe('string')
  expect(buttonState(reworkSend())).toEqual({ label: 'Sending…', disabled: true, busy: true })
  // The DOM's disabled button sends nothing either.
  clickSend()
  expect(sends()).toHaveLength(1)
})

// @covers: team-command-feedback › ReworkControl Send is keyed and shows its state › A send settles after the control remounts
test('RW2: Send pending; the item collapses (unmount); result ok: true through the real router; the item reopens → "Note sent." shows and Send is idle', () => {
  mount()
  type('Split the export')
  clickSend()
  toggle()
  expect(byTestId('today-rework')).toBeUndefined()
  result(lastSend().requestId)
  toggle()
  expect(buttonState(reworkSend())).toEqual({ label: 'Note sent.', disabled: true, busy: false })
  expect(reworkAlert()).toEqual([])
  expect(byTestId('today-rework-note')!.props.value).toBe('')
})

// @covers: team-command-feedback › ReworkControl Send is keyed and shows its state › A resend after reconnect reuses the command id
// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('RW3: Send pending; connection drops and reconnects; Send with the same note → the frame carries the same commandId', () => {
  mount()
  type('Split the export')
  clickSend()
  const first = lastSend()
  h.reconnect()
  expect(buttonState(reworkSend())).toEqual({ label: 'Send', disabled: false, busy: false })
  expect(reworkAlert()).toEqual([])
  clickSend()
  expect(sends()).toHaveLength(2)
  expect(lastSend().commandId).toBe(first.commandId!)
  expect(lastSend().requestId).not.toBe(first.requestId)
  // The first request's late answer matches nothing: the resend stays pending.
  result(first.requestId)
  expect(buttonState(reworkSend()).busy).toBe(true)
})

test('RW4: Send refused; Send with the same note / with an edited note → same commandId / a new one', () => {
  mount()
  type('Split the export')
  clickSend()
  const first = lastSend()
  result(first.requestId, 'Session dev-1 is cooling')
  expect(reworkAlert()).toEqual(['Refused: Session dev-1 is cooling'])
  expect(buttonState(reworkSend())).toEqual({ label: 'Send', disabled: false, busy: false })
  clickSend()
  expect(lastSend().commandId).toBe(first.commandId!)
  // The next click cleared the refusal.
  expect(reworkAlert()).toEqual([])
  result(lastSend().requestId, 'Session dev-1 is cooling')
  type('Split the export into two PRs')
  clickSend()
  expect(sends()).toHaveLength(3)
  expect(lastSend().commandId).not.toBe(first.commandId!)
  expect(lastSend().body).toBe('Split the export into two PRs')
})

// @covers: team-command-feedback › ReworkControl Send is keyed and shows its state › A new note after success is a new command
test('RW5: Send done; the human types a new note; Send → the entry was retired on typing; the frame carries a new commandId', () => {
  mount()
  type('Split the export')
  const captured = reworkSend().props.onClick as () => void
  clickSend()
  const first = lastSend()
  result(first.requestId)
  expect(buttonState(reworkSend())).toEqual({ label: 'Note sent.', disabled: true, busy: false })
  // A handler captured before the success, with the same note, is a new command: `done` never lends its id.
  act(() => { captured() })
  expect(lastSend().body).toBe('Split the export')
  expect(lastSend().commandId).not.toBe(first.commandId!)
  result(lastSend().requestId)
  type('Also add tests')
  expect(useTeamCommandStore.getState().entries[reworkTarget(TEAM, 't-1')]).toBeUndefined()
  expect(buttonState(reworkSend())).toEqual({ label: 'Send', disabled: false, busy: false })
  clickSend()
  expect(lastSend().commandId).not.toBe(first.commandId!)
  // The same note sent again after a success is a new command too.
  result(lastSend().requestId)
  type('Split the export')
  clickSend()
  expect(new Set(sends().map(each => each.commandId)).size).toBe(4)
})

test('RW rekey: Send pending; the team key moves → Send stays locked under the new key and settles on its result', () => {
  const moved = '/repo-main'
  mount(false, TEAM)
  type('Split the export')
  clickSend()
  const first = lastSend()
  act(() => { rekeyTeamViewsForTests(TEAM, moved) })
  act(() => { renderer!.update(<Host teamKey={moved} composer={false} />) })
  expect(reworkView(useTeamCommandStore.getState().entries[reworkTarget(moved, 't-1')] as ReworkCommandEntry)).toMatchObject({ state: 'pending', commandId: first.commandId })
  expect(buttonState(reworkSend())).toEqual({ label: 'Sending…', disabled: true, busy: true })
  clickSend()
  expect(sends()).toHaveLength(1)
  // The answer names the old key; it settles the moved entry by its request id.
  result(first.requestId, undefined, TEAM)
  expect(buttonState(reworkSend())).toEqual({ label: 'Note sent.', disabled: true, busy: false })
})

// @covers: team-command-feedback › Refusals come from the correlated result and show inline › A Rework refusal does not show on the composer
test('CM1: composer send pending (id x); Rework Send pending (id y); result y ok: false E through the real router → the composer stays pending and its error stays null; ReworkControl shows E', () => {
  mount(true)
  const x = composerSend('Status?')
  expect(composerButton()).toMatchObject({ label: 'Sending…', disabled: true })
  type('Split the export')
  clickSend()
  const y = lastSend()
  result(y.requestId, 'Session dev-1 is gone')
  expect(composerButton()).toMatchObject({ label: 'Sending…', disabled: true })
  expect(composerErrors()).toEqual([])
  expect(useTeamMessageStore.getState().views[TEAM]!.error).toBeNull()
  expect(Object.keys(useTeamMessageStore.getState().views[TEAM]!.pending)).toEqual([x.requestId])
  expect(reworkAlert()).toEqual(['Refused: Session dev-1 is gone'])
  // A result no owner minted (even an id the pending map inherits) settles nothing.
  for (const stray of ['not-minted', 'constructor', '__proto__', 'toString']) result(stray, 'Stray refusal')
  expect(composerErrors()).toEqual([])
  expect(Object.keys(useTeamMessageStore.getState().views[TEAM]!.pending)).toEqual([x.requestId])
  expect(reworkAlert()).toEqual(['Refused: Session dev-1 is gone'])
  // The other way round: the composer's refusal never shows under ReworkControl.
  clickSend()
  result(x.requestId, 'Unknown group devs')
  expect(composerErrors()).toEqual(['Unknown group devs'])
  expect(reworkAlert()).toEqual([])
  expect(buttonState(reworkSend())).toEqual({ label: 'Sending…', disabled: true, busy: true })
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases the composer
test('CM2: a real composer send pending (id x; the composer cleared its body); connection drops and reconnects → pending is empty; the textarea and recipient fields are enabled; Send is disabled while the body is empty; after a new body is typed, Send is enabled; no error', () => {
  mount(true)
  // Another team's view waits only for a Load more page, with no send.
  act(() => { useTeamMessageStore.getState().open('other'); useTeamMessageStore.getState().beginMore('other') })
  composerSend('Status?')
  expect(composerField('Message body').props.value).toBe('')
  expect(composerField('Message body').props.disabled).toBe(true)
  h.reconnect()
  expect(useTeamMessageStore.getState().views[TEAM]!.pending).toEqual({})
  expect(useTeamMessageStore.getState().views.other).toMatchObject({ open: true, pending: {}, loadingMore: false })
  expect(useTeamMessageStore.getState().views[TEAM]!.loadingMore).toBe(false)
  expect(composerField('Message body').props.disabled).toBe(false)
  expect(composerField('Recipient').props.disabled).toBe(false)
  expect(composerButton().disabled).toBe(true)
  act(() => { composerField('Message body').props.onChange({ target: { value: 'Status again?' } }) })
  expect(composerButton()).toEqual({ label: 'Send message', disabled: false, busy: false })
  expect(composerErrors()).toEqual([])
})

test('CM3: a real composer send pending (id x); result x ok: false E → E is shown; the fields are enabled; the body stays empty (no draft is restored), so Send is disabled until a new body is typed, then enabled', () => {
  mount(true)
  const x = composerSend('Status?')
  expect(x).not.toHaveProperty('commandId')
  result(x.requestId, 'Unknown group devs')
  expect(composerErrors()).toEqual(['Unknown group devs'])
  expect(composerField('Message body').props.disabled).toBe(false)
  expect(composerField('Recipient').props.disabled).toBe(false)
  expect(composerField('Message body').props.value).toBe('')
  expect(composerButton().disabled).toBe(true)
  act(() => { composerField('Message body').props.onChange({ target: { value: 'Status again?' } }) })
  expect(composerButton()).toEqual({ label: 'Send message', disabled: false, busy: false })
})

test('OW2 Rework and composer: ReworkControl mounted, unmounted and mounted again beside the composer; the router settles each owner\'s result into its own control', () => {
  // Record the router's two consumers in call order, forwarding to the real ones.
  const calls: string[] = []
  useTeamCommandStore.setState({ settle: next => { calls.push(`store:${next.requestId}`); settle(next) } })
  useTeamMessageStore.setState({ applyResult: next => { calls.push(`composer:${next.requestId}`); applyResult(next) } })
  mount(true)
  const x = composerSend('Status?')
  type('Split the export')
  clickSend()
  const y = lastSend()
  toggle()
  expect(byTestId('today-rework')).toBeUndefined()
  // Rework's success arrives while it is collapsed: the composer is untouched.
  result(y.requestId)
  expect(composerButton()).toMatchObject({ label: 'Sending…', disabled: true })
  expect(composerErrors()).toEqual([])
  toggle()
  expect(buttonState(reworkSend())).toEqual({ label: 'Note sent.', disabled: true, busy: false })
  // The composer's refusal settles the composer only.
  result(x.requestId, 'Unknown group devs')
  expect(composerErrors()).toEqual(['Unknown group devs'])
  expect(reworkAlert()).toEqual([])
  expect(buttonState(reworkSend())).toEqual({ label: 'Note sent.', disabled: true, busy: false })
  // Each result reached the command store first, then the composer's store.
  expect(calls).toEqual([`store:${y.requestId}`, `composer:${y.requestId}`, `store:${x.requestId}`, `composer:${x.requestId}`])
})
