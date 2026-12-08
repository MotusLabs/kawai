// Select a suffix of recent chat history (bounded-chat-snapshot D1). Keep
// turns whole unless the newest one alone exceeds the count or byte budget.
// A quiet cut keeps same-turn tool pairs and continuing messages together.
// IDs and boundaries belong to raw history; bytes belong to the projection.
import type { ChatEvent } from '../../shared/chat'
import { validTime } from '../../shared/chatTime'
import { continuesEntry } from '../../shared/chatTranscriptMerge'

/** Window length: attach and each page deliver one day of turns. */
export const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000
export const HISTORY_MAX_EVENTS = 500
export const HISTORY_MAX_BYTES = 512 * 1024

export interface HistoryWindowOptions {
  /**
   * Anchor override (ISO time) in place of the newest dated event.
   * Tests pin it; production leaves it unset.
   */
  endAt?: string
  /**
   * Reconnect: the oldest event id the client already holds. When found and
   * older than the default start, the window begins at that event's part so
   * a reconnect never trims what was shown. Unknown ids are ignored.
   */
  fromId?: string
  /**
   * Page: the oldest event id the client already holds. The page ends
   * before that event's part and covers up to 24 hours before its time.
   * Unknown ids make the window `stale` (the client re-attaches).
   */
  beforeId?: string
  /**
   * Search reveal: an event id, or a `tool:<callId>` anchor as the search
   * emits them, resolved to the event carrying that tool call. Extends the
   * window back to that event's part so the revealed row is included.
   * Unknown ids are ignored (the reveal falls back on its own).
   */
  throughId?: string
}

export interface HistoryWindowResult {
  /** The window's events, oldest first. */
  events: ChatEvent[]
  /** Id of the window's first event, or null when the window is empty. */
  startId: string | null
  /** True when events older than the window's start remain. */
  hasOlder: boolean
  /** True only when a named `beforeId` is not in the list. */
  stale?: boolean
}

/** One turn boundary unit: its start index and first valid time (ms). */
interface Unit {
  start: number
  /** First validTime in the unit, inherited from the previous dated unit when undated; null before any dated unit. */
  time: number | null
}

/** `request_resolved`, `notice`, and `error` carry no turn. */
function turnIdOf(event: ChatEvent): string | undefined {
  return 'turnId' in event ? event.turnId : undefined
}

/**
 * Cut points are index 0, every `turn_started`, and every first-seen
 * `turnId`: live turns open with a `turn_started` event, while replayed
 * user and peer turns open with their message (the replay assigns each a
 * fresh `hist-turn-N`), so both shapes cut on turn boundaries. Cutting on
 * first appearance only — not on a change from the previous turn-carrying
 * event — keeps the boundary local: a returning turnId would slice an
 * orphan unit out of its turn. That is unreachable today (live turn ids
 * and replay counters never repeat; an aborted turn's frames belong to no
 * turn at all), and the first-appearance rule makes it structurally so.
 * Events without a turn (notices, request resolutions) belong to the unit
 * they sit in.
 */
function unitsOf(events: ChatEvent[]): Unit[] {
  // Turnless leading events still have a page when the transcript is tiled.
  const units: Unit[] = [{ start: 0, time: null }]
  const seenTurnIds = new Set<string>()
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!
    const turnId = turnIdOf(event)
    const opens =
      event.type === 'turn_started' ||
      (turnId !== undefined && !seenTurnIds.has(turnId))
    if (turnId !== undefined) seenTurnIds.add(turnId)
    if (opens && index > 0) units.push({ start: index, time: null })
    const unit = units[units.length - 1]
    if (unit && unit.time === null) {
      const time = validTime(event.at)
      if (time) unit.time = time.getTime()
    }
  }
  // An undated unit takes the nearest earlier dated unit's time, so it never
  // jumps the window; before any dated unit there is nothing to inherit.
  let previous: number | null = null
  for (const unit of units) {
    if (unit.time === null) {
      unit.time = previous
    } else {
      previous = unit.time
    }
  }
  return units
}

/** The newest valid time of any event, or null when none is dated. */
function newestTimeOf(events: ChatEvent[]): number | null {
  let newest: number | null = null
  for (const event of events) {
    const time = validTime(event.at)
    if (time && (newest === null || time.getTime() > newest)) newest = time.getTime()
  }
  return newest
}

/** A search anchor: an exact event id, or the event with that tool call. */
function resolveAnchor(events: ChatEvent[], anchorId: string): number {
  const exact = events.findIndex(event => event.id === anchorId)
  if (exact >= 0) return exact
  if (!anchorId.startsWith('tool:')) return -1
  const toolCallId = anchorId.slice('tool:'.length)
  return events.findIndex(
    event =>
      (event.type === 'tool_call' || event.type === 'tool_result') &&
      event.toolCallId === toolCallId
  )
}

/** The index of each possible part start, from oldest to newest. */
function partStarts(events: ChatEvent[], start: number, end: number): number[] {
  const starts = [start]
  const pending = new Set<string>()
  for (let index = start; index < end; index++) {
    const event = events[index]!
    if (index > start && !pending.size && !continuesEntry(events[index - 1], event)) starts.push(index)
    if (event.type === 'tool_call') pending.add(event.toolCallId)
    if (event.type === 'tool_result') pending.delete(event.toolCallId)
  }
  return starts
}

/** Fill a suffix with whole units or whole parts, including array punctuation. */
function budgetStart(starts: number[], end: number, sizeOf: (index: number) => number): number {
  let selected = end
  let bytes = 2
  for (let candidate = starts.length - 1; candidate >= 0; candidate--) {
    const start = starts[candidate]!
    if (end - start > HISTORY_MAX_EVENTS) break
    for (let index = selected - 1; index >= start; index--) {
      bytes += sizeOf(index) + (index === end - 1 ? 0 : 1)
      if (bytes > HISTORY_MAX_BYTES) return selected
    }
    selected = start
  }
  return selected
}

export function historyWindow(
  events: ChatEvent[],
  options: HistoryWindowOptions = {},
  projectEvent: (event: ChatEvent) => ChatEvent = event => event,
): HistoryWindowResult {
  const empty: HistoryWindowResult = { events: [], startId: null, hasOlder: false }
  const before = options.beforeId === undefined ? -1 : events.findIndex(event => event.id === options.beforeId)
  if (options.beforeId !== undefined && before < 0) return { ...empty, stale: true }
  if (!events.length) return empty
  const units = unitsOf(events)
  const partAt = (index: number): number => {
    const unit = units.findLastIndex(unit => unit.start <= index)
    // Only the prefix ending at index can affect the part holding index.
    return partStarts(events, units[unit]!.start, index + 1).at(-1)!
  }

  const end = before < 0 ? events.length : partAt(before)
  if (end === 0) return empty
  const pageAnchor = before < 0 ? null :
    validTime(events[end]!.at)?.getTime() ?? units.findLast(unit => unit.start <= before)!.time
  const override = options.endAt !== undefined ? validTime(options.endAt) : null
  const anchor = override?.getTime() ?? pageAnchor ?? newestTimeOf(events)
  const lastUnit = units.findLastIndex(unit => unit.start < end)
  const firstDated = anchor === null ? 0 : units.findIndex(
    unit => unit.start < end && unit.time !== null && unit.time >= anchor - HISTORY_WINDOW_MS,
  )
  const firstUnit = firstDated < 0 ? lastUnit : firstDated
  const projected = new Map<number, ChatEvent>()
  const projectionAt = (index: number): ChatEvent => {
    const cached = projected.get(index)
    if (cached !== undefined) return cached
    const event = projectEvent(events[index]!)
    projected.set(index, event)
    return event
  }
  const sizeOf = (index: number) => Buffer.byteLength(JSON.stringify(projectionAt(index)))
  let start = budgetStart(units.slice(firstUnit, lastUnit + 1).map(unit => unit.start), end, sizeOf)
  if (start === end) {
    const parts = partStarts(events, units[lastUnit]!.start, end)
    start = budgetStart(parts, end, sizeOf)
    if (start === end) start = parts.at(-1)!
  }

  const from = options.fromId === undefined ? -1 : events.findIndex(event => event.id === options.fromId)
  const through = options.throughId === undefined ? -1 : resolveAnchor(events, options.throughId)
  if (from >= 0 && from < start) start = partAt(from)
  if (through >= 0 && through < start) start = partAt(through)
  const window = events.slice(start, end).map((_event, index) => projectionAt(start + index))
  return { events: window, startId: events[start]!.id, hasOlder: start > 0 }
}
