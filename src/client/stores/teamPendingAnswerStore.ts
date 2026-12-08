// A decision answer waiting out its undo window (team-workspace-redesign D9,
// N2–N5). On a phone, **Send** schedules the answer instead of sending it:
// the pending entry lives here — per browser tab, outside every mounted view
// — so navigating to another area or a chat keeps its deadline and its Undo.
// At the deadline the connection and the card are revalidated and the
// `team-plan-decide` goes out once, under the command id minted when it was
// scheduled. A disconnect, or the card leaving the open state (another
// client answered it), cancels the send at once and keeps the draft with a
// notice. The card is watched twice: on the plan detail while one is held,
// and on the team's workspace snapshot, whose Needs you item for the card
// leaves when it is answered — App keeps that snapshot subscribed in both
// modes, so the watch holds after the answer view (and its plan detail) is
// left. Undo drops the pending send and keeps the draft, so the answer view
// returns with the choice kept. Closing or reloading the tab drops it: an
// unsent answer is never persisted.
import { create } from 'zustand'
import type { SendClientMessage } from '@shared/types'
import { useSessionStore } from './sessionStore'
import { useTeamPlanStore } from './teamPlanStore'
import { useTeamWorkspaceDataStore } from './teamWorkspaceDataStore'
import { newClientId } from '../utils/clientId'

/** The undo window before a scheduled answer is sent. */
export const UNDO_WINDOW_MS = 10_000

/** What the human chose: an option (1-based, as the server takes it) or written text. */
export interface AnswerDraft {
  teamPath: string
  planId: string
  cardId: string
  choice: string | null
  optionIndex: number | null
  rationale: string | null
}

export interface PendingAnswer {
  draft: AnswerDraft
  /** Minted at scheduling; the one send carries it. */
  commandId: string
  /** Epoch ms when the answer is sent. */
  deadline: number
}

interface PendingAnswerState {
  pending: PendingAnswer | null
  /** The draft a cancel or Undo kept, for the answer view to restore. */
  kept: AnswerDraft | null
  /** Why a pending send was cancelled; cleared when a new answer is scheduled. */
  notice: string | null
  schedule: (draft: AnswerDraft, sendMessage: SendClientMessage, now?: number) => void
  undo: () => void
  clearKept: () => void
}

let timer: ReturnType<typeof setTimeout> | null = null
let unwatch: (() => void) | null = null

function stop() {
  if (timer) clearTimeout(timer)
  timer = null
  unwatch?.()
  unwatch = null
}

/**
 * The card is still open: on the plan detail when the store holds that
 * plan's, and among the workspace snapshot's attention items when the team
 * has one. A source the client does not hold counts as open.
 */
function cardOpen(draft: AnswerDraft): boolean {
  const snapshot = useTeamWorkspaceDataStore.getState().views[draft.teamPath]?.snapshot
  if (snapshot && !snapshot.attention.some(item => item.link.id === draft.cardId)) return false
  const detail = useTeamPlanStore.getState().views[draft.teamPath]?.detail
  if (!detail || detail.plan.id !== draft.planId) return true
  const card = (detail.decisions ?? []).find(entry => entry.card.id === draft.cardId)
  return card !== undefined && card.state === 'open'
}

const connected = () => useSessionStore.getState().connectionStatus === 'connected'

export const useTeamPendingAnswerStore = create<PendingAnswerState>((set, get) => {
  const cancel = (notice: string) => {
    const pending = get().pending
    stop()
    if (pending) set({ pending: null, kept: pending.draft, notice })
  }
  /** Cancel at once when the transport drops or the card is answered elsewhere. */
  const check = () => {
    const pending = get().pending
    if (!pending) return
    if (!connected()) cancel('Disconnected before the answer was sent. Your choice is kept; send it again when reconnected.')
    else if (!cardOpen(pending.draft)) cancel('This decision was answered elsewhere before your answer was sent. Your choice is kept.')
  }
  return {
    pending: null,
    kept: null,
    notice: null,
    schedule: (draft, sendMessage, now = Date.now()) => {
      stop()
      const pending: PendingAnswer = { draft, commandId: newClientId(), deadline: now + UNDO_WINDOW_MS }
      set({ pending, kept: null, notice: null })
      const offSession = useSessionStore.subscribe(check)
      const offPlans = useTeamPlanStore.subscribe(check)
      const offWorkspace = useTeamWorkspaceDataStore.subscribe(check)
      unwatch = () => { offSession(); offPlans(); offWorkspace() }
      timer = setTimeout(() => {
        // Revalidate at the deadline as well: the watchers may have missed nothing, but the send must not trust them.
        check()
        const current = get().pending
        if (current !== pending) return
        stop()
        set({ pending: null })
        const requestId = newClientId()
        useTeamPlanStore.getState().begin(draft.teamPath, requestId, 'decide')
        sendMessage({
          type: 'team-plan-decide', teamPath: draft.teamPath, requestId, planId: draft.planId, cardId: draft.cardId,
          choice: draft.choice, optionIndex: draft.optionIndex, rationale: draft.rationale, commandId: pending.commandId,
        })
      }, Math.max(0, pending.deadline - now))
    },
    undo: () => {
      const pending = get().pending
      stop()
      if (pending) set({ pending: null, kept: pending.draft, notice: null })
    },
    clearKept: () => set({ kept: null, notice: null }),
  }
})

/** Tests only: drop any pending answer and its timer. */
export function resetPendingAnswerForTests() {
  stop()
  useTeamPendingAnswerStore.setState({ pending: null, kept: null, notice: null })
}
