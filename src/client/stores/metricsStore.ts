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
// and retired on success; a refusal stays on the slot. Closing the view (its
// cleanup runs on every reconnect) clears waiting slots, so a lost result
// never leaves a card busy. A report outside the snapshot, opened by id,
// lands in `opened` (null when the team has none) and is dropped on close.
// Incident recommendations ride the snapshot whole (read-only advice); an
// attention item's advice link names the one to open in `revealedAdvice`, a
// one-shot target the Metrics view takes once it lists that recommendation,
// and in `pinnedAdvice`, which the view's subscription keeps asking for so the
// snapshot carries it even when it is older than the newest listed. The
// process workflow (digests, advice decisions, interventions, settings,
// experiments) rides the snapshot too; its commands arm slots like proposals
// (`advice:<id>`, `intervention:<id>`, `settings`, `experiment:<id|new>`).
import { create } from 'zustand'
import type { ServerMessage } from '@shared/types'
import type { ToolStreakEntry, MetricSlice, MetricWindow, ProcessMetrics } from '@shared/processMetrics'
import type { ProcessReport, ReportFreshness, VersionChange } from '@shared/processReports'
import type { ProcessRecommendationDetail, WorkflowSnapshot } from '@shared/processRecommendations'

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

export interface MetricsView {
  toolDrill?:ToolDrillView

  open: boolean
  /** True from a request until its snapshot arrives. */
  loading: boolean
  requested: MetricsRequest | null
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
}

export const closedMetricsView = (): MetricsView => ({
  open: false, loading: false, requested: null, metrics: null, reports: [], freshness: [], unproposed: [], recommendations: [], workflow: null, commands: {}, opened: {},
})

const mintCommandId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `cmd-${Date.now()}-${Math.random()}`)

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
  /** The tab asked for a window and slice (an open or a refresh). */
  request: (teamKey: string, request: MetricsRequest) => void
  close: (teamKey: string) => void
  /** Move a view to the chat's new team key; a view already under the new key wins. */
  rekey: (from: string, to: string) => void
  requestToolPage:(teamKey:string,cursor:string|null)=>Extract<import('@shared/metricsMessages').MetricsClientMessage,{type:'process-tool-drill-page'}>|null
  applyToolPage:(message:Extract<ServerMessage,{type:'process-tool-drill-page'}>)=>void
  applySnapshot: (message: Extract<ServerMessage, { type: 'process-metrics-snapshot' }>) => void
  /** Arm (or reuse) the slot's command key for `payload` and mark it busy; returns the key. */
  arm: (teamKey: string, slot: string, payload: unknown) => string
  applyResult: (message: Extract<ServerMessage, { type: 'process-proposal-result' }>) => void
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
  request: (teamKey, request) => set(state => {
    const view = state.views[teamKey] ?? closedMetricsView()
    return { views: { ...state.views, [teamKey]: { ...view, open: true, loading: true, requested: request,toolDrill:undefined } } }
  }),
  close: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    const commands = Object.fromEntries(Object.entries(view.commands).map(([slot, command]) => [slot, { ...command, busy: false }]))
    return { views: { ...state.views, [teamKey]: { ...view, open: false, loading: false, commands,toolDrill:undefined } } }
  }),
  rekey: (from, to) => set(state => {
    const view = state.views[from]
    if (!view || from === to) return state
    const views = { ...state.views }
    delete views[from]
    if (!views[to]) views[to] = view
    return { views }
  }),
  requestToolPage:(teamKey,cursor)=>{
    const view=get().views[teamKey]
    if(!view?.open||!view.requested||view.toolDrill?.loading)return null
    if(cursor!==null&&view.toolDrill?.nextCursor!==cursor)return null
    const prior=cursor===null?{entries:[],total:null,nextCursor:null}:view.toolDrill!
    set(state=>({views:{...state.views,[teamKey]:{...view,toolDrill:{...prior,cursor,loading:true,error:null}}}}))
    return {type:'process-tool-drill-page',teamPath:teamKey,...view.requested,pageSize:50,cursor}
  },
  applyToolPage:message=>set(state=>{
    const view=state.views[message.teamPath],page=view?.toolDrill
    if(!view?.open||!page?.loading||!sameRequest(view.requested,message.window,message.slice)||
      message.pageSize!==50||page.cursor!==message.cursor)return state
    const next='error'in message?{...page,loading:false,error:message.error}:
      {...page,loading:false,error:null,total:message.total,nextCursor:message.nextCursor,
        entries:message.cursor===null?message.entries:[...page.entries,...message.entries]}
    return {views:{...state.views,[message.teamPath]:{...view,toolDrill:next}}}
  }),
  applySnapshot: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open || !sameRequest(view.requested, message.window, message.slice)) return state
    return { views: { ...state.views, [message.teamPath]: {
      ...view, loading: false, metrics: message.metrics, reports: message.reports, freshness: message.freshness, unproposed: message.unproposed,
      recommendations: message.recommendations ?? [], workflow: message.workflow ?? null,
    } } }
  }),
  arm: (teamKey, slot, payload) => {
    const serialized = JSON.stringify(payload)
    const view = get().views[teamKey] ?? closedMetricsView()
    const current = view.commands[slot]
    const commandId = current && current.payload === serialized ? current.commandId : mintCommandId()
    set(state => {
      const latest = state.views[teamKey] ?? closedMetricsView()
      return { views: { ...state.views, [teamKey]: {
        ...latest, commands: { ...latest.commands, [slot]: { commandId, payload: serialized, busy: true, error: null } },
      } } }
    })
    return commandId
  },
  applyResult: message => set(state => {
    const view = state.views[message.teamPath]
    const slot = view && Object.keys(view.commands).find(key => view.commands[key]!.commandId === message.commandId)
    if (!view || !slot) return state
    const commands = { ...view.commands }
    if (message.error) commands[slot] = { ...commands[slot]!, busy: false, error: message.error }
    else delete commands[slot]
    return { views: { ...state.views, [message.teamPath]: { ...view, commands } } }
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
