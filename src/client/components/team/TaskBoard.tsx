// The Tasks Board (team-workspace-redesign D7): one column per flow stage —
// Planning, Writing, Review, QA, Accept, from D4's mapping of the workspace
// read model's row stage — and a card per visible task. A task the read model
// has not described yet, or one with no flow stage, sits in **Other**, shown
// only while it holds a card. Selecting a card opens the task in the side
// sheet (the host's selection, which the URL names). A card shows the short
// task id, marked under an id search, and says when only the id search lists
// it past the filters (team-task-id-search D2/D4).
import type { Session } from '@shared/types'
import type { TeamTaskSummary } from '@shared/teamTasks'
import type { TeamTaskRow } from '@shared/teamWorkspace'
import { FLOW_STAGES, FLOW_STAGE_LABELS, flowStageOf, type FlowStage } from '@shared/flowStrip'
import { assignmentLabel } from './assignmentLabel'
import { MarkedText, TaskIdLabel } from './TaskTree'

/** The Tasks area's layouts; Tree is today's parent/subtask view. */
export type TasksLayout = 'board' | 'list' | 'tree'
export const TASKS_LAYOUTS: readonly TasksLayout[] = ['board', 'list', 'tree']
export const TASKS_LAYOUT_LABELS: Record<TasksLayout, string> = { board: 'Board', list: 'List', tree: 'Tree' }

/** The kept `layout` filter as a layout; anything else reads as Tree. */
export function tasksLayoutOf(value: string | boolean | undefined): TasksLayout {
  return typeof value === 'string' && (TASKS_LAYOUTS as readonly string[]).includes(value) ? value as TasksLayout : 'tree'
}

type Column = FlowStage | 'other'
const NONE: ReadonlySet<string> = new Set()

/** The board's columns in order, each with its tasks in the given order. */
export function boardColumns(tasks: readonly TeamTaskSummary[], rows: ReadonlyMap<string, TeamTaskRow>): { column: Column; tasks: TeamTaskSummary[] }[] {
  const byColumn = new Map<Column, TeamTaskSummary[]>([...FLOW_STAGES, 'other' as const].map(column => [column, []]))
  for (const task of tasks) byColumn.get(flowStageOf(rows.get(task.id)?.stage ?? null) ?? 'other')!.push(task)
  return [...byColumn].filter(([column, list]) => column !== 'other' || list.length > 0).map(([column, list]) => ({ column, tasks: list }))
}

export default function TaskBoard({ tasks, rows, needle, sessions, selectedId, outsideFilters = NONE, onSelect }: {
  tasks: readonly TeamTaskSummary[]
  rows: ReadonlyMap<string, TeamTaskRow>
  needle: string
  sessions: Session[]
  selectedId: string | null
  /** Tasks listed only because the search names their id; the filters would hide them. */
  outsideFilters?: ReadonlySet<string>
  onSelect: (taskId: string) => void
}) {
  return <div className="flex min-w-0 gap-3 overflow-x-auto" data-testid="task-board">
    {boardColumns(tasks, rows).map(({ column, tasks: cards }) => <section key={column} data-testid="task-board-column" data-column={column}
      aria-label={column === 'other' ? 'Other' : FLOW_STAGE_LABELS[column]} className="flex w-56 shrink-0 flex-col gap-2">
      <h3 className="text-sm font-medium text-team-text-2">
        {column === 'other' ? 'Other' : FLOW_STAGE_LABELS[column]} <span data-testid="task-board-count">{cards.length}</span>
      </h3>
      {cards.map(task => {
        const row = rows.get(task.id)
        return <button key={task.id} type="button" data-testid="task-card" data-task-id={task.id} aria-current={selectedId === task.id ? 'true' : undefined}
          className={`border p-2 text-left ${selectedId === task.id ? 'border-team-focus' : 'border-team-border'}`} onClick={() => onSelect(task.id)}>
          <span className="block font-medium"><MarkedText text={task.title} needle={needle} /></span>
          <span className="block text-sm text-team-text-2"><TaskIdLabel id={task.id} needle={needle} /></span>
          {outsideFilters.has(task.id) && <span className="block text-sm text-team-text-2" data-testid="task-outside-filters">Hidden by the current filters</span>}
          <span className="block text-sm text-team-text-2">{assignmentLabel(task.assignment, sessions)}</span>
          {(row?.reworkRounds ?? 0) > 0 && <span className="block text-sm text-team-text-2" data-testid="task-card-rounds">
            {row!.reworkRounds} rework round{row!.reworkRounds === 1 ? '' : 's'}
          </span>}
        </button>
      })}
    </section>)}
  </div>
}
