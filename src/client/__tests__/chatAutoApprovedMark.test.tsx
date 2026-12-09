// Table G rows G1–G8 of quiet-tool-rows (design D5, D6): a policy grant that
// names its tool call marks that call's expanded entry instead of drawing a
// row, in either order; a grant with no id keeps its row; background-task and
// worker rows keep their summaries and carry the mark in their bodies.
import { afterEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ChatBackgroundTask, ChatEvent, ChatWorker } from '@shared/chat'
import ChatMessages from '../components/chat/ChatMessages'
import { useChatStore } from '../stores/chatStore'

const SESSION = 'chat-g'

const call = (toolCallId: string, tool = 'Bash', input: Record<string, unknown> = { command: 'ls' }): ChatEvent => ({
  type: 'tool_call', id: `call-${toolCallId}`, sequence: 0, at: 'now', turnId: 'turn-1', toolCallId, tool, input,
})
const grant = (toolCallId: string | undefined, tool = 'Bash'): ChatEvent => ({
  type: 'request_resolved', id: `grant-${toolCallId ?? 'none'}`, sequence: 0, at: 'now', requestId: `req-${toolCallId ?? 'none'}`,
  outcome: 'allowed', decidedBy: 'policy', tool, ...(toolCallId === undefined ? {} : { toolCallId }),
})
const userAllowed: ChatEvent = {
  type: 'request_resolved', id: 'user-a', sequence: 0, at: 'now', requestId: 'req-user', outcome: 'allowed', decidedBy: 'user',
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')
const testIds = (root: ReactTestInstance, id: string) =>
  root.findAll(node => typeof node.type === 'string' && node.props['data-testid'] === id)
/** The tool rows (plain cards, task rows and worker rows) by their anchor. */
const toolRows = (root: ReactTestInstance) =>
  root.findAll(node => node.type === 'details' && typeof node.props['data-anchor-id'] === 'string' && node.props['data-anchor-id'].startsWith('tool:'))
const rowFor = (root: ReactTestInstance, toolCallId: string) =>
  root.find(node => node.type === 'details' && node.props['data-anchor-id'] === `tool:${toolCallId}`)
/** The first host element of a row's expanded body: the first descendant leaf after its summary. */
const firstBodyElement = (row: ReactTestInstance): ReactTestInstance => {
  // Host children in order, looking through composite components.
  const hostChildren = (node: ReactTestInstance): ReactTestInstance[] => node.children.flatMap(child =>
    typeof child === 'string' ? [] : typeof child.type === 'string' ? [child] : hostChildren(child))
  const [summary, ...body] = hostChildren(row)
  expect(summary!.type).toBe('summary')
  let first = body[0]!
  while (first.props['data-testid'] === undefined && hostChildren(first).length > 0) first = hostChildren(first)[0]!
  return first
}
const marked = (root: ReactTestInstance, toolCallId: string) => {
  const row = rowFor(root, toolCallId)
  return row.findAll(node => node.props['data-testid'] === 'tool-auto-approved' && typeof node.type === 'string').length > 0
}
const expectMarkedFirst = (root: ReactTestInstance, toolCallId: string) => {
  const row = rowFor(root, toolCallId)
  const first = firstBodyElement(row)
  expect(first.props['data-testid']).toBe('tool-auto-approved')
  expect(textOf(first)).toBe('Auto-approved')
  const summary = row.findAll(node => node.type === 'summary')[0]!
  expect(textOf(summary)).not.toContain('Auto-approved')
}

const render = (events: ChatEvent[], sessionId?: string) => {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<ChatMessages events={events} {...(sessionId ? { sessionId } : {})} connected />) })
  return renderer
}

afterEach(() => useChatStore.setState({ sessions: {}, workerBodies: {}, taskOutputs: {}, closedAccountNotices: {} }))

describe('table G: the auto-approved mark in the rendered transcript', () => {
  // @covers: chat-sessions › Auto-approved activity is visible › A granted tool use adds no row
  test('G1: a grant after its call marks the call and adds no row', () => {
    const renderer = render([call('a'), grant('a')])
    expect(toolRows(renderer.root)).toHaveLength(1)
    expectMarkedFirst(renderer.root, 'a')
    expect(testIds(renderer.root, 'auto-approved')).toHaveLength(0)
    act(() => renderer.unmount())
  })

  // @covers: chat-sessions › Auto-approved activity is visible › A grant arriving before its call is still marked
  test('G2: a grant before its call marks the call and adds no row', () => {
    const renderer = render([grant('a'), call('a')])
    expect(toolRows(renderer.root)).toHaveLength(1)
    expectMarkedFirst(renderer.root, 'a')
    expect(testIds(renderer.root, 'auto-approved')).toHaveLength(0)
    act(() => renderer.unmount())
  })

  // @covers: chat-sessions › Auto-approved activity is visible › A grant that names no tool call keeps its row
  test('G3: a grant with no tool call id keeps its own row and marks nothing', () => {
    const renderer = render([call('a'), grant(undefined, 'Bash')])
    expect(toolRows(renderer.root)).toHaveLength(1)
    expect(marked(renderer.root, 'a')).toBe(false)
    const rows = testIds(renderer.root, 'auto-approved')
    expect(rows.map(textOf)).toEqual(['Auto-approved Bash'])
    act(() => renderer.unmount())
  })

  test('G4: a grant whose call is not loaded renders nothing', () => {
    const renderer = render([grant('b')])
    expect(testIds(renderer.root, 'auto-approved')).toHaveLength(0)
    expect(testIds(renderer.root, 'tool-auto-approved')).toHaveLength(0)
    expect(renderer.root.findAll(node => node.type === 'p' || node.type === 'details')).toHaveLength(0)
    act(() => renderer.unmount())
  })

  // @covers: chat-sessions › Auto-approved activity is visible › Transcript distinguishes who approved
  test('G5: a user decision is not absorbed and marks nothing', () => {
    const renderer = render([call('a'), userAllowed])
    expect(toolRows(renderer.root)).toHaveLength(1)
    expect(marked(renderer.root, 'a')).toBe(false)
    expect(renderer.root.findAll(node => node.type === 'p').map(textOf)).toContain('Allowed by user')
    act(() => renderer.unmount())
    // With both decisions loaded, the granted call is marked and the user's keeps its row.
    const both = render([call('a'), userAllowed, call('c'), grant('c')])
    expect(marked(both.root, 'a')).toBe(false)
    expectMarkedFirst(both.root, 'c')
    expect(both.root.findAll(node => node.type === 'p').map(textOf)).toContain('Allowed by user')
    act(() => both.unmount())
  })

  test('G6: only the granted call is marked', () => {
    const renderer = render([call('a'), call('c'), grant('a')])
    expect(toolRows(renderer.root)).toHaveLength(2)
    expectMarkedFirst(renderer.root, 'a')
    expect(marked(renderer.root, 'c')).toBe(false)
    act(() => renderer.unmount())
  })

  // @covers: chat-sessions › Auto-approved activity is visible › A background task or worker row carries the mark
  test('G7: a background-task row keeps its summary and carries the mark in its body', () => {
    const task: ChatBackgroundTask = {
      taskId: 'b1', toolCallId: 'a', kind: 'shell', description: 'Wait for CI',
      status: 'completed', live: false, startedAtMs: Date.now() - 5_000, elapsedMs: 5_000, summary: 'CI passed',
    }
    act(() => { useChatStore.getState().setBackgroundTasks(SESSION, [task]) })
    const renderer = render([call('a', 'Bash', { command: 'sleep 20', run_in_background: true }), grant('a')], SESSION)
    const rows = testIds(renderer.root, 'chat-task-row')
    expect(rows).toHaveLength(1)
    expect(toolRows(renderer.root)).toHaveLength(1)
    const summary = textOf(rows[0]!.findByType('summary'))
    expect(summary).toContain('Wait for CI')
    expect(summary).toContain('done')
    expectMarkedFirst(renderer.root, 'a')
    expect(testIds(renderer.root, 'chat-task-summary').map(textOf)).toEqual(['CI passed'])
    expect(testIds(renderer.root, 'auto-approved')).toHaveLength(0)
    act(() => renderer.unmount())
  })

  // @covers: chat-sessions › Auto-approved activity is visible › A background task or worker row carries the mark
  test('G8: a worker row keeps its summary and carries the mark in its body', () => {
    const worker: ChatWorker = {
      workerId: 'w', taskId: 'task-w', agentType: 'Explore', description: 'Map the workspace',
      depth: 1, status: 'completed', live: false, elapsedMs: 4_000, summary: 'Mapped it',
    } as ChatWorker
    act(() => { useChatStore.getState().setWorkers(SESSION, [worker]) })
    const renderer = render([call('w', 'Agent', { description: 'Map the workspace' }), grant('w', 'Agent')], SESSION)
    const rows = testIds(renderer.root, 'chat-worker-row')
    expect(rows).toHaveLength(1)
    expect(toolRows(renderer.root)).toHaveLength(1)
    const summary = textOf(rows[0]!.findByType('summary'))
    expect(summary).toContain('Agent · Explore')
    expect(summary).toContain('Map the workspace')
    expect(summary).toContain('done')
    expectMarkedFirst(renderer.root, 'w')
    expect(testIds(renderer.root, 'chat-worker-summary').map(textOf)).toEqual(['Mapped it'])
    expect(testIds(renderer.root, 'auto-approved')).toHaveLength(0)
    act(() => renderer.unmount())
  })
})
