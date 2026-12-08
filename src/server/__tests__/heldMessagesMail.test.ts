// Table M of chat-held-messages (design D5; contract A3, A12, I3, I5): mail
// against held input through the real dispatcher and sessionMailbox, over a
// fresh test database, with the production manager and the Claude runtime on
// a scripted CLI. A row's result is read from what the agent was handed (the
// CLI's read prompts) and from the mailbox rows, never from a double.
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { ChatHeldMessage } from '../../shared/chat'
import { heldHarness, peer, settle, until, type HeldHarness, type Peer } from './helpers/heldHarness'

let h: HeldHarness | undefined
afterEach(async () => { await h?.close(); h = undefined })

const texts = (list: ChatHeldMessage[]) => list.map(entry => entry.text)
const heldTexts = () => texts(h!.manager.held.list(h!.sessionId))
const store = () => h!.manager.mailbox.store
const teamId = () => h!.manager.teams.teamOf(h!.sessionId)!.teamId

/** Enqueue one message and run a dispatch pass to its end. */
async function mail(body: string, fields: { priority?: 'normal' | 'urgent'; group?: string } = {}) {
  const row = store().enqueue({
    teamId: teamId(), toKind: fields.group ? 'group' : 'session', toId: fields.group ?? h!.sessionId,
    fromSession: null, fromGroup: null, originPath: h!.dir, priority: fields.priority ?? 'normal', body,
  })
  await pass()
  return row
}
async function pass() {
  h!.manager.dispatcher.notify()
  await h!.manager.dispatcher.settled()
}
/** Indices of the prompts that carried `text` (a mail envelope or a held text); texts are unique tokens, never envelope substrings. */
const admittedAt = (text: string) => h!.admitted().flatMap((prompt, index) => (prompt.includes(text) ? [index] : []))
const handed = (text: string) => admittedAt(text).length > 0
const stateOf = (id: string) => store().get(id)?.state

/**
 * A session idle after one turn, holding `held`. Idle with entries is a
 * window a release closes on its next trigger (a mail write is one), so
 * `deferred` keeps it open the way table R7 does: the gate reads claimed mail.
 */
async function idleSession(options: { held?: string[]; groupId?: string; deferred?: boolean } = {}): Promise<Peer> {
  h = await heldHarness(options.groupId ? { groupId: options.groupId } : {})
  const tab = peer()
  await h.attach(tab)
  await h.openTurn(tab, 'first')
  await h.endTurn()
  expect(h.status()).toBe('waiting')
  if (options.deferred) spyOn(h.teamMail(), 'hasClaims').mockImplementation(id => id === h!.sessionId)
  for (const text of options.held ?? []) h.manager.held.hold(h.sessionId, text)
  return tab
}

/** M4: group mail waits while the only member holds messages (literal titles stay citable). */
async function groupWaits(priority: 'normal' | 'urgent') {
  await idleSession({ held: ['HELD-ONE'], groupId: 'devs', deferred: true })
  const row = await mail(`M4 ${priority} group`, { priority, group: 'devs' })
  await settle(60)
  expect([h!.status(), heldTexts()]).toEqual(['waiting', ['HELD-ONE']])
  expect(handed(`M4 ${priority} group`)).toBe(false)
  expect(stateOf(row.id)).toBe('queued')
}

/** M5: group mail takes an idle member holding nothing. */
async function groupTakes(priority: 'normal' | 'urgent') {
  await idleSession({ groupId: 'devs' })
  await mail(`M5 ${priority} group`, { priority, group: 'devs' })
  await until(() => handed(`M5 ${priority} group`))
}

describe('table M: mail against held input', () => {
  test('M1: normal direct mail to an idle session holding nothing is claimed and delivered', async () => {
    await idleSession()
    const row = await mail('M1 normal')
    await until(() => handed('M1 normal'))
    expect(stateOf(row.id)).not.toBe('queued')
  })

  // @covers: agent-mailbox › Held human messages go before waiting mail › The waiting row names the recipient busy
  test('M2: normal direct mail to an idle session holding messages waits, named busy', async () => {
    await idleSession({ held: ['HELD-ONE'], deferred: true })
    const row = await mail('M2 normal')
    await settle(60)
    expect([h!.status(), heldTexts()]).toEqual(['waiting', ['HELD-ONE']])
    expect(handed('M2 normal')).toBe(false)
    expect(stateOf(row.id)).toBe('queued')
    expect(h!.teamMail().waitingFor(teamId())[row.id]?.blocker).toEqual({ kind: 'recipient-busy', detail: "holds the human's queued messages" })
  })

  test('M3: normal direct mail during a running turn waits', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    const row = await mail('M3 normal')
    await settle(60)
    expect(handed('M3 normal')).toBe(false)
    expect(stateOf(row.id)).toBe('queued')
  })

  // @covers: agent-mailbox › Held human messages go before waiting mail › Group mail does not take a member with held messages
  test('M4: normal group mail does not take a member holding messages', () => groupWaits('normal'))
  test('M4: urgent group mail does not take a member holding messages', () => groupWaits('urgent'))

  test('M5: normal group mail takes an idle member holding nothing', () => groupTakes('normal'))
  test('M5: urgent group mail takes an idle member holding nothing', () => groupTakes('urgent'))

  test('M7: urgent direct mail to an idle session holding nothing is claimed and delivered', async () => {
    await idleSession()
    await mail('M7 urgent', { priority: 'urgent' })
    await until(() => handed('M7 urgent'))
    expect(h!.clis[0]!.interrupts).toBe(0)
  })

  // @covers: agent-mailbox › Held human messages go before waiting mail › Urgent direct mail reaches an idle session that holds messages
  test('M8: urgent direct mail to an idle session holding messages is delivered first; the held entry releases after its turn', async () => {
    await idleSession({ held: ['HELD-ONE'] })
    await mail('M8 urgent', { priority: 'urgent' })
    await until(() => handed('M8 urgent'))
    expect(h!.clis[0]!.interrupts).toBe(0)
    expect(handed('HELD-ONE')).toBe(false)
    expect(heldTexts()).toEqual(['HELD-ONE'])
    await h!.endTurn()
    await until(() => handed('HELD-ONE'))
    expect(admittedAt('HELD-ONE')[0]!).toBeGreaterThan(admittedAt('M8 urgent')[0]!)
    expect(heldTexts()).toEqual([])
  })

  // @covers: agent-mailbox › Held human messages go before waiting mail › A member with held messages is not released
  test('M9: a member holding messages is not ready for release: it is busy', async () => {
    await idleSession({ held: ['HELD-ONE'], deferred: true })
    expect(h!.status()).toBe('waiting')
    expect(h!.teamMail().releases.readiness(h!.sessionId)).toEqual({ ready: false, reason: 'it is busy' })
    h!.manager.held.discard(h!.sessionId)
    expect(h!.teamMail().releases.readiness(h!.sessionId)).toEqual({ ready: true })
  })
})

describe('urgent direct mail during a turn (M6, I5)', () => {
  /** A working turn holding "one", then urgent direct mail. */
  async function urgentDuringTurn(): Promise<Peer> {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'HELD-ONE', { delivery: 'when-idle' })
    expect(heldTexts()).toEqual(['HELD-ONE'])
    return tab
  }

  // @covers: agent-mailbox › Held human messages go before waiting mail › Urgent direct mail cuts in ahead of held messages
  test('M6: urgent direct mail interrupts the turn and is delivered next; the held entry opens the turn after it', async () => {
    await urgentDuringTurn()
    await mail('M6 urgent', { priority: 'urgent' })
    await until(() => h!.clis[0]!.interrupts === 1)
    await until(() => handed('M6 urgent'))
    // The interrupted turn ends; the delivered turn runs; nothing held is sent yet.
    expect(handed('HELD-ONE')).toBe(false)
    expect(heldTexts()).toEqual(['HELD-ONE'])
    await h!.settleInterrupted()
    expect(handed('HELD-ONE')).toBe(false)
    await h!.endTurn()
    await until(() => handed('HELD-ONE'))
    expect(admittedAt('HELD-ONE')[0]!).toBeGreaterThan(admittedAt('M6 urgent')[0]!)
  })

  test('M6: the turn ending while the urgent interrupt is still awaited keeps the held entry behind the urgent message', async () => {
    await urgentDuringTurn()
    // Inside the interrupt the dispatcher awaits, the turn has ended and the
    // CLI answers with the interrupted turn's result: the release gate runs
    // on that idle moment and must defer to the claimed urgent message.
    const cli = h!.clis[0]!
    let atInterrupt: unknown
    let settled: Promise<void> | undefined
    cli.onInterrupt = () => {
      atInterrupt = { status: h!.status(), held: heldTexts(), claims: store().claimsFor(h!.sessionId).map(row => row.body) }
      settled = h!.settleInterrupted()
    }
    await mail('M6 race urgent', { priority: 'urgent' })
    await until(() => settled !== undefined)
    await settled
    // The session was idle with the entry held and the urgent message claimed.
    expect(atInterrupt).toEqual({ status: 'waiting', held: ['HELD-ONE'], claims: ['M6 race urgent'] })
    await pass()
    await until(() => handed('M6 race urgent'))
    expect(handed('HELD-ONE')).toBe(false)
    expect(heldTexts()).toEqual(['HELD-ONE'])
    await h!.endTurn()
    await until(() => handed('HELD-ONE'))
    expect(admittedAt('HELD-ONE')[0]!).toBeGreaterThan(admittedAt('M6 race urgent')[0]!)
  })
})

describe('the release and urgent direct mail (A12)', () => {
  test('due urgent direct mail the idle pass would not deliver now never defers a release (status unknown)', async () => {
    await idleSession({ held: ['HELD-ONE'] })
    h!.patchStatus('unknown')
    // Not idle by status: the idle urgent pass does not deliver it, so it must not hold the release.
    const row = store().enqueue({
      teamId: teamId(), toKind: 'session', toId: h!.sessionId, fromSession: null, fromGroup: null,
      originPath: h!.dir, priority: 'urgent', body: 'A12 undeliverable urgent',
    })
    expect(h!.teamMail().urgentAhead(h!.sessionId)).toBe(false)
    // Any release trigger now runs the list: a cancel of a second entry re-checks the gate.
    const extra = h!.manager.held.hold(h!.sessionId, 'HELD-EXTRA')
    expect(h!.manager.cancelHeld(h!.sessionId, extra.id).ok).toBe(true)
    await until(() => handed('HELD-ONE'))
    expect(heldTexts()).toEqual([])
    expect(store().get(row.id)?.state).toBeDefined()
  })

  test('its mirror: due urgent direct mail the idle pass delivers now defers the release and goes first', async () => {
    await idleSession({ held: ['HELD-ONE'] })
    store().enqueue({
      teamId: teamId(), toKind: 'session', toId: h!.sessionId, fromSession: null, fromGroup: null,
      originPath: h!.dir, priority: 'urgent', body: 'A12 deliverable urgent',
    })
    expect(h!.teamMail().urgentAhead(h!.sessionId)).toBe(true)
    const extra = h!.manager.held.hold(h!.sessionId, 'HELD-EXTRA')
    expect(h!.manager.cancelHeld(h!.sessionId, extra.id).ok).toBe(true)
    await settle(30)
    expect(handed('HELD-ONE')).toBe(false)
    await pass()
    await until(() => handed('A12 deliverable urgent'))
    expect(handed('HELD-ONE')).toBe(false)
    await h!.endTurn()
    await until(() => handed('HELD-ONE'))
    expect(admittedAt('HELD-ONE')[0]!).toBeGreaterThan(admittedAt('A12 deliverable urgent')[0]!)
  })

  /** Enqueue urgent direct mail for the session; the dispatcher runs on its own. */
  const urgent = (body: string) => {
    store().enqueue({
      teamId: teamId(), toKind: 'session', toId: h!.sessionId, fromSession: null, fromGroup: null,
      originPath: h!.dir, priority: 'urgent', body,
    })
    h!.manager.dispatcher.notify()
  }

  test('urgent direct mail that becomes due while the release prepares the driver goes first; every entry stays held until its turn ends', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'HELD-A', { delivery: 'when-idle' })
    await h.send(tab, 'HELD-B', { delivery: 'when-idle' })
    // The release prepares the driver for "HELD-A", still listed, and waits.
    // The release's first driver preparation, for "HELD-A".
    const gate = h.gateDriver(() => h!.manager.held.releasing(h!.sessionId))
    await h.endTurn()
    await until(() => gate.reached())
    urgent('A12 pre-handoff urgent')
    await until(() => handed('A12 pre-handoff urgent'))
    gate.open()
    await until(() => !h!.manager.held.releasing(h!.sessionId))
    await settle(60)
    expect(handed('HELD-A')).toBe(false)
    expect(heldTexts()).toEqual(['HELD-A', 'HELD-B'])
    await h.endTurn()
    await until(() => handed('HELD-B'))
    expect(admittedAt('HELD-A')[0]!).toBeGreaterThan(admittedAt('A12 pre-handoff urgent')[0]!)
    expect(admittedAt('HELD-B')[0]!).toBeGreaterThan(admittedAt('HELD-A')[0]!)
  })

  test('urgent direct mail due while the driver is prepared, still unclaimed at the handoff, stops the release before it', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'HELD-A', { delivery: 'when-idle' })
    // The release's first driver preparation, for "HELD-A".
    const gate = h.gateDriver(() => h!.manager.held.releasing(h!.sessionId))
    await h.endTurn()
    await until(() => gate.reached())
    // Due and deliverable, but no dispatch pass has claimed it yet.
    const row = store().enqueue({
      teamId: teamId(), toKind: 'session', toId: h.sessionId, fromSession: null, fromGroup: null,
      originPath: h.dir, priority: 'urgent', body: 'A12 unclaimed urgent',
    })
    expect(h.teamMail().urgentAhead(h.sessionId)).toBe(true)
    expect(stateOf(row.id)).toBe('queued')
    gate.open()
    await until(() => !h!.manager.held.releasing(h!.sessionId))
    expect(handed('HELD-A')).toBe(false)
    expect(heldTexts()).toEqual(['HELD-A'])
    await pass()
    await until(() => handed('A12 unclaimed urgent'))
    await h.endTurn()
    await until(() => handed('HELD-A'))
    expect(admittedAt('HELD-A')[0]!).toBeGreaterThan(admittedAt('A12 unclaimed urgent')[0]!)
  })

  test('a running release stops before its next entry once urgent direct mail is due; the rest release after the urgent turn', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'HELD-A', { delivery: 'when-idle' })
    await h.send(tab, 'HELD-B', { delivery: 'when-idle' })
    // "HELD-A" is handed over; the release then prepares the driver for "HELD-B" and waits.
    let preparations = 0
    const gate = h.gateDriver(() => h!.manager.held.releasing(h!.sessionId) && ++preparations === 2)
    await h.endTurn()
    await until(() => gate.reached() && handed('HELD-A'))
    urgent('A12 mid-release urgent')
    await until(() => handed('A12 mid-release urgent'))
    gate.open()
    await until(() => !h!.manager.held.releasing(h!.sessionId))
    await settle(60)
    expect(handed('HELD-B')).toBe(false)
    expect(heldTexts()).toEqual(['HELD-B'])
    // The interrupted turn settles, the urgent turn ends, then "HELD-B" goes.
    await h.settleInterrupted()
    expect(handed('HELD-B')).toBe(false)
    await h.endTurn()
    await until(() => handed('HELD-B'))
    expect(admittedAt('HELD-B')[0]!).toBeGreaterThan(admittedAt('A12 mid-release urgent')[0]!)
  })
})

describe('normal and group mail during a release (I3)', () => {
  // @covers: agent-mailbox › Held human messages go before waiting mail › Normal mail waits behind a held message
  // @covers: agent-mailbox › Held human messages go before waiting mail › Group mail does not take a member with held messages
  test('normal direct and group mail queued while held entries release is not claimed until the release ends and the turn is idle', async () => {
    h = await heldHarness({ groupId: 'devs' })
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'HELD-ONE', { delivery: 'when-idle' })
    await h.send(tab, 'HELD-TWO', { delivery: 'when-idle' })
    // Mail queued during the release, between its two sends, never claims.
    const held = h.manager.held
    const removeHead = held.removeHead.bind(held)
    const queued: string[] = []
    held.removeHead = (sessionId, id) => {
      const entry = removeHead(sessionId, id)
      if (entry?.text === 'HELD-ONE') {
        for (const [body, group] of [['I3 normal', undefined], ['I3 group', 'devs']] as const) {
          queued.push(store().enqueue({
            teamId: teamId(), toKind: group ? 'group' : 'session', toId: group ?? h!.sessionId,
            fromSession: null, fromGroup: null, originPath: h!.dir, body,
          }).id)
        }
        h!.manager.dispatcher.notify()
      }
      return entry
    }
    await h.endTurn()
    await until(() => handed('HELD-TWO'))
    await pass()
    expect(queued.map(stateOf)).toEqual(['queued', 'queued'])
    expect(handed('I3 normal') || handed('I3 group')).toBe(false)
    // The release ended and its turn is running: still nothing claimed.
    expect(held.holdsInput(h.sessionId)).toBe(false)
    await pass()
    expect(queued.map(stateOf)).toEqual(['queued', 'queued'])
    // The turn ends with nothing held: the mail flows.
    await h.endTurn()
    await pass()
    await until(() => handed('I3 normal') || handed('I3 group'))
  })
})
