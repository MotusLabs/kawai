// Mailbox command records across a team key move (team-pending-feedback D1;
// review findings F7 and F2, the Lead's resolutions note-74ccb30b and
// note-3699a159). When a team's views move from an unresolved worktree key
// to the canonical key, each rendering's store keeps either the view it had
// under the canonical key or the moved one; the rendering's observation
// marks and each record's per-rendering fields (`seen`, `atClick`) follow
// that same choice. A release a rendering earned before the move stays
// (latched into the record's `early`), as does a refusal clear: a rekey
// brings no server data, so it is never an observation. When both keys hold
// records for one message, the moved entry holds them all: every request
// keeps its own record, so each settles, observes and releases on its own.
import {
  MAILBOX_RENDERINGS, observedAt, releasedIn, showsTransition,
  type MailboxEntry, type MailboxRecord, type MailboxRendering, type RenderingObservations,
} from './mailboxRenderings'

/** Which side's view each rendering's store kept: the moved one (`from`) or the one already under the new key (`to`). */
export type RekeySources = Record<MailboxRendering, 'from' | 'to'>
type Marks = Partial<Record<MailboxRendering, RenderingObservations>>

/** The renderings whose latest observation since the click showed the action's transition or M gone (D1 early release). */
export function earlyOf(record: MailboxRecord): MailboxRendering[] {
  return MAILBOX_RENDERINGS.filter(rendering => {
    const seen = record.seen[rendering]
    return seen !== undefined && showsTransition(rendering, record.action, seen.state, record.atClick[rendering] ?? null)
  })
}

/** One side's record before the move: its releases latched, its per-rendering fields kept only where that side's data stays. */
function prepare(record: MailboxRecord, side: 'from' | 'to', sources: RekeySources, marks: Marks | undefined, messageId: string): MailboxRecord {
  const keeps = (rendering: MailboxRendering) => sources[rendering] === side
  const seen = Object.fromEntries(Object.entries(record.seen).filter(([rendering]) => keeps(rendering as MailboxRendering)))
  const atClick = Object.fromEntries(Object.entries(record.atClick).filter(([rendering]) => keeps(rendering as MailboxRendering)))
  const earned = MAILBOX_RENDERINGS.filter(rendering =>
    !record.early.includes(rendering) && releasedIn(record, rendering, observedAt(marks?.[rendering], messageId)))
  return { ...record, seen, atClick, early: [...record.early, ...earned] }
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
    const records = (['to', 'from'] as const).flatMap(side => (entries[`${prefixOf(side === 'to' ? to : from)}${id}`]?.records ?? [])
      .map(record => prepare(record, side, sources, observed[side === 'to' ? to : from], id)))
    moved[`${prefixOf(to)}${id}`] = { kind: 'mailbox', records: records.sort((a, b) => a.click - b.click) }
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
