// Table G rows G9, G10, G12 and G13 of quiet-tool-rows (design D5, "The mark
// and the loaded history", "Lifetime"): through the real ChatSessionManager,
// its in-memory live events and the real historyWindow, with the SDK faked.
// A warm grant is in the snapshot or a page once the window reaches it; a
// restart replays the call with no grant, so nothing is marked. The client
// side folds the delivered windows through the real store and renders them.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChatEvent } from '../../shared/chat'
import ChatMessages from '../../client/components/chat/ChatMessages'
import { useChatStore } from '../../client/stores/chatStore'
import { initDatabase, type SessionDatabase } from '../db'
import { closeDispatchers, createHarness, flush, initMessage, installManagerCleanup, resultWithWindow, spawned, writeTranscript, type ManagerHarness } from './helpers/chatSessionManagerHarness'
import { freshTestDatabase } from './helpers/testDatabase'

installManagerCleanup()

const assistant = (id: string, content: unknown[]): SDKMessage => ({
  type: 'assistant', message: { id, role: 'assistant', content }, parent_tool_use_id: null, session_id: 'sdk-grant',
}) as unknown as SDKMessage
const toolUse = (id: string) => assistant(`msg-${id}`, [{ type: 'tool_use', id, name: 'Bash', input: { command: `run ${id}` } }])
const toolResult = (id: string): SDKMessage => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  parent_tool_use_id: null, session_id: 'sdk-grant',
}) as unknown as SDKMessage
const say = (id: string) => assistant(id, [{ type: 'text', text: `text ${id}` }])

const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')

/** Render events as the app does and read call `id`'s rows and marks. */
function observe(events: ChatEvent[], id: string) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(createElement(ChatMessages, { events, sessionId: 'chat-view', connected: true })) })
  const rows = renderer.root.findAll(node => node.type === 'details' && node.props['data-anchor-id'] === `tool:${id}`)
  const state = {
    rows: rows.length,
    marked: rows.flatMap(row => row.findAll(node => typeof node.type === 'string' && node.props['data-testid'] === 'tool-auto-approved')).map(textOf),
    standalone: renderer.root.findAll(node => typeof node.type === 'string' && node.props['data-testid'] === 'auto-approved').length,
  }
  act(() => renderer.unmount())
  return state
}

const policyGrants = (events: ChatEvent[]) =>
  events.filter((event): event is Extract<ChatEvent, { type: 'request_resolved' }> => event.type === 'request_resolved' && event.decidedBy === 'policy')

describe('quiet-tool-rows: the grant through the real manager', () => {
  let tempDir: string
  let db: SessionDatabase
  const saved = { ...process.env }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-grant-mark-'))
    db = freshTestDatabase(path.join(tempDir, 'test.db'))
    for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN']) delete process.env[name]
    process.env.CLAUDE_CONFIG_DIR = path.join(tempDir, 'claude-config')
    process.env.HOME = tempDir
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
  })

  afterEach(() => {
    setSystemTime()
    for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'HOME']) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
    useChatStore.setState({ sessions: {}, closedAccountNotices: {} })
    closeDispatchers()
    db.close()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  /** An auto-policy session whose first turn calls `a`, which the policy grants. */
  async function grantedSession(harness: ManagerHarness) {
    const created = harness.manager.createSession({ projectPath: '/tmp/proj' })
    if (!created.ok) throw new Error(created.error)
    const id = created.session.id
    expect(harness.manager.setApprovalPolicy(id, 'auto')).toEqual({ ok: true })
    await harness.manager.send(id, 'go')
    const fake = await spawned(harness.handles)
    fake.push(initMessage('sdk-grant'))
    fake.push(toolUse('a'))
    await flush()
    const granted = fake.options.canUseTool!('Bash', { command: 'run a' }, {
      signal: new AbortController().signal, toolUseID: 'a', requestId: 'sdk-req-a',
    })
    expect(await granted).toMatchObject({ behavior: 'allow' })
    await flush()
    return { id, fake }
  }

  async function endTurn(fake: { push: (message: SDKMessage) => void }) {
    fake.push(resultWithWindow())
    await flush()
  }

  // @covers: chat-sessions › Auto-approved activity is visible › A reconnecting client sees the mark
  test('G9: warm, a second client attaching holds the grant with its call id, and its rendering marks a', async () => {
    const harness = await createHarness(db)
    const { id, fake } = await grantedSession(harness)
    fake.push(toolResult('a'))
    await endTurn(fake)
    const snapshot = harness.manager.getSnapshot(id)!
    const grants = policyGrants(snapshot.events)
    expect(grants.map(grant => grant.toolCallId)).toEqual(['a'])
    expect(snapshot.events.filter(event => event.type === 'tool_call').map(event => event.type === 'tool_call' && event.toolCallId)).toEqual(['a'])
    expect(observe(snapshot.events, 'a')).toEqual({ rows: 1, marked: ['Auto-approved'], standalone: 0 })
    harness.manager.kill(id)
  })

  // @covers: chat-sessions › Auto-approved activity is visible › A restart drops the mark
  test('G10: cold, a fresh manager replays call a with no policy grant and marks nothing', async () => {
    const dbPath = path.join(tempDir, 'restart.db')
    const dbA = freshTestDatabase(dbPath)
    const harnessA = await createHarness(dbA)
    const { id, fake } = await grantedSession(harnessA)
    fake.push(toolResult('a'))
    await endTurn(fake)
    expect(policyGrants(harnessA.manager.getSnapshot(id)!.events)).toHaveLength(1)
    expect(dbA.getChatSession(id)?.sdkSessionId).toBe('sdk-grant')
    harnessA.manager.shutdown()
    closeDispatchers()
    dbA.close()

    // The transcript the CLI wrote for that turn: the call and its result.
    writeTranscript('sdk-grant', [
      { type: 'user', uuid: 'u1', timestamp: '2026-12-08T10:00:00.000Z', message: { role: 'user', content: 'go' } },
      { type: 'assistant', uuid: 'a1', timestamp: '2026-12-08T10:00:01.000Z', message: { id: 'msg-a', content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'run a' } }] } },
      { type: 'user', uuid: 'u2', timestamp: '2026-12-08T10:00:02.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } },
    ].map(line => JSON.stringify(line)).join('\n'))
    const dbB = initDatabase({ path: dbPath })
    try {
      const harnessB = await createHarness(dbB)
      await harnessB.manager.loadHistory(id)
      const snapshot = harnessB.manager.getSnapshot(id)!
      expect(snapshot.events.filter(event => event.type === 'tool_call').map(event => event.type === 'tool_call' && event.toolCallId)).toEqual(['a'])
      expect(policyGrants(snapshot.events)).toEqual([])
      expect(observe(snapshot.events, 'a')).toEqual({ rows: 1, marked: [], standalone: 0 })
    } finally {
      closeDispatchers()
      dbB.close()
    }
  })

  /** Attach through the real store, then page back with the store's own requests until `done`. */
  function attachAndPage(harness: ManagerHarness, id: string, done: (events: ChatEvent[]) => boolean) {
    const store = useChatStore.getState()
    act(() => { store.snapshot({ ...harness.manager.getSnapshot(id)!, sessionId: id }) })
    const loaded = () => useChatStore.getState().sessions[id]!.events
    const states = [observe(loaded(), 'a')]
    const pages: ChatEvent[][] = []
    while (!done(loaded())) {
      const request = useChatStore.getState().requestOlder(id)
      if (request === null) throw new Error('no older history left')
      const page = harness.manager.getHistoryPage(id, request.beforeId)!
      pages.push(page.events)
      act(() => { useChatStore.getState().applyHistoryPage({ type: 'chat-history-page', sessionId: id, beforeId: request.beforeId, events: page.events, hasOlder: page.hasOlder }) })
      states.push(observe(loaded(), 'a'))
    }
    return { states, pages, loaded: loaded() }
  }
  const holdsPair = (events: ChatEvent[]) =>
    events.some(event => event.type === 'tool_call' && event.toolCallId === 'a') &&
    policyGrants(events).some(grant => grant.toolCallId === 'a')

  // @covers: chat-sessions › Auto-approved activity is visible › An older granted tool use is marked once paged in
  test('G12: warm, a grant older than the attach window marks its call once pages load the pair', async () => {
    const start = Date.parse('2026-12-06T08:00:00.000Z')
    setSystemTime(new Date(start))
    const harness = await createHarness(db)
    const { id, fake } = await grantedSession(harness)
    fake.push(toolResult('a'))
    await endTurn(fake)
    // Newer turns of the same session, still in memory: 13 and 26 hours later.
    for (const [index, hours] of [[1, 13], [2, 26]] as const) {
      setSystemTime(new Date(start + hours * 3_600_000))
      await harness.manager.send(id, `turn ${index}`)
      await flush()
      fake.push(say(`newer-${index}`))
      await endTurn(fake)
    }
    const attach = harness.manager.getSnapshot(id)!
    expect(attach.historyHasOlder).toBe(true)
    expect(attach.events.some(event => event.type === 'tool_call')).toBe(false)
    const { states, pages } = attachAndPage(harness, id, holdsPair)
    expect(pages.length).toBeGreaterThan(0)
    for (const state of states.slice(0, -1)) expect(state).toEqual({ rows: 0, marked: [], standalone: 0 })
    expect(states.at(-1)).toEqual({ rows: 1, marked: ['Auto-approved'], standalone: 0 })
    harness.manager.kill(id)
  })

  // @covers: chat-sessions › Auto-approved activity is visible › An older granted tool use is marked once paged in
  test('G13: warm, a real page boundary falls right after result a and the page carries the whole pair', async () => {
    const harness = await createHarness(db)
    const { id, fake } = await grantedSession(harness)
    for (let index = 0; index < 10; index++) fake.push(say(`small-${index}`))
    fake.push(toolResult('a'))
    for (let index = 0; index < 500; index++) fake.push(say(`newer-${index}`))
    await flush(40)
    const attach = harness.manager.getSnapshot(id)!
    const attachTexts = attach.events.filter(event => event.type === 'assistant_text')
    expect(attach.events).toHaveLength(500)
    expect(attachTexts).toHaveLength(500)
    expect(attach.historyHasOlder).toBe(true)
    expect(attach.events.some(event => event.type === 'tool_call' || event.type === 'tool_result' || event.type === 'request_resolved')).toBe(false)
    const { states, pages } = attachAndPage(harness, id, holdsPair)
    expect(pages).toHaveLength(1)
    const page = pages[0]!
    expect(page.at(-1)).toMatchObject({ type: 'tool_result', toolCallId: 'a' })
    expect(page.some(event => event.type === 'tool_call' && event.toolCallId === 'a')).toBe(true)
    expect(policyGrants(page).map(grant => grant.toolCallId)).toEqual(['a'])
    // The boundary: the attach window's first event is the one right after result a.
    const all = [...page, ...attach.events]
    expect(all.findIndex(event => event.id === attach.historyStartId)).toBe(page.length)
    expect(states).toEqual([{ rows: 0, marked: [], standalone: 0 }, { rows: 1, marked: ['Auto-approved'], standalone: 0 }])
    harness.manager.kill(id)
  })
})
