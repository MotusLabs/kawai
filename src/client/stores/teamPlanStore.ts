// Per-team Plans views (durable-plans 8.1, design D12): the team's plan
// list, the selected plan's detail, in-flight human commands, and the
// command ids of the approve/withdraw/finish/reopen dialogs. Server snapshots
// are authoritative and replace local state whole; closed views ignore late
// pushes, and a detail push for a plan that is no longer selected is
// dropped. A dialog mints its command id when it opens (`arm`) and keeps it
// while the payload it sends is unchanged, so a resend after a lost result
// replays on the server; a changed payload re-mints, and success retires the
// slot. A refusal marks the armed command refused: the same command against
// the same state would be refused again, so the dialog's Confirm stays off
// until the dialog is reopened, which arms a new command. `reconnected` drops every pending request, so a result lost with the
// connection never leaves the view busy. The impact fields
// (strategy-revision-impact D6) ride beside the plans: each plan's badge
// from the snapshot, the selected plan's from its detail, and the gate a
// `strategy-pin-current` refusal names. The integration views
// (integration-candidates D13) ride the selected plan's detail; the Promote
// dialog's preview lands in `promotionPreviews`, and Promote (slot
// `promote:<plan>:<branch>`, payload naming `fromSha`, so a changed head
// re-mints) and Cancel (`cancel-promotion:<id>`) arm their own command ids.
// The supervision fields (plan-supervision D15) — decision cards, each
// change's derived supervision with the report, and the usage totals — ride
// the selected plan's `detail` itself. The Answer and Override dialogs arm
// their own slots (`decide:<plan>:<cardId>`, `override:<plan>:<cardId>`); the
// refreshed card arrives in the re-pushed detail, so the result only
// settles the request. An attention link that names a change or card sets
// `reveal` (like the chat search's `pendingReveal`): the plan detail scrolls
// to it once rendered and consumes it; the URL stays the plan's. The
// revision-control views (revision-control D14) — the selected plan's holds
// and pauses — ride its detail message as `detailHolds` and `detailPauses`;
// the Hold, Release, Extend, Pause, and checkpoint-decision dialogs arm
// their own slots (`hold-place:<plan>[:execution]`, `hold-release:<hold>`,
// `hold-extend:<hold>`, `pause:<plan>`, `pause-resolve:<pause>:<change>`),
// and the re-pushed detail carries what each command changed. The Apply
// dialog (plan-revision-apply D5, D6) asks its preview into `revisionPreviews`,
// keyed `<executionId>:<revision>`, and arms `apply:<executionId>:<revision>`.
import { create } from 'zustand'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { DecisionPublicationReceipt, PublicationBindingRef, PublicationReview } from '@shared/planDecisions'
import type { PlanDetail, PlanSummary } from '@shared/plans'
import type { ImpactGate, PlanImpact } from '@shared/strategyImpact'
import type { PlanRevisionValidation } from '@shared/planValidation'
import type { PlanIntegrationView, PromotionPreview } from '@shared/planIntegration'
import type { ApplyPreview, HoldView, PauseView } from '@shared/planRevisionControl'
import { newClientId } from '../utils/clientId'

export type PlanAction = 'approve' | 'withdraw' | 'finish' | 'reopen' | 'validate' | 'assess' | 'decide' | 'override' | 'start' | 'stop' | 'retry' | 'preview' | 'promote' | 'cancel-promotion'
  | 'hold-place' | 'hold-release' | 'hold-extend' | 'pause' | 'pause-resolve' | 'apply' | 'approve-publication'

type PublicationReviewRequest = Extract<ClientMessage, { type: 'team-plan-publication-review' }>
type PublicationApprovalRequest = Extract<ClientMessage, { type: 'team-plan-approve-publication' }>
type PublicationApprovalIntent = Omit<PublicationApprovalRequest, 'requestId'>
type PublicationReviewState = {
  request: PublicationReviewRequest
  link: PublicationBindingRef
  result?: { review: PublicationReview } | { error: string }
}
type PublicationApprovalState = {
  intent: PublicationApprovalIntent
  requestId: string | null
  result?: { receipt: DecisionPublicationReceipt } | { error: string; reason: string | undefined }
}

const sameBinding = (a: PublicationBindingRef, b: PublicationBindingRef) =>
  a.handoffId === b.handoffId && a.bindingHash === b.bindingHash && a.taskId === b.taskId &&
  a.baseRevision === b.baseRevision && a.payloadHash === b.payloadHash

/** The Start dialog's server standing for one plan revision (plan-execution D17). */
export type PlanStanding =
  | { state: 'pending' }
  | { state: 'standing'; ready: boolean; failures: Array<{ name: string; message: string }> }
  | { state: 'error'; error: string }

/** The Promote dialog's server preview for one `<planId>:<branch>` (D9, D13). */
export type PromotionStanding =
  | { state: 'pending' }
  | { state: 'preview'; preview: PromotionPreview }
  | { state: 'error'; error: string }

/** The Apply dialog's server preview for one `<executionId>:<revision>` (plan-revision-apply D5). */
export type ApplyPreviewStanding =
  | { state: 'pending' }
  | { state: 'preview'; preview: ApplyPreview }
  | { state: 'error'; error: string }

/** One dialog's command id and the payload it was last sent with (null = not sent yet). */
export interface ArmedPlanCommand {
  commandId: string
  payload: string | null
  /** The server refused it; only reopening the dialog (a new command) can try again. */
  refused?: boolean
}

/**
 * The attention link's one-shot scroll target (plan-supervision D15): the
 * plan detail scrolls to it once rendered and consumes it, so the URL stays
 * the plan's. A target no row matches is dropped silently — the detail
 * stays at its top.
 */
export interface PlanReveal {
  teamKey: string
  planId: string
  /** The DOM anchor: `plan-change-<change>` or `decision-card-<cardId>`. */
  anchor: string
}

export interface PlanView {
  open: boolean
  loading: boolean
  /** null until the first snapshot. */
  plans: PlanSummary[] | null
  selected: string | null
  detail: PlanDetail | null
  /** Commands awaiting their `team-plan-result`, by request id. */
  pending: Record<string, PlanAction>
  /** The last refusal's message and failing preconditions, until the next command or reopen. */
  error: string | null
  failures: Array<{ name: string; message: string }>
  /** The refused approval's impact gate, beside its failures. */
  refusalImpact: ImpactGate | null
  /** Each plan's impact, by plan id (the list's badges). */
  impact: Record<string, PlanImpact>
  /** The selected plan's impact, from its detail. */
  detailImpact: PlanImpact | null
  /** The selected plan's Validation sections, per standing revision (plan-validation D11). */
  detailValidation: PlanRevisionValidation[] | null
  /** The selected plan's executions, riding its detail (plan-execution D17). */
  detailExecutions: PlanDetail['executions']
  /** The selected plan's integration branches, riding its detail (integration-candidates D13). */
  detailIntegration: PlanIntegrationView[] | undefined
  /** The selected plan's holds and pauses, riding its detail message (revision-control D14). */
  detailHolds: HoldView[] | undefined
  detailPauses: PauseView[] | undefined
  /** Armed dialog command ids, by dialog slot (e.g. `approve:<plan>:<revision>`). */
  commands: Record<string, ArmedPlanCommand>
  /** Which slot each pending request was sent from. */
  commandRequests: Record<string, string>
  /** The Start dialog's server standings, by `<planId>:<revision>` (plan-execution D17). */
  standings: Record<string, PlanStanding>
  /** Which standing key each preview request was sent for. */
  previewRequests: Record<string, string>
  /** The Promote dialog's previews, by `<planId>:<branch>`. */
  promotionPreviews: Record<string, PromotionStanding>
  /** Which preview key each promotion preview request was sent for. */
  promotionPreviewRequests: Record<string, string>
  /** The Apply dialog's previews, by `<executionId>:<revision>`. */
  revisionPreviews: Record<string, ApplyPreviewStanding>
  /** Which preview key each Apply preview request was sent for. */
  revisionPreviewRequests: Record<string, string>
  publicationReview: PublicationReviewState | null
  publicationApprovals: Record<string, PublicationApprovalState>
}

export const closedPlanView = (): PlanView => ({
  open: false, loading: false, plans: null, selected: null, detail: null, pending: {}, error: null, failures: [], commands: {}, commandRequests: {},
  refusalImpact: null, impact: {}, detailImpact: null, detailValidation: null, detailExecutions: undefined,
  standings: {}, previewRequests: {}, detailIntegration: undefined, promotionPreviews: {}, promotionPreviewRequests: {},
  detailHolds: undefined, detailPauses: undefined, revisionPreviews: {}, revisionPreviewRequests: {},
  publicationReview: null, publicationApprovals: {},
})

interface PlanState {
  views: Record<string, PlanView>
  /** The attention link's scroll target, until the plan detail consumes it (plan-supervision D15). */
  reveal: PlanReveal | null
  open: (teamKey: string, planId?: string) => void
  close: (teamKey: string) => void
  /** Move a view to the chat's new team key; a view already open under the new key wins. */
  rekey: (from: string, to: string) => void
  select: (teamKey: string, planId: string | null) => void
  /** An attention link named a change or card: remember the target, then navigate. */
  requestReveal: (teamKey: string, planId: string, anchor: string) => void
  /** The detail rendered: drop the target once, only when it is this team's. */
  consumeReveal: (teamKey: string) => void
  /** A dialog opened: mint its command id (a reopened dialog is a new command). */
  arm: (teamKey: string, slot: string) => void
  /** The command id to send from `slot` with `payload`: the armed one unless the payload changed. */
  command: (teamKey: string, slot: string, payload: string, requestId: string) => string
  begin: (teamKey: string, requestId: string, action: PlanAction) => void
  /** The Start dialog opened for `<planId>:<revision>`: its preview request is pending (D17). */
  beginPreview: (teamKey: string, requestId: string, standingKey: string) => void
  /** The Promote dialog opened for `<planId>:<branch>`: its preview request is pending (D13). */
  beginPromotionPreview: (teamKey: string, requestId: string, previewKey: string) => void
  /** The Apply dialog opened for `<executionId>:<revision>`: its preview request is pending (plan-revision-apply D5). */
  beginApplyPreview: (teamKey: string, requestId: string, previewKey: string) => void
  beginPublicationReview: (request: PublicationReviewRequest, link: PublicationBindingRef) => void
  closePublicationReview: (request: PublicationReviewRequest) => void
  confirmPublication: (teamKey: string, planId: string, cardId: string, rationale: string) => PublicationApprovalRequest | null
  /** The connection came back: results of pending requests are lost, so stop waiting for them. */
  reconnected: (teamKey: string) => void
  applySnapshot: (message: Extract<ServerMessage, { type: 'team-plans-snapshot' }>) => void
  applyDetail: (message: Extract<ServerMessage, { type: 'team-plan-detail' }>) => void
  applyResult: (message: Extract<ServerMessage, { type: 'team-plan-result' }>) => void
}

const update = (state: PlanState, teamKey: string, patch: Partial<PlanView>) => {
  const view = state.views[teamKey]
  if (!view?.open) return state
  return { views: { ...state.views, [teamKey]: { ...view, ...patch } } }
}

export const useTeamPlanStore = create<PlanState>(set => ({
  views: {},
  reveal: null,
  open: (teamKey, planId) => set(state => {
    const view = state.views[teamKey] ?? closedPlanView()
    return { views: { ...state.views, [teamKey]: {
      ...view, open: true, loading: view.plans === null, error: null, failures: [], refusalImpact: null,
      ...(planId !== undefined ? {
        publicationReview: view.selected === planId ? view.publicationReview : null,
        selected: planId, detail: view.detail?.plan.id === planId ? view.detail : null,
        detailImpact: view.detail?.plan.id === planId ? view.detailImpact : null,
        detailValidation: view.detail?.plan.id === planId ? view.detailValidation : null,
        detailIntegration: view.detail?.plan.id === planId ? view.detailIntegration : undefined,
        detailHolds: view.detail?.plan.id === planId ? view.detailHolds : undefined,
        detailPauses: view.detail?.plan.id === planId ? view.detailPauses : undefined,
      } : {}),
    } } }
  }),
  close: teamKey => set(state => {
    const views = { ...state.views }
    delete views[teamKey]
    const reveal = state.reveal?.teamKey === teamKey ? null : state.reveal
    return { views, reveal }
  }),
  rekey: (from, to) => set(state => {
    if (from === to) return state
    // The reveal belongs to the team, so it moves even while no view is open.
    const reveal = state.reveal?.teamKey === from ? { ...state.reveal, teamKey: to } : state.reveal
    const view = state.views[from]
    if (!view) return reveal === state.reveal ? state : { reveal }
    const views = { ...state.views }
    delete views[from]
    if (!views[to]) views[to] = {
      ...view, publicationReview: null, publicationApprovals: {},
      pending: Object.fromEntries(Object.entries(view.pending).filter(([, action]) => action !== 'approve-publication')),
    }
    return { views, reveal }
  }),
  requestReveal: (teamKey, planId, anchor) => set({ reveal: { teamKey, planId, anchor } }),
  consumeReveal: teamKey => set(state => (state.reveal?.teamKey === teamKey ? { reveal: null } : state)),
  select: (teamKey, planId) => set(state => update(state, teamKey, {
    selected: planId,
    publicationReview: state.views[teamKey]?.selected === planId ? state.views[teamKey].publicationReview : null,
    detail: planId !== null && state.views[teamKey]?.detail?.plan.id === planId ? state.views[teamKey]!.detail : null,
    detailImpact: planId !== null && state.views[teamKey]?.detail?.plan.id === planId ? state.views[teamKey]!.detailImpact : null,
    detailValidation: planId !== null && state.views[teamKey]?.detail?.plan.id === planId ? state.views[teamKey]!.detailValidation : null,
    detailIntegration: planId !== null && state.views[teamKey]?.detail?.plan.id === planId ? state.views[teamKey]!.detailIntegration : undefined,
    detailHolds: planId !== null && state.views[teamKey]?.detail?.plan.id === planId ? state.views[teamKey]!.detailHolds : undefined,
    detailPauses: planId !== null && state.views[teamKey]?.detail?.plan.id === planId ? state.views[teamKey]!.detailPauses : undefined,
    error: null, failures: [], refusalImpact: null,
  })),
  arm: (teamKey, slot) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    return update(state, teamKey, { commands: { ...view.commands, [slot]: { commandId: newClientId(), payload: null } } })
  }),
  command: (teamKey, slot, payload, requestId) => {
    let commandId: string = newClientId()
    set(state => {
      const view = state.views[teamKey]
      if (!view?.open) return state
      const armed = view.commands[slot]
      if (armed && (armed.payload === null || armed.payload === payload)) commandId = armed.commandId
      return update(state, teamKey, {
        commands: { ...view.commands, [slot]: { commandId, payload } },
        commandRequests: { ...view.commandRequests, [requestId]: slot },
      })
    })
    return commandId
  },
  begin: (teamKey, requestId, action) => set(state => update(state, teamKey, {
    pending: { ...state.views[teamKey]?.pending, [requestId]: action }, error: null, failures: [], refusalImpact: null,
  })),
  beginPreview: (teamKey, requestId, standingKey) => set(state => update(state, teamKey, {
    pending: { ...state.views[teamKey]?.pending, [requestId]: 'preview' },
    previewRequests: { ...state.views[teamKey]?.previewRequests, [requestId]: standingKey },
    standings: { ...state.views[teamKey]?.standings, [standingKey]: { state: 'pending' } },
  })),
  beginPromotionPreview: (teamKey, requestId, previewKey) => set(state => update(state, teamKey, {
    pending: { ...state.views[teamKey]?.pending, [requestId]: 'preview' },
    promotionPreviewRequests: { ...state.views[teamKey]?.promotionPreviewRequests, [requestId]: previewKey },
    promotionPreviews: { ...state.views[teamKey]?.promotionPreviews, [previewKey]: { state: 'pending' } },
  })),
  beginApplyPreview: (teamKey, requestId, previewKey) => set(state => update(state, teamKey, {
    pending: { ...state.views[teamKey]?.pending, [requestId]: 'preview' },
    revisionPreviewRequests: { ...state.views[teamKey]?.revisionPreviewRequests, [requestId]: previewKey },
    revisionPreviews: { ...state.views[teamKey]?.revisionPreviews, [previewKey]: { state: 'pending' } },
  })),
  beginPublicationReview: (request, link) => set(state =>
    state.views[request.teamPath]?.selected === request.planId
      ? update(state, request.teamPath, { publicationReview: { request, link } })
      : state),
  closePublicationReview: request => set(state =>
    state.views[request.teamPath]?.publicationReview?.request.requestId === request.requestId
      ? update(state, request.teamPath, { publicationReview: null })
      : state),
  confirmPublication: (teamPath, planId, cardId, rationale) => {
    let command: PublicationApprovalRequest | null = null
    set(state => {
      const view = state.views[teamPath]
      const standing = view?.publicationReview
      const review = standing?.result && 'review' in standing.result ? standing.result.review : null
      const previous = view?.publicationApprovals[cardId]
      if (!view?.open || view.selected !== planId || standing?.request.cardId !== cardId ||
          review?.availability !== 'ready' || previous?.requestId || previous?.result) return state
      const intent = previous?.intent ?? {
        type: 'team-plan-approve-publication', teamPath, planId, cardId,
        expectedHandoffId: review.link.handoffId, expectedBindingHash: review.link.bindingHash,
        rationale: rationale.trim() || null, commandId: newClientId(),
      }
      if (intent.teamPath !== teamPath || intent.planId !== planId || intent.expectedHandoffId !== review.link.handoffId ||
          intent.expectedBindingHash !== review.link.bindingHash) return state
      const requestId = newClientId()
      command = { ...intent, requestId }
      return update(state, teamPath, {
        pending: { ...view.pending, [requestId]: 'approve-publication' },
        publicationApprovals: { ...view.publicationApprovals, [cardId]: { intent, requestId } },
      })
    })
    return command
  },
  reconnected: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    const review = view.publicationReview
    const publicationReview = review && !review.result
      ? { ...review, result: { error: 'Connection interrupted. Request the review again.' } }
      : review
    if (Object.keys(view.pending).length === 0 && publicationReview === review) return state
    // A preview whose answer was lost leaves no pending standing behind: the
    // open Start dialog asks again (N4); settled standings stay.
    const standings = Object.fromEntries(Object.entries(view.standings).filter(([, standing]) => standing.state !== 'pending'))
    const promotionPreviews = Object.fromEntries(Object.entries(view.promotionPreviews).filter(([, preview]) => preview.state !== 'pending'))
    const revisionPreviews = Object.fromEntries(Object.entries(view.revisionPreviews).filter(([, preview]) => preview.state !== 'pending'))
    const publicationApprovals = Object.fromEntries(Object.entries(view.publicationApprovals).map(([cardId, approval]) =>
      [cardId, approval.requestId ? { ...approval, requestId: null } : approval]))
    return update(state, teamKey, { pending: {}, commandRequests: {}, previewRequests: {}, standings, promotionPreviewRequests: {}, promotionPreviews,
      publicationReview, publicationApprovals, revisionPreviewRequests: {}, revisionPreviews })
  }),
  applySnapshot: message => set(state => update(state, message.teamPath, { loading: false, plans: message.plans, impact: message.impact ?? {} })),
  applyDetail: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open || view.selected !== message.detail.plan.id) return state
    return update(state, message.teamPath, {
      detail: message.detail, detailImpact: message.impact ?? null, detailValidation: message.validation ?? null,
      detailExecutions: message.detail.executions, detailIntegration: message.detail.integration,
      detailHolds: message.holds, detailPauses: message.pauses,
    })
  }),
  applyResult: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open) return state
    const standing = view.publicationReview
    if (standing && !standing.result && standing.request.requestId === message.requestId && view.selected === standing.request.planId) {
      const review = message.publicationReview
      const result = review && review.planId === standing.request.planId && sameBinding(review.link, standing.link)
        ? { review }
        : { error: message.error ?? 'The review could not be matched to this card.' }
      const { cardId } = standing.request
      const prior = view.publicationApprovals[cardId]
      // A fresh read can rearm the same intent after a transient write refusal.
      // Stale or mismatched confirmations stay refused.
      const canRetry = result.review?.availability === 'ready' &&
        prior?.result && 'reason' in prior.result && prior.result.reason === 'state'
      return update(state, message.teamPath, {
        publicationReview: { ...standing, result },
        ...(canRetry ? { publicationApprovals: { ...view.publicationApprovals, [cardId]: { intent: prior.intent, requestId: null } } } : {}),
      })
    }
    if (!(message.requestId in view.pending)) return state
    const pending = { ...view.pending }
    delete pending[message.requestId]
    if (view.pending[message.requestId] === 'approve-publication') {
      const approval = Object.values(view.publicationApprovals).find(entry => entry.requestId === message.requestId)
      if (!approval) return update(state, message.teamPath, { pending })
      const { intent } = approval
      const receipt = message.publication
      const result = receipt && receipt.planId === intent.planId && receipt.cardId === intent.cardId &&
        receipt.handoffId === intent.expectedHandoffId && receipt.bindingHash === intent.expectedBindingHash && receipt.commandId === intent.commandId
        ? { receipt }
        : { error: message.error ?? 'The response did not include the receipt for this approval.', reason: message.reason }
      return update(state, message.teamPath, { pending, publicationApprovals: {
        ...view.publicationApprovals, [intent.cardId]: { intent, requestId: null, result },
      } })
    }
    const commandRequests = { ...view.commandRequests }
    const slot = commandRequests[message.requestId]
    delete commandRequests[message.requestId]
    // A preview reply lands in the Start dialog's standing slot (D17); an
    // error keeps the dialog open with the refusal instead of a standing.
    const previewRequests = { ...view.previewRequests }
    const standingKey = previewRequests[message.requestId]
    let standings = view.standings
    if (standingKey !== undefined) {
      delete previewRequests[message.requestId]
      standings = { ...standings, [standingKey]: message.preview !== undefined
        ? { state: 'standing', ready: message.preview.ready, failures: message.preview.failures }
        : { state: 'error', error: message.error ?? 'The preview failed.' } }
    }
    const promotionPreviewRequests = { ...view.promotionPreviewRequests }
    const previewKey = promotionPreviewRequests[message.requestId]
    let promotionPreviews = view.promotionPreviews
    if (previewKey !== undefined) {
      delete promotionPreviewRequests[message.requestId]
      promotionPreviews = { ...promotionPreviews, [previewKey]: message.promotionPreview !== undefined
        ? { state: 'preview', preview: message.promotionPreview }
        : { state: 'error', error: message.error ?? 'The preview failed.' } }
      // A preview answer settles the dialog's preview only; it never refuses or retires a command.
      return update(state, message.teamPath, { pending, commandRequests, promotionPreviewRequests, promotionPreviews })
    }
    const revisionPreviewRequests = { ...view.revisionPreviewRequests }
    const applyKey = revisionPreviewRequests[message.requestId]
    if (applyKey !== undefined) {
      delete revisionPreviewRequests[message.requestId]
      const revisionPreviews = { ...view.revisionPreviews, [applyKey]: message.applyPreview !== undefined
        ? { state: 'preview' as const, preview: message.applyPreview }
        : { state: 'error' as const, error: message.error ?? 'The preview failed.' } }
      // Like the Promote preview: it settles the dialog's preview only, never a command.
      return update(state, message.teamPath, { pending, commandRequests, revisionPreviewRequests, revisionPreviews })
    }
    if (message.error) {
      const armed = slot ? view.commands[slot] : undefined
      const commands = armed ? { ...view.commands, [slot!]: { ...armed, refused: true } } : view.commands
      return update(state, message.teamPath, {
        pending, commandRequests, previewRequests, standings, promotionPreviewRequests, commands, error: message.error, failures: message.failures ?? [], refusalImpact: message.impact ?? null,
      })
    }
    // Success retires the dialog's command: a later dialog is a new command.
    const commands = { ...view.commands }
    if (slot) delete commands[slot]
    return update(state, message.teamPath, { pending, commandRequests, previewRequests, standings, promotionPreviewRequests, commands, error: null, failures: [], refusalImpact: null })
  }),
}))
