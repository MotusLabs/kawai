// design.md "Production wiring" OW1 (team-pending-feedback D2, D3, D4, D10):
// the correlated results over a real ChatSessionManager and a fixture team,
// through the real ChatConnections, which builds the MailboxConnections and
// MetricsConnections itself, with the publication bootstrap.ts wires. Each
// keyed command answers its result frame to its sender only, and no handler
// answers with the untagged `error`. Beyond the six cases OW1 lists, the test
// sends the refused paths too, so that each way the three handlers answer is
// read once on the real wiring. The client halves of the scenarios named
// below (what a control shows) belong to the tasks that render them.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import { unknownTeamError } from '../../shared/team'
import type { SessionDatabase } from '../db'
import { SessionRegistry } from '../SessionRegistry'
import { ChatConnections } from '../chat/ChatConnections'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import { resolveTeam } from '../team/teamIdentity'
import { fixtureRepo } from './fixtures/fixtureTeam'
import {
  anyDirectory, fakeQueryFactory, flush, installManagerCleanup, managedManager, spawned, type FakeHandle,
} from './helpers/chatSessionManagerHarness'
import { freshTestDatabase } from './helpers/testDatabase'

installManagerCleanup()

const R = 'req-ow1'
const C = 'client-ow1'
const UNTIL = '2099-01-01T00:00:00.000Z'
const RESULT_TYPES = ['team-mailbox-result', 'team-mailbox-hand-off-result', 'chat-request-result', 'process-metrics-refresh-result']
/** Frame types a step's sender receives beside its result: views and events, never an answer. */
const DATA_TYPES = ['team-mailbox-snapshot', 'chat-snapshot', 'chat-events', 'process-metrics-snapshot']
const isResult = (frame: ServerMessage) => RESULT_TYPES.includes(frame.type)
// Isolated auth from the host, as the driver-spawn tests keep it.
const saved = { CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
const restoreEnv = () => {
  for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR'] as const) {
    if (saved[name] === undefined) delete process.env[name]
    else process.env[name] = saved[name]
  }
}

let root: string
let db: SessionDatabase
let manager: ChatSessionManager
let connections: ChatConnections | undefined
let handles: FakeHandle[]
/** The keyed commands' sender, and a second client with the same views. */
let messages: ServerMessage[]
let others: ServerMessage[]
const sender = { send: (message: ServerMessage) => { messages.push(message) } }
const other = { send: (message: ServerMessage) => { others.push(message) } }
let teamPath: string
let teamId: string

beforeEach(async () => {
  const fixture = fixtureRepo('kawai-ow1-', { devs: 'label: Devs' })
  root = fixture.root
  teamPath = fixture.worktree
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token'
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-config')
  db = freshTestDatabase(path.join(root, 'kawai.db'))
  handles = []
  messages = []
  others = []
  teamId = (await resolveTeam(teamPath)).teamId
  manager = await managedManager({
    isDirectory: anyDirectory,
    db,
    registry: new SessionRegistry(),
    queryFactory: fakeQueryFactory(handles),
    // The fixture repository is a discovered workspace repository, so its views resolve.
    workspaceRepositories: () => [teamId],
    // bootstrap.ts's wiring: a mailbox write and a chat event reach every open view.
    onMailboxChange: (team, message) => connections?.publishMailbox(team, message),
    onEvent: (sessionId, event) => connections?.publish(sessionId, event),
  })
  connections = new ChatConnections(manager)
})

afterEach(() => {
  manager.shutdown()
  db.close()
  restoreEnv()
  fs.rmSync(root, { recursive: true, force: true })
})

/** A session of the fixture team whose driver waits on one approval. */
const sessionWithApproval = async () => {
  const created = manager.createSession({ projectPath: teamPath })
  if (!created.ok) throw new Error(created.error)
  await manager.send(created.session.id, 'hello')
  await spawned(handles)
  handles[0]!.options.canUseTool!('Bash', { command: 'echo hello' }, {
    signal: new AbortController().signal, toolUseID: 'tool-a', requestId: 'request-a',
  })
  await flush()
  const snapshot = manager.getSnapshot(created.session.id)!
  expect(snapshot.pendingRequests).toHaveLength(1)
  return { id: created.session.id, requestId: snapshot.pendingRequests[0]!.requestId }
}

// @covers: team-command-feedback › Mailbox commands answer with a correlated result › A cancel succeeds
// @covers: team-command-feedback › Mailbox commands answer with a correlated result › A foreign message is refused
// @covers: team-command-feedback › Hand off echoes its request and keeps an earlier success › A hand-off success shows inline
// @covers: team-command-feedback › Chat request commands answer with a correlated result › An approval succeeds
// @covers: team-command-feedback › Chat request commands answer with a correlated result › A removed session answers with a result
// @covers: team-command-feedback › Metrics Refresh answers with its own result › A refused refresh shows inline
test('OW1: each keyed command answers its result frame to its sender only', async () => {
  const send = (client: typeof sender, message: ClientMessage) => connections!.handle(client, message)
  const session = await sessionWithApproval()
  // A session removed after its request rendered: created, then killed.
  const shortLived = manager.createSession({ projectPath: teamPath })
  if (!shortLived.ok) throw new Error(shortLived.error)
  manager.kill(shortLived.session.id)
  expect(manager.has(shortLived.session.id)).toBe(false)
  // Both clients open the same Delivery and Metrics views and attach to the session.
  for (const client of [sender, other]) {
    await send(client, { type: 'team-mailbox-open', teamPath })
    await send(client, { type: 'process-metrics-open', teamPath, window: '7d', slice: null })
    await send(client, { type: 'chat-attach', sessionId: session.id })
  }
  /**
   * Sends one keyed command as the sender. Its result is the only answer the
   * sender gets, beside the data frames of its views, and the other client
   * gets no result.
   */
  const step = async (message: ClientMessage, result: ServerMessage) => {
    const from = messages.length
    const otherFrom = others.length
    await send(sender, message)
    const sent = messages.slice(from)
    expect(sent.filter(frame => !DATA_TYPES.includes(frame.type))).toEqual([result])
    expect(others.slice(otherFrom).filter(isResult)).toEqual([])
    return sent
  }
  const store = manager.mailbox.store
  const mail = (toKind: 'group' | 'session', toId: string, fields: object = {}) =>
    store.enqueue({ teamId, fromSession: session.id, fromGroup: null, toKind, toId, originPath: teamPath, body: 'Work', ...fields })

  // A cancel.
  const queued = mail('group', 'devs')
  const cancelled = await step(
    { type: 'team-mailbox-cancel', teamPath, messageId: queued.id, requestId: R },
    { type: 'team-mailbox-result', teamPath, requestId: R, messageId: queued.id, action: 'cancel', ok: true },
  )
  expect(store.get(queued.id)?.state).toBe('cancelled')
  // The Delivery snapshot the handler publishes after the result omits the message.
  expect(cancelled.at(-1)).toMatchObject({ type: 'team-mailbox-snapshot', teamId, messages: [] })

  // A refused retry.
  const dead = mail('session', 'gone')
  store.deadLetter(dead.id, 'killed-recipient')
  await step(
    { type: 'team-mailbox-retry', teamPath, messageId: dead.id, requestId: R },
    {
      type: 'team-mailbox-result', teamPath, requestId: R, messageId: dead.id, action: 'retry', ok: false,
      error: 'Cannot retry: the recipient session no longer exists',
    },
  )
  // Beyond OW1's list, so each way these handlers answer is read on this path.
  // A command for an unknown team, and a discard for a message of another team.
  await step(
    { type: 'team-mailbox-discard', teamPath: '/nowhere', messageId: queued.id, requestId: R },
    {
      type: 'team-mailbox-result', teamPath: '/nowhere', requestId: R, messageId: queued.id, action: 'discard', ok: false,
      error: unknownTeamError('/nowhere'),
    },
  )
  const foreign = store.enqueue({
    teamId: '/another/team', fromSession: session.id, fromGroup: null, toKind: 'group', toId: 'devs', originPath: teamPath, body: 'Work',
  })
  await step(
    { type: 'team-mailbox-discard', teamPath, messageId: foreign.id, requestId: R },
    {
      type: 'team-mailbox-result', teamPath, requestId: R, messageId: foreign.id, action: 'discard', ok: false,
      error: 'Message does not belong to this team',
    },
  )
  expect(store.get(foreign.id)?.state).toBe('queued')

  // A hand-off: the session's parked work goes to the group.
  const work = mail('session', session.id)
  store.claim(work.id, session.id)
  store.markPushed(work.id)
  store.markDelivered(work.id)
  const resume = mail('session', session.id, { deliverAt: UNTIL })
  store.park(work.id, UNTIL, resume.id)
  const handed = await step(
    { type: 'team-mailbox-hand-off', teamPath, messageId: work.id, target: { kind: 'group', id: 'devs' }, requestId: R },
    expect.objectContaining({
      type: 'team-mailbox-hand-off-result', teamPath, messageId: work.id, requestId: R, ok: true, forwardedId: expect.any(String),
    }),
  )
  const handOff = handed.find(frame => frame.type === 'team-mailbox-hand-off-result')
  if (handOff?.type !== 'team-mailbox-hand-off-result' || !handOff.ok) throw new Error('no hand-off result')
  expect(store.get(handOff.forwardedId)).toMatchObject({ toKind: 'group', toId: 'devs', state: 'queued', inReplyTo: work.id })
  // A hand-off to a group the team does not define.
  await step(
    { type: 'team-mailbox-hand-off', teamPath, messageId: work.id, target: { kind: 'group', id: 'nope' }, requestId: R },
    { type: 'team-mailbox-hand-off-result', teamPath, messageId: work.id, requestId: R, ok: false, error: 'Unknown group in this team: nope' },
  )

  // An approval of the session's pending request.
  const eventsBefore = others.filter(frame => frame.type === 'chat-events').length
  await step(
    { type: 'chat-approval', sessionId: session.id, requestId: session.requestId, decision: 'allow', clientRequestId: C },
    { type: 'chat-request-result', sessionId: session.id, requestId: session.requestId, clientRequestId: C, action: 'approval', ok: true },
  )
  await flush()
  expect(manager.getSnapshot(session.id)!.pendingRequests).toEqual([])
  // The other client is attached to the session and got the broadcast, never the result.
  expect(others.filter(frame => frame.type === 'chat-events').length).toBeGreaterThan(eventsBefore)
  // The same approval again: the request is no longer pending.
  await step(
    { type: 'chat-approval', sessionId: session.id, requestId: session.requestId, decision: 'allow', clientRequestId: C },
    expect.objectContaining({
      type: 'chat-request-result', sessionId: session.id, requestId: session.requestId, clientRequestId: C, action: 'approval', ok: false,
    }),
  )

  // An approval of a session removed after its request rendered (Q7).
  const removed = shortLived.session.id
  await step(
    { type: 'chat-approval', sessionId: removed, requestId: 'request-gone', decision: 'allow', clientRequestId: C },
    {
      type: 'chat-request-result', sessionId: removed, requestId: 'request-gone', clientRequestId: C, action: 'approval', ok: false,
      error: `Unknown chat session ${removed}`,
    },
  )

  // A keyed refresh: its snapshot, then its result.
  const refreshing = await step(
    { type: 'process-metrics-refresh', teamPath, window: '7d', slice: null, requestId: R },
    { type: 'process-metrics-refresh-result', teamPath, requestId: R, ok: true },
  )
  expect(refreshing.map(frame => frame.type)).toEqual(['process-metrics-snapshot', 'process-metrics-refresh-result'])
  // A keyed refresh of an unknown team.
  await step(
    { type: 'process-metrics-refresh', teamPath: '/nowhere', window: '7d', slice: null, requestId: R },
    { type: 'process-metrics-refresh-result', teamPath: '/nowhere', requestId: R, ok: false, error: unknownTeamError('/nowhere') },
  )

  // No handler answered with the untagged error, no result left the sender, and the other client held live views throughout.
  expect(messages.filter(frame => frame.type === 'error')).toEqual([])
  expect(others.filter(frame => frame.type === 'error' || isResult(frame))).toEqual([])
  for (const type of ['team-mailbox-snapshot', 'chat-snapshot', 'process-metrics-snapshot']) {
    expect(others.some(frame => frame.type === type)).toBe(true)
  }
})
