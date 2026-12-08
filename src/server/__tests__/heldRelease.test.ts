// The held-message release through the production composition
// (chat-held-messages D3; tasks 2.1): entries held during a release join it,
// a release needs no attached client, a refused or thrown entry stays visible
// with its text and the loop goes on, and a held image reaches the agent with
// its text. The agent's side is the Claude runtime on a scripted CLI whose
// read prompts are what it got.
import { afterEach, expect, test } from 'bun:test'
import type { ChatImageStore } from '../chat/images/ChatImageStore'
import { chatAuthErrorMessage } from '../chat/chatAuth'
import { heldHarness, peer, promptText, until, type HeldHarness } from './helpers/heldHarness'

let h: HeldHarness | undefined
afterEach(async () => { await h?.close(); h = undefined })

const heldTexts = () => h!.manager.held.list(h!.sessionId).map(entry => entry.text)

// @covers: chat-sessions › Messages sent during a turn are held until it ends › A message sent during a release joins the list
test('a when-idle send made while the release runs is appended after the entries not yet released and sent by it', async () => {
  h = await heldHarness()
  const tab = peer()
  await h.attach(tab)
  await h.openTurn(tab, 'first')
  await h.send(tab, 'one', { delivery: 'when-idle' })
  await h.send(tab, 'two', { delivery: 'when-idle' })
  // The human presses Enter on "four" right after the release handed "one" over.
  const held = h.manager.held
  const removeHead = held.removeHead.bind(held)
  let atFour: string[] | undefined
  let sent: Promise<void> | undefined
  held.removeHead = (sessionId, id) => {
    const entry = removeHead(sessionId, id)
    if (entry?.text === 'one' && !sent) {
      sent = h!.send(tab, 'four', { delivery: 'when-idle' }).then(() => { atFour = heldTexts() })
    }
    return entry
  }
  await h.endTurn()
  await until(() => sent !== undefined)
  await sent
  expect(atFour === undefined ? [] : atFour.slice(-1)).toEqual(['four'])
  // "four" never overtakes "two": it is admitted after it, by this release or the next turn's.
  await until(() => h!.admitted().includes('two'))
  if (!h.admitted().includes('four')) { await h.endTurn(); await until(() => h!.admitted().includes('four')) }
  expect(h.admitted()).toEqual(['first', 'one', 'two', 'four'])
  expect(heldTexts()).toEqual([])
})

// @covers: chat-sessions › Held messages are released in order when the turn ends › Release needs no open browser
test('the release runs at turn end with every client disconnected', async () => {
  h = await heldHarness()
  const tab = peer()
  await h.attach(tab)
  await h.openTurn(tab, 'first')
  await h.send(tab, 'one', { delivery: 'when-idle' })
  h.connections.disconnect(tab as unknown as Parameters<HeldHarness['connections']['disconnect']>[0])
  const framesBefore = tab.sent.length
  await h.endTurn()
  await until(() => h!.admitted().includes('one'))
  expect(h.admitted()).toEqual(['first', 'one'])
  expect(heldTexts()).toEqual([])
  expect(tab.sent.length).toBe(framesBefore)
})

// @covers: chat-sessions › Held messages are released in order when the turn ends › A refused release keeps the text visible
test('an entry whose chat can no longer start an agent leaves the list and its refusal shows its full text', async () => {
  // The agent process exits mid-turn, and the chat's sign-in is gone, so no new one may start.
  let signedIn = true
  h = await heldHarness({ authCheck: () => signedIn })
  const tab = peer()
  await h.attach(tab)
  await h.openTurn(tab, 'first')
  await h.send(tab, 'keep this text', { delivery: 'when-idle' })
  signedIn = false
  h.clis[0]!.closed = true
  h.clis[0]!.push({ type: 'keepalive' })
  await until(() => h!.events.some(event => event.type === 'error' && event.message.includes('A queued message was not sent')))
  const refusal = h.events.find(event => event.type === 'error' && event.message.includes('A queued message was not sent'))
  expect(refusal?.type === 'error' && refusal.message).toContain(chatAuthErrorMessage())
  expect(refusal?.type === 'error' && refusal.message.endsWith('\n\nkeep this text')).toBe(true)
  expect(heldTexts()).toEqual([])
  expect(h.admitted()).toEqual(['first'])
})

// F7 (tasks 2.1): a thrown driver error counts as a refusal; the loop goes on.
test('a release whose first driver send throws shows that entry\'s full text and still admits the second', async () => {
  h = await heldHarness()
  const tab = peer()
  await h.attach(tab)
  await h.openTurn(tab, 'first')
  const driver = (h.manager as unknown as { drivers: Map<string, { send: (text: string, ...rest: unknown[]) => Promise<unknown> }> }).drivers.get(h.sessionId)!
  const send = driver.send.bind(driver)
  const attempted: string[] = []
  driver.send = async (text, ...rest) => {
    attempted.push(text)
    if (text === 'one\nline two') throw new Error('driver exploded')
    return send(text, ...rest)
  }
  await h.send(tab, 'one\nline two', { delivery: 'when-idle' })
  await h.send(tab, 'two', { delivery: 'when-idle' })
  await h.endTurn()
  await until(() => h!.admitted().includes('two'))
  const refusal = h.events.find(event => event.type === 'error' && event.message.includes('A queued message was not sent'))
  expect(refusal?.type === 'error' && refusal.message).toBe('A queued message was not sent: driver exploded\n\none\nline two')
  expect(attempted).toEqual(['one\nline two', 'two'])
  expect(h.admitted()).toEqual(['first', 'two'])
  expect(heldTexts()).toEqual([])
})

// @covers: chat-sessions › Held messages carry their images › A held message with an image
test('a held message with an image reaches the agent with its text and the image', async () => {
  const imageId = `${'d'.repeat(64)}.png`
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex')
  const imageStore = {
    read: async (_sessionId: string, id: string) => ({ id, mediaType: 'image/png', byteSize: bytes.length, path: '/nowhere.png', bytes }),
  } as unknown as ChatImageStore
  h = await heldHarness({ imageStore })
  const tab = peer()
  await h.attach(tab)
  await h.openTurn(tab, 'first')
  await h.send(tab, 'see this', { delivery: 'when-idle', requestId: 'img-1', images: [{ id: imageId }] })
  expect(heldTexts()).toEqual(['see this'])
  await h.endTurn()
  await until(() => h!.admitted().includes('see this'))
  const prompt = h.clis[0]!.prompts.find(message => promptText(message) === 'see this')!
  const content = prompt.message.content
  const images = Array.isArray(content) ? content.filter(block => block.type === 'image') : []
  expect(images.map(block => (block as { source: { data: string } }).source.data)).toEqual([bytes.toString('base64')])
})
