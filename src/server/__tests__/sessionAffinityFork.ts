// PA1's fork of the immediate pre-decision state (fix-round-session-affinity
// D3/D5, task 3.5): when a routing decision runs for a message that names a
// preferred session, the same router first decides the same message in the
// same state with the preference removed — the message's column cleared, its
// writes inside a SAVEPOINT rolled back, the store's listeners muted, the
// spawn it would make recorded and not made, and the router's, staffing's,
// and harness's in-memory state put back — then the actual decision runs. Each pair is logged with the actual
// decision's admission effects: the spawns it requested, the reservation
// rows it inserted (a temp trigger counts them, rolled back with a fork), and
// every session's archived state before and after.
import type { Database } from 'bun:sqlite'
import type { ChatSessionRecord } from '../db'
import type { RouteResult, RouteView } from '../team/dispatcher'
import type { SessionMailbox } from '../team/sessionMailbox'
import type { SpawnRequest } from '../team/staffing'
import type { TeamMessage } from '../../shared/team'
import type { RouteDecisionLogEntry } from '../../shared/routing'

/** A decision as PA1 compares it: its kind, its member, its spawn's group, worktree, and profile, its hold's end. */
export type ForkDecision =
  | { kind: 'member'; sessionId: string }
  | { kind: 'spawned'; spawn: { groupId: string; projectPath: string; profileId: string | null } | null }
  | { kind: 'hold'; retryAt: number | null }
  | { kind: 'none' }

export interface ForkEntry {
  messageId: string
  preferred: string
  attempt: number
  actual: ForkDecision
  fork: ForkDecision
  /** The actual decision picked or held for the preferred session. */
  forPreferred: boolean
  /** Reservation rows the actual decision inserted into `team_spawns` for this message. */
  reservations: number
  /** Sessions whose archived state the actual decision changed. */
  archivedChanged: string[]
  /** Sessions whose archived state the fork changed (the fork restores none: a change here is a defect it reports). */
  forkArchivedChanged: string[]
  /** The records or reservations changed between the fork and the actual decision: the two did not read one state. */
  interleaved: boolean
}

/** What the fork borrows from the harness. */
export interface ForkHost {
  db: Database
  runtime: () => SessionMailbox
  records: Map<string, ChatSessionRecord>
  /** Non-null while a fork runs: the harness's spawn records the request here and makes nobody. */
  forkSpawns: SpawnRequest[] | null
  spawnCalls: SpawnRequest[]
  /** The harness's lists a fork must not grow. */
  lists: () => unknown[][]
  /** The route decision log the harness keeps. */
  decisions: RouteDecisionLogEntry[]
}

/**
 * Count `team_spawns` inserts on this connection, all or one message's (a temp
 * trigger; a rolled-back fork's inserts roll back with it). Per message,
 * because a pass of a closed runtime may still be spawning for another.
 */
export function installReservationCounter(db: Database): (messageId?: string) => number {
  db.exec('CREATE TEMP TABLE IF NOT EXISTS pa1_reservations (message_id TEXT)')
  db.exec('CREATE TEMP TRIGGER IF NOT EXISTS pa1_reservation_insert AFTER INSERT ON main.team_spawns BEGIN INSERT INTO pa1_reservations VALUES (NEW.message_id); END')
  return messageId => ((messageId === undefined
    ? db.prepare('SELECT COUNT(*) AS n FROM pa1_reservations').get()
    : db.prepare('SELECT COUNT(*) AS n FROM pa1_reservations WHERE message_id = ?').get(messageId)) as { n: number }).n
}

const archivedOf = (records: Map<string, ChatSessionRecord>): Map<string, string | null> =>
  new Map([...records.values()].map(record => [record.sessionId, record.archivedAt ?? null]))

function decisionOf(result: RouteResult, spawns: SpawnRequest[]): ForkDecision {
  if (result.kind === 'member') return { kind: 'member', sessionId: result.sessionId }
  if (result.kind === 'hold') return { kind: 'hold', retryAt: result.retryAt }
  if (result.kind === 'none') return { kind: 'none' }
  const request = spawns.at(-1)
  return { kind: 'spawned', spawn: request === undefined ? null : { groupId: request.groupId, projectPath: request.projectPath, profileId: request.profileId ?? null } }
}

/** Private in-memory state the router and staffing keep between calls; a fork restores it. */
const internals = (runtime: SessionMailbox): Array<Map<unknown, unknown>> => [
  (runtime.router as unknown as { holds: Map<unknown, unknown> }).holds,
  (runtime.router as unknown as { log: Map<unknown, unknown> }).log,
  (runtime.staffing as unknown as { failedAt: Map<unknown, unknown> }).failedAt,
]
/**
 * The store's change listeners (the dispatcher's notify among them): muted
 * while a fork runs, since a fork's rolled-back write (a spawn's
 * reservation) would otherwise request a pass that forks again, without end.
 */
const listenersOf = (runtime: SessionMailbox): Array<Set<unknown>> => [
  (runtime.mailbox.store as unknown as { listeners: Set<unknown> }).listeners,
  (runtime.mailbox.store as unknown as { enqueuedListeners: Set<unknown> }).enqueuedListeners,
]

let forks = 0

/** The decision of `route` for `message` in the present state with its preference removed; nothing it wrote survives. */
async function fork(host: ForkHost, route: (message: TeamMessage, view: RouteView) => Promise<RouteResult>, message: TeamMessage, view: RouteView): Promise<ForkDecision> {
  const savepoint = `pa1_fork_${++forks}`
  const maps = internals(host.runtime()).map(map => ({ map, copy: new Map([...map.entries()].map(([key, value]) => [key, Array.isArray(value) ? [...value] : value])) }))
  const lengths = host.lists().map(list => ({ list, length: list.length }))
  const muted = listenersOf(host.runtime()).map(set => ({ set, copy: [...set] }))
  for (const { set } of muted) set.clear()
  host.forkSpawns = []
  host.db.exec(`SAVEPOINT ${savepoint}`)
  try {
    host.db.prepare('UPDATE team_messages SET preferred_session = NULL WHERE id = ?').run(message.id)
    const result = await route({ ...message, preferredSession: null } as TeamMessage, view)
    return decisionOf(result, host.forkSpawns)
  } finally {
    host.db.exec(`ROLLBACK TO ${savepoint}`)
    host.db.exec(`RELEASE ${savepoint}`)
    host.forkSpawns = null
    for (const { map, copy } of maps) { map.clear(); for (const [key, value] of copy) map.set(key, value) }
    for (const { list, length } of lengths) list.length = length
    for (const { set, copy } of muted) for (const listener of copy) set.add(listener)
  }
}

/**
 * Decide `message` as `route` does, forking first when it names a preferred
 * session, and log the pair to `log`.
 */
export async function forkedRoute(host: ForkHost, route: (message: TeamMessage, view: RouteView) => Promise<RouteResult>,
  message: TeamMessage, view: RouteView, log: ForkEntry[], reservations: (messageId?: string) => number): Promise<RouteResult> {
  const preferred = host.runtime().mailbox.store.get(message.id)?.preferredSession ?? null
  if (preferred === null) return route(message, view)
  const signature = () => JSON.stringify([[...host.records.values()].map(record => [record.sessionId, record.status, record.archivedAt ?? null, record.projectPath]),
    host.db.prepare('SELECT id FROM team_spawns ORDER BY id').all()])
  const before = signature()
  const archivedAtFork = archivedOf(host.records)
  const forked = await fork(host, route, message, view)
  const afterFork = archivedOf(host.records)
  const interleaved = signature() !== before
  const spawnsBefore = host.spawnCalls.length
  const rowsBefore = reservations(message.id)
  const archivedBefore = archivedOf(host.records)
  const decisionsBefore = host.decisions.length
  const result = await route(message, view)
  const actual = decisionOf(result, host.spawnCalls.slice(spawnsBefore))
  // The preference step logs its pick as `preferred session` and its hold as `waiting for preferred session <id>`.
  const logged = host.decisions.slice(decisionsBefore).filter(entry => entry.messageId === message.id)
  const after = archivedOf(host.records)
  const forPreferred = logged.some(entry => entry.reason === 'preferred session' || entry.reason === `waiting for preferred session ${preferred}`)
  log.push({
    messageId: message.id, preferred, attempt: view.attempt, actual, fork: forked, forPreferred,
    reservations: reservations(message.id) - rowsBefore,
    archivedChanged: [...after.keys()].filter(id => archivedBefore.get(id) !== after.get(id) && archivedBefore.has(id)),
    forkArchivedChanged: [...afterFork.keys()].filter(id => archivedAtFork.has(id) && archivedAtFork.get(id) !== afterFork.get(id)),
    interleaved,
  })
  return result
}
