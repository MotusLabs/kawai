// team-pending-feedback fix round 1 (findings-c7488214 F3 and F2 for the
// audit; Lead note da4c2b34): the audit dialog that sent an acknowledge holds
// its own command until the result (design.md D8, P8). While it waits, Apply
// filters — which would drop the page and with it the dialog — disables like
// Cancel, and asked anyway changes nothing (A2, I1). The wait itself lives in
// `teamAuditStore` (design.md D1): it survives a team-key move, also onto a
// view that already exists under the new key, and settles only on its own
// result, which names the key the request was sent under; with an acknowledge
// waiting on both keys each settles alone. A dropped connection releases it
// through `releaseStrandedWaits` whether or not the Audit tab is mounted. The
// Team page's real host is mounted (`support/pendingMetricsHost.tsx`): every
// frame goes through the real protocol router (`createMessageRouter`, hazard M1).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { ClientMessage } from '@shared/types'
import type { OutboundAuditRow } from '@shared/outbound'
import { useTeamAuditStore } from '../stores/teamAuditStore'
import { useTeamLocationStore } from '../hooks/useTeamLocation'
import { auditPage, auditRow } from './auditFixtures'
import { TEAM, WORKTREE } from './support/pendingMetricsFixtures'
import {
  auditAt, auditView, byTestId, button, buttonState, click, discover, elsewhere, find, go, mount, plain, push, restorePendingPage,
  resetPendingPage, sentMessages, status, textOf, typeInto,
} from './support/pendingMetricsHost'

type Acknowledge = Extract<ClientMessage, { type: 'team-audit-acknowledge' }>
/** design.md table P, row P8: the acknowledge confirm's pending label. */
const P8 = 'Acknowledging…'
const ACKNOWLEDGING = { label: P8, disabled: true, busy: true }
const REFUSED = 'The command was refused — close and reopen this dialog to try again.'
const OWN_ERROR = 'Already acknowledged by another path'
const violation = (id: string) => auditRow(id, { verdict: 'violation', rule: 'gh-write', destination: 'github:other/repo', command: 'gh issue create -R other/repo --title x' })
const ROWS = [violation('v1'), violation('v2'), auditRow('ok')]

beforeEach(() => { resetPendingPage() })
afterEach(() => { restorePendingPage() })

const auditOpens = () => sentMessages().filter(next => next.type === 'team-audit-open')
const acknowledgements = () => sentMessages().filter(next => next.type === 'team-audit-acknowledge') as Acknowledge[]
/** The server's answer to the view's latest page request, through the real router, for the key that request named. */
const page = (rows: OutboundAuditRow[] = ROWS, cursor: string | null = null) => {
  const open = auditOpens().at(-1)!
  push(auditPage(rows, open.requestId, cursor, open.teamPath))
}
const rowIds = () => find('audit-rows')[0]!.findAll(node => typeof node.type === 'string' && String(node.props['data-testid']).startsWith('audit-row-'))
  .map(node => node.props['data-testid'] as string)
const opener = (id: string) => byTestId(`audit-row-${id}`).find(node => node.props['data-testid'] === 'audit-acknowledge')
const dialogs = () => find('audit-ack-dialog')
const dialog = () => byTestId('audit-ack-dialog')
const confirmButton = () => dialog().find(node => node.props['data-testid'] === 'audit-ack-confirm')
const cancelButton = () => button(dialog(), 'Cancel')
const apply = () => byTestId('audit-apply-filters')
const dialogAlerts = () => dialog().findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
/** Every alert on the Audit tab: the view's own and the open dialog's. */
const viewAlerts = () => byTestId('team-audit').findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
/** The result of `ack`, through the real router; it names the key the request was sent under. */
const ackResult = (ack: Acknowledge, error?: string) =>
  push({ type: 'team-audit-result', teamPath: ack.teamPath, requestId: ack.requestId, ...(error === undefined ? {} : { error }) })
/** Open the dialog on `id` and confirm: the acknowledge the page sent, alone in flight. */
const acknowledge = (id: string): Acknowledge => {
  click(opener(id))
  click(confirmButton())
  const ack = acknowledgements().at(-1)!
  expect(ack.callId).toBe(id)
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  return ack
}
/** The Audit tab at `teamKey`, its first page answered. */
const openAudit = (teamKey = TEAM) => { mount(auditAt(teamKey)); page() }
/** An acknowledge waits at the main checkout (its tab then left) and another under the worktree key, whose tab is shown; the discovery merges the views. */
function mergedWaits(): { first: Acknowledge; second: Acknowledge } {
  openAudit()
  const first = acknowledge('v1')
  expect(first.teamPath).toBe(TEAM)
  go(elsewhere)
  go(auditAt(WORKTREE))
  page()
  const second = acknowledge('v2')
  expect(second.teamPath).toBe(WORKTREE)
  discover()
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: TEAM, tab: 'audit' })
  expect(Object.keys(useTeamAuditStore.getState().views)).toEqual([TEAM])
  return { first, second }
}

// ---- F3: Apply filters while an acknowledge waits ----------------------------------------------

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Acknowledge shows its pending label
test('F3: Acknowledge pending; Apply filters is asked anyway → it is disabled and sends nothing, and the dialog stays "Acknowledging…" until its result', () => {
  openAudit()
  expect(buttonState(apply())).toEqual(plain('Apply filters'))
  click(opener('v1'))
  typeInto(dialog(), 'Acknowledgement note', 'known fork')
  click(confirmButton())
  const ack = acknowledgements().at(-1)!
  expect(ack).toMatchObject({ teamPath: TEAM, callId: 'v1', note: 'known fork' })
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  // Apply would drop the page and with it the dialog that sent it: it disables, and asked anyway it changes nothing.
  expect(buttonState(apply())).toEqual(plain('Apply filters', true))
  const before = sentMessages().length
  click(apply())
  expect(sentMessages().slice(before)).toEqual([])
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  expect(auditView()!.pending).toEqual({ [ack.requestId]: 'acknowledge' })
  // The filters themselves stay editable: a draft is no request.
  expect(byTestId('audit-filters').find(node => node.props['aria-label'] === 'Filter by rule').props.disabled).toBe(false)
  // Success closes the dialog, and Apply is back.
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
  expect(buttonState(apply())).toEqual(plain('Apply filters'))
  const opens = auditOpens().length
  click(apply())
  expect(auditOpens()).toHaveLength(opens + 1)
  page([violation('v2')])
  expect(rowIds()).toEqual(['audit-row-v2'])
  // A refusal ends the wait too: the dialog stays with the refusal, and Apply is enabled again.
  const second = acknowledge('v2')
  expect(buttonState(apply())).toEqual(plain('Apply filters', true))
  ackResult(second, OWN_ERROR)
  expect(dialogAlerts()).toEqual([REFUSED])
  expect(buttonState(apply())).toEqual(plain('Apply filters'))
})

test('F3: Acknowledge pending; Apply filters is asked anyway with a changed draft → it sends nothing and the page keeps its rows and filters', () => {
  openAudit()
  click(opener('v1'))
  click(confirmButton())
  const before = sentMessages().length
  // A draft the owner typed is not a request either: the view keeps the applied filters.
  typeInto(byTestId('audit-filters'), 'Filter by rule', 'gh-write')
  click(apply())
  expect(sentMessages().slice(before)).toEqual([])
  expect(auditView()!.filters).toEqual({})
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  expect(dialogs()).toHaveLength(1)
})

// ---- F2: the wait survives a team-key move ----------------------------------------------------

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Acknowledge shows its pending label
test('F2: Acknowledge pending under the worktree key; the discovery rekeys the Audit tab onto an existing main-checkout view → the dialog stays "Acknowledging…" and its result, naming the old key, closes it', () => {
  // The main checkout's audit view was visited before: the view stays.
  openAudit()
  go(elsewhere)
  expect(auditView()!.open).toBe(true)
  go(auditAt(WORKTREE))
  page()
  const ack = acknowledge('v1')
  expect(ack.teamPath).toBe(WORKTREE)
  discover()
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: TEAM, tab: 'audit' })
  expect(Object.keys(useTeamAuditStore.getState().views)).toEqual([TEAM])
  // The dialog that sent the acknowledge is still open on its row, and still waits: its confirm, Cancel and the other openers stay closed.
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  expect(cancelButton().props.disabled).toBe(true)
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge', true))
  // The rekeyed tab asks for its own first page again; that request is no acknowledge.
  expect(auditView()!.pending[ack.requestId]).toBe('acknowledge')
  expect(Object.values(auditView()!.pending).filter(kind => kind === 'acknowledge')).toEqual(['acknowledge'])
  expect(acknowledgements()).toHaveLength(1)
  // Its result names the key the request was sent under; the router sends it to the moved view.
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Acknowledge shows its pending label
test('F2: Acknowledge pending under the worktree key; the discovery rekeys the Audit tab onto an existing main-checkout view → a refusal keeps the dialog with its text', () => {
  openAudit()
  go(elsewhere)
  go(auditAt(WORKTREE))
  page()
  const ack = acknowledge('v1')
  discover()
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  ackResult(ack, OWN_ERROR)
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(plain('Acknowledge', true))
  expect(cancelButton().props.disabled).toBe(false)
  expect(dialogAlerts()).toEqual([REFUSED])
})

test('F2: an acknowledge waits at the main checkout and another under the worktree key; the discovery merges the views → the open dialog keeps its own wait and the other stays owed', () => {
  const { first, second } = mergedWaits()
  // The mounted dialog (v2's) keeps its own wait; v1's acknowledge is still owed, so its opener stays disabled.
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge', true))
  expect(auditView()!.pending[first.requestId]).toBe('acknowledge')
  expect(auditView()!.pending[second.requestId]).toBe('acknowledge')
  // v2's success retires the mounted dialog alone: v1's acknowledge is still owed, so no opener is enabled.
  ackResult(second)
  expect(dialogs()).toHaveLength(0)
  expect(auditView()!.command).toBeNull()
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge', true))
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge', true))
  expect(viewAlerts()).toEqual([])
  // v1's result settles its request alone: nothing opens, no refusal shows, and the openers return.
  ackResult(first)
  expect(Object.values(auditView()!.pending)).not.toContain('acknowledge')
  expect(dialogs()).toHaveLength(0)
  expect(viewAlerts()).toEqual([])
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
})

test('F2: an acknowledge waits at the main checkout and another under the worktree key; the merged view gets a refusal for the main checkout\'s → it shows on the view, and the open dialog keeps its own wait', () => {
  const { first, second } = mergedWaits()
  // An acknowledge no dialog of this view sent settles alone: its refusal is the view's alert, and the mounted dialog still waits.
  ackResult(first, OWN_ERROR)
  expect(viewAlerts()).toEqual([OWN_ERROR])
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  expect(auditView()!.pending[second.requestId]).toBe('acknowledge')
  expect(auditView()!.pending[first.requestId]).toBeUndefined()
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge', true))
  ackResult(second)
  expect(dialogs()).toHaveLength(0)
  expect(viewAlerts()).toEqual([])
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
})

test("F2: an acknowledge waits at the main checkout and another under the worktree key; the merged view gets a success for the main checkout's → nothing opens and no refusal shows, and the open dialog keeps its own wait", () => {
  const { first, second } = mergedWaits()
  // Its success retires its own request alone: no dialog of this view sent it, so the mounted dialog still waits.
  ackResult(first)
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  expect(auditView()!.pending[first.requestId]).toBeUndefined()
  expect(auditView()!.pending[second.requestId]).toBe('acknowledge')
  expect(viewAlerts()).toEqual([])
  // The last one owed is the mounted dialog's own: its result closes the dialog, and the openers return.
  ackResult(second)
  expect(dialogs()).toHaveLength(0)
  expect(viewAlerts()).toEqual([])
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
})

test('F2: Acknowledge pending under the worktree key with no view at the main checkout; the discovery moves the view → the dialog keeps "Acknowledging…" and its result closes it', () => {
  openAudit(WORKTREE)
  const ack = acknowledge('v1')
  discover()
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: TEAM, tab: 'audit' })
  expect(Object.keys(useTeamAuditStore.getState().views)).toEqual([TEAM])
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
})

// ---- a lost connection releases the wait ------------------------------------------------------

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F1 class: Acknowledge pending with the Audit tab shown; the connection drops and returns → the dialog stays open, its confirm enabled and not busy, and no refusal shows', () => {
  openAudit()
  const ack = acknowledge('v1')
  status('disconnected')
  expect(auditView()!.pending).toEqual({})
  status('connected')
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(plain('Acknowledge'))
  expect(cancelButton().props.disabled).toBe(false)
  expect(viewAlerts()).toEqual([])
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
  // The wait is gone for good: the lost result changes nothing.
  ackResult(ack)
  expect(dialogs()).toHaveLength(1)
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F1 class: Acknowledge pending with the Audit tab left; the connection drops and returns → back on the tab, every Acknowledge is enabled, not busy, and no refusal shows', () => {
  openAudit()
  const ack = acknowledge('v1')
  expect(buttonState(opener('v2')).disabled).toBe(true)
  go(elsewhere)
  status('disconnected')
  // The release comes with the drop, though no view is mounted to ask for it.
  expect(auditView()!.pending).toEqual({})
  status('connected')
  go(auditAt(TEAM))
  expect(dialogs()).toHaveLength(0)
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
  expect(viewAlerts()).toEqual([])
  expect(acknowledgements()).toHaveLength(1)
})

// @covers: team-command-feedback › A lost connection releases pending controls › Reconnect releases a pending control
test('F1 class: an acknowledge waits at the main checkout and another under the worktree key, unmerged; the connection drops and returns → both views stop waiting and every Acknowledge is enabled', () => {
  openAudit()
  acknowledge('v1')
  go(elsewhere)
  go(auditAt(WORKTREE))
  page()
  acknowledge('v2')
  // Two views, one wait each: the release reaches both, and only the worktree key's tab is mounted.
  status('disconnected')
  expect(auditView(TEAM)!.pending).toEqual({})
  expect(auditView(WORKTREE)!.pending).toEqual({})
  status('connected')
  expect(buttonState(confirmButton())).toEqual(plain('Acknowledge'))
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  // Back at the main checkout: its own acknowledge is released too, and nothing was sent again.
  go(elsewhere)
  go(auditAt(TEAM))
  expect(dialogs()).toHaveLength(0)
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
  expect(acknowledgements()).toHaveLength(2)
})

// ---- the page changes under the wait ----------------------------------------------------------

test('F1 class: Acknowledge pending; a team-audit-changed push re-requests the page → the dialog stays "Acknowledging…", and its result still closes it', () => {
  openAudit()
  const ack = acknowledge('v1')
  const opens = auditOpens().length
  push({ type: 'team-audit-changed', teamPath: TEAM, teamId: 't' })
  expect(auditOpens()).toHaveLength(opens + 1)
  page()
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  expect(auditView()!.pending).toEqual({ [ack.requestId]: 'acknowledge' })
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
})
