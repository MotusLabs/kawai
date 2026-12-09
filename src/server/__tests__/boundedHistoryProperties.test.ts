import { expect, test } from 'bun:test'
import type { ChatEvent } from '../../shared/chat'
import type { WorkspaceMessageContext } from '../../shared/planWorkspace'
import { historyWindow, type HistoryWindowOptions } from '../chat/historyWindow'
import { elideToolEvent } from '../chat/toolOutputElision'
import { propertyCases } from './helpers/propertyCases'

const SEED = 0x5eed
const KiB = 1024
const DAY = 24 * 3_600_000
const context: WorkspaceMessageContext = {
  teamId: 'team', planId: 'plan', planTitle: 'p'.repeat(64 * KiB),
  version: { kind: 'revision', revision: 1, contentHash: 'hash' },
  executionId: null, changeName: null, documentRefId: null,
}

interface Part {
  raw: ChatEvent[]
  projected: ChatEvent[]
}
interface Turn {
  time: number
  parts: Part[]
}

function seeded() {
  let state = SEED
  return (bound: number) => {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0
    return Math.floor(state / 0x1_0000_0000 * bound)
  }
}

function generate(draw: ReturnType<typeof seeded>, caseIndex: number) {
  const turns: Turn[] = []
  let time = Date.UTC(2026, 9, 17)
  const includeCrossTurnPair = caseIndex % 9 === 4
  const turnCount = (includeCrossTurnPair ? 2 : 1) + draw(11)
  for (let turn = 0; turn < turnCount; turn++) {
    const turnId = `turn-${turn}`
    time += draw(51) * 3_600_000
    const at = new Date(time).toISOString()
    const parts: Part[] = []
    const newest = turn === turnCount - 1
    const forcePairCut = newest && caseIndex % 12 === 0
    const forceDecoratedCut = newest && caseIndex % 12 === 1
    const forceElidedCut = newest && caseIndex % 12 === 2
    let remaining = 1 + draw(60)
    let id = 0
    const base = () => ({ turnId, at, id: `${turnId}:${id++}`, sequence: 0 })
    const append = (raw: ChatEvent[], projected = raw) => {
      parts.push({ raw, projected })
      remaining -= raw.length
    }
    const message = (text: string, decorated: boolean) => {
      const event: ChatEvent = { ...base(), type: 'user_message', text, ...(decorated ? { messageUuid: `uuid-${turn}` } : {}) }
      append([event], decorated ? [{ ...event, workspaceContext: context }] : [event])
    }
    const text = (count: number, content: string) => {
      const messageId = `message-${id}`
      append(Array.from({ length: count }, (_, offset): ChatEvent => offset % 2 === 0
        ? { ...base(), type: 'assistant_text', messageId, text: content }
        : { ...base(), type: 'assistant_delta', messageId, delta: content }))
    }
    const pair = (input: unknown, scalar: string, count: number, scalarBytes: number, jsonBytes: number) => {
      const toolCallId = `tool-${turn}-${id}`
      const call: ChatEvent = { ...base(), type: 'tool_call', toolCallId, tool: 'Read', input }
      const output: ChatEvent = { ...base(), type: 'tool_result', toolCallId, output: scalar.repeat(count) }
      // Over the limit, an output is delivered empty and an input as null
      // (quiet-tool-rows D1, D2); a Read call here has no file_path, so no handle.
      const keep = Math.floor(2_046 / jsonBytes)
      const shown = count <= keep ? output : {
        ...output, output: '', outputElided: { totalBytes: count * scalarBytes },
      }
      const inputBytes = Buffer.byteLength(JSON.stringify(input))
      const shownCall = inputBytes > 2_048
        ? { ...call, input: null, inputElided: { totalBytes: inputBytes } }
        : call
      append([call, output], [shownCall, shown])
    }
    if (includeCrossTurnPair && turn === 0) {
      // At the end of this unit the call has no result yet. The later
      // result belongs to its own turn and never expands the ordinary cut.
      append([{ ...base(), type: 'tool_call', toolCallId: 'cross-turn', tool: 'Read', input: {} }])
    } else if (includeCrossTurnPair && newest) {
      append([{ ...base(), type: 'tool_result', toolCallId: 'cross-turn', output: 'late result' }])
      if (remaining > 0) text(remaining, 'recent')
    } else if (forcePairCut) {
      // A pending call holds 80 KiB of text with it in one part: elision
      // leaves the call and result small, so the bulk sits between them.
      const toolCallId = `held-${turn}`
      const call: ChatEvent = { ...base(), type: 'tool_call', toolCallId, tool: 'Read', input: {} }
      const held: ChatEvent = { ...base(), type: 'assistant_text', messageId: `held-${turn}`, text: 'h'.repeat(80 * KiB) }
      const output: ChatEvent = { ...base(), type: 'tool_result', toolCallId, output: 'done' }
      append([call, held, output])
      text(1, 't'.repeat(460 * KiB))
    } else if (forceDecoratedCut) {
      message('t'.repeat(300 * KiB), true)
      text(1, 'u'.repeat(200 * KiB))
    } else if (forceElidedCut) {
      message('t'.repeat(240 * KiB), true)
      text(1, 'u'.repeat(225 * KiB))
      pair('', 'a', 700 * KiB, 1, 1)
    } else {
      message('start', draw(3) === 0)
      while (remaining > 0) {
        const kind = draw(9)
        if (kind <= 2 && remaining >= 2) {
          const [scalar, canonicalBytes, jsonBytes] = [['a', 1, 1], ['€', 3, 3], ['\u0001', 1, 6], ['😀', 4, 4]][draw(4)]! as [string, number, number]
          const length = draw(9) < 2 ? Math.floor(draw(700 * KiB + 1) / canonicalBytes) : draw(800)
          pair(draw(4) === 0 ? 'i'.repeat(2_000 + draw(4_000)) : '', scalar, length, canonicalBytes, jsonBytes)
        } else if (kind === 3) {
          // An unmatched call holds the rest of the turn in this one part.
          const toolCallId = `cancelled-${turn}`
          const raw: ChatEvent[] = [{ ...base(), type: 'tool_call', toolCallId, tool: 'Read', input: {} }]
          const tail = remaining - 1
          for (let i = 0; i < tail; i++) {
            raw.push({ ...base(), type: 'assistant_text', messageId: `after-cancel-${i}`, text: 'pending' })
          }
          append(raw)
        } else {
          const size = draw(Math.min(remaining, 7)) + 1
          const content = kind === 4 ? '漢'.repeat(5000 + draw(3500)) : 'small'
          text(size, content)
        }
      }
    }
    turns.push({ time, parts })
  }
  return turns
}

function project(event: ChatEvent): ChatEvent {
  if (event.type === 'user_message' && event.messageUuid) return { ...event, workspaceContext: context }
  return elideToolEvent(event)
}

function fits(events: ChatEvent[]): boolean {
  return events.length <= 500 && Buffer.byteLength(JSON.stringify(events)) <= 512 * KiB
}

function oracle(turns: Turn[], cutoff: number): Part[] {
  if (!turns.length) return []
  const latest = turns.at(-1)!
  const firstEligible = turns.findIndex(turn => turn.time >= cutoff)
  const units = firstEligible === -1 ? [latest] : turns.slice(firstEligible)
  function fittingSuffix(groups: Part[][]) {
    let index = groups.length
    while (index > 0 && fits(groups.slice(index - 1).flatMap(group => group.flatMap(part => part.projected)))) {
      index--
    }
    return groups.slice(index).flat()
  }
  const whole = fittingSuffix(units.map(unit => unit.parts))
  if (whole.length) return whole
  const partial = fittingSuffix(latest.parts.map(part => [part]))
  return partial.length ? partial : [latest.parts.at(-1)!]
}

function checkWindow(raw: ChatEvent[], window: ReturnType<typeof historyWindow>, parts: Part[], end: number, label: string) {
  const expected = parts.flatMap(part => part.projected)
  expect(window.events.map(event => event.id), label).toEqual(expected.map(event => event.id))
  expect(window.startId, label).toBe(expected[0]?.id ?? null)
  expect(window.hasOlder, label).toBe(end > expected.length)
  expect(fits(window.events) || parts.length === 1, label).toBe(true)
  const canonical = new Map(raw.map(event => [event.id, event]))
  const recordedPairs = new Map<string, string[]>()
  for (const event of raw) {
    if (event.type !== 'tool_call' && event.type !== 'tool_result') continue
    const key = JSON.stringify([event.turnId, event.toolCallId])
    const pair = recordedPairs.get(key) ?? []
    pair.push(event.id)
    recordedPairs.set(key, pair)
  }
  const ids = new Set(window.events.map(event => event.id))
  for (const [index, event] of window.events.entries()) {
    expect(event, label).toEqual(expected[index]!)
    if (event.type !== 'tool_call' && event.type !== 'tool_result') continue
    const key = JSON.stringify([event.turnId, event.toolCallId])
    expect(recordedPairs.get(key)!.every(id => ids.has(id)), label).toBe(true)
    if (event.type === 'tool_result') {
      const stored = canonical.get(event.id)!
      if (stored.type !== 'tool_result') throw new Error('Invalid property fixture')
      expect(Buffer.byteLength(JSON.stringify(event.output)), label).toBeLessThanOrEqual(2_048)
      expect(event.outputElided, label).toEqual(event.output === stored.output
        ? undefined : { totalBytes: Buffer.byteLength(stored.output) })
      // Withheld whole, never a part (quiet-tool-rows I1).
      if (event.outputElided) expect(event.output, label).toBe('')
    }
    if (event.type === 'tool_call' && event.inputElided) {
      expect(event.input, label).toBeNull()
    }
  }
}

test('P1: 500 seed-0x5eed histories obey precedence, projected sizes and part integrity in attach and page modes', () => {
  const draw = seeded()
  const drawPage = seeded()
  for (let index = 0; index < propertyCases(500); index++) {
    const turns = generate(draw, index)
    const raw = turns.flatMap(turn => turn.parts.flatMap(part => part.raw))
    const newest = turns.at(-1)!
    checkWindow(raw, historyWindow(raw, {}, project), oracle(turns, newest.time - DAY), raw.length, `attach case ${index}`)
    const turnIndex = drawPage(turns.length)
    const unit = turns[turnIndex]!
    const partIndex = drawPage(unit.parts.length)
    const part = unit.parts[partIndex]!
    const beforeId = part.raw[drawPage(part.raw.length)]!.id
    const end = raw.findIndex(event => event.id === part.raw[0]!.id)
    const candidates = turns.slice(0, turnIndex)
    if (partIndex > 0) candidates.push({ ...unit, parts: unit.parts.slice(0, partIndex) })
    checkWindow(raw, historyWindow(raw, { beforeId }, project), oracle(candidates, unit.time - DAY), end, `page case ${index}`)
  }
})

test('P3: 300 seed-0x5eed histories tile from attach through every beforeId page', () => {
  const draw = seeded()
  for (let index = 0; index < propertyCases(300); index++) {
    const turns = generate(draw, index)
    const raw = turns.flatMap(turn => turn.parts.flatMap(part => part.raw))
    const expected = raw.map(event => event.id)
    const chunks: string[][] = []
    let options: HistoryWindowOptions = {}
    for (let end = raw.length; end > 0;) {
      const window = historyWindow(raw, options, project)
      const ids = window.events.map(event => event.id)
      const label = `case ${index}, page ${chunks.length}`
      expect(ids.length, label).toBeGreaterThan(0)
      const start = end - ids.length
      expect(start, label).toBeGreaterThanOrEqual(0)
      expect(ids, label).toEqual(expected.slice(start, end))
      expect(window.startId, label).toBe(expected[start]!)
      expect(window.hasOlder, label).toBe(start > 0)
      chunks.push(ids)
      options = { beforeId: window.startId! }
      end = start
    }
    expect(chunks.reverse().flat(), `case ${index}`).toEqual(expected)
  }
})
