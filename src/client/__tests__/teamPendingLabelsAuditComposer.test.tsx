// team-pending-feedback table P, rows P5–P8 (design.md D8): the Threads
// composer's Send, Today's Let it continue, the Audit tab's Load more and its
// Acknowledge confirm render through `PendingButton` over their own store
// signals. While its signal is set the control that sent the request reads
// its pending label, disabled and busy; the controls that share the signal
// disable without the label; each reads its plain label once it clears.
// TodayView is mounted over its accepted snapshot and the Audit tab through
// the Team page's real host (`TeamWorkspaceView`); every server frame goes
// through the real protocol router (`createMessageRouter`, hazard M1).
//
// Table P, rows P5–P8 (design.md D8), verbatim:
// | P5 | Message composer Send | `teamMessageStore` send pending | "Sending…" (as today, now with `aria-busy`) |
// | P6 | Let it continue | `teamReworkStore` ack `pending` | "Continuing…" |
// | P7 | Audit Load more | `loadingMore` | "Loading…" (as today, now with `aria-busy`) |
// | P8 | Audit Acknowledge confirm | `teamAuditStore` `pending` value `acknowledge` | "Acknowledging…" |
// Each row is one test named for its signal and label (a title holds no
// backtick, so a coverage map can cite it).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage, Session } from '@shared/types'
import type { AttentionItem, TeamTaskRow, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import TeamMessageComposer, { type ComposerMode } from '../components/team/TeamMessageComposer'
import TeamWorkspaceView from '../components/team/TeamWorkspaceView'
import TodayView from '../components/team/today/TodayView'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { useSessionStore } from '../stores/sessionStore'
import { useTeamAuditStore } from '../stores/teamAuditStore'
import { closedMessageView, useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamReworkStore } from '../stores/teamReworkStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import type { TeamLocation } from '../utils/teamLocation'
import { auditPage, auditRow } from './auditFixtures'
import { TEAM, buttonState, createRouterHarness, resetCommandStores, textOf, workspaceSnapshot } from './support/teamCommandHarness'

type Send = Extract<ClientMessage, { type: 'team-message-send' }>
type Ack = Extract<ClientMessage, { type: 'team-workspace-rework-ack' }>

const sent: ClientMessage[] = []
const send: SendClientMessage = message => { sent.push(message) }
let h: ReturnType<typeof createRouterHarness>
let renderer: TestRenderer.ReactTestRenderer | null

/** Every host element under `testid`, outside the components' own instances. */
const find = (testid: string): ReactTestInstance[] =>
  renderer!.root.findAll(node => node.props['data-testid'] === testid && typeof node.type === 'string')
const byTestId = (testid: string): ReactTestInstance => find(testid)[0]!
const button = (scope: ReactTestInstance, label: string): ReactTestInstance =>
  scope.find(node => node.type === 'button' && textOf(node) === label)
const click = (node: ReactTestInstance) => act(() => { node.props.onClick() })
const plain = (label: string, disabled = false) => ({ label, disabled, busy: false })
const originalFetch = globalThis.fetch

beforeEach(() => {
  resetCommandStores()
  h = createRouterHarness()
  sent.length = 0
  renderer = null
  // As the other Today and composer tests: no host mount reaches the network.
  globalThis.fetch = (async () => Response.json({ groups: [], errors: [] })) as unknown as typeof fetch
  useTeamReworkStore.setState({ thresholds: {}, acks: {} })
  useTeamAuditStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  useSessionStore.setState({ sessions: [{ id: 'chat-1', name: 'dev', projectPath: TEAM, status: 'waiting', kind: 'chat' } as unknown as Session], hasLoaded: true })
  resetTeamLocationForTests()
})
afterEach(() => {
  globalThis.fetch = originalFetch
  useTeamReworkStore.setState({ thresholds: {}, acks: {} })
  if (renderer) act(() => renderer!.unmount())
  useTeamAuditStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
  useSessionStore.setState({ sessions: [], hasLoaded: false })
  resetTeamLocationForTests()
})

// ---- P5: the composer's Send ---------------------------------------------------------------

/** design.md table P, row P5: Send's label is today's, with `aria-busy` added. */
const P5 = 'Sending…'
const replyMode: ComposerMode = {
  kind: 'reply', inReplyTo: 'q1', fromSession: 'dev', fromKind: 'agent', taskId: 't1', taskTitle: 'Export CSV', body: 'Please advise',
}

/** The Threads composer over its open Messages view, as Conversations mounts it. */
function Composer({ mode }: { mode: ComposerMode }) {
  const view = useTeamMessageStore(state => state.views[TEAM]) ?? closedMessageView()
  return <TeamMessageComposer teamPath={TEAM} mode={mode} groups={[{ id: 'devs', label: 'Developers' }]} sessions={[{ id: 'dev', name: 'Dev one', groupId: 'devs' }]}
    tasks={[{ id: 't1', title: 'Export CSV' }]} view={view} sendMessage={send} connected />
}
const mountComposer = (mode: ComposerMode) => act(() => {
  useTeamMessageStore.getState().open(TEAM)
  renderer = TestRenderer.create(<Composer mode={mode} />)
})
const unmount = () => { act(() => renderer!.unmount()); renderer = null }
const field = (label: string): ReactTestInstance => renderer!.root.find(node => node.props['aria-label'] === label && typeof node.type === 'string')
const sendButton = (): ReactTestInstance => byTestId('message-composer').findByType('button')
const mail = () => sent.filter(next => next.type === 'team-message-send') as Send[]
/** Type `body` and submit the form, as a new message or as a reply (no recipient of its own). */
const sendMail = (body: string, reply = false): Send => {
  act(() => { if (!reply) field('Recipient').props.onChange({ target: { value: 'group:devs' } }) })
  act(() => { field('Message body').props.onChange({ target: { value: body } }) })
  act(() => { byTestId('message-composer').props.onSubmit({ preventDefault: () => {} }) })
  return mail().at(-1)!
}
const mailResult = (requestId: string, error?: string) =>
  h.push({ type: 'team-message-send-result', teamPath: TEAM, requestId, ...(error === undefined ? {} : { error }) })
const composerErrors = () => find('composer-error').map(textOf)

test('P5: Message composer Send; teamMessageStore send pending → "Sending…" (as today, now with aria-busy)', () => {
  mountComposer({ kind: 'new' })
  const fields = ['Recipient', 'Task', 'Message body', 'Urgent']
  const { requestId } = sendMail('Ship it')
  expect(buttonState(sendButton())).toEqual({ label: P5, disabled: true, busy: true })
  // The form's other controls disable, without the pending label.
  for (const label of fields) expect(field(label).props.disabled, label).toBe(true)
  expect(composerErrors()).toEqual([])
  // Its own result clears the send: the plain label and the fields again; Send waits for a body.
  mailResult(requestId)
  expect(buttonState(sendButton())).toEqual(plain('Send message', true))
  for (const label of fields) expect(field(label).props.disabled, label).toBe(false)
  // A refusal clears it too, with its text inline.
  const again = sendMail('Once more')
  expect(buttonState(sendButton())).toEqual({ label: P5, disabled: true, busy: true })
  mailResult(again.requestId, 'No session named dev-1')
  expect(buttonState(sendButton())).toEqual(plain('Send message', true))
  expect(field('Message body').props.disabled).toBe(false)
  expect(composerErrors()).toEqual(['No session named dev-1'])
  // A reply's Send reads the same pending label and returns to its own.
  unmount()
  mountComposer(replyMode)
  const reply = sendMail('Here you go', true)
  expect(buttonState(sendButton())).toEqual({ label: P5, disabled: true, busy: true })
  expect(field('Message body').props.disabled).toBe(true)
  mailResult(reply.requestId)
  expect(buttonState(sendButton())).toEqual(plain('Send reply', true))
  expect(field('Message body').props.disabled).toBe(false)
  expect(composerErrors()).toEqual([])
})

// ---- P6: Let it continue -------------------------------------------------------------------

/** design.md table P, row P6. */
const P6 = 'Continuing…'
const task = {
  id: 't-1', title: 'Export', status: 'active', stage: 'in-review', accountable: { kind: 'session', id: 'dev-1', label: 'Dev one' },
  groupId: null, worktree: null, waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null,
  requiresHuman: true, stageSince: '2026-10-14T00:00:00.000Z', reworkRounds: 3, planId: null, reworkStuck: true,
} as unknown as TeamTaskRow
const stuck = {
  id: 'rework-stuck:t-1', kind: 'rework-stuck', cause: 'Sent back 3 times', owner: { kind: 'human', id: null, label: 'You' },
  impact: {}, nextAction: 'Make the call', link: { kind: 'task', id: 't-1' }, requiresHuman: true,
} as unknown as AttentionItem
const today: TeamWorkspaceSnapshot = { ...workspaceSnapshot([stuck]), tasks: [task] }

/** Today over its accepted workspace snapshot, as TeamWorkspaceView passes it, with the stuck item expanded. */
function Today() {
  return <TodayView teamKey={TEAM} snapshot={today} navigate={() => {}} sendMessage={send} connected connectionEpoch={0} sessions={[]} groups={[]} />
}
const mountToday = () => {
  act(() => { useTeamWorkspaceStore.getState().open(TEAM) })
  act(() => { renderer = TestRenderer.create(<Today />) })
  act(() => {
    renderer!.root.find(node => node.props['data-item-id'] === stuck.id && typeof node.type === 'string')
      .findAll(node => node.props['data-testid'] === 'attention-expand')[0]!.props.onClick()
  })
}
const continueButton = (): ReactTestInstance => byTestId('today-rework-continue')
const reworkAlerts = () => byTestId('today-rework').findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
const acks = () => sent.filter(next => next.type === 'team-workspace-rework-ack') as Ack[]
const ackResult = (ack: Ack, error?: string) => h.push(error === undefined
  ? { type: 'team-workspace-rework-ack-result', teamPath: TEAM, commandId: ack.commandId, ok: true, taskId: 't-1', rounds: 3 }
  : { type: 'team-workspace-rework-ack-result', teamPath: TEAM, commandId: ack.commandId, ok: false, error })

// @covers: team-command-feedback › Controls that already track a pending request show it › Let it continue shows its pending label
test('P6: Let it continue; teamReworkStore ack pending → "Continuing…"', () => {
  mountToday()
  expect(buttonState(continueButton())).toEqual(plain('Let it continue'))
  click(continueButton())
  const ack = acks().at(-1)!
  expect(ack).toMatchObject({ type: 'team-workspace-rework-ack', teamPath: TEAM, taskId: 't-1', rounds: 3 })
  expect(useTeamReworkStore.getState().acks[TEAM]!['t-1']!.pending).toBe(true)
  // It alone reads the pending label: disabled and busy while its result is owed.
  expect(buttonState(continueButton())).toEqual({ label: P6, disabled: true, busy: true })
  // Send and Take over in chat share no signal with the acknowledgement and keep their own labels.
  expect(buttonState(byTestId('today-rework-send'))).toEqual(plain('Send', true))
  expect(textOf(byTestId('today-rework-take-over'))).toBe('Take over in chat')
  expect(byTestId('today-rework-take-over').props.disabled).toBe(false)
  expect(reworkAlerts()).toEqual([])
  // A refusal clears it: the plain label again, the refusal inline.
  ackResult(ack, 'rounds changed since the item was raised')
  expect(buttonState(continueButton())).toEqual(plain('Let it continue'))
  expect(reworkAlerts()).toEqual(['Refused: rounds changed since the item was raised'])
  // The next click clears the refusal, and a success clears the wait.
  click(continueButton())
  expect(buttonState(continueButton())).toEqual({ label: P6, disabled: true, busy: true })
  expect(reworkAlerts()).toEqual([])
  ackResult(acks().at(-1)!)
  expect(buttonState(continueButton())).toEqual(plain('Let it continue'))
  expect(reworkAlerts()).toEqual([])
})

// ---- P7 and P8: the Audit tab ----------------------------------------------------------------

/** design.md table P, rows P7 and P8: Load more's label is today's, with `aria-busy` added. */
const P7 = 'Loading…'
const P8 = 'Acknowledging…'
const AUDIT: TeamLocation = { teamKey: TEAM, tab: 'audit' }
const violation = (id: string) => auditRow(id, { verdict: 'violation', rule: 'gh-write', destination: 'github:other/repo', command: 'gh issue create -R other/repo --title x' })

/** The Audit tab through the Team page's real host: the view opens and asks its first page itself. */
const mountAudit = () => {
  useTeamLocationStore.setState({ location: AUDIT })
  act(() => { renderer = TestRenderer.create(<TeamWorkspaceView teamKey={TEAM} location={AUDIT} sendMessage={send} connected connectionEpoch={0} />) })
}
const auditRequests = () => sent.filter(next => next.type === 'team-audit-open' || next.type === 'team-audit-more') as Array<{ requestId: string }>
/** The server's answer to the view's latest page request, through the real router. */
const page = (rows: ReturnType<typeof auditRow>[], cursor: string | null) => {
  h.push(auditPage(rows, auditRequests().at(-1)!.requestId, cursor, TEAM))
}
const row = (id: string): ReactTestInstance => byTestId(`audit-row-${id}`)
/** A violation row's Acknowledge opener; the row must be on the page. */
const opener = (id: string): ReactTestInstance => row(id).find(node => node.props['data-testid'] === 'audit-acknowledge')
const dialogs = () => find('audit-ack-dialog')
const dialog = (): ReactTestInstance => byTestId('audit-ack-dialog')
const confirmButton = (): ReactTestInstance => dialog().find(node => node.props['data-testid'] === 'audit-ack-confirm')
const cancelButton = (): ReactTestInstance => button(dialog(), 'Cancel')
const noteField = (): ReactTestInstance => dialog().find(node => node.props['aria-label'] === 'Acknowledgement note')
const acknowledgements = () => sent.filter(next => next.type === 'team-audit-acknowledge') as Array<{ requestId: string; callId: string }>
const ackPage = (error?: string) => {
  const { requestId } = acknowledgements().at(-1)!
  h.push({ type: 'team-audit-result', teamPath: TEAM, requestId, ...(error === undefined ? {} : { error }) })
}
const dialogAlerts = () => dialog().findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)

test('P7: Audit Load more; loadingMore → "Loading…" (as today, now with aria-busy)', () => {
  mountAudit()
  page([violation('v1'), auditRow('a1')], 'cur-1')
  expect(buttonState(byTestId('audit-load-more'))).toEqual(plain('Load more'))
  click(byTestId('audit-load-more'))
  expect(sent.filter(next => next.type === 'team-audit-more')).toEqual([
    { type: 'team-audit-more', teamPath: TEAM, requestId: expect.any(String), filters: {}, cursor: 'cur-1' },
  ])
  expect(useTeamAuditStore.getState().views[TEAM]!.loadingMore).toBe(true)
  // It alone reads the pending label, disabled and busy until its page.
  expect(buttonState(byTestId('audit-load-more'))).toEqual({ label: P7, disabled: true, busy: true })
  // A row's Acknowledge is no Load more: it keeps its own label and its own eligibility.
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  // Its page clears the signal: the plain label over the next cursor, the rows appended.
  page([auditRow('a2')], 'cur-2')
  expect(buttonState(byTestId('audit-load-more'))).toEqual(plain('Load more'))
  const rowIds = () => find('audit-rows')[0]!.findAll(node => typeof node.type === 'string' && String(node.props['data-testid']).startsWith('audit-row-'))
    .map(node => node.props['data-testid'])
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-a1', 'audit-row-a2'])
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Acknowledge shows its pending label
test('P8: Audit Acknowledge confirm; teamAuditStore pending value acknowledge → "Acknowledging…"', () => {
  mountAudit()
  page([violation('v1'), violation('v2'), auditRow('ok')], null)
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  click(opener('v1'))
  expect(buttonState(confirmButton())).toEqual(plain('Acknowledge'))
  act(() => { noteField().props.onChange({ target: { value: 'known fork, fine for now' } }) })
  click(confirmButton())
  const ack = acknowledgements().at(-1)!
  expect(ack).toMatchObject({ callId: 'v1' })
  expect(sent.filter(next => next.type === 'team-audit-acknowledge').at(-1)).toMatchObject({ teamPath: TEAM, note: 'known fork, fine for now' })
  expect(useTeamAuditStore.getState().views[TEAM]!.pending[ack.requestId]).toBe('acknowledge')
  // The confirm that sent it alone reads the pending label: disabled and busy while its result is owed.
  expect(buttonState(confirmButton())).toEqual({ label: P8, disabled: true, busy: true })
  // The dialog stays until the result: its note and Cancel disable, and a Cancel asked anyway drops nothing.
  expect(noteField().props.disabled).toBe(true)
  expect(cancelButton().props.disabled).toBe(true)
  act(() => cancelButton().props.onClick())
  expect(dialogs()).toHaveLength(1)
  expect(acknowledgements()).toHaveLength(1)
  // Another row cannot arm a second command meanwhile: its opener disables with its plain label, and asked anyway opens nothing.
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge', true))
  act(() => opener('v2').props.onClick())
  expect(dialogs()).toHaveLength(1)
  expect(dialogAlerts()).toEqual([])
  // Success clears it: the command retires, the dialog closes, the openers return.
  ackPage()
  expect(dialogs()).toHaveLength(0)
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
  // A refusal keeps the dialog: the plain label, not busy, the refusal shown, Cancel enabled again.
  click(opener('v2'))
  click(confirmButton())
  expect(buttonState(confirmButton())).toEqual({ label: P8, disabled: true, busy: true })
  expect(cancelButton().props.disabled).toBe(true)
  ackPage('Already acknowledged by another path')
  expect(buttonState(confirmButton())).toEqual(plain('Acknowledge', true))
  expect(cancelButton().props.disabled).toBe(false)
  expect(dialogAlerts()).toEqual(['The command was refused — close and reopen this dialog to try again.'])
})

test('I1: two acknowledge dialogs are open; one sends → it alone reads "Acknowledging…"; the other confirm and Cancel disable', () => {
  mountAudit()
  page([violation('v1'), violation('v2')], null)
  click(opener('v1'))
  click(opener('v2'))
  const dialogAt = (index: number): ReactTestInstance => dialogs()[index]!
  const confirmIn = (index: number): ReactTestInstance => dialogAt(index).find(node => node.props['data-testid'] === 'audit-ack-confirm')
  expect(dialogs()).toHaveLength(2)
  // The second dialog sends; the first stays open without the label.
  click(confirmIn(1))
  expect(buttonState(confirmIn(0))).toEqual(plain('Acknowledge', true))
  expect(buttonState(confirmIn(1))).toEqual({ label: P8, disabled: true, busy: true })
  expect(button(dialogAt(0), 'Cancel').props.disabled).toBe(true)
  expect(dialogAt(0).find(node => node.props['aria-label'] === 'Acknowledgement note').props.disabled).toBe(true)
  // The other dialog's confirm asked anyway sends nothing.
  click(confirmIn(0))
  expect(acknowledgements()).toHaveLength(1)
  expect(acknowledgements()[0]!.callId).toBe('v2')
  ackPage()
  expect(dialogs()).toHaveLength(0)
})
