// Tables H and R of chat-held-messages (design "Acceptance oracles"; contract
// A1, A2, I4) run row by row through the production composition: the
// ChatConnections frame handler over the real ChatSessionManager and the
// Claude runtime, over a scripted CLI whose read prompts are what the agent
// was handed. A `*` cell expands to every value it stands for.
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { ChatHeldMessage } from '../../shared/chat'
import type { WorkspaceMessageEnvelope } from '../../shared/planWorkspace'
import type { ServerMessage } from '../../shared/types'
import { heldHarness, peer, settle, until, type HeldHarness, type Peer } from './helpers/heldHarness'

let h: HeldHarness | undefined
afterEach(async () => { await h?.close(); h = undefined })

type Status = 'working' | 'permission' | 'waiting' | 'unknown'
const STATUSES: Status[] = ['working', 'permission', 'waiting', 'unknown']
const texts = (list: ChatHeldMessage[] | undefined) => (list ?? []).map(entry => entry.text)
const heldTexts = () => texts(h!.manager.getSnapshot(h!.sessionId)?.heldMessages)

/** A session in `status`, holding one planted entry when `holdsInput`. */
async function sessionIn(status: Status, holdsInput: boolean): Promise<Peer> {
  h = await heldHarness()
  const tab = peer()
  await h.attach(tab)
  await h.openTurn(tab, 'first')
  if (status === 'permission') await h.requestPermission()
  if (status === 'waiting' || status === 'unknown') await h.endTurn()
  if (status === 'unknown') h.patchStatus('unknown')
  expect(h.status()).toBe(status)
  // The patch's release gate runs on a microtask; let it pass first.
  await settle(5)
  // Planted straight into the list: no release trigger runs, so the entry
  // stays held whatever the status (the row's holdsInput input).
  if (holdsInput) h.manager.held.hold(h.sessionId, 'planted')
  expect(h.manager.held.holdsInput(h.sessionId)).toBe(holdsInput)
  return tab
}

const sendResults = (tab: Peer) => tab.sent.filter(message => message.type === 'chat-send-result')
const errors = (tab: Peer) => tab.sent.filter((message): message is Extract<ServerMessage, { type: 'error' }> => message.type === 'error')

async function expectHeld(tab: Peer, holdsInput: boolean): Promise<void> {
  await settle(60)
  expect(h!.admitted()).toEqual(['first'])
  expect(heldTexts()).toEqual(holdsInput ? ['planted', 'm'] : ['m'])
  expect(sendResults(tab)).toEqual([{ type: 'chat-send-result', sessionId: h!.sessionId, requestId: 'q', accepted: true, held: true }])
  expect(h!.heldOf(tab).at(-1)?.map(entry => entry.text)).toEqual(heldTexts())
}

async function expectSent(tab: Peer, holdsInput: boolean): Promise<void> {
  await until(() => h!.admitted().includes('m'))
  expect(h!.admitted()).toEqual(['first', 'm'])
  expect(heldTexts()).toEqual(holdsInput ? ['planted'] : [])
  expect(sendResults(tab)).toEqual([{ type: 'chat-send-result', sessionId: h!.sessionId, requestId: 'q', accepted: true }])
}

interface HoldRow { id: string; delivery: 'when-idle' | 'now' | 'absent'; status: Status; holdsInput: boolean; result: 'held' | 'sent' }
const expand = (id: string, delivery: HoldRow['delivery'], statuses: Status[], inputs: boolean[], result: HoldRow['result']): HoldRow[] =>
  statuses.flatMap(status => inputs.map(holdsInput => ({ id, delivery, status, holdsInput, result })))
const BOTH = [false, true]
// test.each rows as printf cells, the row itself last: coverage maps cite a
// `%s` template title; a `$field` one and its expanded rows are uncitable.
const holdCells = (rows: HoldRow[]) => rows.map(row => [row.id, row.delivery, row.status, row.holdsInput, row.result, row] as const)
const contextCells = (rows: HoldRow[]) => rows.map(row => [row.id, row.status, row.holdsInput, row] as const)

// Table H, plan context "no".
const HOLD_ROWS: HoldRow[] = [
  ...expand('H1', 'when-idle', ['working'], BOTH, 'held'),
  ...expand('H2', 'when-idle', ['permission'], BOTH, 'held'),
  ...expand('H3', 'when-idle', ['waiting'], [false], 'sent'),
  ...expand('H4', 'when-idle', ['waiting'], [true], 'held'),
  ...expand('H5', 'when-idle', ['unknown'], [false], 'sent'),
  ...expand('H6', 'when-idle', ['unknown'], [true], 'held'),
  ...expand('H8', 'now', STATUSES, BOTH, 'sent'),
  ...expand('H9', 'absent', STATUSES, BOTH, 'sent'),
]
const HOLD_CELLS = holdCells(HOLD_ROWS)

describe('table H: the hold decision', () => {
  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Enter while an approval card is pending holds the message
  test.each(HOLD_CELLS)('%s: delivery %s, status %s, holdsInput %s gives %s', async (_id, _delivery, _status, _holdsInput, _result, row) => {
    const tab = await sessionIn(row.status, row.holdsInput)
    await h!.send(tab, 'm', { requestId: 'q', ...(row.delivery === 'absent' ? {} : { delivery: row.delivery }) })
    if (row.result === 'held') await expectHeld(tab, row.holdsInput)
    else await expectSent(tab, row.holdsInput)
    // H2: the approval card stays open beside the held entry.
    if (row.status === 'permission') expect(h!.manager.getSnapshot(h!.sessionId)?.pendingRequests).toHaveLength(1)
  })

  const envelope: WorkspaceMessageEnvelope = {
    teamId: '/repo/example/main', planId: 'plan-1', version: { kind: 'revision', revision: 2, contentHash: 'a'.repeat(64) },
  }
  const H7_CELLS = contextCells(expand('H7', 'when-idle', STATUSES, BOTH, 'sent'))
  const H10_CELLS = contextCells(expand('H10', 'when-idle', ['working', 'waiting'], BOTH, 'held'))
  // @covers: chat-sessions › Some messages are never held › A message with a plan attachment is sent at once
  test.each(H7_CELLS)('%s: a when-idle send with a plan context, status %s, holdsInput %s, takes the delivery-less path', async (_id, _status, _holdsInput, row) => {
    const tab = await sessionIn(row.status, row.holdsInput)
    await h!.send(tab, 'with context', { workspaceContext: envelope, delivery: 'when-idle', requestId: 'q1' })
    await h!.send(tab, 'with context', { workspaceContext: envelope, requestId: 'q2' })
    await settle(60)
    // Today's path validates the context and refuses an unknown plan; both
    // sends get that same answer, and neither is held.
    const answers = tab.sent.filter(message => message.type === 'error' || message.type === 'chat-send-result')
      .map(message => ({ ...message, requestId: undefined }))
    expect(answers).toHaveLength(2)
    expect(answers[0]).toEqual(answers[1]!)
    expect(heldTexts()).toEqual(row.holdsInput ? ['planted'] : [])
  })

  // @covers: chat-sessions › Held messages carry their images › A refused hold keeps the draft
  test.each(H10_CELLS)('%s: a refused when-idle send, status %s, holdsInput %s, holds and sends nothing', async (_id, _status, _holdsInput, row) => {
    const tab = await sessionIn(row.status, row.holdsInput)
    await h!.send(tab, 'see this', { delivery: 'when-idle', requestId: 'q', images: [{ id: `${'b'.repeat(64)}.png` }] })
    await settle(60)
    expect(errors(tab).map(error => error.message)).toEqual(['An attached image is unavailable in this chat. Paste it again.'])
    expect(sendResults(tab)).toEqual([])
    expect(h!.admitted()).toEqual(['first'])
    expect(heldTexts()).toEqual(row.holdsInput ? ['planted'] : [])
  })
})

interface ReleaseRow {
  id: string
  status: Status
  pending: boolean
  list: 'empty' | 'non-empty'
  releasing: boolean
  claimed: boolean
  urgent: boolean
  result: 'release' | 'defer'
}
const row = (id: string, status: Status, result: ReleaseRow['result'], extra: Partial<ReleaseRow> = {}): ReleaseRow => ({
  id, status, pending: false, list: 'non-empty', releasing: false, claimed: false, urgent: false, result, ...extra,
})

// Table R; R2 and R3 take their `*` cells at the values a release would
// need (no card, a list, not releasing, no mail) so only the status defers.
const RELEASE_ROWS: ReleaseRow[] = [
  row('R1', 'waiting', 'release'),
  row('R2', 'working', 'defer'),
  row('R3', 'permission', 'defer', { pending: true }),
  row('R4', 'waiting', 'defer', { pending: true }),
  row('R5', 'waiting', 'defer', { list: 'empty' }),
  row('R6', 'waiting', 'defer', { releasing: true }),
  row('R7', 'waiting', 'defer', { claimed: true }),
  row('R8', 'unknown', 'release'),
  row('R9', 'waiting', 'defer', { urgent: true }),
]
const RELEASE_CELLS = RELEASE_ROWS.map(r => [r.id, r.status, r.pending, r.list, r.releasing, r.claimed, r.urgent, r.result, r] as const)

describe('table R: the release gate', () => {
  // @covers: chat-sessions › Held messages are released in order when the turn ends › Two held messages release after the turn
  test.each(RELEASE_CELLS)('%s: status %s, pending %s, list %s, releasing %s, claimed %s, urgent %s gives %s', async (_id, _status, _pending, _list, _releasing, _claimed, _urgent, _result, r) => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    if (r.list === 'non-empty') {
      for (const text of ['a', 'b', 'z']) await h.send(tab, text, { delivery: 'when-idle' })
    }
    if (r.pending) await h.requestPermission()
    if (r.claimed) spyOn(h.teamMail(), 'hasClaims').mockImplementation(id => id === h!.sessionId)
    if (r.urgent) spyOn(h.teamMail(), 'urgentAhead').mockImplementation(id => id === h!.sessionId)
    if (r.releasing) expect(h.manager.held.beginRelease(h.sessionId)).toBe(true)
    h.patchStatus(r.status)
    // Every row also runs the gate once more with its inputs in place: a
    // cancel re-checks it (D3) even when the patch did not change the status.
    const sentinel = h.manager.held.list(h.sessionId).find(entry => entry.text === 'z')
    if (sentinel) expect(h.manager.cancelHeld(h.sessionId, sentinel.id).ok).toBe(true)
    if (r.result === 'release') {
      await until(() => h!.admitted().length === 3)
      await settle(60)
      expect(h.admitted()).toEqual(['first', 'a', 'b'])
      expect(heldTexts()).toEqual([])
      expect(h.manager.held.holdsInput(h.sessionId)).toBe(false)
    } else {
      await settle(80)
      expect(h.admitted()).toEqual(['first'])
      expect(heldTexts()).toEqual(r.list === 'empty' ? [] : ['a', 'b'])
    }
    if (r.releasing) h.manager.held.endRelease(h.sessionId)
  })
})
