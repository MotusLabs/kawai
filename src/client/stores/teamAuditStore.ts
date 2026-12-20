// Per-team Audit views (execution-safety-recovery D9): the current page
// (rows newest first, the range's counts, the Load-more cursor, the backup
// status footer), the filters, the selected call, in-flight requests, and
// the acknowledge dialog's command id. Server pages are authoritative:
// a `team-audit-changed` push marks the view stale and the host re-requests
// its first page (replace semantics), so no delta merge exists here. A page
// reply whose request id this view no longer waits for is dropped: a new
// first page stops waiting for every page and more before it, so a stale
// more never appends to the page that superseded it. The acknowledge dialog mints
// its command id when it opens and keeps it while the payload is unchanged,
// so a resend after a lost result replays on the server (D10); success
// retires it, a refusal marks it so the same command is not re-sent. While
// an acknowledge waits, the dialog that sent it alone shows it
// (`acknowledgePending`, team-pending-feedback D8).
// An acknowledge's guard lives here, not in its dialog (team-pending-feedback
// D1): it survives a team-key move until its own result, or a dropped
// connection releases it (`dropPending`, in every view, mounted or not; the
// armed command stays so a resend replays). A move onto a view already under
// the new key (`rekey`) keeps the dialog bound to the request it sent. The
// acknowledges still owed under the key that moved stay owed, each until its
// own result, and the Audit tab shown before the move decides which view
// wins: the moved view's, on screen and owing an acknowledge → its page,
// filters, selection and dialog win, and the other view's acknowledges wait
// on without a dialog; otherwise the view already under the new key keeps
// its page, filters and dialog, as before. A result settles the request it
// names alone: the dialog's own as before; another's without touching any
// dialog, its refusal shown on the view.
import { create } from 'zustand'
import type { ServerMessage } from '@shared/types'
import type { OutboundAuditBackups, OutboundAuditCounts, OutboundAuditFilters, OutboundAuditRow } from '@shared/outbound'
import { newClientId } from '../utils/clientId'

export type AuditAction = 'page' | 'more' | 'acknowledge'

/** The acknowledge dialog's armed command id and the payload last sent with it. */
export interface ArmedAuditCommand {
  commandId: string
  payload: string | null
  /** The server refused it; only reopening the dialog (a new command) can try again. */
  refused?: boolean
}

export interface AuditView {
  open: boolean
  loading: boolean
  /** null until the first page. */
  rows: OutboundAuditRow[] | null
  counts: OutboundAuditCounts | null
  cursor: string | null
  /** The backup status footer's facts, from the latest page. */
  backups: OutboundAuditBackups | null
  loadingMore: boolean
  filters: OutboundAuditFilters
  /** The URL's selected call id. */
  selected: string | null
  /** Requests awaiting their reply, by request id. */
  pending: Record<string, AuditAction>
  /** Bumped on every team-audit-changed; the host re-requests the first page. */
  changed: number
  /** Bumped by setFilters: the owner's own edit is a request of its own. */
  filtersEpoch: number
  /** A page-level notice (an unknown or other-team call id in the URL), until the next request. */
  notice: string | null
  error: string | null
  /** The acknowledge dialog's armed command (single slot). */
  command: ArmedAuditCommand | null
  commandRequest: string | null
}

export const closedAuditView = (): AuditView => ({
  open: false, loading: false, rows: null, counts: null, cursor: null, backups: null, loadingMore: false,
  filters: {}, selected: null, pending: {}, changed: 0, filtersEpoch: 0, notice: null, error: null, command: null, commandRequest: null,
})

interface AuditState {
  views: Record<string, AuditView>
  open: (teamKey: string) => void
  close: (teamKey: string) => void
  /**
   * Move a view to the chat's new team key. Onto a view already under the new key, the
   * acknowledges still owed come along; with `movedShown` (the moved view's Audit tab was on
   * screen before the key was rewritten) and one owed, the moved view wins instead.
   */
  rekey: (from: string, to: string, movedShown?: boolean) => void
  select: (teamKey: string, callId: string | null) => void
  setFilters: (teamKey: string, filters: OutboundAuditFilters) => void
  /** The dialog opened: mint its command id (a reopened dialog is a new command). */
  arm: (teamKey: string) => void
  disarm: (teamKey: string) => void
  /** The command id to send with `payload`: the armed one unless the payload changed. */
  command: (teamKey: string, payload: string, requestId: string) => string
  begin: (teamKey: string, requestId: string, action: AuditAction) => void
  /** The connection came back: results of pending requests are lost, so stop waiting. */
  reconnected: (teamKey: string) => void
  /** The connection dropped (releaseStrandedWaits): every view stops waiting, mounted or not. */
  dropPending: () => void
  applyPage: (message: Extract<ServerMessage, { type: 'team-audit-page' }>) => void
  applyChanged: (message: Extract<ServerMessage, { type: 'team-audit-changed' }>) => void
  applyResult: (message: Extract<ServerMessage, { type: 'team-audit-result' }>) => void
}

const update = (state: AuditState, teamKey: string, patch: Partial<AuditView>) => {
  const view = state.views[teamKey]
  if (!view?.open) return state
  return { views: { ...state.views, [teamKey]: { ...view, ...patch } } }
}

/** The call an acknowledge payload names (`TeamAuditView` serializes `{ callId, note }`); null when it names none. */
const acknowledgedCall = (payload: string | null | undefined): string | null => {
  if (payload === null || payload === undefined) return null
  try {
    const callId = (JSON.parse(payload) as { callId?: unknown }).callId
    return typeof callId === 'string' ? callId : null
  } catch {
    return null
  }
}

/** After a lost connection: no request is waited for, the more spinner is gone, and a view without a page loads again. */
const released = (view: AuditView): Pick<AuditView, 'pending' | 'loadingMore'> & { loading?: boolean } => ({
  pending: {}, loadingMore: false, ...(view.rows === null ? { loading: true } : {}),
})

/** The acknowledges a view still owes, by request id: the only requests a team-key move carries between views. */
const owedAcknowledges = (view: AuditView): Record<string, AuditAction> =>
  Object.fromEntries(Object.entries(view.pending).filter(([, kind]) => kind === 'acknowledge'))

/**
 * True while an acknowledge this view sent still waits for its result. With
 * `callId`, only when it is the one that row's dialog sent: the other rows'
 * openers and dialogs disable, but never read its label (team-pending-feedback D8).
 */
export function acknowledgePending(view: AuditView | undefined, callId?: string): boolean {
  if (!view) return false
  // Any acknowledge this view owes locks the controls, one another team key's dialog sent too.
  if (!Object.values(view.pending).includes('acknowledge')) return false
  if (callId === undefined) return true
  const request = view.commandRequest
  return request !== null && view.pending[request] === 'acknowledge' && acknowledgedCall(view.command?.payload) === callId
}

export const useTeamAuditStore = create<AuditState>(set => ({
  views: {},
  open: teamKey => set(state => {
    const view = state.views[teamKey] ?? closedAuditView()
    return { views: { ...state.views, [teamKey]: { ...view, open: true, loading: view.rows === null } } }
  }),
  close: teamKey => set(state => {
    const views = { ...state.views }
    delete views[teamKey]
    return { views }
  }),
  rekey: (from, to, movedShown = false) => set(state => {
    const moved = state.views[from]
    if (!moved || from === to) return state
    const views = { ...state.views }
    delete views[from]
    const kept = views[to]
    // No view under the new key: this one moves whole.
    if (!kept) {
      views[to] = moved
      return { views }
    }
    const owed = owedAcknowledges(moved)
    if (Object.keys(owed).length === 0) return { views }
    // The Audit tab on screen before the move was the moved view's, and its dialog waits: that
    // view wins, with the page, filters, selection and request its dialog has. The existing
    // view's own acknowledges stay owed without a dialog: a result for one closes nothing, and
    // its refusal is the view's alert.
    if (movedShown) {
      views[to] = { ...moved, pending: { ...moved.pending, ...owedAcknowledges(kept) } }
      return { views }
    }
    // Otherwise the existing view keeps its page and filters; the acknowledges still owed under
    // the moved key stay owed, each until its own result (team-pending-feedback D1). The Audit
    // tab shown before the move was the existing view's, so its dialog is the mounted one: its
    // slot stays, and the moved view's acknowledge waits on without a dialog.
    views[to] = { ...kept, pending: { ...kept.pending, ...owed } }
    return { views }
  }),
  select: (teamKey, callId) => set(state => update(state, teamKey, {
    selected: callId,
    // Leaving the call id in the URL returns to the default view: the
    // group's filters came from that call, so they go with it.
    ...(callId === null ? { filters: {} } : {}),
  })),
  setFilters: (teamKey, filters) => set(state => update(state, teamKey, {
    filters,
    // The owner's own filter edit leaves the call selection (N1): the group
    // view came from that call, and Apply supersedes it.
    selected: null,
    filtersEpoch: (state.views[teamKey]?.filtersEpoch ?? 0) + 1,
    rows: null, counts: null, cursor: null, loading: true, error: null,
  })),
  arm: teamKey => set(state => update(state, teamKey, {
    command: { commandId: newClientId(), payload: null }, error: null,
  })),
  disarm: teamKey => set(state => update(state, teamKey, { command: null })),
  command: (teamKey, payload, requestId) => {
    let commandId: string = newClientId()
    set(state => {
      const view = state.views[teamKey]
      if (!view?.open) return state
      const armed = view.command
      if (armed && (armed.payload === null || armed.payload === payload)) commandId = armed.commandId
      return update(state, teamKey, {
        command: { commandId, payload }, commandRequest: requestId,
      })
    })
    return commandId
  },
  begin: (teamKey, requestId, action) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    // A new first page supersedes every page or more in flight: their
    // replies land nowhere (no longer pending). Acknowledge requests are
    // independent of paging and survive it.
    const surviving = Object.fromEntries(Object.entries(view.pending).filter(([, kind]) => kind === 'acknowledge'))
    const pending = action === 'page'
      ? { ...surviving, [requestId]: action }
      : { ...view.pending, [requestId]: action }
    return update(state, teamKey, {
      pending,
      ...(action === 'page' ? { loading: true, error: null, notice: null } : {}),
      ...(action === 'more' ? { loadingMore: true } : {}),
      ...(action === 'acknowledge' ? { error: null } : {}),
    })
  }),
  reconnected: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view?.open || Object.keys(view.pending).length === 0) return state
    return update(state, teamKey, released(view))
  }),
  dropPending: () => set(state => {
    const waiting = Object.keys(state.views).filter(teamKey => Object.keys(state.views[teamKey]!.pending).length > 0)
    if (waiting.length === 0) return state
    const views = { ...state.views }
    for (const teamKey of waiting) views[teamKey] = { ...views[teamKey]!, ...released(views[teamKey]!) }
    return { views }
  }),
  applyPage: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open) return state
    const action = view.pending[message.requestId]
    if (action === undefined) return state
    const pending = { ...view.pending }
    delete pending[message.requestId]
    if (action === 'more') {
      const rows = view.rows === null ? message.page.rows : [...view.rows, ...message.page.rows]
      return update(state, message.teamPath, {
        pending, rows, counts: message.page.counts, cursor: message.page.cursor,
        backups: message.page.backups, loading: false, loadingMore: false,
      })
    }
    // A group open adopts the server-applied filters, so a changed push
    // re-requests the same group.
    return update(state, message.teamPath, {
      pending, rows: message.page.rows, counts: message.page.counts, cursor: message.page.cursor,
      backups: message.page.backups, loading: false,
      // The new page superseded any more in flight: its spinner is gone.
      loadingMore: false,
      ...(message.appliedFilters !== undefined ? { filters: message.appliedFilters } : {}),
      notice: message.notice ?? null,
    })
  }),
  applyChanged: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open) return state
    return update(state, message.teamPath, { changed: view.changed + 1 })
  }),
  applyResult: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open || !(message.requestId in view.pending)) return state
    const pending = { ...view.pending }
    delete pending[message.requestId]
    // The request it names settles alone. The dialog's own settles its command; one another team
    // key's dialog sent (it moved onto this view) touches no command, and its refusal is the view's.
    const own = view.commandRequest === message.requestId
    if (message.error) {
      const armed = view.command
      const command = armed && own ? { ...armed, refused: true } : armed
      return update(state, message.teamPath, { pending, command, error: message.error })
    }
    // Success retires the dialog's command: a later dialog is a new command.
    return update(state, message.teamPath, own ? { pending, command: null, commandRequest: null, error: null } : { pending })
  }),
}))
