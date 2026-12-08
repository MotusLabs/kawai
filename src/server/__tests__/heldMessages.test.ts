// Unit tests for the held-message list (chat-held-messages D2, task 1.1).
import { describe, expect, test } from 'bun:test'
import type { ChatHeldMessage } from '../../shared/chat'
import { HELD_GONE_ERROR, HeldMessages } from '../chat/heldMessages'

function setup() {
  const published: Array<{ sessionId: string; held: ChatHeldMessage[] }> = []
  const flips: string[] = []
  const held = new HeldMessages({
    publish: (sessionId, list) => published.push({ sessionId, held: list }),
    onHoldsInputChange: sessionId => flips.push(sessionId),
    now: () => new Date('2026-12-08T10:00:00.000Z'),
  })
  return { held, published, flips }
}

const texts = (list: ChatHeldMessage[]) => list.map(entry => entry.text)

describe('HeldMessages', () => {
  test('hold appends in order and publishes the full list once per mutation', () => {
    const { held, published } = setup()
    held.hold('s1', 'one')
    held.hold('s1', 'two')
    expect(published.map(row => texts(row.held))).toEqual([['one'], ['one', 'two']])
    expect(published.every(row => row.sessionId === 's1')).toBe(true)
    expect(held.list('s1').map(entry => entry.createdAt)).toEqual(['2026-12-08T10:00:00.000Z', '2026-12-08T10:00:00.000Z'])
    expect(held.holdsInput('s1')).toBe(true)
    expect(held.holdsInput('s2')).toBe(false)
  })

  test('cancel and take remove exactly the named entry and publish once', () => {
    const { held, published } = setup()
    const one = held.hold('s1', 'one')
    const two = held.hold('s1', 'two')
    const three = held.hold('s1', 'three')
    published.length = 0
    expect(held.cancel('s1', two.id)).toEqual({ ok: true, entry: two })
    expect(held.take('s1', one.id)).toEqual({ ok: true, entry: one })
    expect(published.map(row => texts(row.held))).toEqual([['one', 'three'], ['three']])
    expect(held.list('s1').map(entry => entry.id)).toEqual([three.id])
  })

  test('cancel and take of an unknown id refuse and publish nothing', () => {
    const { held, published, flips } = setup()
    const one = held.hold('s1', 'one')
    held.cancel('s1', one.id)
    published.length = 0
    flips.length = 0
    expect(held.cancel('s1', one.id)).toEqual({ ok: false, error: HELD_GONE_ERROR })
    expect(held.take('s1', 'nope')).toEqual({ ok: false, error: HELD_GONE_ERROR })
    expect(held.take('other', one.id)).toEqual({ ok: false, error: 'That message was already sent or removed.' })
    expect(published).toEqual([])
    expect(flips).toEqual([])
  })

  test('takeAll returns every entry in order; an empty takeAll publishes nothing', () => {
    const { held, published } = setup()
    expect(held.takeAll('s1')).toEqual([])
    expect(published).toEqual([])
    held.hold('s1', 'one')
    held.hold('s1', 'two')
    published.length = 0
    expect(held.takeAll('s1').map(entry => entry.text)).toEqual(['one', 'two'])
    expect(published).toEqual([{ sessionId: 's1', held: [] }])
    expect(held.holdsInput('s1')).toBe(false)
  })

  test('discard empties the list and publishes the empty list', () => {
    const { held, published } = setup()
    held.hold('s1', 'one')
    published.length = 0
    held.discard('s1')
    expect(published).toEqual([{ sessionId: 's1', held: [] }])
    expect(held.list('s1')).toEqual([])
  })

  test('holdsInput stays true while a release runs, even with an empty list', () => {
    const { held, flips } = setup()
    held.hold('s1', 'one')
    expect(held.beginRelease('s1')).toBe(true)
    expect(held.removeHead('s1', held.peek('s1')!.id)?.text).toBe('one')
    expect(held.list('s1')).toEqual([])
    expect(held.holdsInput('s1')).toBe(true)
    flips.length = 0
    held.endRelease('s1')
    expect(held.holdsInput('s1')).toBe(false)
    expect(flips).toEqual(['s1'])
  })

  test('a second beginRelease is refused while one runs', () => {
    const { held } = setup()
    held.hold('s1', 'one')
    expect(held.beginRelease('s1')).toBe(true)
    expect(held.beginRelease('s1')).toBe(false)
    held.endRelease('s1')
    expect(held.beginRelease('s1')).toBe(true)
  })

  test('removeHead removes only the named first entry, publishes the remaining list, and returns undefined otherwise', () => {
    const { held, published } = setup()
    const one = held.hold('s1', 'one')
    const two = held.hold('s1', 'two')
    published.length = 0
    expect(held.peek('s1')?.id).toBe(one.id)
    // An id that is not first (or no longer listed) removes nothing.
    expect(held.removeHead('s1', two.id)).toBeUndefined()
    expect(published).toEqual([])
    expect(held.removeHead('s1', one.id)?.text).toBe('one')
    expect(published.map(row => texts(row.held))).toEqual([['two']])
    expect(held.removeHead('s1', one.id)).toBeUndefined()
    expect(held.removeHead('s1', two.id)?.text).toBe('two')
    expect(held.peek('s1')).toBeUndefined()
    expect(held.removeHead('s1', two.id)).toBeUndefined()
  })

  test('the public form carries image descriptors without bytes or paths', () => {
    const { held } = setup()
    const image = { id: `${'a'.repeat(64)}.png`, mediaType: 'image/png' as const, byteSize: 3, path: '/secret/a.png', bytes: Buffer.from('abc') }
    held.hold('s1', 'see', [image])
    expect(held.list('s1')[0]!.images).toEqual([{ id: image.id, mediaType: 'image/png', byteSize: 3 }])
    expect(held.sessionsWithEntries()).toEqual(['s1'])
  })
})
