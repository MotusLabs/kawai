// Per-team product strategy views (product-strategy 5.1): the team's
// strategy snapshot (null record = the capture affordance), its full
// detail, and in-flight human actions. Server snapshots are authoritative
// and replace local state whole; closed views ignore late pushes. A CAS
// conflict keeps the caller's text client-side — the store records the
// stored draft for display until the author explicitly adopts it (S12).
// The impact review (strategy-revision-impact D9) rides the detail push;
// its Decide and Ask to assess dialogs mint a command id when they open
// (`armImpact`), reuse it while the payload they send is unchanged — so a
// resend after a lost result replays on the server — re-mint after a payload
// change, and retire it on success. Their refusals show in the dialog, not
// the view banner. Every (re)open drops waiting requests: a result lost with
// the connection never leaves the view busy. A Withdraw arms one command id
// per target (team-pending-feedback D6): the first click mints it, a click
// after a lost result reuses it, and a correlated result or a detail showing
// the target settled (the revision withdrawn, the draft gone) retires it. The
// armed ids outlive a (re)open, so a reconnect keeps them, and a repeat
// activation of a Withdraw still in flight sends nothing.
import { create } from 'zustand'
import type { ServerMessage } from '@shared/types'
import type { ProductStrategy, StrategyContent, StrategyDetail, StrategyDraft } from '@shared/productStrategy'
import type { StrategyImpactDetail } from '@shared/strategyImpact'
import { newClientId } from '../utils/clientId'

export type StrategyAction = 'save' | 'submit' | 'approve' | 'withdraw' | 'decide' | 'request'

/** A Withdraw's target (team-pending-feedback D6): `revision:<n>` or `draft:<id>`. */
export type WithdrawTarget = `revision:${number}` | `draft:${string}`
export const revisionTarget = (revision: number): WithdrawTarget => `revision:${revision}`
export const draftTarget = (draftId: string): WithdrawTarget => `draft:${draftId}`

/** One impact dialog's command id and the payload it was last sent with (null = not sent yet). */
export interface ArmedImpactCommand {
  commandId: string
  payload: string | null
}

/**
 * The draft editor's unsaved text, held per team (team-workspace-pages D5)
 * so switching sub-views keeps it; a reload still drops it. `dirty` marks
 * text newer than the stored draft, so a push refresh never wipes it.
 */
export interface RetainedDraft {
  body: StrategyContent
  impact: string
  dirty: boolean
}

export interface StrategyView {
  open: boolean
  loading: boolean
  /** The team's strategy record; null until a snapshot says whether one exists. */
  strategy: ProductStrategy | null
  /** True once the first snapshot arrived — distinguishes loading from "no record". */
  seen: boolean
  detail: StrategyDetail | null
  /** The revision whose review/approve panel is expanded; null = none. */
  reviewing: number | null
  /** Actions awaiting their `strategy-result`, by request id. */
  pending: Record<string, StrategyAction>
  /** Armed Withdraw command ids by target (D6): kept until a correlated result or a detail showing the target settled. */
  withdrawCommands: Record<string, string>
  /** The target of each unsettled Withdraw request, by request id; emptied with `pending` on a (re)open, so each names a request of this connection. */
  withdrawRequests: Record<string, WithdrawTarget>
  /** The last refused action's message, until the next action or reopen. */
  error: string | null
  /** The stored draft a CAS refusal returned, for reconciliation. */
  conflict: StrategyDraft | null
  /** The editor's unsaved text, kept across sub-view switches (D5). */
  retained: RetainedDraft | null
  /** The impact reviews and current assessment from the last detail push; null without a record. */
  impact: StrategyImpactDetail | null
  /** Armed impact dialog command ids, by dialog slot (e.g. `decide:<review>:<plan>`). */
  impactCommands: Record<string, ArmedImpactCommand>
  /** Which slot each pending impact request was sent from. */
  impactRequests: Record<string, string>
  /** The last refused impact command, shown in its dialog. */
  impactError: { slot: string; message: string } | null
  /** What the last assessment request sent, until the next impact command. */
  impactNotice: string | null
}

export const closedStrategyView = (): StrategyView => ({
  open: false, loading: false, strategy: null, seen: false, detail: null, reviewing: null, pending: {}, withdrawCommands: {}, withdrawRequests: {},
  error: null, conflict: null, retained: null,
  impact: null, impactCommands: {}, impactRequests: {}, impactError: null, impactNotice: null,
})

interface StrategyState {
  views: Record<string, StrategyView>
  open: (teamKey: string) => void
  close: (teamKey: string) => void
  /**
   * Move a view to the chat's new team key (team-workspace-pages D2): a key
   * changes when workspace discovery first places the chat in a repository.
   * A view already open under the new key wins; the old one is dropped.
   */
  rekey: (from: string, to: string) => void
  review: (teamKey: string, revision: number | null) => void
  /** Keep the editor's unsaved text (D5); `null` drops it (after a reload). */
  retainDraft: (teamKey: string, retained: RetainedDraft | null) => void
  /** Reload after a CAS refusal: the stored draft it returned replaces the stale copy in detail. */
  adoptConflict: (teamKey: string) => void
  begin: (teamKey: string, requestId: string, action: StrategyAction) => void
  /** A Withdraw of `target` (D6): records the request and returns the target's armed command id, minted now when it has none; null when the view is closed or a Withdraw of the target is in flight. */
  beginWithdraw: (teamKey: string, requestId: string, target: WithdrawTarget) => string | null
  /** An impact dialog opened: mint its command id (a reopened dialog is a new command). */
  armImpact: (teamKey: string, slot: string) => void
  /** The command id to send from `slot` with `payload`: the armed one unless the payload changed. */
  impactCommand: (teamKey: string, slot: string, payload: string, requestId: string) => string
  applySnapshot: (message: Extract<ServerMessage, { type: 'strategy-snapshot' }>) => void
  applyDetail: (message: Extract<ServerMessage, { type: 'strategy-detail' }>) => void
  applyResult: (message: Extract<ServerMessage, { type: 'strategy-result' }>) => void
}

const update = (state: StrategyState, teamKey: string, patch: Partial<StrategyView>) => {
  const view = state.views[teamKey]
  if (!view?.open) return state
  return { views: { ...state.views, [teamKey]: { ...view, ...patch } } }
}

export const useStrategyStore = create<StrategyState>(set => ({
  views: {},
  open: teamKey => set(state => {
    const view = state.views[teamKey] ?? closedStrategyView()
    // A (re)open is a new connection's subscription: earlier requests' results
    // are lost, so their waits end with the targets they name. The armed
    // Withdraw ids stay (D6).
    return { views: { ...state.views, [teamKey]: {
      ...view, open: true, loading: !view.seen, error: null, conflict: null, pending: {}, withdrawRequests: {}, impactRequests: {}, impactError: null,
    } } }
  }),
  rekey: (from, to) => set(state => {
    const view = state.views[from]
    if (!view || from === to) return state
    const views = { ...state.views }
    delete views[from]
    if (!views[to]) views[to] = view
    return { views }
  }),
  close: teamKey => set(state => {
    const views = { ...state.views }
    delete views[teamKey]
    return { views }
  }),
  review: (teamKey, revision) => set(state => update(state, teamKey, { reviewing: revision })),
  retainDraft: (teamKey, retained) => set(state => update(state, teamKey, { retained })),
  // A draft written behind this client (another editor, another tab) sends
  // no detail push, so the refusal's stored draft is the freshest server
  // copy; adopting it rebases the editor and its next save's CAS hash.
  adoptConflict: teamKey => set(state => {
    const view = state.views[teamKey]
    const stored = view?.conflict
    if (!stored || !view.detail) return update(state, teamKey, { conflict: null, error: null })
    const drafts = [...view.detail.drafts.filter(draft => draft.draftId !== stored.draftId), stored]
    return update(state, teamKey, { detail: { ...view.detail, drafts }, conflict: null, error: null })
  }),
  begin: (teamKey, requestId, action) => set(state => update(state, teamKey, {
    pending: { ...state.views[teamKey]?.pending, [requestId]: action }, error: null, conflict: null, impactError: null, impactNotice: null,
  })),
  beginWithdraw: (teamKey, requestId, target) => {
    let commandId: string | null = null
    set(state => {
      const view = state.views[teamKey]
      // A closed view records nothing, so its caller sends nothing.
      if (!view?.open) return state
      // A Withdraw of this target is in flight: a repeat activation (a double
      // click, a handler held from before the first) sends nothing, and the
      // first request keeps its target, so its own result retires the id.
      if (Object.values(view.withdrawRequests ?? {}).includes(target)) return state
      const armed = (view.withdrawCommands ?? {})[target]
      commandId = armed ?? newClientId()
      return update(state, teamKey, {
        pending: { ...view.pending, [requestId]: 'withdraw' }, error: null, conflict: null, impactError: null, impactNotice: null,
        withdrawCommands: { ...view.withdrawCommands, [target]: commandId },
        withdrawRequests: { ...view.withdrawRequests, [requestId]: target },
      })
    })
    return commandId
  },
  armImpact: (teamKey, slot) => set(state => update(state, teamKey, {
    impactCommands: { ...state.views[teamKey]?.impactCommands, [slot]: { commandId: newClientId(), payload: null } },
    impactError: null,
  })),
  impactCommand: (teamKey, slot, payload, requestId) => {
    let commandId: string = newClientId()
    set(state => {
      const view = state.views[teamKey]
      if (!view?.open) return state
      const armed = view.impactCommands[slot]
      if (armed && (armed.payload === null || armed.payload === payload)) commandId = armed.commandId
      return update(state, teamKey, {
        impactCommands: { ...view.impactCommands, [slot]: { commandId, payload } },
        impactRequests: { ...view.impactRequests, [requestId]: slot },
      })
    })
    return commandId
  },
  applySnapshot: message => set(state => update(state, message.teamPath, {
    loading: false, seen: true, strategy: message.strategy,
    // A vanished record (never happens today) stops showing stale detail.
    detail: message.strategy ? state.views[message.teamPath]?.detail ?? null : null,
    reviewing: message.strategy ? state.views[message.teamPath]?.reviewing ?? null : null,
    impact: message.strategy ? state.views[message.teamPath]?.impact ?? null : null,
  })),
  // A push supersedes the refusal's snapshot: the conflict follows the
  // pushed stored draft (or goes with it), so the box always shows what
  // Reload will adopt and Reload never reinstates an older copy.
  applyDetail: message => set(state => {
    const conflict = state.views[message.teamPath]?.conflict
    const impact = message.impact ?? null
    // A detail showing a Withdraw's target settled retires its armed id (D6).
    const withdrawCommands = unsettled(state.views[message.teamPath]?.withdrawCommands ?? {}, message.detail)
    if (!conflict) return update(state, message.teamPath, { detail: message.detail, impact, withdrawCommands })
    const stored = message.detail.drafts.find(draft => draft.draftId === conflict.draftId) ?? null
    return update(state, message.teamPath, { detail: message.detail, impact, conflict: stored, withdrawCommands })
  }),
  applyResult: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open) return state
    const pending = { ...view.pending }
    delete pending[message.requestId]
    // A correlated result retires the Withdraw's armed id, success or refusal (D6).
    const settled: Partial<StrategyView> = { pending }
    const target = view.withdrawRequests?.[message.requestId]
    if (target !== undefined) {
      const withdrawRequests = { ...view.withdrawRequests }
      delete withdrawRequests[message.requestId]
      const withdrawCommands = { ...view.withdrawCommands }
      delete withdrawCommands[target]
      settled.withdrawRequests = withdrawRequests
      settled.withdrawCommands = withdrawCommands
    }
    const slot = view.impactRequests[message.requestId]
    if (slot !== undefined) {
      const impactRequests = { ...view.impactRequests }
      delete impactRequests[message.requestId]
      if (message.error) return update(state, message.teamPath, { ...settled, impactRequests, impactError: { slot, message: message.error } })
      // Success retires the dialog's command: a later dialog is a new command.
      const impactCommands = { ...view.impactCommands }
      delete impactCommands[slot]
      const impactNotice = message.messageId ? `Assessment request sent (message ${message.messageId.slice(0, 8)}).` : null
      return update(state, message.teamPath, { ...settled, impactRequests, impactCommands, impactError: null, impactNotice })
    }
    if (message.error) {
      return update(state, message.teamPath, {
        ...settled, error: message.error, ...(message.conflict !== undefined ? { conflict: message.conflict } : {}),
      })
    }
    return update(state, message.teamPath, { ...settled, error: null, conflict: null })
  }),
}))

/** True when the detail shows `target` settled: revision N withdrawn, or the draft gone (D6). */
function isSettled(target: string, detail: StrategyDetail): boolean {
  const at = target.indexOf(':')
  const kind = target.slice(0, at)
  const id = target.slice(at + 1)
  return kind === 'revision'
    ? detail.revisions.some(revision => revision.revision === Number(id) && revision.status === 'withdrawn')
    : !detail.drafts.some(draft => draft.draftId === id)
}

/** The armed Withdraw ids whose targets the detail does not show settled. */
function unsettled(withdrawCommands: Record<string, string>, detail: StrategyDetail): Record<string, string> {
  const kept = Object.entries(withdrawCommands).filter(([target]) => !isSettled(target, detail))
  return kept.length === Object.keys(withdrawCommands).length ? withdrawCommands : Object.fromEntries(kept)
}

/** The strategy control's button state (D8 table P row P3): pending only on the control that sent the request. */
export const strategyButtonState = (
  view: Pick<StrategyView, 'pending' | 'withdrawRequests'>, action: StrategyAction, withdrawTarget?: WithdrawTarget,
): 'idle' | 'pending' => Object.entries(view.pending).some(([requestId, sent]) => sent === action
  && (action !== 'withdraw' || (withdrawTarget !== undefined && view.withdrawRequests?.[requestId] === withdrawTarget))) ? 'pending' : 'idle'
