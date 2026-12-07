// Held messages through the production composition (chat-held-messages D1,
// D3, D4, D6; contract A4-A6, A11): ChatConnections over the real manager and
// the Claude runtime, over a scripted CLI whose read prompts are the texts the
// agent was handed.
import { afterEach, describe, expect, test } from 'bun:test'
import type { ChatHeldMessage } from '../../shared/chat'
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
