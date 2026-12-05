// Task id search oracles (team-task-id-search design, "Acceptance oracles"):
// rows P1–P12 for parseTaskIdQuery and M1–M7 for taskIdMatches committed
// verbatim, and the seeded properties Q1 (id matching only adds to the text
// match) and Q2 (the prefix law).
import { expect, test } from 'bun:test'
import type { TeamTaskSummary } from '@shared/teamTasks'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'
import { buildTaskTree, filterTree, type TaskNode } from '../components/team/TaskTree'
import { markedIdLength, parseTaskIdQuery, shortTaskId, taskIdMatches } from '../components/team/taskIdQuery'

const U = 'task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b'

const P_ROWS: [string, string, string | null][] = [
  ['P1', 'task-b557e64f', 'task-b557e64f'],
  ['P2', '  TASK-B557E64F  ', 'task-b557e64f'],
  ['P3', 'b557e64f', 'task-b557e64f'],
  ['P4', 'b557e64', null],
  ['P5', 'cafe', null],
  ['P6', 'task-', null],
  ['P7', 'task-ab', 'task-ab'],
  ['P8', 'task-b557x', null],
  ['P9', 'b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b', U],
  ['P10', '--------', null],
  ['P11', '', null],
  ['P11', '   ', null],
  ['P12', 'usage bar', null],
]

for (const [id, text, expected] of P_ROWS) {
  test(`${id}: parseTaskIdQuery(${JSON.stringify(text)}) is ${JSON.stringify(expected)}`, () => {
    expect(parseTaskIdQuery(text)).toBe(expected)
  })
}

const M_ROWS: [string, string, string, boolean][] = [
  ['M1', U, 'task-b557e64f', true],
  ['M2', U, U, true],
  ['M3', U, 'task-b557e64e', false],
  ['M4', 'task-ab12cd34-0000-4000-8000-000000000000', 'task-ab', true],
  ['M4', 'task-ab34cd56-0000-4000-8000-000000000000', 'task-ab', true],
  ['M5', U, 'task-557e64f', false],
  ['M6', 'import-7', 'task-b557e64f', false],
  ['M7', U.toUpperCase(), 'task-b557e64f', true],
]

for (const [id, taskId, query, expected] of M_ROWS) {
  test(`${id}: taskIdMatches(${JSON.stringify(taskId)}, ${JSON.stringify(query)}) is ${expected}`, () => {
    expect(taskIdMatches(taskId, query)).toBe(expected)
  })
}

test('shortTaskId keeps task- and 8 hex digits, and a custom id whole', () => {
  expect(shortTaskId(U)).toBe('task-b557e64f')
  expect(shortTaskId('import-7')).toBe('import-7')
})

test('markedIdLength covers the matched prefix of the short id, capped at its length', () => {
  expect(markedIdLength(U, 'task-b5')).toBe(7)
  expect(markedIdLength(U, 'b557e64f')).toBe(13)
  expect(markedIdLength(U, U)).toBe(13)
  expect(markedIdLength(U, 'task-ff')).toBe(0)
  expect(markedIdLength(U, 'cafe')).toBe(0)
})

// Seeded xorshift32, so a reduced local run executes the first cases of CI's.
const generator = (seed: number) => () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0 }
const HEX = '0123456789abcdef'
const uuid = (next: () => number): string => {
  const hex = (n: number) => Array.from({ length: n }, () => HEX[next() % 16]).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`
}
const WORDS = ['cafe', 'bead', 'deadbeef', 'usage', 'bar', 'face', 'build', 'task-ab', 'decade', 'export']

const flatten = (nodes: TaskNode[]): string[] => nodes.flatMap(node => [node.task.id, ...flatten(node.children)])
const task = (id: string, title: string, direction: string, parentId: string | null): TeamTaskSummary => ({
  id, teamId: 'team', title, status: 'open', creator: { kind: 'human', sessionId: null }, parentId, worktree: null,
  openspecChange: null, revision: 1, direction, acceptance: null, createdAt: '', updatedAt: '', participants: [], assignment: null,
})

const Q1_CASES = 200
test(`Q1: id matching only adds to the title/direction match (seed 0x7a5c, ${Q1_CASES} cases)`, () => {
  const next = generator(0x7a5c)
  const pick = <T>(list: readonly T[]): T => list[next() % list.length]!
  for (let sample = 0; sample < propertyCases(Q1_CASES); sample++) {
    const tasks: TeamTaskSummary[] = []
    const count = 1 + (next() % 8)
    for (let i = 0; i < count; i++) {
      const parent = i > 0 && next() % 3 === 0 ? tasks[next() % i]!.id : null
      tasks.push(task(`task-${uuid(next)}`, `${pick(WORDS)} ${pick(WORDS)}`, `${pick(WORDS)} ${pick(WORDS)}`, parent))
    }
    const target = pick(tasks).id
    const needles = [pick(WORDS), target.slice(0, 5 + 1 + (next() % 30)), target.slice(5, 5 + 8 + (next() % 20)), pick(WORDS).toUpperCase()]
    const needle = pick(needles)
    const textOnly = new Set(tasks.filter(t => `${t.title}\n${t.direction}`.toLowerCase().includes(needle.toLowerCase())).map(t => t.id))
    const listed = new Set(flatten(filterTree(buildTaskTree(tasks), needle)))
    for (const id of textOnly) expect(listed.has(id)).toBe(true)
  }
})

const Q2_CASES = 200
test(`Q2: a task- prefix of a UUID id matches it and a changed last hex digit does not (seed 0x1d5e, ${Q2_CASES} cases)`, () => {
  const next = generator(0x1d5e)
  for (let sample = 0; sample < propertyCases(Q2_CASES); sample++) {
    const id = `task-${uuid(next)}`
    const k = 1 + (next() % 36)
    const prefix = id.slice(0, 5 + k)
    const query = parseTaskIdQuery(prefix)
    const last = prefix.at(-1)!
    if (query === null) {
      // Only a prefix ending in dashes with no hex digit before it fails to parse, which a UUID never starts with.
      throw new Error(`unparsed prefix ${prefix}`)
    }
    expect(taskIdMatches(id, query)).toBe(true)
    if (last === '-') continue
    const other = HEX[(HEX.indexOf(last) + 1 + (next() % 15)) % 16]!
    const changed = parseTaskIdQuery(prefix.slice(0, -1) + other)!
    expect(taskIdMatches(id, changed)).toBe(false)
  }
})
