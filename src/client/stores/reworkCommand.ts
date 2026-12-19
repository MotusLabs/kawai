// ReworkControl's Send entry in `teamCommandStore` (team-pending-feedback D1
// `rework:<teamPath>:<taskId>`, D5): one record per request still owned by
// the target, each with its request id, replay key (`commandId`), the
// payload it was minted for and its own state. A click starts one record;
// two records exist only after a team key move merged two keys' entries for
// the task (F1). The control shows one record (`reworkView`): pending while
// any record is pending, then a refusal (the latest one settled), else
// "Note sent.". `begin` refuses while any record is pending, and reuses the
// `commandId` of a record that is not `done` and carries an equal payload,
// else mints one; the new record replaces the settled ones and the one it
// reuses. A record a reconnect released (`idle`) keeps its key until a Send
// of its payload reuses it (F3); it never locks Send or shows a label. Typing
// a new non-empty note retires the `done` records.
import type { CommandState } from './teamCommandStore'

/** What one note sends; equal payloads replay under one `commandId` (D5). */
export interface ReworkPayload {
  to: { kind: 'session' | 'group'; id: string }
  /** The trimmed note. */
  body: string
  taskId: string
}

export interface ReworkRecord {
  /** The request's correlation id; only its own result settles it. */
  requestId: string
  commandId: string
  payload: ReworkPayload
  state: CommandState
  error: string | null
  /** When the record settled, in one global order; null while unsettled. */
  settled: number | null
}

export interface ReworkCommandEntry {
  kind: 'rework'
  /** Oldest first; never empty. */
  records: ReworkRecord[]
}

/** What the control renders: the shown record's state, error and request. */
export type ReworkView = Pick<ReworkRecord, 'requestId' | 'commandId' | 'payload' | 'state' | 'error'>

export const reworkTarget = (teamPath: string, taskId: string) => `rework:${teamPath}:${taskId}`

export const samePayload = (a: ReworkPayload, b: ReworkPayload): boolean =>
  a.to.kind === b.to.kind && a.to.id === b.to.id && a.body === b.body && a.taskId === b.taskId

let settleOrder = 0

/** The record the control shows: any pending, else the latest refusal, else a success, else the newest record. */
export function reworkView(entry: ReworkCommandEntry | undefined): ReworkView | undefined {
  if (!entry || entry.records.length === 0) return undefined
  const { records } = entry
  const latest = (state: CommandState) => records.filter(record => record.state === state)
    .sort((a, b) => (a.settled ?? 0) - (b.settled ?? 0)).at(-1)
  const shown = records.find(record => record.state === 'pending') ?? latest('refused') ?? latest('done') ?? records.at(-1)!
  return { requestId: shown.requestId, commandId: shown.commandId, payload: shown.payload, state: shown.state, error: shown.error }
}

export const reworkPending = (entry: ReworkCommandEntry): boolean => entry.records.some(record => record.state === 'pending')

/**
 * The entry a new Send starts, or null while any request is pending (nothing
 * is sent). The Send reuses the `commandId` of a record that is not `done`
 * and carries its payload (a released one first), else mints one. It
 * replaces the settled records and the record it reuses; every other
 * released (`idle`) record keeps its key until a Send of its payload (F3).
 */
export function nextReworkEntry(entry: ReworkCommandEntry | undefined, payload: ReworkPayload,
  mint: () => string): ReworkCommandEntry | null {
  if (entry && reworkPending(entry)) return null
  const records = entry?.records ?? []
  const matches = (state: CommandState) => records.find(record => record.state === state && samePayload(record.payload, payload))
  const reused = matches('idle') ?? matches('refused')
  const released = records.filter(record => record.state === 'idle' && record !== reused)
  return { kind: 'rework', records: [...released, { requestId: mint(), commandId: reused?.commandId ?? mint(), payload,
    state: 'pending', error: null, settled: null }] }
}

/** Settle the record `requestId` names, if it is pending; null when no record carries it. */
export function settleRework(entry: ReworkCommandEntry, requestId: string, error: string | null): ReworkCommandEntry | null {
  const index = entry.records.findIndex(record => record.requestId === requestId)
  if (index < 0) return null
  const record = entry.records[index]!
  if (record.state !== 'pending') return entry
  const records = [...entry.records]
  records[index] = { ...record, state: error === null ? 'done' : 'refused', error, settled: ++settleOrder }
  return { ...entry, records }
}

/** A dropped connection: every pending request is stranded and turns idle, keeping its `commandId`. */
export function dropRework(entry: ReworkCommandEntry): ReworkCommandEntry {
  if (!reworkPending(entry)) return entry
  return { ...entry, records: entry.records.map(record => record.state === 'pending' ? { ...record, state: 'idle' } : record) }
}

/** A new non-empty note: `done` records retire; null when nothing is left. */
export function retireReworkDoneRecords(entry: ReworkCommandEntry): ReworkCommandEntry | null {
  const records = entry.records.filter(record => record.state !== 'done')
  if (records.length === entry.records.length) return entry
  return records.length === 0 ? null : { ...entry, records }
}

/**
 * Move every `rework:<from>:` entry to `rework:<to>:`. When the new key
 * already holds an entry for the task, the two merge and keep every
 * request's record, so each settles on its own result and Send stays
 * locked until all have.
 */
export function rekeyRework<E extends { kind: string }>(entries: Record<string, E>, from: string, to: string): Record<string, E> {
  const prefix = `rework:${from}:`
  if (!Object.keys(entries).some(target => target.startsWith(prefix))) return entries
  const next: Record<string, E> = {}
  const moved: Array<[string, E]> = []
  for (const [target, entry] of Object.entries(entries)) {
    if (entry.kind === 'rework' && target.startsWith(prefix)) moved.push([`rework:${to}:${target.slice(prefix.length)}`, entry])
    else next[target] = entry
  }
  for (const [target, entry] of moved) {
    const existing = next[target] as unknown as ReworkCommandEntry | undefined
    const mover = entry as unknown as ReworkCommandEntry
    next[target] = (existing ? { kind: 'rework', records: [...existing.records, ...mover.records] } : mover) as unknown as E
  }
  return next
}
