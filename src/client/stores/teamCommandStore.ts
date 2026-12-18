// Team command state for the controls without a store of their own
// (team-pending-feedback D1): one entry per target key, outside any view, so
// it needs no open view and survives unmounts. `begin*` mints the
// correlation id or refuses (null, nothing sent); `settle` matches by that
// id only, and a refusal never replaces `done`. The protocol router feeds it
// every correlated result before any existing consumer, and stamps the
// mailbox observation sequence as each rendering applies data (D1
// "Observations"), recording with each stamp the state the rendering showed
// then. A dropped connection turns `pending` into `idle` (`dropPending`, from
// `releaseStrandedWaits`) and keeps `done`, `refused` and held successes.
//
// Targets: `mailbox:<teamPath>:<messageId>` (Cancel, Retry, Discard, Hand
// off; the release rule lives in `mailboxRenderings.ts`),
// `chat:<sessionId>:<requestId>` (Approve once / Allow, Deny, Submit
// answers) and `hold:<sessionId>:<requestId>` (Wait for me). Chat entries
// are retired when the request leaves the session's pending list (a hold
// entry also when the held event removes the deadline), and an entry begun
// from Today for a session with no transcript when an accepted full
// workspace frame of its own team omits the request.
import { create } from 'zustand'
import type { ChatPendingRequest } from '@shared/chat'
import type { AttentionItem } from '@shared/teamWorkspace'
import { newClientId } from '../utils/clientId'
import { useChatStore } from './chatStore'
import { useTeamWorkspaceDataStore } from './teamWorkspaceDataStore'
import {
  MAILBOX_RENDERINGS, mailboxRowState, offeredActions, heldSuccesses, observedAt, releasedIn, showsTransition, successOf,
  type MailboxAction, type MailboxEntry, type MailboxRendering, type MailboxSuccess, type RenderingObservations,
} from './mailboxRenderings'

export type CommandState = 'idle' | 'pending' | 'done' | 'refused'
export type ChatCommandAction = 'allow' | 'deny' | 'answer' | 'hold'

export interface ChatCommandEntry {
  kind: 'chat' | 'hold'
  requestId: string
  action: ChatCommandAction
  state: CommandState
  error: string | null
  /** Set when Today began it: the team whose workspace frame may retire it. */
  teamPath?: string
}

export type CommandEntry = MailboxEntry | ChatCommandEntry

export const mailboxTarget = (teamPath: string, messageId: string) => `mailbox:${teamPath}:${messageId}`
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
  /** Per team key, per rendering: the last full replacement and per-id pushes. */
  observed: Record<string, Partial<Record<MailboxRendering, RenderingObservations>>>
  beginMailbox: (teamPath: string, messageId: string, action: MailboxAction, rendering: MailboxRendering) => string | null
  beginChat: (sessionId: string, requestId: string, action: Exclude<ChatCommandAction, 'hold'>, todayTeam?: string) => string | null
  beginHold: (sessionId: string, requestId: string) => string | null
  settle: (result: CommandResult) => void
  /** Called by the router after `rendering`'s store applied a frame for `teamPath`. */
  observe: (rendering: MailboxRendering, teamPath: string, observation: Observation) => void
  dropPending: () => void
  /** The session's pending list (an applied transcript) changed: retire entries whose request left it. */
  retireChat: (sessionId: string, pending: readonly ChatPendingRequest[]) => void
  /** An accepted full workspace frame for `teamPath`: retire its Today-begun entries whose request it omits. */
  retireToday: (teamPath: string, attention: readonly AttentionItem[]) => void
  /** The team's views moved to a new key (teamViewMigration): entries and observations follow; existing ones under `to` win. */
  rekey: (from: string, to: string) => void
}

const parseMailboxTarget = (target: string): { teamPath: string; messageId: string } | null => {
  if (!target.startsWith('mailbox:')) return null
  const rest = target.slice('mailbox:'.length)
  const at = rest.lastIndexOf(':')
  return { teamPath: rest.slice(0, at), messageId: rest.slice(at + 1) }
}

const marksOf = (state: TeamCommandState, rendering: MailboxRendering, teamPath: string) => state.observed[teamPath]?.[rendering]

/** Drop held successes every rendering with data for M has released. */
function pruneHeld(state: TeamCommandState, teamPath: string, messageId: string, held: MailboxSuccess[]): MailboxSuccess[] {
  return held.filter(success => MAILBOX_RENDERINGS.some(rendering => mailboxRowState(rendering, teamPath, messageId) !== null
    && !releasedIn(success, rendering, observedAt(marksOf(state, rendering, teamPath), messageId))))
}

/** Record one rendering's observation of M on its entry: the value it showed, and a latched refusal clear. */
function observeEntry(entry: MailboxEntry, rendering: MailboxRendering, seq: number, shown: MailboxEntry['fromState']): MailboxEntry {
  const seen = { ...entry.seen, [rendering]: { seq, state: shown } }
  const clears = entry.state === 'refused' && entry.resultSeq !== null && shown !== entry.fromState && !entry.cleared.includes(rendering)
  return { ...entry, seen, ...(clears ? { cleared: [...entry.cleared, rendering] } : {}) }
}

export const useTeamCommandStore = create<TeamCommandState>((set, get) => ({
  entries: {},
  seq: 0,
  observed: {},
  beginMailbox: (teamPath, messageId, action, rendering) => {
    const state = get()
    const target = mailboxTarget(teamPath, messageId)
    const entry = state.entries[target] as MailboxEntry | undefined
    if (entry?.state === 'pending') return null
    const observed = observedAt(marksOf(state, rendering, teamPath), messageId)
    if (heldSuccesses(entry, rendering, observed).length > 0) return null
    // The send-time guard reads the rendering's data as it is now.
    const current = mailboxRowState(rendering, teamPath, messageId)
    if (!offeredActions(rendering, current).includes(action)) return null
    const success = entry ? successOf(entry) : null
    const held = pruneHeld(state, teamPath, messageId, [...(success ? [success] : []), ...(entry?.held ?? [])])
    const requestId = newClientId()
    const atClick = Object.fromEntries(MAILBOX_RENDERINGS.map(each => [each, mailboxRowState(each, teamPath, messageId)]))
    const next: MailboxEntry = {
      kind: 'mailbox', requestId, action, state: 'pending', error: null, rendering,
      fromState: current, atClick, clickSeq: state.seq, resultSeq: null, seen: {}, early: [], cleared: [], held,
    }
    set({ entries: { ...state.entries, [target]: next } })
    return requestId
  },
  beginChat: (sessionId, requestId, action, todayTeam) =>
    beginChatEntry(set, get, chatTarget(sessionId, requestId), 'chat', action, todayTeam),
  beginHold: (sessionId, requestId) => beginChatEntry(set, get, holdTarget(sessionId, requestId), 'hold', 'hold'),
  settle: result => {
    const state = get()
    const found = Object.entries(state.entries).find(([, entry]) => entry.requestId === result.requestId)
    if (!found) return
    const [target, entry] = found
    if (entry.state !== 'pending') return
    let next: CommandEntry
    if (entry.kind !== 'mailbox') {
      next = result.ok ? { ...entry, state: 'done', error: null } : { ...entry, state: 'refused', error: result.error }
    } else if (result.ok) {
      // Early release: the rendering's latest observation since the click showed the transition or no M.
      const early = MAILBOX_RENDERINGS.filter(rendering => {
        const seen = entry.seen[rendering]
        return seen !== undefined && showsTransition(rendering, entry.action, seen.state, entry.atClick[rendering] ?? null)
      })
      next = { ...entry, state: 'done', error: null, resultSeq: state.seq, early }
    } else {
      next = { ...entry, state: 'refused', error: result.error, resultSeq: state.seq }
    }
    set({ entries: { ...state.entries, [target]: next } })
  },
  observe: (rendering, teamPath, observation) => set(state => {
    const seq = state.seq + 1
    const marks = state.observed[teamPath]?.[rendering] ?? { replacedAt: 0, pushedAt: {} }
    const replaced = 'replaced' in observation
    const updated: RenderingObservations = replaced
      ? { replacedAt: seq, pushedAt: {} }
      : { replacedAt: marks.replacedAt, pushedAt: { ...marks.pushedAt, ...Object.fromEntries(observation.ids.map(id => [id, seq])) } }
    const observed = { ...state.observed, [teamPath]: { ...state.observed[teamPath], [rendering]: updated } }
    let entries = state.entries
    for (const [target, entry] of Object.entries(state.entries)) {
      if (entry.kind !== 'mailbox') continue
      const parsed = parseMailboxTarget(target)!
      if (parsed.teamPath !== teamPath) continue
      if (!replaced && !observation.ids.includes(parsed.messageId)) continue
      if (entries === state.entries) entries = { ...state.entries }
      entries[target] = observeEntry(entry, rendering, seq, mailboxRowState(rendering, teamPath, parsed.messageId))
    }
    return { seq, observed, entries }
  }),
  dropPending: () => set(state => {
    if (!Object.values(state.entries).some(entry => entry.state === 'pending')) return state
    return { entries: Object.fromEntries(Object.entries(state.entries).map(([target, entry]) =>
      [target, entry.state === 'pending' ? { ...entry, state: 'idle' as const } : entry])) }
  }),
  retireChat: (sessionId, pending) => set(state => {
    const live = new Map(pending.map(request => [request.requestId, request]))
    return retire(state, (target, entry) => {
      if (entry.kind === 'chat') return target.startsWith(`chat:${sessionId}:`) && !live.has(target.slice(`chat:${sessionId}:`.length))
      if (entry.kind === 'hold') {
        if (!target.startsWith(`hold:${sessionId}:`)) return false
        const request = live.get(target.slice(`hold:${sessionId}:`.length))
        return !request || request.kind !== 'question' || request.autoAnswer === undefined
      }
      return false
    })
  }),
  rekey: (from, to) => set(state => {
    if (from === to) return state
    const prefix = `mailbox:${from}:`
    const entries: Record<string, CommandEntry> = {}
    for (const [target, entry] of Object.entries(state.entries)) {
      const moved = target.startsWith(prefix) ? mailboxTarget(to, target.slice(prefix.length)) : target
      const next = entry.kind !== 'mailbox' && entry.teamPath === from ? { ...entry, teamPath: to } : entry
      if (moved === target || !(moved in state.entries)) entries[moved] = next
    }
    const observed = { ...state.observed }
    if (observed[from]) {
      if (!observed[to]) observed[to] = observed[from]
      delete observed[from]
    }
    return { entries, observed }
  }),
  retireToday: (teamPath, attention) => set(state => {
    const listed = new Set(attention.flatMap(item => item.detail && 'requestId' in item.detail
      ? [chatTarget(item.detail.sessionId, item.detail.requestId)] : []))
    const transcripts = useChatStore.getState().sessions
    return retire(state, (target, entry) => entry.kind === 'chat' && entry.teamPath === teamPath && !listed.has(target)
      && transcripts[target.split(':')[1] ?? ''] === undefined)
  }),
}))

function retire(state: TeamCommandState, retired: (target: string, entry: CommandEntry) => boolean): Partial<TeamCommandState> | TeamCommandState {
  const gone = Object.entries(state.entries).filter(([target, entry]) => retired(target, entry))
  if (gone.length === 0) return state
  const entries = { ...state.entries }
  for (const [target] of gone) delete entries[target]
  return { entries }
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
  const entry = state.entries[target]
  if (entry?.state === 'pending' || entry?.state === 'done') return null
  const [, sessionId = '', request = ''] = target.split(':')
  if (!chatRequestOffered(sessionId, request, kind, todayTeam)) return null
  const requestId = newClientId()
  const next: ChatCommandEntry = { kind, requestId, action, state: 'pending', error: null, ...(todayTeam ? { teamPath: todayTeam } : {}) }
  set({ entries: { ...state.entries, [target]: next } })
  return requestId
}

/**
 * The send-time guard for chat requests (I1): the data the control renders
 * from must still offer the request now, not when a handler was captured. A
 * session with a transcript must list it as pending (a hold also needs its
 * auto-answer deadline); without one, a Today-begun request must be in its
 * team's accepted workspace attention. Anything else sends nothing.
 */
function chatRequestOffered(sessionId: string, requestId: string, kind: 'chat' | 'hold', todayTeam?: string): boolean {
  const transcript = useChatStore.getState().sessions[sessionId]
  if (transcript) {
    const request = transcript.pendingRequests.find(each => each.requestId === requestId)
    return request !== undefined && (kind === 'chat' || (request.kind === 'question' && request.autoAnswer !== undefined))
  }
  if (!todayTeam || kind === 'hold') return false
  const attention = useTeamWorkspaceDataStore.getState().views[todayTeam]?.snapshot?.attention ?? []
  return attention.some(item => item.detail !== undefined && 'requestId' in item.detail
    && item.detail.sessionId === sessionId && item.detail.requestId === requestId)
}

/** A chat or hold control's button state: only the action that sent shows its label. */
export const chatButtonState = (entry: CommandEntry | undefined, action: ChatCommandAction): 'idle' | 'pending' | 'done' =>
  entry && entry.action === action && (entry.state === 'pending' || entry.state === 'done') ? entry.state : 'idle'

/** Every control sharing the target is disabled while it is pending or done. */
export const commandLocked = (entry: CommandEntry | undefined): boolean => entry?.state === 'pending' || entry?.state === 'done'

/** The refusal to show inline, if the entry holds one. */
export const commandRefusal = (entry: CommandEntry | undefined): string | null => entry?.state === 'refused' ? entry.error : null
