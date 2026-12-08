import { expect, test } from 'bun:test'
import type { ChatEvent, ChatTurnEventBase } from '../../shared/chat'
import type { WorkspaceMessageContext } from '../../shared/planWorkspace'
import { historyWindow, type HistoryWindowOptions } from '../chat/historyWindow'
import { elideToolOutput } from '../chat/toolOutputElision'

const KiB = 1024
const BYTE_CAP = 512 * KiB
const timestamp = (hours: number) => new Date(Date.UTC(2026, 9, 17) - hours * 3_600_000).toISOString()
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const idsOf = (events: ChatEvent[]) => events.map(event => event.id)
const base = (turnId: string, suffix: string, hours = 0): ChatTurnEventBase => ({
  turnId, id: `${turnId}:${suffix}`, sequence: 0, at: timestamp(hours),
})
const textRun = (turnId: string, count: number, partSize: number, hours = 0, text = 'text'): Extract<ChatEvent, { type: 'assistant_text' }>[] =>
  Array.from({ length: count }, (_, index) => ({
    ...base(turnId, String(index), hours), type: 'assistant_text',
    messageId: String(Math.floor(index / partSize)), text,
  }))
const call = (turn: string, input = '', hours = 0): Extract<ChatEvent, { type: 'tool_call' }> => ({
  ...base(turn, 'call', hours), type: 'tool_call', toolCallId: turn, tool: 'Read', input,
})
const result = (turn: string, output: string, hours = 0): Extract<ChatEvent, { type: 'tool_result' }> => ({
  ...base(turn, 'result', hours), type: 'tool_result', toolCallId: turn, output,
})

interface Row {
  events: ChatEvent[]
  start: number
  end?: number
  options?: HistoryWindowOptions
  project?: (event: ChatEvent) => ChatEvent
  atomic?: true
  check?: (delivered: ChatEvent[]) => void
}

const table: Array<[id: string, fixture: string, build: () => Row[]]> = [
  ['W1', '3 turns, 200 events, 100 KiB', () => {
    const recent = [...textRun('a', 66, 1, 7), ...textRun('b', 67, 1, 4), ...textRun('c', 67, 1)]
    const last = recent.at(-1)!
    last.text += 'x'.repeat(100 * KiB - bytesOf(recent))
    return [{ events: recent, start: 0 }, { events: [...textRun('old', 2, 1, 48), ...recent], start: 2 }]
  }],
  ['W2', '9 turns, 2,300 events, newest 4 turns total 480', () => {
    const sizes = [364, 364, 364, 364, 364, 120, 120, 120, 120]
    const events = sizes.flatMap((size, i) => textRun(`turn-${i}`, size, 1, 8 - i))
    return [{ events, start: 1820 }, { events: [...textRun('older', 1, 1, 1), ...textRun('current', 500, 1)], start: 1 }]
  }],
  ['W3', '2,700 events with quiet points every 10', () => [
    { events: textRun('a', 2700, 10), start: 2200 },
  ]],
  ['W4', 'an overflowing older part holds a call and result', () => [{
    events: [call('a', 'x'.repeat(40 * KiB)), result('a', 'x'.repeat(20 * KiB)),
      ...textRun('a', 1, 1, 0, 'x'.repeat(460 * KiB))],
    start: 2,
  }]],
  ['W5', 'an overflowing older part is a continuing assistant message', () => {
    const [first, second, newest] = textRun('a', 3, 1, 0)
    const events = [
      { ...first!, text: 'x'.repeat(40 * KiB) },
      { ...second!, messageId: first!.messageId, text: 'x'.repeat(20 * KiB) },
      { ...newest!, text: 'x'.repeat(460 * KiB) },
    ]
    return [{ events, start: 2 }]
  }],
  ['W6', 'a 600 KiB result is priced as the delivered preview', () => {
    const output = 'x'.repeat(600 * KiB)
    return [{
      events: [...textRun('a', 500, 1), call('a'), result('a', output)], start: 2,
      project: elideToolOutput,
      check(delivered) {
        expect(delivered.at(-1)).toMatchObject({
          output: 'x'.repeat(65_534), outputElided: { totalBytes: 600 * KiB },
        })
        expect(bytesOf(delivered)).toBeLessThanOrEqual(BYTE_CAP)
      },
    }]
  }],
  ['W7', '500 events and exactly 512 KiB fit inclusively', () => {
    const events = textRun('a', 500, 1)
    const last = events.at(-1)!
    last.text += 'x'.repeat(BYTE_CAP - bytesOf(events))
    return [{ events, start: 0, check: delivered => expect(bytesOf(delivered)).toBe(BYTE_CAP) }]
  }],
  ['W8', '501 events in one part are an atomic exception', () => [
    { events: textRun('a', 501, 501), start: 0, atomic: true },
  ]],
  ['W9', 'a turn started 25 h before newest stays whole or absent', () => {
    const straddling = [call('a', '', 25), result('a', 'done', 23)]
    return [
      { events: [...straddling, ...textRun('b', 3, 1)], start: 2 },
      { events: [...straddling, { type: 'notice', id: 'now', at: timestamp(0), sequence: 0, text: 'notice' }], start: 0 },
    ]
  }],
  ['W10', 'fromId 1,200 events back widens to its part', () => {
    const events = textRun('a', 1705, 10)
    return [{ events, options: { fromId: events[505]!.id }, start: 500 }]
  }],
  ['W11', 'throughId widens to a part older than the budgeted start', () => {
    const events = [...textRun('older', 50, 10, 48), call('a', '', 1), result('a', 'done', 1), ...textRun('a', 700, 10, 1), ...textRun('held', 1, 1)]
    const page = { beforeId: events.at(-1)!.id }
    return ['tool:a', events[51]!.id].map(throughId => ({
      events, options: { ...page, throughId }, start: 50, end: 752,
    }))
  }],
  ['W12', 'beforeId pages 1,500 eligible events with the same precedence', () => {
    const partTail = textRun('a', 1600, 100)
    const units = [500, 500, 300, 200, 1].flatMap((size, i) => textRun(`t${i}`, size, 10, 4 - i))
    const atomic = [...textRun('a', 501, 501), ...textRun('b', 1, 1)]
    return [
      { events: partTail, options: { beforeId: partTail[1505]!.id }, start: 1000, end: 1500 },
      { events: units, options: { beforeId: units[1500]!.id }, start: 1000, end: 1500 },
      { events: atomic, options: { beforeId: atomic[501]!.id }, start: 0, end: 501, atomic: true },
    ]
  }],
  ['W13', 'a gap page takes the nearest older turn whole or its bounded quiet suffix', () => {
    const farther = textRun('farther', 1, 1, 90)[0]!
    const fitting = textRun('gap-fit', 120, 10, 30)
    const oversized = textRun('gap-large', 600, 10, 30)
    const held = textRun('held', 1, 1)[0]!
    const options = { beforeId: held.id }
    expect(bytesOf(oversized)).toBeLessThanOrEqual(BYTE_CAP)
    return [
      { events: [farther, ...fitting, held], options, start: 1, end: 121 },
      { events: [...fitting, held], options, start: 0, end: 120 },
      { events: [...oversized, held], options, start: 100, end: 600 },
    ]
  }],
  ['W14', 'a 900-event turn without a quiet point stays whole', () => [
    { events: textRun('a', 900, 900), start: 0, atomic: true },
  ]],
  ['W15', 'small CJK events cross the byte cap below 500 events', () => {
    const text = '漢'.repeat(3_000)
    const units = Array.from({ length: 90 }, (_, i) => textRun(`t${i}`, 1, 1, 0, text)).flat()
    return [{ events: textRun('a', 90, 1, 0, text), start: 33 }, { events: units, start: 33 }]
  }],
  ['W16', 'a selected unit leaves an older overflowing 600-event unit whole', () => [
    { events: [...textRun('a', 600, 10, 1), ...textRun('b', 100, 1)], start: 600 },
  ]],
  ['W17', 'three 170 KiB raw units with 64 KiB workspace contexts price as decorated', () => {
    const context: WorkspaceMessageContext = {
      teamId: 'team', planId: 'plan', planTitle: 'p'.repeat(64 * KiB),
      version: { kind: 'revision', revision: 1, contentHash: 'hash' }, executionId: null,
      changeName: null, documentRefId: null,
    }
    const events: ChatEvent[] = ['a', 'b', 'c'].map(turn => ({
      ...base(turn, 'user'), type: 'user_message', text: 'x'.repeat(170 * KiB - 200),
      messageUuid: turn,
    }))
    const project = (event: ChatEvent): ChatEvent => event.type === 'user_message'
      ? { ...event, workspaceContext: context }
      : event
    const held = textRun('held', 1, 1)[0]!
    const check = (delivered: ChatEvent[]) => {
      expect(bytesOf(events)).toBeLessThanOrEqual(BYTE_CAP)
      expect(bytesOf(events.map(project))).toBeGreaterThan(BYTE_CAP)
      expect(delivered).toEqual(events.slice(1).map(project))
    }
    return [
      { events, project, start: 1, check },
      { events: [...events, held], project, options: { beforeId: held.id }, start: 1, end: 3, check },
    ]
  }],
  ['W18', 'a call at T-26 h does not widen the attach to a recent result', () => [
    { events: [call('cross', '', 26), ...textRun('filler', 1, 1, 5), { ...result('cross', 'late'), turnId: 'late' }], start: 1 },
  ]],
  ['W19', 'a wholly older cross-turn pair remains in older history', () => [
    { events: [call('cross', '', 60), { ...result('cross', 'late', 50), turnId: 'late' }, ...textRun('now', 1, 1)], start: 2 },
  ]],
  ['W20', 'a 300 KiB call unit stays whole behind selected 100 KiB and 200 KiB units', () => [
    {
      events: [call('cross', 'x'.repeat(300 * KiB), 2), { ...result('cross', 'late', 1), turnId: 'late' },
        ...textRun('late', 1, 1, 1, 'y'.repeat(100 * KiB)), ...textRun('now', 1, 1, 0, 'z'.repeat(200 * KiB))],
      start: 1,
    },
  ]],
  ['W21', 'a beforeId page loads a recent cross-turn result ahead of its older call', () => {
    const events: ChatEvent[] = [call('cross', '', 30), { ...result('cross', 'late', 5), turnId: 'late' }, ...textRun('held', 1, 1)]
    return [
      { events, options: { beforeId: events[2]!.id }, start: 1, end: 2 },
      { events, options: { beforeId: events[1]!.id }, start: 0, end: 1 },
    ]
  }],
  ['W22', 'the named late result reveals its third quiet part and keeps the page end', () => {
    const prefix = textRun('late', 30, 30, 30)
    const closedPair = [call('late', '', 30), result('late', 'done', 30)]
    const beforePart = [call('cross', '', 55), ...prefix, ...closedPair]
    const named = { ...result('cross', 'late', 30), turnId: 'late', id: 'r2' }
    // This independent call keeps the fresh assistant text and the named
    // cross-turn result in the same part, even though they do not merge.
    const resultPart: ChatEvent[] = [
      { ...call('containing', '', 30), turnId: 'late' },
      { ...base('late', 'fresh', 30), type: 'assistant_text', messageId: 'fresh', text: 'fresh' },
      named,
      { ...result('containing', 'done', 30), turnId: 'late' },
    ]
    const recent = textRun('fresh', 501, 1)
    const held = textRun('held', 1, 1)[0]!
    const events = [...beforePart, ...resultPart, ...recent, held]
    const beforeId = held.id
    const end = events.length - 1
    return [
      { events, options: { beforeId }, start: end - 500, end },
      { events, options: { beforeId, throughId: named.id }, start: beforePart.length, end },
    ]
  }],
  ['W22b', 'a tool anchor reveals the first match in the call part and keeps the page end', () => {
    const prefix = textRun('caller', 30, 30, 55)
    const firstMatch = { ...call('caller', '', 55), toolCallId: 'c1' }
    const pendingText = { ...prefix[0]!, id: 'caller:pending', messageId: 'pending' }
    const later = [...textRun('later', 2, 2, 30), { ...result('later', 'late', 30), toolCallId: 'c1' }]
    const recent = textRun('fresh', 501, 1)
    const held = textRun('held', 1, 1)[0]!
    const events = [...prefix, firstMatch, pendingText, ...later, ...recent, held]
    const beforeId = held.id
    const end = events.length - 1
    return [
      { events, options: { beforeId }, start: end - 500, end },
      { events, options: { beforeId, throughId: 'tool:c1' }, start: prefix.length, end },
    ]
  }],
  ['W23', 'a cross-turn span over 2,700 events does not expand the snapshot', () => {
    const events: ChatEvent[] = Array.from({ length: 10 }, (_, index) => textRun(`span-${index}`, 300, 1, 9 - index)).flat()
    events[0] = { ...call('cross', '', 9), turnId: 'span-0' }
    events[2999] = { ...result('cross', 'late'), turnId: 'span-9' }
    return [{ events, start: 2700 }]
  }],
  ['W24', 'an unfinished call stays as recorded in its turn', () => [
    { events: [...textRun('open', 3, 1, 1), call('open', '', 1), ...textRun('recent', 2, 1)], start: 0 },
  ]],
  ['W25', 'a 501-event older page delivers its single part and reports actual older history', () => {
    const part = textRun('one', 501, 501, 5)
    const held = textRun('held', 1, 1)[0]!
    const older = textRun('older', 1, 1, 40)
    return [
      { events: [...older, ...part, held], options: { beforeId: held.id }, start: 1, end: 502, atomic: true },
      { events: [...part, held], options: { beforeId: held.id }, start: 0, end: 501, atomic: true },
    ]
  }],
]

// @covers: chat-sessions › Attaching delivers the recent history window › A turn that began before the window is kept whole
// @covers: chat-sessions › Attaching delivers the recent history window › A short day over the event cap is still budgeted
// @covers: chat-sessions › The history window has a size budget › A busy day opens on its newest turns
// @covers: chat-sessions › The history window has a size budget › A newest unit larger than the budget is cut at a part boundary
// @covers: chat-sessions › The history window has a size budget › An older unit that would overflow is left whole
// @covers: chat-sessions › The history window has a size budget › An older part holding a call and its result is never split
// @covers: chat-sessions › The history window has a size budget › One oversized part is delivered whole
// @covers: chat-sessions › The history window has a size budget › A large tool result is priced at its elided size
// @covers: chat-sessions › The history window has a size budget › Non-ASCII text crosses the byte budget without crossing the event count
// @covers: chat-sessions › The history window has a size budget › Workspace context counts toward the delivered budget
// @covers: chat-sessions › Users load earlier history on request › A busy day loads in steps
// @covers: chat-sessions › Users load earlier history on request › A page may carry one oversized part
// @covers: chat-sessions › Users load earlier history on request › Gap in activity
// @covers: chat-sessions › A late tool result never widens the window › The window never expands to the whole span
test('W1–W25: the window selects exact whole units or quiet parts under the encoded budget', () => {
  for (const [id, fixture, build] of table) {
    for (const row of build()) {
      const { events, options, project, start, end = events.length } = row
      const window = historyWindow(events, options, project)
      const label = `${id} ${fixture}`
      expect(idsOf(window.events), label).toEqual(idsOf(events.slice(start, end)))
      expect(window.startId, label).toBe(events[start]!.id)
      expect(window.hasOlder, label).toBe(start > 0)
      if (row.atomic || options?.fromId || options?.throughId) {
        expect(window.events.length > 500 || bytesOf(window.events) > BYTE_CAP, label).toBe(true)
      } else {
        expect(window.events.length, label).toBeLessThanOrEqual(500)
        expect(bytesOf(window.events), label).toBeLessThanOrEqual(BYTE_CAP)
      }
      row.check?.(window.events)
    }
  }
})
