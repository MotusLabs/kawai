// Per-team Metrics tab snapshots (team-process-metrics D5). The server
// computes metrics at read time and sends one authoritative snapshot per
// open, refresh, and report commit; this store keeps the newest one for the
// window and slice the tab last asked for, and drops a late snapshot for an
// earlier request so a quick window switch never flashes stale numbers.
// Window, slice, and collapsed families live in `teamWorkspaceStore`
// (memory only, per team); this store holds server data and the human's
// proposal commands (team-process-metrics D6): each action slot (`decide:<id>`
// or `link:<id>`) arms one command key, reused while its payload is unchanged
// (a resend after a lost result replays), re-minted after a payload change,
// and retired on success; a refusal stays on the slot. A waiting slot's
// guard lives here, not in its control (team-pending-feedback D1): it
// survives the view's close (its cleanup runs on every resubscription), a
// team-key move and any unmount of the control, until its result; a dropped
// connection releases it (`dropPendingCommands`), keeping the id so a resend
// replays. A report outside the snapshot, opened by id,
// lands in `opened` (null when the team has none) and is dropped on close.
// Incident recommendations ride the snapshot whole (read-only advice); an
// attention item's advice link names the one to open in `revealedAdvice`, a
// one-shot target the Metrics view takes once it lists that recommendation,
// and in `pinnedAdvice`, which the view's subscription keeps asking for so the
// snapshot carries it even when it is older than the newest listed. The
// process workflow (digests, advice decisions, interventions, settings,
// experiments) rides the snapshot too; its commands arm slots like proposals
// (`advice:<id>`, `intervention:<id>`, `settings`, `experiment:<id|new>`).
// A slot records the control that armed it (`origin`, team-pending-feedback
// D8): several controls share a slot and all disable while it is busy, but
// only the one that sent the request reads the pending label. The keyed
// Refresh has an entry of its own (`refresh`, D10): it is pending until the
// `process-metrics-refresh-result` carrying its id arrives, never until a
// snapshot (the server also pushes unsolicited ones) or the shared `loading`.
// That flag belongs to the view's newest request: true from the request until
// its answer, the snapshot for its window and slice or, when a keyed Refresh
// made the request, that Refresh's refusal (the server sends no snapshot with
// one). The view keeps which Refresh made its newest request (`requestedBy`);
// an older request's refusal, and a wait a team-key move brought beside the
// view's own, never end `loading`. The tool drill follows the snapshot on
// display (`shown`), never the newest request: while a request owes its
// answer, or was refused, the display still holds an earlier window or slice.
// A team-key move (`rekey`) onto a view that already exists under the new
// key keeps that view's data and adds the moved view's still-owed waits —
// the Refresh and the busy slot records — beside its own (`also`): each
// settles on its own result, and the control reads pending until the last
// one does, then shows the refusal that settled last. A slot record whose
// outcome is unknown — waiting, or released by a dropped connection — keeps
// its id until its own result wherever the move put it, and a resend of its
// payload replays it from behind another record's refusal too; only a
// payload the slot does not hold re-mints the id and takes the slot alone.
import { create } from 'zustand'
import type { ServerMessage } from '@shared/types'
import type { ToolStreakEntry, MetricSlice, MetricWindow, ProcessMetrics } from '@shared/processMetrics'
import type { ProcessReport, ReportFreshness, VersionChange } from '@shared/processReports'
import type { ProcessRecommendationDetail, WorkflowSnapshot } from '@shared/processRecommendations'
import { newClientId } from '../utils/clientId'

export interface MetricsRequest {
  window: MetricWindow
  slice: MetricSlice | null
}

export interface ToolDrillView {
  entries:ToolStreakEntry[]
  total:number|null
  nextCursor:string|null
  cursor:string|null
  loading:boolean
  error:string|null
}

/** One keyed Refresh wait (team-pending-feedback D10): pending from its click until the result carrying its id. */
export interface RefreshWait {
  requestId: string
  state: 'pending' | 'refused'
  error: string | null
}

/** The view's keyed Refresh: the wait its control reads, alone unless a team-key move brought another beside it. */
export interface RefreshEntry {
  requestId: string | null
  state: 'idle' | 'pending' | 'refused'
  error: string | null
  /** Waits another team key's view owed when it moved onto this one: each settles on its own result. */
  also?: RefreshWait[]
}

export const idleRefresh = (): RefreshEntry => ({ requestId: null, state: 'idle', error: null })

export interface MetricsView {
  toolDrill?:ToolDrillView

  open: boolean
  /** The keyed Refresh's wait; it outlives `close`, because its result always arrives (D10). */
  refresh: RefreshEntry
  /** True from a request until its answer: its snapshot, or the refusal of the Refresh that made it. */
  loading: boolean
  requested: MetricsRequest | null
  /** The keyed Refresh that made `requested`, when one did; null when the view's open made it. */
  requestedBy: string | null
  /** The window and slice of the snapshot on display (`metrics`), which the tool drill follows; null before one is shown. */
  shown: MetricsRequest | null
  /** The newest snapshot for `requested`; an earlier request's stays shown while loading. */
  metrics: ProcessMetrics | null
  /** The newest reports plus older ones with work left, with their proposals' derived state. */
  reports: ProcessReport[]
  freshness: ReportFreshness[]
  /** Version changes in the requested window no accepted proposal's link names. */
  unproposed: VersionChange[]
  /** The team's newest incident recommendations with every assessment (read-only advice). */
  recommendations: ProcessRecommendationDetail[]
  /** Digests, decisions, interventions, settings, and experiments (process-workflow-observability); null without the service. */
  workflow: WorkflowSnapshot | null
  /** Armed proposal commands by slot (`decide:<id>`, `link:<id>`). */
  commands: Record<string, ProposalCommand>
  /** Reports opened by id; null when the team has no such report, absent while loading. */
  opened: Record<string, ProcessReport | null>
}

export interface ProposalCommand {
  commandId: string
  /** The payload the key was armed for, serialized. */
  payload: string
  busy: boolean
  error: string | null
  /** The control that armed the slot for this request (D8); alone it reads "Working…" while busy. */
  origin?: string
  /** The slot's other records: another team key's commands it took over, or ones a resend found beside its own; each settles on its own result. */
  also?: ProposalCommand[]
}

/** Every command the slot holds, its own first. */
export const commandsOf = (slot: ProposalCommand | undefined): ProposalCommand[] => slot === undefined ? [] : [slot, ...(slot.also ?? [])]

/** True while the command the control `origin` sent on its slot waits for its result. */
export const slotPending = (slot: ProposalCommand | undefined, origin: string): boolean =>
  commandsOf(slot).some(command => command.busy && command.origin === origin)

/**
 * The slot for `held`, the view's own commands first: the first still owed
 * leads and every other record follows in `also` — one whose outcome is
 * unknown (released by a dropped connection) or one refused keeps its id
 * there until a resend replays it; with nothing held, undefined. With none
 * owed the refusal that settled last (the first) leads.
 */
const packCommands = (held: ProposalCommand[]): ProposalCommand | undefined => {
  const [lead, ...rest] = [...held.filter(command => command.busy), ...held.filter(command => !command.busy)]
  if (!lead) return undefined
  const { also: _nested, ...own } = lead
  return rest.length > 0 ? { ...own, also: rest } : own
}
/** The slot once the command `commandId` settles: gone on success, a refusal otherwise. */
const settleCommands = (held: ProposalCommand[], commandId: string, error: string | null): ProposalCommand | undefined => {
  const settled = held.find(command => command.commandId === commandId)!
  const others = held.filter(command => command.commandId !== commandId)
  return packCommands([
    ...others.filter(command => command.busy),
    ...(error === null ? [] : [{ ...settled, busy: false, error }]),
    ...others.filter(command => !command.busy),
  ])
}
/** A dropped connection: each owed command is released, keeping its id so a resend replays; a refusal stays. */
const releasedSlot = (slot: ProposalCommand): ProposalCommand =>
  packCommands(commandsOf(slot).map(command => command.busy ? { ...command, busy: false, error: null } : command))!

/** Every wait the entry holds, its own first. */
const waitsOf = (refresh: RefreshEntry): RefreshWait[] => refresh.state === 'idle' ? [] : [
  { requestId: refresh.requestId!, state: refresh.state, error: refresh.error }, ...(refresh.also ?? []),
]
/**
 * The entry for `waits`, its own first: the first still owed leads and the
 * others follow in `also`; with none owed the refusal that settled last (the
 * first) leads alone; with nothing left the entry is idle.
 */
const packWaits = (waits: RefreshWait[]): RefreshEntry => {
  const [lead, ...rest] = [...waits.filter(wait => wait.state === 'pending'), ...waits.filter(wait => wait.state === 'refused')]
  if (!lead) return idleRefresh()
  return lead.state === 'pending' && rest.length > 0 ? { ...lead, also: rest } : { ...lead }
}
/** The entry once the pending wait `requestId` settles: gone on success, a refusal otherwise; null when no pending wait carries the id. */
const settleWaits = (held: RefreshWait[], requestId: string, refusal: RefreshWait | null): RefreshEntry | null => {
  if (!held.some(wait => wait.state === 'pending' && wait.requestId === requestId)) return null
  const others = held.filter(wait => wait.requestId !== requestId)
  return packWaits([
    ...others.filter(wait => wait.state === 'pending'),
    ...(refusal === null ? [] : [refusal]),
    ...others.filter(wait => wait.state === 'refused'),
  ])
}
// A team-key move onto an existing view: the existing view keeps its data, and
// the moved view's still-owed waits are added beside its own, existing first.
// A refusal the moved view had shown does not travel (it described data that
// is dropped). A moved wait takes the entry as a new click would: the
// existing view's earlier refusal does not return.
const mergeWaits = (kept: RefreshEntry, moved: RefreshEntry): RefreshEntry => {
  const owed = waitsOf(moved).filter(wait => wait.state === 'pending')
  return owed.length === 0 ? kept : packWaits([...waitsOf(kept).filter(wait => wait.state === 'pending'), ...owed])
}
/**
 * The existing view's slots with the moved view's records beside them. A
 * moved wait takes the slot as a new click would: the existing slot's
 * earlier refusal leaves it and does not return after the result. A command
 * a dropped connection released travels too, with the id a resend replays;
 * while only such a one joins, the existing slot stays as it is — a refusal
 * is presentation, and no wait took the slot. A refusal the moved view had
 * shown does not travel (it described data that is dropped).
 */
const mergeCommands = (kept: Record<string, ProposalCommand>, moved: Record<string, ProposalCommand>): Record<string, ProposalCommand> => {
  const commands = { ...kept }
  for (const [slot, command] of Object.entries(moved)) {
    const traveling = commandsOf(command).filter(record => record.busy || record.error === null)
    if (traveling.length === 0) continue
    // What the existing slot keeps beside a moved wait: its owed commands, and a released command's id for a resend.
    const staying = traveling.some(record => record.busy)
      ? commandsOf(kept[slot]).filter(record => record.busy || record.error === null)
      : commandsOf(kept[slot])
    commands[slot] = packCommands([...staying, ...traveling])!
  }
  return commands
}

export const closedMetricsView = (): MetricsView => ({
  open: false, loading: false, requested: null, requestedBy: null, shown: null, metrics: null, reports: [], freshness: [], unproposed: [], recommendations: [], workflow: null, commands: {}, opened: {},
  refresh: idleRefresh(),
})

const mintCommandId = () => newClientId()

const sameRequest = (a: MetricsRequest | null, window: MetricWindow, slice: MetricSlice | null) =>
  a !== null && a.window === window && JSON.stringify(a.slice) === JSON.stringify(slice)

interface MetricsState {
  views: Record<string, MetricsView>
  /** Per team key: the recommendation an attention item's advice link asked to open (D6). */
  revealedAdvice: Record<string, string>
  /** Per team key: the latest advice-link target, requested with every Metrics open and refresh. */
  pinnedAdvice: Record<string, string>
  revealAdvice: (teamKey: string, recommendationId: string) => void
  /** The view opened it: the one-shot target is spent. */
  clearRevealedAdvice: (teamKey: string) => void
  /** The view asked for a window and slice: its open, or the keyed Refresh `by`, whose refusal answers it too. */
  request: (teamKey: string, request: MetricsRequest, by?: string | null) => void
  /** The view's subscription ended: closed and no longer loading; its commands keep their guards. */
  close: (teamKey: string) => void
  /**
   * Move a view to the chat's new team key. Onto a view already under the new key, that view
   * keeps its data and the moved view's still-owed waits join its own, released commands too.
   */
  rekey: (from: string, to: string) => void
  /** The frame asking for a page of the shown snapshot's abandoned streaks (the first, or the one after `cursor`); null when the view shows none or a page is owed. */
  requestToolPage:(teamKey:string,cursor:string|null)=>Extract<import('@shared/metricsMessages').MetricsClientMessage,{type:'process-tool-drill-page'}>|null
  applyToolPage:(message:Extract<ServerMessage,{type:'process-tool-drill-page'}>)=>void
  applySnapshot: (message: Extract<ServerMessage, { type: 'process-metrics-snapshot' }>) => void
  /** Arm (or reuse) the slot's command key for `payload`, sent by the control `origin`; returns the key. */
  arm: (teamKey: string, slot: string, payload: unknown, origin?: string) => string
  applyResult: (message: Extract<ServerMessage, { type: 'process-proposal-result' }>) => void
  /** Begin the view's keyed Refresh: the request id its frame carries, or null while one is pending (nothing to send). */
  beginRefresh: (teamKey: string) => string | null
  /**
   * Settle the view's keyed Refresh from the result carrying one of its waits' ids (D10); a result for any other id
   * changes nothing. A refusal also ends `loading` when its wait is the Refresh that made the view's newest request.
   */
  applyRefreshResult: (message: Extract<ServerMessage, { type: 'process-metrics-refresh-result' }>) => void
  /** The connection dropped (releaseStrandedWaits): every pending Refresh returns to idle; a refusal is kept. */
  dropPendingRefresh: () => void
  /** The connection dropped (releaseStrandedWaits): every waiting command is released, not busy and with no refusal, keeping its id. */
  dropPendingCommands: () => void
  applyReport: (message: Extract<ServerMessage, { type: 'process-report-detail' }>) => void
  /** Drop a report opened by id (the view closed it). */
  forgetReport: (teamKey: string, reportId: string) => void
}

export const useMetricsStore = create<MetricsState>((set, get) => ({
  views: {},
  revealedAdvice: {},
  pinnedAdvice: {},
  revealAdvice: (teamKey, recommendationId) => set(state => ({
    revealedAdvice: { ...state.revealedAdvice, [teamKey]: recommendationId },
    pinnedAdvice: { ...state.pinnedAdvice, [teamKey]: recommendationId },
  })),
  clearRevealedAdvice: teamKey => set(state => {
    if (!(teamKey in state.revealedAdvice)) return state
    const { [teamKey]: _spent, ...rest } = state.revealedAdvice
    return { revealedAdvice: rest }
  }),
  request: (teamKey, request, by = null) => set(state => {
    const view = state.views[teamKey] ?? closedMetricsView()
    return { views: { ...state.views, [teamKey]: { ...view, open: true, loading: true, requested: request, requestedBy: by,toolDrill:undefined } } }
  }),
  close: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    // The commands stay as they are (team-pending-feedback D1): a waiting one is released by its
    // result or by a dropped connection, never by the view's own resubscription.
    return { views: { ...state.views, [teamKey]: { ...view, open: false, loading: false, toolDrill: undefined } } }
  }),
  rekey: (from, to) => set(state => {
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
    // The moved view's still-owed waits (the keyed Refresh, busy slot records) travel, and so
    // does a command a drop released, with the id a resend replays; each settles on its own
    // result (team-pending-feedback D1).
    return { views: { ...views, [to]: {
      ...kept, refresh: mergeWaits(kept.refresh, moved.refresh), commands: mergeCommands(kept.commands, moved.commands),
    } } }
  }),
  // The drill follows the snapshot on display, never the newest request: while a request owes its answer, or was
  // refused, the display still holds an earlier window or slice, and the newer request's page would not be its data.
  requestToolPage:(teamKey,cursor)=>{
    const view=get().views[teamKey]
    if(!view?.open||!view.shown||view.toolDrill?.loading)return null
    if(cursor!==null&&view.toolDrill?.nextCursor!==cursor)return null
    const prior=cursor===null?{entries:[],total:null,nextCursor:null}:view.toolDrill!
    set(state=>({views:{...state.views,[teamKey]:{...view,toolDrill:{...prior,cursor,loading:true,error:null}}}}))
    return {type:'process-tool-drill-page',teamPath:teamKey,...view.shown,pageSize:50,cursor}
  },
  applyToolPage:message=>set(state=>{
    const view=state.views[message.teamPath],page=view?.toolDrill
    if(!view?.open||!page?.loading||!sameRequest(view.shown,message.window,message.slice)||
      message.pageSize!==50||page.cursor!==message.cursor)return state
    const next='error'in message?{...page,loading:false,error:message.error}:
      {...page,loading:false,error:null,total:message.total,nextCursor:message.nextCursor,
        entries:message.cursor===null?message.entries:[...page.entries,...message.entries]}
    return {views:{...state.views,[message.teamPath]:{...view,toolDrill:next}}}
  }),
  applySnapshot: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open || !sameRequest(view.requested, message.window, message.slice)) return state
    // The drill follows the snapshot on display: one for another window or slice replaces it, and the drill's page goes with it.
    const shown: MetricsRequest = { window: message.window, slice: message.slice }
    return { views: { ...state.views, [message.teamPath]: {
      ...view, loading: false, shown, ...(sameRequest(view.shown, message.window, message.slice) ? {} : { toolDrill: undefined }),
      metrics: message.metrics, reports: message.reports, freshness: message.freshness, unproposed: message.unproposed,
      recommendations: message.recommendations ?? [], workflow: message.workflow ?? null,
    } } }
  }),
  arm: (teamKey, slot, payload, origin) => {
    const serialized = JSON.stringify(payload)
    // The slot armed for this payload. The record that already holds it — wherever a team-key
    // move put it, behind another record's refusal too — is reused, and one whose outcome is
    // unknown before a refused one with the same payload; every other record stays beside it.
    // A payload the slot does not hold is a re-mint: a new id leads, the released and refused
    // records leave, and a record still owed stays.
    const armSlot = (view: MetricsView): ProposalCommand => {
      const held = commandsOf(view.commands[slot])
      const same = held.filter(command => command.payload === serialized)
      const matched = same.find(command => command.busy || command.error === null) ?? same[0]
      const armed: ProposalCommand = {
        commandId: matched?.commandId ?? mintCommandId(), payload: serialized, busy: true, error: null, ...(origin === undefined ? {} : { origin }),
      }
      const beside = matched ? held.filter(command => command !== matched) : held.filter(command => command.busy)
      return packCommands([armed, ...beside])!
    }
    const armed = armSlot(get().views[teamKey] ?? closedMetricsView())
    set(state => {
      const latest = state.views[teamKey] ?? closedMetricsView()
      return { views: { ...state.views, [teamKey]: { ...latest, commands: { ...latest.commands, [slot]: armed } } } }
    })
    return armed.commandId
  },
  applyResult: message => set(state => {
    const view = state.views[message.teamPath]
    // The slot holding this command, wherever a team-key move put it.
    const slot = view && Object.keys(view.commands).find(key => commandsOf(view.commands[key]).some(command => command.commandId === message.commandId))
    if (!view || !slot) return state
    const commands = { ...view.commands }
    const settled = settleCommands(commandsOf(commands[slot]), message.commandId, message.error ? message.error : null)
    if (settled === undefined) delete commands[slot]
    else commands[slot] = settled
    return { views: { ...state.views, [message.teamPath]: { ...view, commands } } }
  }),
  beginRefresh: teamKey => {
    const view = get().views[teamKey] ?? closedMetricsView()
    // A second activation while the request waits sends nothing (I1).
    if (view.refresh.state === 'pending') return null
    const requestId = mintCommandId()
    set(state => {
      const latest = state.views[teamKey] ?? closedMetricsView()
      return { views: { ...state.views, [teamKey]: { ...latest, refresh: { requestId, state: 'pending', error: null } } } }
    })
    return requestId
  },
  applyRefreshResult: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view) return state
    // Only a waiting request's own result settles it; a later or foreign id changes nothing.
    const refusal: RefreshWait | null = message.ok || message.superseded === true
      ? null
      : { requestId: message.requestId, state: 'refused', error: message.error }
    const settled = settleWaits(waitsOf(view.refresh), message.requestId, refusal)
    if (settled === null) return state
    // A refusal is also the answer to the request its Refresh made, since the server sends no snapshot with
    // one: it ends the shared `loading` only when that request is the view's newest. A wait a later request
    // left behind, or a team-key move brought beside the view's own, answers no request of this view.
    const answered = refusal !== null && view.requestedBy === message.requestId
    return { views: { ...state.views, [message.teamPath]: { ...view, refresh: settled, ...(answered ? { loading: false } : {}) } } }
  }),
  dropPendingRefresh: () => set(state => {
    const waiting = Object.keys(state.views).filter(teamKey => state.views[teamKey]!.refresh.state === 'pending')
    if (waiting.length === 0) return state
    const views = { ...state.views }
    // A wait brought by a team-key move goes with it; a refusal shown before stays (it is not pending).
    for (const teamKey of waiting) views[teamKey] = { ...views[teamKey]!, refresh: idleRefresh() }
    return { views }
  }),
  dropPendingCommands: () => set(state => {
    const owing = Object.keys(state.views).filter(teamKey => Object.values(state.views[teamKey]!.commands).some(command => command.busy))
    if (owing.length === 0) return state
    const views = { ...state.views }
    for (const teamKey of owing) {
      const commands: Record<string, ProposalCommand> = {}
      for (const [slot, command] of Object.entries(views[teamKey]!.commands)) commands[slot] = releasedSlot(command)
      views[teamKey] = { ...views[teamKey]!, commands }
    }
    return { views }
  }),
  applyReport: message => set(state => {
    const view = state.views[message.teamPath] ?? closedMetricsView()
    return { views: { ...state.views, [message.teamPath]: { ...view, opened: { ...view.opened, [message.reportId]: message.report } } } }
  }),
  forgetReport: (teamKey, reportId) => set(state => {
    const view = state.views[teamKey]
    if (!view || !(reportId in view.opened)) return state
    const opened = { ...view.opened }
    delete opened[reportId]
    return { views: { ...state.views, [teamKey]: { ...view, opened } } }
  }),
}))
