// Mailbox command entries across a team key move and across several
// in-flight requests (team-pending-feedback D1; review finding F7 and the
// Lead's resolution, note-74ccb30b). When a team's views move from an
// unresolved worktree key to the canonical key, each rendering's store keeps
// either the view it had under the canonical key or the moved one; the
// rendering's observation marks and its per-rendering entry fields (`seen`,
// `atClick`) follow that same choice. A release a rendering earned before the
// move stays (latched into the success's `early`), as does a refusal clear:
// a rekey brings no server data, so it is never an observation. When both
// keys hold an entry for one message, every in-flight request stays: one
// leads (its label shows), the rest wait as `companions`, and the control
// stays locked until each settles or the connection drops.
import {
  MAILBOX_RENDERINGS, observedAt, releasedIn, showsTransition, successOf,
  type MailboxEntry, type MailboxRendering, type MailboxSuccess, type RenderingObservations,
} from './mailboxRenderings'

/** Which side's view each rendering's store kept: the moved one (`from`) or the one already under the new key (`to`). */
export type RekeySources = Record<MailboxRendering, 'from' | 'to'>
type Marks = Partial<Record<MailboxRendering, RenderingObservations>>

/** The renderings whose latest observation since the click showed the action's transition or M gone (D1 early release). */
export function earlyOf(entry: MailboxEntry): MailboxRendering[] {
  return MAILBOX_RENDERINGS.filter(rendering => {
    const seen = entry.seen[rendering]
    return seen !== undefined && showsTransition(rendering, entry.action, seen.state, entry.atClick[rendering] ?? null)
  })
}

/** Latch every release a success has earned under its own side's marks. */
function latch(success: MailboxSuccess, marks: Marks | undefined, messageId: string): MailboxSuccess {
  const earned = MAILBOX_RENDERINGS.filter(rendering =>
    !success.early.includes(rendering) && releasedIn(success, rendering, observedAt(marks?.[rendering], messageId)))
  return earned.length === 0 ? success : { ...success, early: [...success.early, ...earned] }
}

/** One side's entry before the move: its releases latched, its per-rendering fields kept only where that side's data stays. */
function prepare(entry: MailboxEntry, side: 'from' | 'to', sources: RekeySources, marks: Marks | undefined, messageId: string): MailboxEntry {
  const keeps = (rendering: MailboxRendering) => sources[rendering] === side
  const seen = Object.fromEntries(Object.entries(entry.seen).filter(([rendering]) => keeps(rendering as MailboxRendering)))
  const atClick = Object.fromEntries(Object.entries(entry.atClick).filter(([rendering]) => keeps(rendering as MailboxRendering)))
  const current = successOf(entry)
  const early = current ? latch(current, marks, messageId).early : entry.early
  return {
    ...entry, seen, atClick, early,
    held: entry.held.map(success => latch(success, marks, messageId)),
    ...(entry.companions ? { companions: entry.companions.map(each => prepare(each, side, sources, marks, messageId)) } : {}),
  }
}

/** The pending requests an entry carries: itself when pending, then its companions. */
const inFlight = (entry: MailboxEntry): MailboxEntry[] =>
  [...(entry.state === 'pending' ? [{ ...entry, companions: undefined, held: [] }] : []), ...(entry.companions ?? [])]

/**
 * Two entries for one message: an in-flight request leads (else the newer
 * click), every other in-flight request waits as a companion, and every
 * success either side holds stays held, so the merge neither unlocks a
 * pending request nor drops a success some rendering has not released.
 */
export function mergeMailbox(a: MailboxEntry, b: MailboxEntry): MailboxEntry {
  const pending = [...inFlight(a), ...inFlight(b)]
  const lead = pending[0] ?? (a.clickSeq >= b.clickSeq ? a : b)
  const settled = pending.length > 0 ? [a, b] : [lead === a ? b : a]
  const held = [...a.held, ...b.held, ...settled.flatMap(each => {
    const success = successOf(each)
    return success && success.requestId !== lead.requestId ? [success] : []
  })]
  const unique = held.filter((success, index) => success.requestId !== lead.requestId
    && held.findIndex(each => each.requestId === success.requestId) === index)
  const companions = pending.slice(1)
  return { ...lead, held: unique, ...(companions.length > 0 ? { companions } : { companions: undefined }) }
}

/** Move every `mailbox:<from>:` entry and the observation marks to `to`, by each rendering's source. */
export function rekeyMailbox(
  entries: Record<string, MailboxEntry>, observed: Record<string, Marks>, from: string, to: string, sources: RekeySources,
): { moved: Record<string, MailboxEntry>; observed: Record<string, Marks> } {
  const prefixOf = (key: string) => `mailbox:${key}:`
  const ids = new Set<string>()
  for (const target of Object.keys(entries)) {
    for (const key of [from, to]) if (target.startsWith(prefixOf(key))) ids.add(target.slice(prefixOf(key).length))
  }
  const moved: Record<string, MailboxEntry> = {}
  for (const id of ids) {
    const fromEntry = entries[`${prefixOf(from)}${id}`]
    const toEntry = entries[`${prefixOf(to)}${id}`]
    const a = toEntry && prepare(toEntry, 'to', sources, observed[to], id)
    const b = fromEntry && prepare(fromEntry, 'from', sources, observed[from], id)
    moved[`${prefixOf(to)}${id}`] = a && b ? mergeMailbox(a, b) : (a ?? b)!
  }
  const marks: Marks = {}
  for (const rendering of MAILBOX_RENDERINGS) {
    const chosen = observed[sources[rendering] === 'from' ? from : to]?.[rendering]
    if (chosen) marks[rendering] = chosen
  }
  const next = { ...observed }
  delete next[from]
  if (Object.keys(marks).length > 0) next[to] = marks
  else delete next[to]
  return { moved, observed: next }
}

/**
 * Settle one request of a mailbox entry. The lead settles as D1 says; when
 * companions wait, the next one leads (pending) and the settled lead's
 * success is held, its refusal dropped. A companion's success is held; its
 * refusal is dropped while another request is in flight.
 */
export function settleMailbox(entry: MailboxEntry, result: { requestId: string; ok: boolean; error?: string }, seq: number): MailboxEntry {
  const companions = entry.companions ?? []
  if (result.requestId !== entry.requestId) {
    const companion = companions.find(each => each.requestId === result.requestId)
    if (!companion) return entry
    const rest = companions.filter(each => each !== companion)
    const success: MailboxSuccess[] = result.ok
      ? [{ requestId: companion.requestId, action: companion.action, clickSeq: companion.clickSeq, resultSeq: seq, early: earlyOf(companion) }] : []
    return { ...entry, held: [...entry.held, ...success], companions: rest.length > 0 ? rest : undefined }
  }
  if (entry.state !== 'pending') return entry
  const settled: MailboxEntry = result.ok
    ? { ...entry, state: 'done', error: null, resultSeq: seq, early: earlyOf(entry), companions: undefined }
    : { ...entry, state: 'refused', error: result.error ?? null, resultSeq: seq, companions: undefined }
  const [next, ...rest] = companions
  if (!next) return settled
  const success = successOf(settled)
  return { ...next, held: [...entry.held, ...(success ? [success] : [])], companions: rest.length > 0 ? rest : undefined }
}
