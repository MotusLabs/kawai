// team-pending-feedback fix round 2 (findings-8493dcb8 F2; Lead notes
// 67faa6a0 and 4e9f81fa, rule M2): a team-key merge keeps the audit dialog
// bound to the request it sent. Its label, closing and refusal follow that
// request alone, whichever key's Audit tab was visited first. An acknowledge
// whose dialog the merge does not keep is a background wait: it closes no
// dialog, its refusal is the view's alert, and it keeps the openers, Cancel
// and Apply disabled until its result. Which view wins is read from the
// location the migration captures before it rewrites the key: the moved
// view's Audit tab on screen and owing an acknowledge → its page, filters,
// selection and dialog win; otherwise the view already under the new key
// wins, as at the base. A page reply for the view that lost is dropped: page
// request ids are unique across mounts, so it cannot settle the winner's own.
// The Team page's real host is mounted (`support/pendingMetricsHost.tsx`):
// every frame goes through the real protocol router (`createMessageRouter`,
// hazard M1).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { ClientMessage } from '@shared/types'
import type { OutboundAuditRow } from '@shared/outbound'
import { useTeamAuditStore } from '../stores/teamAuditStore'
import { useTeamLocationStore } from '../hooks/useTeamLocation'
import { auditPage, auditRow } from './auditFixtures'
import { TEAM, WORKTREE } from './support/pendingMetricsFixtures'
import {
  auditAt, auditView, byTestId, button, buttonState, click, discover, elsewhere, find, go, mount, plain, push,
  restorePendingPage, resetPendingPage, sentMessages, textOf,
} from './support/pendingMetricsHost'

type Acknowledge = Extract<ClientMessage, { type: 'team-audit-acknowledge' }>
type AuditOpen = Extract<ClientMessage, { type: 'team-audit-open' }>
/** design.md table P, row P8: the acknowledge confirm's pending label. */
const ACKNOWLEDGING = { label: 'Acknowledging…', disabled: true, busy: true }
const OWN_ERROR = 'Already acknowledged by another path'
const violation = (id: string) => auditRow(id, { verdict: 'violation', rule: 'gh-write', destination: 'github:other/repo', command: 'gh issue create -R other/repo --title x' })
const ROWS = [violation('v1'), violation('v2'), auditRow('ok')]
/** The main checkout's cached page: it lacks v1. */
const WITHOUT_V1 = [violation('v2'), auditRow('ok')]

beforeEach(() => { resetPendingPage() })
afterEach(() => { restorePendingPage() })

const auditOpens = () => sentMessages().filter(next => next.type === 'team-audit-open') as AuditOpen[]
const acknowledgements = () => sentMessages().filter(next => next.type === 'team-audit-acknowledge') as Acknowledge[]
/** The server's answer to the view's latest page request, through the real router, for the key that request named. */
const page = (rows: OutboundAuditRow[] = ROWS) => {
  const open = auditOpens().at(-1)!
  push(auditPage(rows, open.requestId, null, open.teamPath))
}
/** The same answer to an open naming a call, which resolved to a group: the view adopts the filters the server applied. */
const pageOfGroup = (open: AuditOpen, filters: { rule: string }) =>
  push({ ...auditPage(ROWS, open.requestId, null, open.teamPath), appliedFilters: filters })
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
/** The acknowledges the merged view still owes, by request id. */
const owedAcknowledges = () => Object.entries(auditView()!.pending).filter(([, kind]) => kind === 'acknowledge').map(([id]) => id)
/** The discovery merged the worktree key's view onto the main checkout's, and the page follows. */
const expectMerged = () => {
  expect(Object.keys(useTeamAuditStore.getState().views)).toEqual([TEAM])
  expect(useTeamLocationStore.getState().location).toMatchObject({ teamKey: TEAM, tab: 'audit' })
}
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
/** The Audit tab at `teamKey`, its first page answered: the page is mounted there. */
const openAudit = (teamKey = TEAM, rows: OutboundAuditRow[] = ROWS) => { mount(auditAt(teamKey)); page(rows) }
/** The Audit tab at `teamKey`, reached by a navigation, its first page answered. */
const visitAudit = (teamKey = TEAM, rows: OutboundAuditRow[] = ROWS) => { go(auditAt(teamKey)); page(rows) }
/** The shown Audit tab gets a `team-audit-changed` push: it asks for its first page again, and that reply is held. */
const heldPage = (teamKey: string): AuditOpen => {
  push({ type: 'team-audit-changed', teamPath: teamKey, teamId: 't' })
  const open = auditOpens().at(-1)!
  expect(auditView(teamKey)!.pending[open.requestId]).toBe('page')
  return open
}
/**
 * The reviewer's mount order: Acknowledge A waits under the worktree key, whose tab is then
 * left; on the main checkout's Audit tab `call` is acknowledged as B. The discovery merges the views.
 */
function reversedOrder(call: string): { first: Acknowledge; second: Acknowledge } {
  openAudit(WORKTREE)
  const first = acknowledge('v1')
  expect(first.teamPath).toBe(WORKTREE)
  go(elsewhere)
  visitAudit(TEAM)
  const second = acknowledge(call)
  expect(second.teamPath).toBe(TEAM)
  discover()
  expectMerged()
  return { first, second }
}
/** The dialog still waits alone: open, its confirm pending, Cancel and Apply disabled. */
function expectWaitingDialog(): void {
  expect(dialogs()).toHaveLength(1)
  expect(buttonState(confirmButton())).toEqual(ACKNOWLEDGING)
  expect(cancelButton().props.disabled).toBe(true)
  expect(buttonState(apply())).toEqual(plain('Apply filters', true))
}

// ---- the reviewer's mount order: the worktree key's acknowledge waits first ------------------

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Acknowledge shows its pending label
test('F2: Acknowledge A waits for v1 under the worktree key (its tab then left); on the main checkout\'s Audit tab v2 is acknowledged as B; the discovery merges the views → B\'s dialog stays "Acknowledging…" on its own request, A\'s result touches no dialog, and B\'s closes it', () => {
  const { first, second } = reversedOrder('v2')
  // The Audit tab on screen was the main checkout's: its view wins, and the dialog on it stays bound to B.
  expectWaitingDialog()
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge', true))
  expect(auditView()!.commandRequest).toBe(second.requestId)
  expect(auditView()!.pending).toMatchObject({ [first.requestId]: 'acknowledge', [second.requestId]: 'acknowledge' })
  // A's success settles A alone.
  ackResult(first)
  expect(auditView()!.pending).toMatchObject({ [second.requestId]: 'acknowledge' })
  expect(auditView()!.pending[first.requestId]).toBeUndefined()
  expectWaitingDialog()
  expect(viewAlerts()).toEqual([])
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge', true))
  ackResult(second)
  expect(dialogs()).toHaveLength(0)
  expect(owedAcknowledges()).toEqual([])
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  expect(buttonState(apply())).toEqual(plain('Apply filters'))
})

test('F2: Acknowledge A waits for v1 under the worktree key (its tab then left); on the main checkout\'s Audit tab v2 is acknowledged as B; the discovery merges the views and A is refused → the refusal is the view\'s alert alone, and B\'s dialog keeps "Acknowledging…" until its own result', () => {
  const { first, second } = reversedOrder('v2')
  // A's dialog is not on this view: its refusal goes to the view, and no dialog shows it.
  ackResult(first, OWN_ERROR)
  expect(viewAlerts()).toEqual([OWN_ERROR])
  expect(dialogs()).toHaveLength(1)
  expect(dialogAlerts()).toEqual([])
  expect(auditView()!.command?.refused).toBeUndefined()
  expectWaitingDialog()
  // B's own success closes its dialog and clears the view's alert.
  ackResult(second)
  expect(dialogs()).toHaveLength(0)
  expect(viewAlerts()).toEqual([])
  expect(auditView()!.command).toBeNull()
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
  expect(buttonState(apply())).toEqual(plain('Apply filters'))
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Acknowledge shows its pending label
test('F2: Acknowledge A waits for v1 under the worktree key (its tab then left); on the main checkout\'s Audit tab v1 is acknowledged again as B; the discovery merges the views → A\'s result closes no dialog, and B\'s stays "Acknowledging…" until its own result', () => {
  const { first, second } = reversedOrder('v1')
  // Same call, two requests: the dialog on v1 is B's.
  expect(first.callId).toBe(second.callId)
  expect(first.requestId).not.toBe(second.requestId)
  expectWaitingDialog()
  // A's success is not B's: the dialog stays open and still waits.
  ackResult(first)
  expect(dialogs()).toHaveLength(1)
  expectWaitingDialog()
  expect(auditView()!.commandRequest).toBe(second.requestId)
  expect(auditView()!.pending).toMatchObject({ [second.requestId]: 'acknowledge' })
  expect(auditView()!.command).not.toBeNull()
  expect(viewAlerts()).toEqual([])
  ackResult(second)
  expect(dialogs()).toHaveLength(0)
  expect(auditView()!.command).toBeNull()
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
})

// ---- which page wins ---------------------------------------------------------------------------

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Acknowledge shows its pending label
test('F2: the worktree key\'s Audit tab is shown with Acknowledge waiting for v1, on the page of v1\'s group with v1 selected, while the main checkout\'s cached page lacks v1; the discovery merges the views → the shown page\'s rows, filters and selection win and the dialog keeps its wait', () => {
  // The main checkout's Audit tab was visited before: its page lacks v1.
  openAudit(TEAM, WITHOUT_V1)
  go(elsewhere)
  go({ teamKey: WORKTREE, tab: 'audit', id: 'v1' })
  const group = auditOpens().at(-1)!
  expect(group).toMatchObject({ teamPath: WORKTREE, callId: 'v1' })
  pageOfGroup(group, { rule: 'gh-write' })
  expect(auditView(WORKTREE)).toMatchObject({ filters: { rule: 'gh-write' }, selected: 'v1' })
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  const ack = acknowledge('v1')
  discover()
  expectMerged()
  expect(useTeamLocationStore.getState().location).toMatchObject({ id: 'v1' })
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  expect(auditView()).toMatchObject({ filters: { rule: 'gh-write' }, selected: 'v1', commandRequest: ack.requestId })
  expect(byTestId('audit-row-v1').props['data-selected']).toBe(true)
  // The rekeyed tab asks for its own first page again; that request is no acknowledge.
  expect(auditView()!.pending).toMatchObject({ [ack.requestId]: 'acknowledge' })
  expect(owedAcknowledges()).toEqual([ack.requestId])
  expectWaitingDialog()
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
  expect(buttonState(opener('v1'))).toEqual(plain('Acknowledge'))
})

test('F2: the worktree key\'s Audit tab is shown owing no acknowledge while one waits at the main checkout; the discovery merges the views → the main checkout\'s view wins, as before: its page and its request, the worktree key\'s page dropped', () => {
  openAudit(TEAM, WITHOUT_V1)
  const kept = acknowledge('v2')
  go(elsewhere)
  visitAudit(WORKTREE)
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  discover()
  expectMerged()
  expect(rowIds()).toEqual(['audit-row-v2', 'audit-row-ok'])
  expect(auditView()!.commandRequest).toBe(kept.requestId)
  expect(owedAcknowledges()).toEqual([kept.requestId])
  // That view's dialog is not on this mount: its acknowledge waits on without a dialog and keeps the controls closed until its result.
  expect(dialogs()).toHaveLength(0)
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge', true))
  expect(buttonState(apply())).toEqual(plain('Apply filters', true))
  ackResult(kept)
  expect(owedAcknowledges()).toEqual([])
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
  expect(buttonState(apply())).toEqual(plain('Apply filters'))
})

// ---- a page reply for the view that lost --------------------------------------------------------

test('F2: the main checkout\'s Audit tab is left with its re-requested page still owed; the worktree key\'s tab is shown with Acknowledge waiting when the discovery merges the views, and the main checkout\'s held page reply arrives → it changes nothing: the shown rows and the dialog stay, and the rekeyed tab\'s own page request is still owed', () => {
  openAudit(TEAM, WITHOUT_V1)
  const loser = heldPage(TEAM)
  go(elsewhere)
  visitAudit(WORKTREE)
  const ack = acknowledge('v1')
  discover()
  expectMerged()
  const own = auditOpens().at(-1)!
  expect(own.teamPath).toBe(TEAM)
  expect(auditView()!.pending).toMatchObject({ [own.requestId]: 'page', [ack.requestId]: 'acknowledge' })
  // The reply to the page the main checkout's view asked for before the move: its rows lack v1.
  push(auditPage(WITHOUT_V1, loser.requestId, null, TEAM))
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  expectWaitingDialog()
  expect(auditView()!.pending).toMatchObject({ [own.requestId]: 'page', [ack.requestId]: 'acknowledge' })
  // The rekeyed tab's own reply lands as before, and the acknowledge ends on its result.
  page()
  expect(auditView()!.pending).toEqual({ [ack.requestId]: 'acknowledge' })
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
})

test('F2: the worktree key\'s Audit tab is left with its re-requested page still owed; Acknowledge waits on the main checkout\'s Audit tab when the discovery merges the views, and the worktree key\'s held page reply arrives → it changes nothing: the shown rows and the dialog stay, and the rekeyed tab\'s own page request is still owed', () => {
  openAudit(WORKTREE)
  const loser = heldPage(WORKTREE)
  go(elsewhere)
  visitAudit(TEAM, WITHOUT_V1)
  const ack = acknowledge('v2')
  discover()
  expectMerged()
  // The shown tab was already under this key, so the move re-requests nothing; a changed push does, and that reply is still owed.
  const own = heldPage(TEAM)
  expect(own.teamPath).toBe(TEAM)
  expect(auditView()!.pending).toMatchObject({ [own.requestId]: 'page', [ack.requestId]: 'acknowledge' })
  // The reply names the worktree key, the key that request was sent under; the router sends it to the merged view.
  push(auditPage(ROWS, loser.requestId, null, WORKTREE))
  expect(rowIds()).toEqual(['audit-row-v2', 'audit-row-ok'])
  expectWaitingDialog()
  expect(auditView()!.pending).toMatchObject({ [own.requestId]: 'page', [ack.requestId]: 'acknowledge' })
  page()
  expect(auditView()!.pending).toEqual({ [ack.requestId]: 'acknowledge' })
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
})

// ---- both keys owe an acknowledge, and the moved key's tab is the one on screen ----------------

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Acknowledge shows its pending label
test('F2: Acknowledge waits for v2 at the main checkout (its tab then left); the worktree key\'s Audit tab is shown with Acknowledge waiting for v1 when the discovery merges the views → the shown dialog stays "Acknowledging…" on its own request, the openers and Apply stay closed while both wait, and the main checkout\'s result touches no dialog', () => {
  openAudit(TEAM, WITHOUT_V1)
  const kept = acknowledge('v2')
  go(elsewhere)
  go({ teamKey: WORKTREE, tab: 'audit' })
  page(ROWS)
  const ack = acknowledge('v1')
  discover()
  expectMerged()
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  expectWaitingDialog()
  expect(auditView()!.commandRequest).toBe(ack.requestId)
  expect(auditView()!.pending).toMatchObject({ [ack.requestId]: 'acknowledge', [kept.requestId]: 'acknowledge' })
  // The main checkout's acknowledge lost its dialog with the move: it waits on without one and keeps the controls closed.
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge', true))
  ackResult(kept)
  expectWaitingDialog()
  expect(viewAlerts()).toEqual([])
  expect(auditView()!.pending).toMatchObject({ [ack.requestId]: 'acknowledge' })
  expect(auditView()!.pending[kept.requestId]).toBeUndefined()
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge', true))
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
  expect(owedAcknowledges()).toEqual([])
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
  expect(buttonState(apply())).toEqual(plain('Apply filters'))
})

test('F2: Acknowledge waits for v2 at the main checkout (its tab then left); the worktree key\'s Audit tab is shown with Acknowledge waiting for v1 when the discovery merges the views, and the main checkout\'s acknowledge is refused → the refusal is the view\'s alert alone, the shown dialog keeps its wait, and the openers stay closed until its own result', () => {
  openAudit(TEAM, WITHOUT_V1)
  const kept = acknowledge('v2')
  go(elsewhere)
  go({ teamKey: WORKTREE, tab: 'audit' })
  page(ROWS)
  const ack = acknowledge('v1')
  discover()
  expectMerged()
  expect(rowIds()).toEqual(['audit-row-v1', 'audit-row-v2', 'audit-row-ok'])
  expectWaitingDialog()
  ackResult(kept, OWN_ERROR)
  expect(viewAlerts()).toEqual([OWN_ERROR])
  expect(dialogAlerts()).toEqual([])
  expect(auditView()!.command?.refused).toBeUndefined()
  expectWaitingDialog()
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge', true))
  ackResult(ack)
  expect(dialogs()).toHaveLength(0)
  expect(auditView()!.command).toBeNull()
  expect(buttonState(opener('v2'))).toEqual(plain('Acknowledge'))
  expect(buttonState(apply())).toEqual(plain('Apply filters'))
})
