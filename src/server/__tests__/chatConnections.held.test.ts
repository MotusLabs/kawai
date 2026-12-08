// Held messages through the production composition (chat-held-messages D1,
// D3, D4, D6; contract A4-A6, A11): ChatConnections over the real manager and
// the Claude runtime, over a scripted CLI whose read prompts are the texts the
// agent was handed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { ChatHeldMessage } from '../../shared/chat'
import type { ChatImageStore } from '../chat/images/ChatImageStore'
import { freshTestDatabase } from './helpers/testDatabase'
import { heldHarness, peer, settle, until, type HeldHarness } from './helpers/heldHarness'

let h: HeldHarness | undefined
afterEach(async () => { await h?.close(); h = undefined })

const texts = (list: ChatHeldMessage[] | undefined) => (list ?? []).map(entry => entry.text)

describe('hold and release', () => {
  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Enter during a working turn holds the message
  // @covers: chat-sessions › Held messages are released in order when the turn ends › Two held messages release after the turn
  // @covers: chat-sessions › Users see, cancel, and edit held messages › A second tab sees the same list
  test('when-idle sends during a working turn are held, broadcast, and released in order at turn end', async () => {
    h = await heldHarness()
    const tab1 = peer(), tab2 = peer()
    await h.attach(tab1)
    await h.attach(tab2)
    await h.openTurn(tab1, 'first')
    await h.send(tab1, 'one', { delivery: 'when-idle', requestId: 'r1' })
    await h.send(tab1, 'two', { delivery: 'when-idle', requestId: 'r2' })
    expect(h.admitted()).toEqual(['first'])
    expect(tab1.sent.filter(message => message.type === 'chat-send-result')).toEqual([
      { type: 'chat-send-result', sessionId: h.sessionId, requestId: 'r1', accepted: true, held: true },
      { type: 'chat-send-result', sessionId: h.sessionId, requestId: 'r2', accepted: true, held: true },
    ])
    expect(h.heldOf(tab1).map(texts)).toEqual([['one'], ['one', 'two']])
    expect(h.heldOf(tab2).map(texts)).toEqual([['one'], ['one', 'two']])
    expect(texts(h.manager.getSnapshot(h.sessionId)?.heldMessages)).toEqual(['one', 'two'])
    await h.endTurn()
    await until(() => h!.admitted().length === 3)
    expect(h.admitted()).toEqual(['first', 'one', 'two'])
    expect(h.heldOf(tab2).at(-1)).toEqual([])
    expect(h.manager.held.holdsInput(h.sessionId)).toBe(false)
  })

  test('a tab attaching while messages are held gets them in its bounded chat-snapshot, and later changes by push', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'one', { delivery: 'when-idle' })
    await h.send(tab, 'two', { delivery: 'when-idle' })
    const late = peer()
    await h.handle(late, { type: 'chat-attach', sessionId: h.sessionId })
    const snapshots = late.sent.filter(message => message.type === 'chat-snapshot')
    expect(snapshots).toHaveLength(1)
    expect(texts((snapshots[0] as { heldMessages?: ChatHeldMessage[] }).heldMessages)).toEqual(['one', 'two'])
    await h.endTurn()
    await until(() => h!.admitted().length === 3)
    expect(h.heldOf(late).at(-1)).toEqual([])
  })

  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Enter in an idle chat sends at once
  test('a when-idle send to an idle chat that holds nothing is sent at once and not held', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.send(tab, 'hello', { delivery: 'when-idle', requestId: 'r1' })
    await until(() => h!.admitted().length === 1)
    expect(h.admitted()).toEqual(['hello'])
    expect(tab.sent.find(message => message.type === 'chat-send-result')).toEqual({ type: 'chat-send-result', sessionId: h.sessionId, requestId: 'r1', accepted: true })
    expect(h.heldOf(tab)).toEqual([])
  })

  // @covers: chat-sessions › Send now delivers into the running turn › Older clients keep the old behaviour
  // @covers: chat-sessions › Send now delivers into the running turn › Send now during a working turn
  test('a delivery-less or now send during a working turn goes to the agent at once and leaves the list alone', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'one', { delivery: 'when-idle' })
    await h.send(tab, 'legacy')
    await h.send(tab, 'now', { delivery: 'now' })
    await until(() => h!.admitted().length === 3)
    expect(h.admitted()).toEqual(['first', 'legacy', 'now'])
    expect(texts(h.manager.getSnapshot(h.sessionId)?.heldMessages)).toEqual(['one'])
  })
})

describe('a refused when-idle text send (D1, H10)', () => {
  test('a when-idle text send to a chat archived meanwhile is answered with the correlated refusal and holds nothing', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    expect(h.manager.archive(h.sessionId)).toEqual({ ok: true })
    const before = tab.sent.length
    await h.send(tab, 'queued text', { delivery: 'when-idle', requestId: 'q-archived' })
    const answers = tab.sent.slice(before).filter(message => message.type === 'error' || message.type === 'chat-send-result')
    expect(answers).toHaveLength(1)
    expect(answers[0]).toMatchObject({ type: 'error', sessionId: h.sessionId, requestId: 'q-archived' })
    expect(h.manager.held.list(h.sessionId)).toEqual([])
    await settle(60)
    expect(h.admitted()).toEqual(['first'])
  })
})

describe('Stop', () => {
  // @covers: chat-sessions › Stop returns held messages to the composer › Stop with two held messages
  test('Stop returns every held entry in order to the stopping connection only, sends none, and broadcasts an empty list', async () => {
    h = await heldHarness()
    const stopper = peer(), other = peer()
    await h.attach(stopper)
    await h.attach(other)
    await h.openTurn(stopper, 'first')
    await h.send(stopper, 'one', { delivery: 'when-idle' })
    await h.send(other, 'two', { delivery: 'when-idle' })
    await h.handle(stopper, { type: 'chat-interrupt', sessionId: h.sessionId })
    const returned = stopper.sent.filter(message => message.type === 'chat-held-returned')
    expect(returned).toHaveLength(1)
    expect(returned[0]).toMatchObject({ type: 'chat-held-returned', sessionId: h.sessionId })
    expect(texts((returned[0] as { entries: ChatHeldMessage[] }).entries)).toEqual(['one', 'two'])
    expect(other.sent.some(message => message.type === 'chat-held-returned')).toBe(false)
    expect(h.heldOf(other).at(-1)).toEqual([])
    expect(h.clis[0]!.interrupts).toBe(1)
    // The interrupt's waiting patch finds nothing to release.
    await settle(60)
    expect(h.admitted()).toEqual(['first'])
    expect(h.manager.held.holdsInput(h.sessionId)).toBe(false)
  })

  // @covers: chat-sessions › Stop returns held messages to the composer › Stop with no held messages is unchanged
  test('Stop with nothing held answers no chat-held-returned and interrupts as before', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.handle(tab, { type: 'chat-interrupt', sessionId: h.sessionId })
    expect(tab.sent.some(message => message.type === 'chat-held-returned')).toBe(false)
    expect(h.clis[0]!.interrupts).toBe(1)
  })
})

describe('removal while the release prepares the driver (I2, F1)', () => {
  // The release prepares the driver with its head entry still listed; the
  // gated `ensureDriver` call is that preparation. Removing the entry
  // meanwhile means it is never handed over.
  async function preparing(texts: string[]) {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    for (const text of texts) await h.send(tab, text, { delivery: 'when-idle' })
    const held = h.manager.held
    const first = held.peek(h.sessionId)!
    // The first driver preparation of the release.
    const gate = h.gateDriver(() => held.releasing(h!.sessionId))
    await h.endTurn()
    await until(() => gate.reached())
    // The entry is still listed while the driver is prepared.
    expect(held.list(h.sessionId).map(entry => entry.text)).toEqual(texts)
    return { tab, gate, first }
  }
  const finished = async () => {
    await until(() => !h!.manager.held.releasing(h!.sessionId))
    await settle(60)
  }

  test('Stop while the release prepares the driver returns the entry and hands nothing to the agent', async () => {
    const { tab, gate } = await preparing(['one'])
    await h!.handle(tab, { type: 'chat-interrupt', sessionId: h!.sessionId })
    const returned = tab.sent.filter(message => message.type === 'chat-held-returned')
    expect(returned.map(message => texts((message as { entries: ChatHeldMessage[] }).entries))).toEqual([['one']])
    gate.open()
    await finished()
    expect(h!.admitted()).toEqual(['first'])
    expect(h!.manager.held.holdsInput(h!.sessionId)).toBe(false)
  })

  test('a cancel while the release prepares the driver hands the cancelled entry to no one and releases the next', async () => {
    const { tab, gate, first } = await preparing(['one', 'two'])
    await h!.handle(tab, { type: 'chat-held-cancel', sessionId: h!.sessionId, heldId: first.id })
    gate.open()
    await until(() => h!.admitted().includes('two'))
    await finished()
    expect(h!.admitted()).toEqual(['first', 'two'])
  })

  test('a take while the release prepares the driver returns the entry to the requester and never hands it over', async () => {
    const { tab, gate, first } = await preparing(['one', 'two'])
    await h!.handle(tab, { type: 'chat-held-take', sessionId: h!.sessionId, heldId: first.id })
    const returned = tab.sent.filter(message => message.type === 'chat-held-returned')
    expect(returned.map(message => texts((message as { entries: ChatHeldMessage[] }).entries))).toEqual([['one']])
    gate.open()
    await until(() => h!.admitted().includes('two'))
    await finished()
    expect(h!.admitted()).toEqual(['first', 'two'])
  })

  test('an archive while the release prepares the driver discards the entry and hands nothing over', async () => {
    const { gate } = await preparing(['one'])
    expect(h!.manager.archive(h!.sessionId)).toEqual({ ok: true })
    gate.open()
    await finished()
    expect(h!.admitted()).toEqual(['first'])
  })

  test('a kill while the release prepares the driver drops the entry and hands nothing over', async () => {
    const { gate } = await preparing(['one'])
    expect(h!.manager.kill(h!.sessionId)).toBe(true)
    gate.open()
    await settle(80)
    expect(h!.admitted()).toEqual(['first'])
    expect(h!.manager.held.holdsInput(h!.sessionId)).toBe(false)
  })
})

describe('teardown and restart (A5)', () => {
  // @covers: chat-sessions › Held messages last only while the server holds the session › Archive discards held messages
  test('archive discards held entries before the interrupt, claim settle and status patch, and a restore holds none', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'one', { delivery: 'when-idle' })
    await h.send(tab, 'two', { delivery: 'when-idle' })
    const seen: Array<[string, number]> = []
    const held = h.manager.held
    const id = h.sessionId
    h.clis[0]!.onInterrupt = () => seen.push(['interrupt', held.count(id)])
    const settleSpy = spyOn(h.teamMail(), 'settleRecipient').mockImplementation(() => { seen.push(['settle', held.count(id)]) })
    const internals = h.manager as unknown as { applyPatch(sessionId: string, patch: { status?: string }): void }
    const applyPatch = internals.applyPatch.bind(h.manager)
    internals.applyPatch = (sessionId, patch) => {
      if (patch.status !== undefined) seen.push(['patch', held.count(id)])
      applyPatch(sessionId, patch)
    }
    expect(h.manager.archive(id)).toEqual({ ok: true })
    settleSpy.mockRestore()
    expect(seen.map(([step]) => step)).toEqual(expect.arrayContaining(['interrupt', 'settle', 'patch']))
    expect(seen.every(([, count]) => count === 0)).toBe(true)
    expect(h.heldOf(tab).at(-1)).toEqual([])
    await settle(60)
    expect(h.admitted()).toEqual(['first'])
    expect(h.manager.restore(id)).toEqual({ ok: true })
    expect(h.manager.getSnapshot(id)?.heldMessages).toEqual([])
    expect(held.holdsInput(id)).toBe(false)
  })

  test('kill discards held entries before the driver stops and drops the held state', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.send(tab, 'one', { delivery: 'when-idle' })
    const held = h.manager.held
    const id = h.sessionId
    const seen: number[] = []
    const settleSpy = spyOn(h.teamMail(), 'settleRecipient').mockImplementation(() => { seen.push(held.count(id)) })
    expect(h.manager.kill(id)).toBe(true)
    settleSpy.mockRestore()
    expect(seen).toEqual([0])
    expect(held.holdsInput(id)).toBe(false)
    expect(held.sessionsWithEntries()).toEqual([])
    expect(h.heldOf(tab).at(-1)).toEqual([])
    await settle(60)
    expect(h.admitted()).toEqual(['first'])
  })

  // @covers: chat-sessions › Held messages last only while the server holds the session › Restart loses held messages
  test('a fresh manager over the same database holds nothing and sends nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-held-restart-'))
    const db = freshTestDatabase(path.join(dir, 'db.sqlite'))
    try {
      const first = await heldHarness({ db, dir })
      const tab = peer()
      await first.attach(tab)
      await first.openTurn(tab, 'first')
      await first.send(tab, 'one', { delivery: 'when-idle' })
      expect(first.manager.held.count(first.sessionId)).toBe(1)
      await first.close()
      h = await heldHarness({ db, dir })
      expect(h.manager.getSnapshot(first.sessionId)?.heldMessages).toEqual([])
      expect(h.manager.held.holdsInput(first.sessionId)).toBe(false)
      await settle(60)
      expect(h.admitted()).toEqual([])
      await h.close()
      h = undefined
    } finally {
      db.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('cancel and take (A6)', () => {
  // @covers: chat-sessions › Users see, cancel, and edit held messages › Cancel removes one entry
  test('chat-held-cancel removes exactly the named entry in every client, and it is never sent', async () => {
    h = await heldHarness()
    const tab1 = peer(), tab2 = peer()
    await h.attach(tab1)
    await h.attach(tab2)
    await h.openTurn(tab1, 'first')
    await h.send(tab1, 'one', { delivery: 'when-idle' })
    await h.send(tab1, 'two', { delivery: 'when-idle' })
    const [one] = h.manager.held.list(h.sessionId)
    await h.handle(tab1, { type: 'chat-held-cancel', sessionId: h.sessionId, heldId: one!.id })
    expect(h.heldOf(tab2).at(-1)?.map(entry => entry.text)).toEqual(['two'])
    expect(tab1.sent.some(message => message.type === 'chat-held-returned' || message.type === 'error')).toBe(false)
    await h.endTurn()
    await until(() => h!.admitted().length === 2)
    await settle(60)
    expect(h.admitted()).toEqual(['first', 'two'])
  })

  // @covers: chat-sessions › Users see, cancel, and edit held messages › Edit takes an entry back into the composer
  test('chat-held-take returns exactly the named entry to the requester only', async () => {
    h = await heldHarness()
    const taker = peer(), other = peer()
    await h.attach(taker)
    await h.attach(other)
    await h.openTurn(taker, 'first')
    await h.send(taker, 'one', { delivery: 'when-idle' })
    await h.send(taker, 'two', { delivery: 'when-idle' })
    const [, two] = h.manager.held.list(h.sessionId)
    await h.handle(taker, { type: 'chat-held-take', sessionId: h.sessionId, heldId: two!.id })
    expect(taker.sent.filter(message => message.type === 'chat-held-returned')).toEqual([
      { type: 'chat-held-returned', sessionId: h.sessionId, entries: [two!] },
    ])
    expect(other.sent.some(message => message.type === 'chat-held-returned')).toBe(false)
    expect(h.heldOf(other).at(-1)?.map(entry => entry.text)).toEqual(['one'])
  })

  test('chat-held-cancel with an unknown id is refused and changes nothing', () => unknownIdRefused('chat-held-cancel'))
  test('chat-held-take with an unknown id is refused and changes nothing', () => unknownIdRefused('chat-held-take'))
})

/** A6: a cancel or take of an id the list does not hold (literal titles stay citable). */
async function unknownIdRefused(type: 'chat-held-cancel' | 'chat-held-take') {
  h = await heldHarness()
  const tab = peer()
  await h.attach(tab)
  await h.openTurn(tab, 'first')
  await h.send(tab, 'one', { delivery: 'when-idle' })
  const before = tab.sent.length
  await h.handle(tab, { type, sessionId: h.sessionId, heldId: 'no-such-entry' })
  expect(tab.sent.slice(before)).toEqual([{ type: 'error', message: 'That message was already sent or removed.', sessionId: h.sessionId }])
  expect(h.manager.held.list(h.sessionId).map(entry => entry.text)).toEqual(['one'])
}

describe('arrival order (A11)', () => {
  // @covers: chat-sessions › Messages sent during a turn are held until it ends › Held entries keep their order
  test('two when-idle sends are held in frame order when the first one\'s image read finishes last', async () => {
    let releaseRead: () => void = () => {}
    const slowRead = new Promise<void>(resolve => (releaseRead = resolve))
    const imageId = `${'c'.repeat(64)}.png`
    const imageStore = {
      read: async (_sessionId: string, id: string) => {
        await slowRead
        return { id, mediaType: 'image/png', byteSize: 8, path: '/nowhere.png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') }
      },
    } as unknown as ChatImageStore
    h = await heldHarness({ imageStore })
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    const first = h.send(tab, 'with image', { delivery: 'when-idle', requestId: 'q1', images: [{ id: imageId }] })
    const second = h.send(tab, 'plain', { delivery: 'when-idle', requestId: 'q2' })
    await settle(30)
    expect(h.manager.held.count(h.sessionId)).toBe(0)
    releaseRead()
    await Promise.all([first, second])
    expect(h.manager.held.list(h.sessionId).map(entry => entry.text)).toEqual(['with image', 'plain'])
    expect(h.manager.held.list(h.sessionId)[0]!.images.map(image => image.id)).toEqual([imageId])
  })
})

describe('post-commit settle hook (I6, V8)', () => {
  test('a mailbox write starts the release only after its transaction committed', async () => {
    h = await heldHarness()
    const tab = peer()
    await h.attach(tab)
    await h.openTurn(tab, 'first')
    await h.endTurn()
    // Held while idle with no release trigger: the next mailbox write is the
    // only thing that runs the gate.
    h.manager.held.hold(h.sessionId, 'one')
    const sqlite = h.db.db
    const begun: boolean[] = []
    const held = h.manager.held
    const beginRelease = held.beginRelease.bind(held)
    held.beginRelease = sessionId => { begun.push(sqlite.inTransaction); return beginRelease(sessionId) }
    const store = h.teamMail().mailbox.store
    sqlite.transaction(() => {
      store.enqueue({ teamId: '/elsewhere', toKind: 'session', toId: 'chat-elsewhere', fromSession: null, fromGroup: null, originPath: '/elsewhere', body: 'unrelated' })
      expect(begun).toEqual([])
    }).immediate()
    expect(begun).toEqual([])
    await until(() => begun.length > 0)
    expect(begun).toEqual([false])
    await until(() => h!.admitted().length === 2)
    expect(h.admitted()).toEqual(['first', 'one'])
  })
})
