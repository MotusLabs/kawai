// ReworkControl's Send entry in `teamCommandStore` (team-pending-feedback D1
// `rework:<teamPath>:<taskId>`, D5): the request in flight, the replay key
// (`commandId`) and the payload it was minted for. `begin` reuses the key
// while the payload is unchanged and the entry is not `done`, and mints a new
// one otherwise; a `done` entry retires when the human types a new non-empty
// note. A team key move carries the entry along.
import type { CommandState } from './teamCommandStore'

/** What one note sends; equal payloads replay under one `commandId` (D5). */
export interface ReworkPayload {
  to: { kind: 'session' | 'group'; id: string }
  /** The trimmed note. */
  body: string
  taskId: string
}

export interface ReworkCommandEntry {
  kind: 'rework'
  /** The last request's correlation id; a result for any other id is ignored. */
  requestId: string
  action: 'send'
  state: CommandState
  error: string | null
  commandId: string
  payload: ReworkPayload
}

export const reworkTarget = (teamPath: string, taskId: string) => `rework:${teamPath}:${taskId}`

export const samePayload = (a: ReworkPayload, b: ReworkPayload): boolean =>
  a.to.kind === b.to.kind && a.to.id === b.to.id && a.body === b.body && a.taskId === b.taskId

/** The entry a new Send starts, or null while one is pending (nothing is sent). */
export function nextReworkEntry(entry: ReworkCommandEntry | undefined, payload: ReworkPayload,
  mint: () => string): ReworkCommandEntry | null {
  if (entry?.state === 'pending') return null
  const reuse = entry !== undefined && entry.state !== 'done' && samePayload(entry.payload, payload)
  return { kind: 'rework', requestId: mint(), action: 'send', state: 'pending', error: null,
    commandId: reuse ? entry.commandId : mint(), payload }
}

/**
 * Move every `rework:<from>:` entry to `rework:<to>:`. An entry already under
 * the new key stays, unless the moved one is pending and it is not: a
 * pending Send keeps its lock and settles on its result there.
 */
export function rekeyRework<E extends { kind: string; state?: CommandState }>(entries: Record<string, E>,
  from: string, to: string): Record<string, E> {
  const prefix = `rework:${from}:`
  if (!Object.keys(entries).some(target => target.startsWith(prefix))) return entries
  const next: Record<string, E> = {}
  const moved: Array<[string, E]> = []
  for (const [target, entry] of Object.entries(entries)) {
    if (entry.kind === 'rework' && target.startsWith(prefix)) moved.push([`rework:${to}:${target.slice(prefix.length)}`, entry])
    else next[target] = entry
  }
  for (const [target, entry] of moved) {
    const existing = next[target]
    if (!existing || (entry.state === 'pending' && existing.state !== 'pending')) next[target] = entry
  }
  return next
}
