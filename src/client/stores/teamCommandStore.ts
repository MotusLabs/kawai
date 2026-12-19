// Team command state for the controls without a store of their own
// (team-pending-feedback D1): one entry per target key, outside any view, so
// it needs no open view and survives unmounts. `begin*` mints the
// correlation id or refuses (null, nothing sent); `settle` matches by that
// id only, and a refusal never replaces `done`. The protocol router feeds it
// every correlated result before any existing consumer, and stamps the
// mailbox observation sequence as each rendering applies data (D1
// "Observations"), recording with each stamp the state the rendering showed
// then. A dropped connection turns `pending` into `idle` (`dropPending`, from
// `releaseStrandedWaits`) and keeps `done` and `refused`.
//
// Targets: `mailbox:<teamPath>:<messageId>` (Cancel, Retry, Discard, Hand
// off): one record per request (F2), each observation, result, drop and key
// move applied to every live record through one path; the release rule and
// the pure view live in `mailboxRenderings.ts`. A success record retires
// once every rendering has released it (a rendering without data never
// has), a refused or idle one when a newer click begins on the target.
// `chat:<sessionId>:<requestId>` (Approve once / Allow, Deny, Submit
// answers) and `hold:<sessionId>:<requestId>` (Wait for me). Each chat
// control reads its own rendering's data: the chat pane the session's
// transcript, Today its accepted full workspace frame (a cached or detached
// transcript never decides for Today). The chat pane and Today share one
// `chat:` entry, so no surface's data unlocks the other: a pending entry
// leaves only by its result or `dropPending`, and a settled (or released)
// one retires once the request has left every loaded list, the session's
// transcript if present and every accepted Today snapshot (F6). A hold entry
// retires when the transcript's held event removes the deadline (QC2).
// `bind:<teamPath>:<role>` (the role Bind picker) needs no plan view, so it
// works in the Plans list's conversation. A committed bind retires its entry
// (the bindings snapshot shows the new binding); a refusal stays on it, under
// the picker, until the next pick; a dropped connection deletes a pending
// one.
// `rework:<teamPath>:<taskId>` (ReworkControl Send, D5): one record per
// request with its `commandId` and payload (`reworkCommand.ts`), so a Send unmounted
// while pending still settles on its result.
// A team key move takes the mailbox, rework and bind entries along (`mailboxRekey.ts`, `reworkCommand.ts`).
import { create } from 'zustand'
import type { ChatPendingRequest } from '@shared/chat'
import type { PlanWorkspaceRole } from '@shared/planWorkspace'
import { newClientId } from '../utils/clientId'
import { useChatStore } from './chatStore'
import { useTeamWorkspaceDataStore } from './teamWorkspaceDataStore'
import {
  MAILBOX_RENDERINGS, mailboxRowState, offeredActions, heldSuccesses, observedAt, releasedIn,
  type MailboxAction, type MailboxEntry, type MailboxRecord, type MailboxRendering, type RenderingObservations,
} from './mailboxRenderings'
import { earlyOf, rekeyMailbox, type RekeySources } from './mailboxRekey'
import {
  dropRework, nextReworkEntry, rekeyRework, retireReworkDoneRecords, reworkPending, reworkTarget, settleRework,
  type ReworkCommandEntry, type ReworkPayload,
} from './reworkCommand'

export type CommandState = 'idle' | 'pending' | 'done' | 'refused'
export type ChatCommandAction = 'allow' | 'deny' | 'answer' | 'hold'

export interface ChatCommandEntry {
  kind: 'chat' | 'hold'
  requestId: string
  action: ChatCommandAction
  state: CommandState
  error: string | null
}

/** The role Bind picker's wait (D1): one entry per team and role. */
export interface BindCommandEntry {
  kind: 'bind'
  requestId: string
  state: CommandState
  error: string | null
}

export type CommandEntry = MailboxEntry | ChatCommandEntry | BindCommandEntry | ReworkCommandEntry

export const mailboxTarget = (teamPath: string, messageId: string) => `mailbox:${teamPath}:${messageId}`
export const bindTarget = (teamPath: string, role: PlanWorkspaceRole) => `bind:${teamPath}:${role}`
export const chatTarget = (sessionId: string, requestId: string) => `chat:${sessionId}:${requestId}`
export const holdTarget = (sessionId: string, requestId: string) => `hold:${sessionId}:${requestId}`

/** A correlated result, reduced to what settles an entry. */
export type CommandResult = { requestId: string; ok: true } | { requestId: string; ok: false; error: string }

/** Which messages a rendering's applied frame covers: all of its data, or exactly these ids. */
export type Observation = { replaced: true } | { ids: readonly string[] }

interface TeamCommandState {
  entries: Record<string, CommandEntry>
  /** The global observation sequence (D1). */
  seq: number
  /** The strict click counter, across every team key (F2): orders labels and refusals. */
  clicks: number
  /** Per team key, per rendering: the last full replacement and per-id pushes. */
  observed: Record<string, Partial<Record<MailboxRendering, RenderingObservations>>>
  beginMailbox: (teamPath: string, messageId: string, action: MailboxAction, rendering: MailboxRendering) => string | null
  beginChat: (sessionId: string, requestId: string, action: Exclude<ChatCommandAction, 'hold'>, todayTeam?: string) => string | null
  beginHold: (sessionId: string, requestId: string) => string | null
  /** Begin a bind of `role`: mints the correlation id, or refuses (null) while one for the role is in flight. */
  beginBind: (teamPath: string, role: PlanWorkspaceRole) => string | null
  /** ReworkControl's Send: the request and replay ids to send, or null while any of its requests is pending. */
  beginRework: (teamPath: string, payload: ReworkPayload) => { requestId: string; commandId: string } | null
  /** The human typed a new non-empty note: the Send entry's `done` records retire (D1 "Rework Send"). */
  retireReworkDone: (teamPath: string, taskId: string) => void
  settle: (result: CommandResult) => void
  /** Called by the router after `rendering`'s store applied a frame for `teamPath`. */
  observe: (rendering: MailboxRendering, teamPath: string, observation: Observation) => void
  dropPending: () => void
  /** The session's pending list (an applied transcript) changed: retire entries whose request left it. */
  retireChat: (sessionId: string, pending: readonly ChatPendingRequest[]) => void
  /** An accepted full workspace frame: retire settled chat entries whose request no loaded list lists. */
  retireToday: () => void
  /**
   * The team's views moved to a new key (teamViewMigration), each
   * rendering's store keeping the view `sources` names: entries and
   * observations follow (`rekeyMailbox`), and so does each `rework:` entry (`reworkCommand.ts`)
   * and each `bind:` entry.
   */
  rekey: (from: string, to: string, sources: RekeySources) => void
}

const parseMailboxTarget = (target: string): { teamPath: string; messageId: string } | null => {
  if (!target.startsWith('mailbox:')) return null
  const rest = target.slice('mailbox:'.length)
  const at = rest.lastIndexOf(':')
  return { teamPath: rest.slice(0, at), messageId: rest.slice(at + 1) }
}

const marksOf = (state: TeamCommandState, rendering: MailboxRendering, teamPath: string) => state.observed[teamPath]?.[rendering]

/** A success every rendering has released retires; a rendering without observations never has. */
const retiredSuccess = (observed: TeamCommandState['observed'], teamPath: string, messageId: string) => (record: MailboxRecord) =>
  record.state === 'done' && MAILBOX_RENDERINGS.every(rendering =>
    releasedIn(record, rendering, observedAt(observed[teamPath]?.[rendering], messageId)))

/** Record one rendering's observation of M on a record: the value it showed, and a latched refusal clear. */
function observeRecord(record: MailboxRecord, rendering: MailboxRendering, seq: number, shown: MailboxRecord['fromState']): MailboxRecord {
  const seen = { ...record.seen, [rendering]: { seq, state: shown } }
  const clears = record.state === 'refused' && record.resultSeq !== null && shown !== record.fromState && !record.cleared.includes(rendering)
  return { ...record, seen, ...(clears ? { cleared: [...record.cleared, rendering] } : {}) }
}

/** Settle the record `result` names; a record that is not pending ignores it (a refusal never replaces `done`). */
function settleRecord(record: MailboxRecord, result: CommandResult, seq: number): MailboxRecord {
  if (record.requestId !== result.requestId || record.state !== 'pending') return record
  return result.ok
    ? { ...record, state: 'done', error: null, resultSeq: seq, early: earlyOf(record) }
    : { ...record, state: 'refused', error: result.error, resultSeq: seq }
}

/** Apply `update` to every record of every mailbox entry (`only`: those targets), keeping untouched entries identical. */
function mapRecords(entries: Record<string, CommandEntry>, update: (record: MailboxRecord, target: string) => MailboxRecord,
  only?: (target: string) => boolean): Record<string, CommandEntry> {
  let next = entries
  for (const [target, entry] of Object.entries(entries)) {
    if (entry.kind !== 'mailbox' || (only && !only(target))) continue
    const records = entry.records.map(record => update(record, target))
    if (records.every((record, index) => record === entry.records[index])) continue
    if (next === entries) next = { ...entries }
    next[target] = { ...entry, records }
  }
  return next
}

const isPending = (entry: CommandEntry): boolean =>
  entry.kind === 'mailbox' ? entry.records.some(record => record.state === 'pending')
    : entry.kind === 'rework' ? reworkPending(entry) : entry.state === 'pending'

export const useTeamCommandStore = create<TeamCommandState>((set, get) => ({
  entries: {},
  seq: 0,
  clicks: 0,
  observed: {},
  beginMailbox: (teamPath, messageId, action, rendering) => {
    const state = get()
    const target = mailboxTarget(teamPath, messageId)
    const entry = state.entries[target] as MailboxEntry | undefined
    if (entry?.records.some(record => record.state === 'pending')) return null
    const observed = observedAt(marksOf(state, rendering, teamPath), messageId)
    if (heldSuccesses(entry, rendering, observed).length > 0) return null
    // The send-time guard reads the rendering's data as it is now.
    const current = mailboxRowState(rendering, teamPath, messageId)
    if (!offeredActions(rendering, current).includes(action)) return null
    // A newer click retires refused and idle records and every success all four renderings released.
    const retired = retiredSuccess(state.observed, teamPath, messageId)
    const kept = (entry?.records ?? []).filter(record => record.state === 'done' && !retired(record))
    const requestId = newClientId()
    const atClick = Object.fromEntries(MAILBOX_RENDERINGS.map(each => [each, mailboxRowState(each, teamPath, messageId)]))
    const clicks = state.clicks + 1
    const record: MailboxRecord = {
      requestId, action, state: 'pending', error: null, rendering, fromState: current, atClick,
      click: clicks, clickSeq: state.seq, resultSeq: null, seen: {}, early: [], cleared: [],
    }
    set({ clicks, entries: { ...state.entries, [target]: { kind: 'mailbox', records: [...kept, record] } } })
    return requestId
  },
  beginChat: (sessionId, requestId, action, todayTeam) =>
    beginChatEntry(set, get, chatTarget(sessionId, requestId), 'chat', action, todayTeam),
  beginHold: (sessionId, requestId) => beginChatEntry(set, get, holdTarget(sessionId, requestId), 'hold', 'hold'),
  beginBind: (teamPath, role) => {
    const state = get()
    const target = bindTarget(teamPath, role)
    const entry = state.entries[target]
    // The pick in flight owns the target: a second one, or a stale captured handler, sends nothing.
    if (entry?.kind === 'bind' && entry.state === 'pending') return null
    const requestId = newClientId()
    set({ entries: { ...state.entries, [target]: { kind: 'bind', requestId, state: 'pending', error: null } } })
    return requestId
  },
  beginRework: (teamPath, payload) => {
    const state = get()
    const target = reworkTarget(teamPath, payload.taskId)
    const next = nextReworkEntry(state.entries[target] as ReworkCommandEntry | undefined, payload, newClientId)
    if (!next) return null
    set({ entries: { ...state.entries, [target]: next } })
    const { requestId, commandId } = next.records.at(-1)!
    return { requestId, commandId }
  },
  retireReworkDone: (teamPath, taskId) => set(state => {
    const target = reworkTarget(teamPath, taskId)
    const entry = state.entries[target]
    if (entry?.kind !== 'rework') return state
    const next = retireReworkDoneRecords(entry)
    if (next === entry) return state
    const entries = { ...state.entries }
    if (next) entries[target] = next
    else delete entries[target]
    return { entries }
  }),
  settle: result => {
    const state = get()
    const found = Object.entries(state.entries).find(([, entry]) => entry.kind === 'mailbox' || entry.kind === 'rework'
      ? entry.records.some(record => record.requestId === result.requestId) : entry.requestId === result.requestId)
    if (!found) return
    const [target, entry] = found
    if (entry.kind === 'mailbox') {
      set({ entries: mapRecords(state.entries, record => settleRecord(record, result, state.seq), each => each === target) })
      return
    }
    if (entry.kind === 'rework') {
      const next = settleRework(entry, result.requestId, result.ok ? null : result.error)
      if (next && next !== entry) set({ entries: { ...state.entries, [target]: next } })
      return
    }
    if (entry.state !== 'pending') return
    // A committed bind retires its entry: the bindings snapshot shows the new binding (D1 "Bind").
    if (entry.kind === 'bind' && result.ok) {
      const entries = { ...state.entries }
      delete entries[target]
      set({ entries })
      return
    }
    const next: CommandEntry = result.ok ? { ...entry, state: 'done', error: null } : { ...entry, state: 'refused', error: result.error }
    set(retireUnlisted({ ...state, entries: { ...state.entries, [target]: next } }))
  },
  observe: (rendering, teamPath, observation) => set(state => {
    const seq = state.seq + 1
    const marks = state.observed[teamPath]?.[rendering] ?? { replacedAt: 0, pushedAt: {} }
    const replaced = 'replaced' in observation
    const updated: RenderingObservations = replaced
      ? { replacedAt: seq, pushedAt: {} }
      : { replacedAt: marks.replacedAt, pushedAt: { ...marks.pushedAt, ...Object.fromEntries(observation.ids.map(id => [id, seq])) } }
    const observed = { ...state.observed, [teamPath]: { ...state.observed[teamPath], [rendering]: updated } }
    const covered = (target: string) => {
      const parsed = parseMailboxTarget(target)
      return parsed !== null && parsed.teamPath === teamPath && (replaced || observation.ids.includes(parsed.messageId))
    }
    const shown = new Map<string, MailboxRecord['fromState']>()
    const shownFor = (target: string) => {
      if (!shown.has(target)) shown.set(target, mailboxRowState(rendering, teamPath, parseMailboxTarget(target)!.messageId))
      return shown.get(target)!
    }
    const entries = mapRecords(state.entries, (record, target) => observeRecord(record, rendering, seq, shownFor(target)), covered)
    return { seq, observed, entries }
  }),
  dropPending: () => set(state => {
    if (!Object.values(state.entries).some(isPending)) return state
    // Every in-flight request is stranded alike: each mailbox record, and
    // each chat entry. A pending bind keeps nothing a retry could use (a
    // fresh id per click), so its entry goes.
    const entries = mapRecords(state.entries, record => record.state === 'pending' ? { ...record, state: 'idle' } : record)
    const kept: Array<[string, CommandEntry]> = Object.entries(entries).flatMap(([target, entry]): Array<[string, CommandEntry]> => {
      if (entry.kind === 'bind') return entry.state === 'pending' ? [] : [[target, entry]]
      if (entry.kind === 'rework') return [[target, dropRework(entry)]]
      return [[target, entry.kind !== 'mailbox' && entry.state === 'pending' ? { ...entry, state: 'idle' as const } : entry]]
    })
    return retireUnlisted({ ...state, entries: Object.fromEntries(kept) })
  }),
  retireChat: (sessionId, pending) => set(state => {
    const live = new Map(pending.map(request => [request.requestId, request]))
    return retireUnlisted(retire(state, (target, entry) => {
      if (entry.kind === 'hold') {
        if (!target.startsWith(`hold:${sessionId}:`)) return false
        const request = live.get(target.slice(`hold:${sessionId}:`.length))
        return !request || request.kind !== 'question' || request.autoAnswer === undefined
      }
      return false
    }))
  }),
  rekey: (from, to, sources) => set(state => {
    if (from === to) return state
    const entries: Record<string, CommandEntry> = {}
    const mailbox: Record<string, MailboxEntry> = {}
    const bind: Record<string, BindCommandEntry> = {}
    for (const [target, entry] of Object.entries(state.entries)) {
      if (entry.kind === 'mailbox' && (target.startsWith(`mailbox:${from}:`) || target.startsWith(`mailbox:${to}:`))) mailbox[target] = entry
      else if (entry.kind === 'bind' && (target.startsWith(`bind:${from}:`) || target.startsWith(`bind:${to}:`))) bind[target] = entry
      else entries[target] = entry
    }
    const { moved, observed } = rekeyMailbox(mailbox, state.observed, from, to, sources)
    return { entries: { ...rekeyRework({ ...entries, ...moved }, from, to), ...rekeyBind(bind, from, to) }, observed }
  }),
  retireToday: () => set(state => retireUnlisted(state)),
}))

/**
 * Move every `bind:<from>:<role>` entry to `to`. A role with an entry under
 * both keys keeps one: a pick in flight (the key already under `to` first),
 * else the entry already under `to`, else the moved one. Both keys name one
 * team, so the kept entry is what its picker reads after the move.
 */
function rekeyBind(entries: Record<string, BindCommandEntry>, from: string, to: string): Record<string, BindCommandEntry> {
  const prefixOf = (key: string) => `bind:${key}:`
  const moved: Record<string, BindCommandEntry> = {}
  const roles = new Set<string>()
  for (const target of Object.keys(entries)) {
    for (const key of [from, to]) if (target.startsWith(prefixOf(key))) roles.add(target.slice(prefixOf(key).length))
  }
  for (const role of roles) {
    const canonical = entries[`${prefixOf(to)}${role}`]
    const incoming = entries[`${prefixOf(from)}${role}`]
    const pending = (entry: BindCommandEntry | undefined): boolean => entry?.state === 'pending'
    const kept = pending(canonical) ? canonical : pending(incoming) ? incoming : canonical ?? incoming
    if (kept) moved[`${prefixOf(to)}${role}`] = kept
  }
  return moved
}

function retire(state: TeamCommandState, retired: (target: string, entry: CommandEntry) => boolean): TeamCommandState {
  const gone = Object.entries(state.entries).filter(([target, entry]) => retired(target, entry))
  if (gone.length === 0) return state
  const entries = { ...state.entries }
  for (const [target] of gone) delete entries[target]
  return { ...state, entries }
}

/**
 * F6: a chat entry that is not pending retires once no loaded list lists its
 * request: the session's transcript when present, and every Today view with
 * an accepted snapshot. A list that is not loaded renders nothing and keeps
 * nothing.
 */
function retireUnlisted(state: TeamCommandState): TeamCommandState {
  const sessions = useChatStore.getState().sessions
  const views = Object.values(useTeamWorkspaceDataStore.getState().views)
  return retire(state, (target, entry) => {
    if (entry.kind !== 'chat' || entry.state === 'pending') return false
    const [, sessionId = '', requestId = ''] = target.split(':')
    if (sessions[sessionId]?.pendingRequests.some(each => each.requestId === requestId)) return false
    return !views.some(view => view.snapshot?.attention.some(item => item.detail !== undefined && 'requestId' in item.detail
      && item.detail.sessionId === sessionId && item.detail.requestId === requestId))
  })
}

function beginChatEntry(
  set: (partial: Partial<TeamCommandState>) => void,
  get: () => TeamCommandState,
  target: string,
  kind: 'chat' | 'hold',
  action: ChatCommandAction,
  todayTeam?: string,
): string | null {
  const state = get()
  const entry = state.entries[target] as ChatCommandEntry | undefined
  if (entry?.state === 'pending' || entry?.state === 'done') return null
  const [, sessionId = '', request = ''] = target.split(':')
  if (!chatRequestOffered(sessionId, request, kind, todayTeam)) return null
  const requestId = newClientId()
  const next: ChatCommandEntry = { kind, requestId, action, state: 'pending', error: null }
  set({ entries: { ...state.entries, [target]: next } })
  return requestId
}

/**
 * The send-time guard for chat requests (I1): the data the calling control
 * renders from must still offer the request now, not when a handler was
 * captured. Today's controls read only their team's accepted workspace
 * attention; the chat pane reads the session's transcript, which must list
 * the request as pending (a hold also needs its auto-answer deadline).
 * Anything else sends nothing.
 */
function chatRequestOffered(sessionId: string, requestId: string, kind: 'chat' | 'hold', todayTeam?: string): boolean {
  if (todayTeam === undefined) {
    const request = useChatStore.getState().sessions[sessionId]?.pendingRequests.find(each => each.requestId === requestId)
    return request !== undefined && (kind === 'chat' || (request.kind === 'question' && request.autoAnswer !== undefined))
  }
  if (kind === 'hold') return false
  const attention = useTeamWorkspaceDataStore.getState().views[todayTeam]?.snapshot?.attention ?? []
  return attention.some(item => item.detail !== undefined && 'requestId' in item.detail
    && item.detail.sessionId === sessionId && item.detail.requestId === requestId)
}

/** A chat or hold control's button state: only the action that sent shows its label. */
export const chatButtonState = (entry: CommandEntry | undefined, action: ChatCommandAction): 'idle' | 'pending' | 'done' =>
  entry && (entry.kind === 'chat' || entry.kind === 'hold') && entry.action === action && (entry.state === 'pending' || entry.state === 'done') ? entry.state : 'idle'

/** Every control sharing the target is disabled while it is pending or done. */
export const commandLocked = (entry: CommandEntry | undefined): boolean =>
  entry !== undefined && (entry.kind === 'chat' || entry.kind === 'hold') && (entry.state === 'pending' || entry.state === 'done')

/** The refusal to show inline, if the entry holds one. */
export const commandRefusal = (entry: CommandEntry | undefined): string | null =>
  entry !== undefined && (entry.kind === 'chat' || entry.kind === 'hold' || entry.kind === 'bind') && entry.state === 'refused' ? entry.error : null
