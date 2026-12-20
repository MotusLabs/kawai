// Per-team mailbox views follow selection and reconnect. A snapshot replaces
// stale rows; closed views ignore late pushes. Snapshots also carry the
// team's routing state (rule load status, decisions) and, additively, the
// per-message waiting reasons and the worktree occupancy roster
// (team-waiting-reasons D3/D4) — a reason-only re-publish updates the view
// with no row change; a rules reload and a hand off answer with results the
// panel shows inline (profile routing). Hand-off results are kept per team
// and message outside the views, so Today shows them with Delivery closed, and
// a refusal never replaces a stored success for the same message
// (team-pending-feedback D3). A dropped connection ends every view's rules
// reload wait (`dropPending`, D7): its result can no longer arrive.
import { create } from 'zustand'
import type { TeamRoutingState } from '@shared/routing'
import type { TeamMessage, TeamWorktreeOccupancy, WaitingReason } from '@shared/team'
import type { ServerMessage } from '@shared/types'

export type RulesResult = Extract<ServerMessage, { type: 'team-mailbox-rules-result' }>
export type HandOffResult = Extract<ServerMessage, { type: 'team-mailbox-hand-off-result' }>

export interface MailboxView {
  open: boolean
  loading: boolean
  messages: TeamMessage[]
  routing?: TeamRoutingState
  /** Per-message waiting reasons, keyed by message id (in-memory, additive). */
  waiting?: Record<string, WaitingReason>
  /** Live sessions per worktree plus pending spawns (occupancy read model). */
  worktrees?: TeamWorktreeOccupancy[]
  /** Set while a reload is in flight. */
  reloading?: boolean
  rulesResult?: RulesResult
}
export const closedMailbox = (): MailboxView => ({ open: false, loading: false, messages: [] })
interface MailboxState {
  views: Record<string, MailboxView>
  /** Per team key, per message id: the newest hand-off result, sticky on success (D3). */
  handOffResults: Record<string, Record<string, HandOffResult>>
  open: (teamKey: string) => void
  close: (teamKey: string) => void
  /**
   * Move a view to the chat's new team key (team-workspace-pages D2): a key
   * changes when workspace discovery first places the chat in a repository.
   * A view already open under the new key wins; the old one is dropped.
   */
  rekey: (from: string, to: string) => void
  apply: (message: Extract<ServerMessage, { type: 'team-mailbox-snapshot' }>) => void
  beginReload: (teamKey: string) => void
  applyRulesResult: (message: RulesResult) => void
  applyHandOffResult: (message: HandOffResult) => void
  /** The connection dropped: no reload result can arrive, so every view's `reloading` ends. */
  dropPending: () => void
}

const patch = (state: MailboxState, teamKey: string, update: Partial<MailboxView>) => state.views[teamKey]?.open
  ? { views: { ...state.views, [teamKey]: { ...state.views[teamKey]!, ...update } } }
  : state

export const useTeamMailboxStore = create<MailboxState>(set => ({
  views: {},
  handOffResults: {},
  open: id => set(state => ({ views: { ...state.views, [id]: { ...(state.views[id] ?? closedMailbox()), open: true, loading: true } } })),
  rekey: (from, to) => set(state => {
    if (from === to) return state
    const view = state.views[from]
    const results = state.handOffResults[from]
    if (!view && !results) return state
    const views = { ...state.views }
    if (view) {
      delete views[from]
      if (!views[to]) views[to] = view
    }
    const handOffResults = { ...state.handOffResults }
    if (results) {
      delete handOffResults[from]
      // Per message, a success on either side wins (D3); else the destination's result stays.
      const existing = handOffResults[to] ?? {}
      const merged = { ...results, ...existing }
      for (const [id, moved] of Object.entries(results)) if (moved.ok && !existing[id]?.ok) merged[id] = moved
      handOffResults[to] = merged
    }
    return { views, handOffResults }
  }),
  close: id => set(state => { const views = { ...state.views }; delete views[id]; return { views } }),
  apply: message => set(state => patch(state, message.teamPath, {
    loading: false, messages: message.messages,
    ...(message.routing ? { routing: message.routing } : {}),
    ...(message.waiting ? { waiting: message.waiting } : {}),
    ...(message.worktrees ? { worktrees: message.worktrees } : {}),
  })),
  beginReload: id => set(state => patch(state, id, { reloading: true })),
  applyRulesResult: message => set(state => patch(state, message.teamPath, { reloading: false, rulesResult: message })),
  applyHandOffResult: message => set(state => {
    const team = state.handOffResults[message.teamPath] ?? {}
    if (team[message.messageId]?.ok && !message.ok) return state
    return { handOffResults: { ...state.handOffResults, [message.teamPath]: { ...team, [message.messageId]: message } } }
  }),
  dropPending: () => set(state => {
    const stranded = Object.entries(state.views).filter(([, view]) => view.reloading)
    if (stranded.length === 0) return state
    const views = { ...state.views }
    for (const [teamKey, view] of stranded) views[teamKey] = { ...view, reloading: false }
    return { views }
  }),
}))
