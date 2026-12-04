// The flow strip as Tasks and Today host it (team-workspace-redesign D4): on
// Tasks a stage toggles the list's stage filter (the team's kept `tasks`
// filters, so it survives opening a task); on Today a stage opens Tasks with
// that filter set. Both carry the strip's Flag at N+ rounds control.
import type { TeamTaskRow } from '@shared/teamWorkspace'
import type { SendClientMessage } from '@shared/types'
import { FLOW_STAGES, type FlowStage } from '@shared/flowStrip'
import { useTeamWorkspaceDataStore } from '../../../stores/teamWorkspaceDataStore'
import { useTeamWorkspaceStore } from '../../../stores/teamWorkspaceStore'
import FlowStrip from './FlowStrip'
import ReworkThresholdControl from './ReworkThresholdControl'

export default function TasksFlowStrip({ teamPath, rows, mode, connected, sendMessage, onOpenTask, onOpenTasks }: {
  teamPath: string
  rows: readonly TeamTaskRow[]
  /** `tasks`: a stage toggles the filter in place; `today`: it opens Tasks filtered. */
  mode: 'tasks' | 'today'
  connected: boolean
  sendMessage: SendClientMessage
  onOpenTask: (taskId: string) => void
  /** Today only: show the Tasks area. */
  onOpenTasks?: () => void
}) {
  const threshold = useTeamWorkspaceDataStore(state => state.views[teamPath]?.snapshot?.reworkAlertRounds)
  const stored = useTeamWorkspaceStore(state => state.views[teamPath]?.tabs.tasks.filters.flowStage)
  const selected = mode === 'tasks' && typeof stored === 'string' && FLOW_STAGES.includes(stored as FlowStage) ? stored as FlowStage : null
  const onStage = (stage: FlowStage) => {
    const store = useTeamWorkspaceStore.getState()
    if (mode === 'tasks') {
      store.setFilters(teamPath, 'tasks', { flowStage: selected === stage ? undefined : stage })
      return
    }
    store.setFilters(teamPath, 'tasks', { flowStage: stage })
    onOpenTasks?.()
  }
  return <FlowStrip rows={rows} reworkAlertRounds={threshold} selected={selected} onStage={onStage} onOpenTask={onOpenTask}
    thresholdControl={<ReworkThresholdControl teamPath={teamPath} value={threshold} connected={connected} sendMessage={sendMessage} />} />
}
