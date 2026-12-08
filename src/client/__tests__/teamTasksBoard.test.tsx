// Tasks layouts (team-workspace-redesign D7, AH1): Board, List, and Tree
// over the same filtered tasks; Board columns follow D4's stage mapping; a
// selected card opens a side sheet beside the columns, reports the selection
// to the host (the URL id), expands to the full page, and closes on Back —
// the sheet's own and the browser's, which reaches the store as a cleared
// selection. A Tasks strip stage filters the board; a Today stage opens
// Tasks with that filter.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { TeamTaskSummary } from '@shared/teamTasks'
import type { TeamTaskRow } from '@shared/teamWorkspace'
import TeamTasksView from '../components/team/TeamTasksView'
import TasksFlowStrip from '../components/team/flow/TasksFlowStrip'
import { boardColumns, tasksLayoutOf } from '../components/team/TaskBoard'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'

// @covers: team-workspace › Closed task rows are sent only to a view that lists them › The Tasks area keeps closed-task filters exact
// @covers: team-workspace › Closed task rows are sent only to a view that lists them › The Tasks area still finds closed tasks by search
// @covers: team-workspace › Closed task rows are sent only to a view that lists them › Row-dependent filters wait for the matching snapshot
test('T1–T3: Board filters and search use closed rows and pending row filters preserve explicit ID lookup', () => {
  const done = 'task-abcd0001', other = 'task-aaaa0002', cancelled = 'task-aaaa0003'
  const tasks = [summary(done, { status: 'done' }), summary(other, { status: 'done' }),
    summary(cancelled, { status: 'cancelled', title: 'Cancelled fixture' })]
  const projection = [row(done, null, { status: 'done', groupId: 'G' }), row(other, null, { status: 'done', groupId: 'other' }),
    row(cancelled, null, { status: 'cancelled', title: 'Cancelled fixture' })]
  useTeamWorkspaceStore.getState().open('dev')
  useTeamTaskStore.getState().open('dev')
  const view = { ...useTeamTaskStore.getState().views.dev!, tasks, loading: false }
  const element = (rows?: TeamTaskRow[]) => <TeamTasksView teamPath="dev" projectPath="/repo" view={view} rows={rows} sendMessage={() => {}} connected />
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(element()) })
  mounted.push(renderer)
  const cards = () => byId(renderer, 'task-card').map(node => node.props['data-task-id'])
  const filters = (more: Record<string, string | boolean> = {}) => act(() => {
    useTeamWorkspaceStore.getState().setFilters('dev', 'tasks', {
      layout: 'board', status: undefined, group: undefined, worktree: undefined, plan: undefined,
      awaitingHuman: undefined, awaitingAcceptance: undefined, flowStage: undefined, ...more,
    })
  })
  const rowFilters: Array<Record<string, string | boolean>> = [{ group: 'G' }, { worktree: '/work' }, { plan: 'plan-id' },
    { flowStage: 'review' }, { awaitingHuman: true }, { awaitingAcceptance: true }]
  for (const filter of rowFilters) {
    filters({ status: 'done', ...filter })
    expect(cards(), JSON.stringify(filter)).toEqual([])
    expect(renderer.root.findAllByProps({ role: 'status' }).some(node => node.children.includes('Loading tasks…'))).toBe(true)
  }
  filters({ status: 'done', group: 'G' })
  act(() => { useTeamWorkspaceStore.getState().setSearch('dev', 'tasks', 'abcd0001') })
  expect(cards()).toEqual([done])
  act(() => { useTeamWorkspaceStore.getState().setSearch('dev', 'tasks', '') })
  act(() => renderer.update(element(projection)))
  expect(cards()).toEqual([done])
  filters()
  act(() => { useTeamWorkspaceStore.getState().setSearch('dev', 'tasks', 'Cancelled fixture') })
  expect(cards()).toEqual([cancelled])
})

const summary = (id: string, extra: Partial<TeamTaskSummary> = {}): TeamTaskSummary => ({
  id, teamId: 'team', title: `Task ${id}`, status: 'open', creator: { kind: 'human', sessionId: null }, parentId: null,
  worktree: null, openspecChange: null, revision: 1, direction: `Direction of ${id}`, acceptance: null,
  createdAt: '2026-10-11T00:00:00.000Z', updatedAt: '2026-10-11T00:00:00.000Z', participants: [], assignment: null, ...extra,
})
const row = (id: string, stage: TeamTaskRow['stage'], extra: Partial<TeamTaskRow> = {}): TeamTaskRow => ({
  id, title: `Task ${id}`, status: 'open', stage, accountable: null, groupId: null, worktree: null,
  waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false,
  stageSince: '2026-10-14T00:00:00.000Z', reworkRounds: 0, planId: null, reworkStuck: false, ...extra,
})

const tasks = [summary('plan'), summary('write'), summary('fix', { parentId: 'write' }), summary('review1'), summary('review2'), summary('qa'), summary('accept'), summary('fresh')]
const rows = [
  row('plan', 'unstarted'), row('write', 'implementing'), row('fix', 'fixes-requested', { reworkRounds: 2 }),
  row('review1', 'in-review'), row('review2', 'in-review'), row('qa', 'ready-for-qa'), row('accept', 'awaiting-acceptance'),
]

const byId = (renderer: TestRenderer.ReactTestRenderer, id: string) => renderer.root.findAll(node => node.props['data-testid'] === id)
const cardsIn = (renderer: TestRenderer.ReactTestRenderer) => Object.fromEntries(byId(renderer, 'task-board-column')
  .map(column => [column.props['data-column'], column.findAll(node => node.props['data-testid'] === 'task-card').map(card => card.props['data-task-id'])]))

const mounted: TestRenderer.ReactTestRenderer[] = []
function Host({ selected }: { selected: (string | null)[] }) {
  const view = useTeamTaskStore(state => state.views.dev)!
  return <TeamTasksView teamPath="dev" projectPath="/repo" view={view} rows={rows} sendMessage={() => {}} connected
    onSelectedTask={id => selected.push(id)} />
}
const mount = (selected: (string | null)[] = []) => {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    useTeamTaskStore.getState().open('dev')
    useTeamTaskStore.setState(state => ({ views: { ...state.views, dev: { ...state.views.dev!, loading: false, tasks } } }))
    renderer = TestRenderer.create(<Host selected={selected} />)
  })
  mounted.push(renderer)
  return renderer
}
const layout = (renderer: TestRenderer.ReactTestRenderer, next: 'board' | 'list' | 'tree') =>
  act(() => { byId(renderer, `task-layout-${next}`)[0]!.props.onClick() })

const realFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch
  useTeamWorkspaceStore.setState({ views: {} })
})
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
  globalThis.fetch = realFetch
  useTeamTaskStore.setState({ views: {} })
  useTeamWorkspaceStore.setState({ views: {} })
})

test('Board columns follow D4’s stage mapping; an undescribed task sits in Other', () => {
  const renderer = mount()
  layout(renderer, 'board')
  expect(cardsIn(renderer)).toEqual({
    planning: ['plan'], writing: ['write', 'fix'], review: ['review1', 'review2'], qa: ['qa'], accept: ['accept'], other: ['fresh'],
  })
  expect(byId(renderer, 'task-card-rounds').map(node => node.parent?.props['data-task-id'])).toEqual(['fix'])
  // Other shows only while it holds a card.
  expect(boardColumns([summary('plan')], new Map(rows.map(r => [r.id, r]))).map(column => column.column))
    .toEqual(['planning', 'writing', 'review', 'qa', 'accept'])
})

test('List flattens the tree, Tree keeps parents, and the layout is kept with the team’s filters', () => {
  const renderer = mount()
  const articles = () => renderer.root.findAll(node => node.type === 'article' && !!node.props['data-task-id']).map(node => node.props['data-task-id'])
  expect(byId(renderer, 'task-layout-tree')[0]!.props['aria-pressed']).toBe(true)
  expect(byId(renderer, 'task-parent-toggle')).toHaveLength(1)
  layout(renderer, 'list')
  expect(articles()).toEqual(['plan', 'write', 'fix', 'review1', 'review2', 'qa', 'accept', 'fresh'])
  expect(byId(renderer, 'task-parent-toggle')).toHaveLength(0)
  expect(useTeamWorkspaceStore.getState().views.dev?.tabs.tasks.filters.layout).toBe('list')
  layout(renderer, 'tree')
  expect(useTeamWorkspaceStore.getState().views.dev?.tabs.tasks.filters.layout).toBeUndefined()
  expect(tasksLayoutOf('board')).toBe('board')
  expect(tasksLayoutOf('grid')).toBe('tree')
  expect(tasksLayoutOf(undefined)).toBe('tree')
})

test('AH1: selecting a Board card sets the URL id and opens the side sheet; Back closes it', () => {
  const selected: (string | null)[] = []
  const renderer = mount(selected)
  layout(renderer, 'board')
  act(() => { byId(renderer, 'task-card').find(card => card.props['data-task-id'] === 'review1')!.props.onClick() })
  expect(selected).toEqual(['review1'])
  // The sheet sits beside the board, which stays.
  expect(byId(renderer, 'task-sheet')).toHaveLength(1)
  expect(byId(renderer, 'task-board')).toHaveLength(1)
  expect(byId(renderer, 'task-card').find(card => card.props['data-task-id'] === 'review1')!.props['aria-current']).toBe('true')
  // The sheet's Back clears the selection and the URL id.
  const back = byId(renderer, 'task-sheet')[0]!.findAll(node => node.type === 'button' && node.children.includes('All tasks'))[0]!
  act(() => { back.props.onClick() })
  expect(selected).toEqual(['review1', null])
  expect(byId(renderer, 'task-sheet')).toHaveLength(0)
  // The browser's Back reaches the store as a cleared selection (tasksEntrySelection).
  act(() => { byId(renderer, 'task-card').find(card => card.props['data-task-id'] === 'qa')!.props.onClick() })
  expect(byId(renderer, 'task-sheet')).toHaveLength(1)
  act(() => { useTeamTaskStore.getState().select('dev', null) })
  expect(byId(renderer, 'task-sheet')).toHaveLength(0)
  expect(byId(renderer, 'task-board')).toHaveLength(1)
})

test('the side sheet expands to the full page, and a new selection opens as a sheet again', () => {
  const renderer = mount()
  layout(renderer, 'board')
  act(() => { byId(renderer, 'task-card')[0]!.props.onClick() })
  act(() => { byId(renderer, 'task-sheet-expand')[0]!.props.onClick() })
  expect(byId(renderer, 'task-sheet')).toHaveLength(0)
  expect(byId(renderer, 'task-board')).toHaveLength(0)
  act(() => { useTeamTaskStore.getState().select('dev', 'qa') })
  expect(byId(renderer, 'task-sheet')).toHaveLength(1)
})

test('List and Tree open a selection as the full page', () => {
  const renderer = mount()
  layout(renderer, 'list')
  act(() => { useTeamTaskStore.getState().select('dev', 'plan') })
  expect(byId(renderer, 'task-sheet')).toHaveLength(0)
  expect(byId(renderer, 'task-layouts')).toHaveLength(0)
})

// @covers: team-workspace › The task flow strip shows where work piles up › A stage filters the board
test('Review on the Tasks strip filters the board to tasks in review and is marked pressed', () => {
  const renderer = mount()
  layout(renderer, 'board')
  act(() => { byId(renderer, 'flow-stage-review')[0]!.props.onClick() })
  expect(byId(renderer, 'flow-stage-review')[0]!.props['aria-pressed']).toBe(true)
  expect(byId(renderer, 'task-card').map(card => card.props['data-task-id'])).toEqual(['review1', 'review2'])
  act(() => { byId(renderer, 'flow-stage-review')[0]!.props.onClick() })
  expect(byId(renderer, 'flow-stage-review')[0]!.props['aria-pressed']).toBe(false)
  expect(byId(renderer, 'task-card')).toHaveLength(8)
})

// @covers: team-workspace › The task flow strip shows where work piles up › Today opens a stage filter
test('a stage on Today opens Tasks with that stage filter', () => {
  const opened: string[] = []
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    useTeamWorkspaceStore.getState().open('dev')
    renderer = TestRenderer.create(<TasksFlowStrip teamPath="dev" rows={rows} mode="today" connected sendMessage={() => {}}
      onOpenTask={() => {}} onOpenTasks={() => opened.push('tasks')} />)
  })
  mounted.push(renderer)
  act(() => { byId(renderer, 'flow-stage-qa')[0]!.props.onClick() })
  expect(opened).toEqual(['tasks'])
  expect(useTeamWorkspaceStore.getState().views.dev?.tabs.tasks.filters.flowStage).toBe('qa')
  // The opened Tasks area shows that filter pressed and applied.
  const tasksView = mount()
  expect(byId(tasksView, 'flow-stage-qa')[0]!.props['aria-pressed']).toBe(true)
  layout(tasksView, 'board')
  expect(byId(tasksView, 'task-card').map(card => card.props['data-task-id'])).toEqual(['qa'])
})
