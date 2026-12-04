// The Tasks tab finds a task by its id (team-task-id-search, rows E2–E8,
// A3, A4, I1), driven through the real TeamTasksView and its stores: an id
// match is listed past the filters with a note, Enter opens a single match,
// rows show the short id with its match marked, and the detail shows the
// full id with Copy.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { TeamTaskDetail as Detail, TeamTaskSummary } from '@shared/teamTasks'
import type { TeamTaskRow } from '@shared/teamWorkspace'
import TeamTasksView from '../components/team/TeamTasksView'
import { useTeamTaskStore, type TaskView } from '../stores/teamTaskStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'

const U = 'task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b'
const AB1 = 'task-ab12cd34-0000-4000-8000-000000000001'
const AB2 = 'task-ab34cd56-0000-4000-8000-000000000002'
const OTHER = 'task-0f0f0f0f-0000-4000-8000-000000000003'

const summary = (id: string, extra: Partial<TeamTaskSummary> = {}): TeamTaskSummary => ({
  id, teamId: 'team', title: `Task ${id.slice(5, 9)}`, status: 'open', creator: { kind: 'human', sessionId: null }, parentId: null,
  worktree: null, openspecChange: null, revision: 1, direction: 'Build it', acceptance: null,
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z', participants: [], assignment: null, ...extra,
})
const row = (task: TeamTaskSummary, extra: Partial<TeamTaskRow> = {}): TeamTaskRow => ({
  id: task.id, title: task.title, status: task.status, stage: task.status === 'done' ? null : 'unstarted', accountable: null, groupId: null,
  worktree: null, waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false, ...extra,
})

const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const byId = (renderer: TestRenderer.ReactTestRenderer, id: string) => renderer.root.findAll(node => node.props['data-testid'] === id && typeof node.type === 'string')
const articles = (renderer: TestRenderer.ReactTestRenderer) => renderer.root.findAll(node => node.type === 'article' && !!node.props['data-task-id'])
const visible = (renderer: TestRenderer.ReactTestRenderer) => articles(renderer).map(node => node.props['data-task-id'] as string)
const article = (renderer: TestRenderer.ReactTestRenderer, id: string) => renderer.root.find(node => node.type === 'article' && node.props['data-task-id'] === id)
const has = (node: TestRenderer.ReactTestInstance, testId: string) => node.findAll(child => child.props['data-testid'] === testId && typeof child.type === 'string').length > 0

const mounted: TestRenderer.ReactTestRenderer[] = []
let selections: (string | null)[] = []
const mount = (tasks: TeamTaskSummary[], rows: TeamTaskRow[] = tasks.map(task => row(task)), extra: Partial<TaskView> = {}) => {
  useTeamTaskStore.getState().open('dev')
  const view = { ...useTeamTaskStore.getState().views.dev!, loading: false, tasks, ...extra } as TaskView
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<TeamTasksView teamPath="dev" projectPath="/repo" view={view} rows={rows} sendMessage={() => {}} connected
      onSelectedTask={id => { selections.push(id) }} />)
  })
  mounted.push(renderer)
  return renderer
}
const search = (text: string) => act(() => { useTeamWorkspaceStore.getState().setSearch('dev', 'tasks', text) })
const setFilter = (patch: Record<string, string | boolean | undefined>) => act(() => { useTeamWorkspaceStore.getState().setFilters('dev', 'tasks', patch) })
const input = (renderer: TestRenderer.ReactTestRenderer) => renderer.root.find(node => node.type === 'input' && node.props['aria-label'] === 'Search tasks')
const pressEnter = (renderer: TestRenderer.ReactTestRenderer, isComposing = false) =>
  act(() => { input(renderer).props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing } }) })

// Browser globals the Copy button reaches; restored after every test.
const slots = ['window', 'navigator', 'document'] as const
const originals = Object.fromEntries(slots.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
const define = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })

const realFetch = globalThis.fetch
beforeEach(() => {
  // The groups picker fetches on mount; a pending request keeps its later update out of the tests.
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch
  useTeamWorkspaceStore.setState({ views: {} })
  useTeamTaskStore.setState({ views: {} })
  selections = []
})
afterEach(() => {
  globalThis.fetch = realFetch
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
  for (const key of slots) {
    const descriptor = originals[key]
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else delete (globalThis as Record<string, unknown>)[key]
  }
})

// @covers: team-workspace › Tasks search finds a task by its id › A short id finds its task
test('a short id lists its task with the id match marked, and no other id', () => {
  const renderer = mount([summary(U), summary(OTHER), summary(AB1)])
  search('task-b557e64f')
  expect(visible(renderer)).toEqual([U])
  expect(textOf(byId(renderer, 'task-id-match')[0]!)).toBe('task-b557e64f')
})

// @covers: team-workspace › Tasks search finds a task by its id › Full id, bare UUID, and case
test('the full id as a spaced, uppercase bare UUID lists its task', () => {
  const renderer = mount([summary(U), summary(OTHER)])
  search(' B557E64F-1C2D-4E5F-8A9B-0C1D2E3F4A5B ')
  expect(visible(renderer)).toEqual([U])
})

// @covers: team-workspace › Tasks search finds a task by its id › A short hex word stays a text search
test('E4: a short hex word stays a text search', () => {
  const cafeId = 'task-cafe0000-0000-4000-8000-000000000004'
  const renderer = mount([summary(U, { title: 'Cafe menu' }), summary(cafeId, { title: 'Plain' }), summary(OTHER, { direction: 'open a cafe' })])
  search('cafe')
  expect(visible(renderer)).toEqual([U, OTHER])
  expect(byId(renderer, 'task-id-match')).toHaveLength(0)
})

// @covers: team-workspace › Tasks search finds a task by its id › A closed task is found by its id
test('E3: a done task is listed by its id with no outside-filters note', () => {
  const done = summary(U, { status: 'done' })
  const renderer = mount([done, summary(OTHER)])
  expect(visible(renderer)).toEqual([OTHER])
  search('task-b557e64f')
  expect(visible(renderer)).toEqual([U])
  expect(byId(renderer, 'task-outside-filters')).toHaveLength(0)
})

// @covers: team-workspace › Tasks search finds a task by its id › An id match passes the filters
test('E2: an id match passes the awaiting-human filter with a note; text matches still respect it', () => {
  const target = summary(U)
  const mentionsHidden = summary(OTHER, { direction: 'see task-b557e64f' })
  const mentionsShown = summary(AB1, { direction: 'see task-b557e64f' })
  const rows = [row(target), row(mentionsHidden), row(mentionsShown, { requiresHuman: true, nextAction: 'Decide' })]
  const renderer = mount([target, mentionsHidden, mentionsShown], rows)
  setFilter({ awaitingHuman: true })
  search('task-b557e64f')
  expect(visible(renderer)).toEqual([U, AB1])
  expect(has(article(renderer, U), 'task-outside-filters')).toBe(true)
  expect(has(article(renderer, AB1), 'task-outside-filters')).toBe(false)
})

// @covers: team-workspace › Tasks search finds a task by its id › A subtask found by its id
test('E8: a subtask found by its id is shown under its listed parent', () => {
  const parent = summary(OTHER, { title: 'Parent' })
  const child = summary(U, { title: 'Child', parentId: OTHER })
  const renderer = mount([parent, child])
  search('task-b557e64f')
  expect(visible(renderer)).toEqual([OTHER, U])
  expect(article(renderer, U).props.className).toContain('ml-4')
  expect(article(renderer, OTHER).props.className).not.toContain('ml-4')
})

// @covers: team-workspace › Enter opens the task a search names by id › Enter on a unique id match
test('E5: Enter on a unique id match opens its detail and reports the selection to the URL', () => {
  const renderer = mount([summary(U), summary(OTHER)])
  search('b557e64f')
  pressEnter(renderer)
  expect(useTeamTaskStore.getState().views.dev!.selectedTaskId).toBe(U)
  expect(selections).toEqual([U])
})

test('E5: Enter during IME composition opens nothing', () => {
  const renderer = mount([summary(U)])
  search('b557e64f')
  pressEnter(renderer, true)
  expect(useTeamTaskStore.getState().views.dev!.selectedTaskId).toBeNull()
  expect(selections).toEqual([])
})

// @covers: team-workspace › Enter opens the task a search names by id › Enter on an ambiguous prefix
test('E6: Enter on an ambiguous prefix keeps both tasks listed and opens nothing', () => {
  const renderer = mount([summary(AB1), summary(AB2), summary(U)])
  search('task-ab')
  pressEnter(renderer)
  expect(visible(renderer)).toEqual([AB1, AB2])
  expect(useTeamTaskStore.getState().views.dev!.selectedTaskId).toBeNull()
  expect(selections).toEqual([])
})

test('E7: Enter with no id match shows the empty search and opens nothing', () => {
  const renderer = mount([summary(U)])
  search('task-ffff')
  pressEnter(renderer)
  expect(visible(renderer)).toEqual([])
  expect(textOf(byId(renderer, 'task-no-matches')[0]!)).toBe('No tasks match the search')
  expect(useTeamTaskStore.getState().views.dev!.selectedTaskId).toBeNull()
})

// @covers: team-workspace › Task rows and detail show the task id › Row shows the short id
test('A3: each row shows the short id, and a custom id whole', () => {
  const renderer = mount([summary(U), summary('import-7')])
  expect(byId(renderer, 'task-id').map(textOf)).toEqual(['task-b557e64f', 'import-7'])
})

const detailOf = (task: TeamTaskSummary): Detail => ({ task, revisions: [], journal: [], subtasks: [], assignments: [], messages: [] })

// @covers: team-workspace › Task rows and detail show the task id › Copy the full id
test('A3: the detail shows the full id and Copy writes it', async () => {
  const writes: string[] = []
  define('window', { isSecureContext: true })
  define('navigator', { clipboard: { writeText: (text: string) => { writes.push(text); return Promise.resolve() } } })
  const task = summary(U)
  const renderer = mount([task], [row(task)], { selectedTaskId: U, detail: detailOf(task) })
  expect(textOf(byId(renderer, 'task-detail-id')[0]!)).toBe(U)
  await act(async () => { byId(renderer, 'task-detail-id-copy')[0]!.props.onClick() })
  expect(writes).toEqual([U])
  expect(byId(renderer, 'task-detail-id-copy-failed')).toHaveLength(0)
})

test('A3: a failed copy says so', async () => {
  define('window', { isSecureContext: true })
  define('navigator', { clipboard: { writeText: () => Promise.reject(new Error('NotAllowedError')) } })
  define('document', { addEventListener: () => {}, removeEventListener: () => {}, execCommand: () => false })
  const task = summary(U)
  const renderer = mount([task], [row(task)], { selectedTaskId: U, detail: detailOf(task) })
  await act(async () => { byId(renderer, 'task-detail-id-copy')[0]!.props.onClick() })
  expect(textOf(byId(renderer, 'task-detail-id-copy-failed')[0]!)).toBe('Copy failed — select the id to copy it')
})

test('A4: the placeholder names task ids and the accessible name stays Search tasks', () => {
  const renderer = mount([summary(U)])
  expect(input(renderer).props.placeholder).toBe('Search title, direction, or task id')
})

// I1: a text that is not an id query lists exactly what the title/direction search did.
test('I1: a non-id search lists the same tasks as the title and direction match under the filters', () => {
  const tasks = [summary(U, { title: 'Usage bar' }), summary(OTHER, { direction: 'Fix the usage bar' }), summary(AB1, { status: 'done', title: 'usage bar old' }), summary(AB2)]
  const rows = [row(tasks[0]!, { groupId: 'devs' }), row(tasks[1]!), row(tasks[2]!), row(tasks[3]!)]
  const renderer = mount(tasks, rows)
  search('usage bar')
  expect(visible(renderer)).toEqual([U, OTHER, AB1])
  setFilter({ group: 'devs' })
  expect(visible(renderer)).toEqual([U])
  search('Build')
  expect(visible(renderer)).toEqual([U])
  setFilter({ group: undefined })
  expect(visible(renderer)).toEqual([U, AB1, AB2])
  expect(byId(renderer, 'task-outside-filters')).toHaveLength(0)
})

test('Board: a card shows its short id with the id match marked, and an id match past the filters says so', () => {
  const target = summary(U)
  const other = summary(OTHER)
  const renderer = mount([target, other], [row(target), row(other, { requiresHuman: true, nextAction: 'Decide' })])
  setFilter({ layout: 'board', awaitingHuman: true })
  search('task-b557e64f')
  const cards = renderer.root.findAll(node => node.props['data-testid'] === 'task-card' && typeof node.type === 'string')
  expect(cards.map(card => card.props['data-task-id'])).toEqual([U])
  expect(textOf(cards[0]!.find(node => node.props['data-testid'] === 'task-id-match' && typeof node.type === 'string'))).toBe('task-b557e64f')
  expect(has(cards[0]!, 'task-outside-filters')).toBe(true)
})
