// Tables H and R of chat-held-messages (design "Acceptance oracles"; contract
// A1, A2, I4) run row by row through the production composition: the
// ChatConnections frame handler over the real ChatSessionManager and the
// Claude runtime, over a scripted CLI whose read prompts are what the agent
// was handed. A `*` cell expands to every value it stands for.
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { ChatHeldMessage } from '../../shared/chat'
import type { WorkspaceMessageEnvelope } from '../../shared/planWorkspace'
import type { ServerMessage } from '../../shared/types'
import { resolveTeam } from '../team/teamIdentity'
import { heldHarness, peer, settle, until, type HeldHarness, type Peer } from './helpers/heldHarness'

let h: HeldHarness | undefined
afterEach(async () => { await h?.close(); h = undefined })

type Status = 'working' | 'permission' | 'waiting' | 'unknown'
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

interface HoldRow { delivery: 'when-idle' | 'now' | 'absent'; status: Status; holdsInput: boolean; result: 'held' | 'sent' }

// One literal test per table row: coverage maps cite literal titles only
// (a test.each template never matches the recorded row names).
async function holdCase(row: HoldRow): Promise<void> {
  const tab = await sessionIn(row.status, row.holdsInput)
  await h!.send(tab, 'm', { requestId: 'q', ...(row.delivery === 'absent' ? {} : { delivery: row.delivery }) })
  if (row.result === 'held') await expectHeld(tab, row.holdsInput)
  else await expectSent(tab, row.holdsInput)
  // H2: the approval card stays open beside the held entry.
  if (row.status === 'permission') expect(h!.manager.getSnapshot(h!.sessionId)?.pendingRequests).toHaveLength(1)
}

/** A valid plan context for the harness session's own team: a fresh plan's draft. */
async function planEnvelope(): Promise<WorkspaceMessageEnvelope> {
  const team = await resolveTeam(h!.dir)
  const created = await h!.manager.plans.create({ kind: 'human', team }, { title: 'Roadmap' })
  return { teamId: team.teamId, planId: created.plan.id, version: { kind: 'draft', draftId: created.draft.draftId, contentHash: created.draft.contentHash } }
}
const contextRows = () => (h!.db.db.prepare('SELECT COUNT(*) AS n FROM chat_workspace_turn_context WHERE session_id = ?').get(h!.sessionId) as { n: number }).n

/**
 * H7: a when-idle send with a valid plan context takes today's delivery-less
 * path: the context is recorded and the text reaches the agent at once, and
 * the held list is unchanged; a delivery-less send with the same context is
 * answered the same way.
 */
async function contextCase(status: Status, holdsInput: boolean): Promise<void> {
  const tab = await sessionIn(status, holdsInput)
  const envelope = await planEnvelope()
  const before = heldTexts()
  await h!.send(tab, 'CTX-idle', { workspaceContext: envelope, delivery: 'when-idle', requestId: 'q1' })
  await until(() => h!.admitted().includes('CTX-idle'))
  expect(heldTexts()).toEqual(before)
  expect(contextRows()).toBe(1)
  await h!.send(tab, 'CTX-legacy', { workspaceContext: envelope, requestId: 'q2' })
  await until(() => h!.admitted().includes('CTX-legacy'))
  expect(contextRows()).toBe(2)
  expect(h!.admitted()).toEqual(['first', 'CTX-idle', 'CTX-legacy'])
  expect(heldTexts()).toEqual(holdsInput ? ['planted'] : [])
  expect(errors(tab)).toEqual([])
  expect(sendResults(tab)).toEqual([
    { type: 'chat-send-result', sessionId: h!.sessionId, requestId: 'q1', accepted: true },
    { type: 'chat-send-result', sessionId: h!.sessionId, requestId: 'q2', accepted: true },
  ])
  // The context reached the agent with the text: the live user events carry it.
  const attached = h!.events.filter(event => event.type === 'user_message' && 'workspaceContext' in event && event.workspaceContext)
  expect(attached).toHaveLength(2)
}

/** H10: a refused when-idle send holds nothing and sends nothing. */
async function refusedCase(status: Status, holdsInput: boolean): Promise<void> {
  const tab = await sessionIn(status, holdsInput)
  await h!.send(tab, 'see this', { delivery: 'when-idle', requestId: 'q', images: [{ id: `${'b'.repeat(64)}.png` }] })
  await settle(60)
  expect(errors(tab).map(error => error.message)).toEqual(['An attached image is unavailable in this chat. Paste it again.'])
  expect(sendResults(tab)).toEqual([])
  expect(h!.admitted()).toEqual(['first'])
  expect(heldTexts()).toEqual(holdsInput ? ['planted'] : [])
}

describe('table H: the hold decision', () => {
  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Enter while an approval card is pending holds the message
  test('H1: delivery when-idle, status working, holdsInput false gives held', () => holdCase({ delivery: 'when-idle', status: 'working', holdsInput: false, result: 'held' }))
  test('H1: delivery when-idle, status working, holdsInput true gives held', () => holdCase({ delivery: 'when-idle', status: 'working', holdsInput: true, result: 'held' }))
  test('H2: delivery when-idle, status permission, holdsInput false gives held', () => holdCase({ delivery: 'when-idle', status: 'permission', holdsInput: false, result: 'held' }))
  test('H2: delivery when-idle, status permission, holdsInput true gives held', () => holdCase({ delivery: 'when-idle', status: 'permission', holdsInput: true, result: 'held' }))
  test('H3: delivery when-idle, status waiting, holdsInput false gives sent', () => holdCase({ delivery: 'when-idle', status: 'waiting', holdsInput: false, result: 'sent' }))
  test('H4: delivery when-idle, status waiting, holdsInput true gives held', () => holdCase({ delivery: 'when-idle', status: 'waiting', holdsInput: true, result: 'held' }))
  test('H5: delivery when-idle, status unknown, holdsInput false gives sent', () => holdCase({ delivery: 'when-idle', status: 'unknown', holdsInput: false, result: 'sent' }))
  test('H6: delivery when-idle, status unknown, holdsInput true gives held', () => holdCase({ delivery: 'when-idle', status: 'unknown', holdsInput: true, result: 'held' }))
  test('H8: delivery now, status working, holdsInput false gives sent', () => holdCase({ delivery: 'now', status: 'working', holdsInput: false, result: 'sent' }))
  test('H8: delivery now, status working, holdsInput true gives sent', () => holdCase({ delivery: 'now', status: 'working', holdsInput: true, result: 'sent' }))
  test('H8: delivery now, status permission, holdsInput false gives sent', () => holdCase({ delivery: 'now', status: 'permission', holdsInput: false, result: 'sent' }))
  test('H8: delivery now, status permission, holdsInput true gives sent', () => holdCase({ delivery: 'now', status: 'permission', holdsInput: true, result: 'sent' }))
  test('H8: delivery now, status waiting, holdsInput false gives sent', () => holdCase({ delivery: 'now', status: 'waiting', holdsInput: false, result: 'sent' }))
  test('H8: delivery now, status waiting, holdsInput true gives sent', () => holdCase({ delivery: 'now', status: 'waiting', holdsInput: true, result: 'sent' }))
  test('H8: delivery now, status unknown, holdsInput false gives sent', () => holdCase({ delivery: 'now', status: 'unknown', holdsInput: false, result: 'sent' }))
  test('H8: delivery now, status unknown, holdsInput true gives sent', () => holdCase({ delivery: 'now', status: 'unknown', holdsInput: true, result: 'sent' }))
  test('H9: delivery absent, status working, holdsInput false gives sent', () => holdCase({ delivery: 'absent', status: 'working', holdsInput: false, result: 'sent' }))
  test('H9: delivery absent, status working, holdsInput true gives sent', () => holdCase({ delivery: 'absent', status: 'working', holdsInput: true, result: 'sent' }))
  test('H9: delivery absent, status permission, holdsInput false gives sent', () => holdCase({ delivery: 'absent', status: 'permission', holdsInput: false, result: 'sent' }))
  test('H9: delivery absent, status permission, holdsInput true gives sent', () => holdCase({ delivery: 'absent', status: 'permission', holdsInput: true, result: 'sent' }))
  test('H9: delivery absent, status waiting, holdsInput false gives sent', () => holdCase({ delivery: 'absent', status: 'waiting', holdsInput: false, result: 'sent' }))
  test('H9: delivery absent, status waiting, holdsInput true gives sent', () => holdCase({ delivery: 'absent', status: 'waiting', holdsInput: true, result: 'sent' }))
  test('H9: delivery absent, status unknown, holdsInput false gives sent', () => holdCase({ delivery: 'absent', status: 'unknown', holdsInput: false, result: 'sent' }))
  test('H9: delivery absent, status unknown, holdsInput true gives sent', () => holdCase({ delivery: 'absent', status: 'unknown', holdsInput: true, result: 'sent' }))

  // @covers: chat-sessions › Some messages are never held › A message with a plan attachment is sent at once
  test('H7: a when-idle send with a plan context, status working, holdsInput false, takes the delivery-less path', () => contextCase('working', false))
  test('H7: a when-idle send with a plan context, status working, holdsInput true, takes the delivery-less path', () => contextCase('working', true))
  test('H7: a when-idle send with a plan context, status permission, holdsInput false, takes the delivery-less path', () => contextCase('permission', false))
  test('H7: a when-idle send with a plan context, status permission, holdsInput true, takes the delivery-less path', () => contextCase('permission', true))
  test('H7: a when-idle send with a plan context, status waiting, holdsInput false, takes the delivery-less path', () => contextCase('waiting', false))
  test('H7: a when-idle send with a plan context, status waiting, holdsInput true, takes the delivery-less path', () => contextCase('waiting', true))
  test('H7: a when-idle send with a plan context, status unknown, holdsInput false, takes the delivery-less path', () => contextCase('unknown', false))
  test('H7: a when-idle send with a plan context, status unknown, holdsInput true, takes the delivery-less path', () => contextCase('unknown', true))

  // @covers: chat-sessions › Held messages carry their images › A refused hold keeps the draft
  test('H10: a refused when-idle send, status working, holdsInput false, holds and sends nothing', () => refusedCase('working', false))
  test('H10: a refused when-idle send, status working, holdsInput true, holds and sends nothing', () => refusedCase('working', true))
  test('H10: a refused when-idle send, status waiting, holdsInput false, holds and sends nothing', () => refusedCase('waiting', false))
  test('H10: a refused when-idle send, status waiting, holdsInput true, holds and sends nothing', () => refusedCase('waiting', true))
})

interface ReleaseRow {
  status: Status
  pending: boolean
  list: 'empty' | 'non-empty'
  releasing: boolean
  claimed: boolean
  urgent: boolean
  result: 'release' | 'defer'
}

/**
 * One table R row: R2 and R3 take their `*` cells at the values a release
 * would need (no card, a list, not releasing, no mail) so only the status defers.
 */
async function releaseCase(status: Status, result: ReleaseRow['result'], extra: Partial<ReleaseRow> = {}): Promise<void> {
  const r: ReleaseRow = { status, pending: false, list: 'non-empty', releasing: false, claimed: false, urgent: false, result, ...extra }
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
}

describe('table R: the release gate', () => {
  // @covers: chat-sessions › Held messages are released in order when the turn ends › Two held messages release after the turn
  test('R1: status waiting, pending false, list non-empty, releasing false, claimed false, urgent false gives release', () => releaseCase('waiting', 'release'))
  test('R2: status working, pending false, list non-empty, releasing false, claimed false, urgent false gives defer', () => releaseCase('working', 'defer'))
  test('R3: status permission, pending true, list non-empty, releasing false, claimed false, urgent false gives defer', () => releaseCase('permission', 'defer', { pending: true }))
  test('R3: status permission, pending false, list non-empty, releasing false, claimed false, urgent false gives defer', () => releaseCase('permission', 'defer'))
  test('R4: status waiting, pending true, list non-empty, releasing false, claimed false, urgent false gives defer', () => releaseCase('waiting', 'defer', { pending: true }))
  test('R5: status waiting, pending false, list empty, releasing false, claimed false, urgent false gives defer', () => releaseCase('waiting', 'defer', { list: 'empty' }))
  test('R6: status waiting, pending false, list non-empty, releasing true, claimed false, urgent false gives defer', () => releaseCase('waiting', 'defer', { releasing: true }))
  test('R7: status waiting, pending false, list non-empty, releasing false, claimed true, urgent false gives defer', () => releaseCase('waiting', 'defer', { claimed: true }))
  test('R8: status unknown, pending false, list non-empty, releasing false, claimed false, urgent false gives release', () => releaseCase('unknown', 'release'))
  test('R9: status waiting, pending false, list non-empty, releasing false, claimed false, urgent true gives defer', () => releaseCase('waiting', 'defer', { urgent: true }))
})
