// @reads: src/server/__tests__/helpers/slowLinkApp.ts, src/server/bootstrap.ts
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import type { TaskStatus } from '../../shared/teamTasks'
import { fixtureTmuxSocketEnv } from './helpers/fixtureTmuxSocket'
import { openRawWebSocket } from './helpers/rawWebSocket'

type Message<Type extends ServerMessage['type']> = Extract<ServerMessage, { type: Type }>
type WorkspaceMessage = Message<'team-workspace' | 'team-workspace-snapshot' | 'team-workspace-attention'>

let child: ReturnType<typeof Bun.spawn> | undefined
let root: string
let teamPath: string
let teamId: string
let port: number
const sockets = new Set<WebSocket>()

beforeAll(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'kawai-slow-link-fixture-')))
  teamPath = path.join(root, 'team')
  teamId = path.join(teamPath, '.git')
  const ready = Promise.withResolvers<number>()
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, 'helpers', 'slowLinkApp.ts'), root], {
    env: {
      PATH: process.env.PATH,
      KAWAI_TEST_DB_TEMPLATE: process.env.KAWAI_TEST_DB_TEMPLATE,
      HOME: root, XDG_CONFIG_HOME: root, CODEX_HOME: path.join(root, 'codex'),
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'), KAWAI_DB_PATH: path.join(root, 'team.db'),
      LOG_FILE: path.join(root, 'server.log'), KAWAI_LOG_POLL_MS: '0',
      KAWAI_PROJECT_DIR: root, PORT: '4040', HOSTNAME: '127.0.0.1',
      TMUX_SESSION: 'slow-link-fixture', NODE_ENV: 'test',
      // The startup listing asks tmux over this env (runTmux → sanitizedTmuxEnv); keep it off the host socket.
      ...fixtureTmuxSocketEnv(root),
    },
    stdout: 'ignore', stderr: 'pipe',
    ipc(message) {
      if (message && typeof message === 'object' && 'port' in message && typeof message.port === 'number') {
        ready.resolve(message.port)
      }
    },
  })
  child = proc
  const stderr = new Response(proc.stderr).text()
  port = await Promise.race([
    ready.promise,
    proc.exited.then(async code => { throw new Error(`Workspace fixture exited ${code}: ${await stderr}`) }),
  ])
}, 15_000)

afterAll(async () => {
  for (const socket of sockets) socket.close()
  if (child) {
    child.kill('SIGTERM')
    const stopped = await Promise.race([child.exited.then(() => true), Bun.sleep(2_000).then(() => false)])
    if (!stopped) child.kill('SIGKILL')
    await child.exited
  }
  if (root) rmSync(root, { recursive: true, force: true })
})

function isProjection(message: ServerMessage): message is WorkspaceMessage {
  return message.type === 'team-workspace' || message.type === 'team-workspace-snapshot' || message.type === 'team-workspace-attention'
}

async function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  sockets.add(socket)
  const frames: ServerMessage[] = []
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string') throw new Error('Expected a text WebSocket frame')
    frames.push(JSON.parse(data) as ServerMessage)
  })
  function send(message: ClientMessage) {
    socket.send(JSON.stringify(message))
  }
  async function waitFor(predicate: (message: ServerMessage) => boolean, label: string, from: number): Promise<number> {
    const deadline = Date.now() + 4_000
    while (Date.now() < deadline && socket.readyState !== WebSocket.CLOSED) {
      const index = frames.findIndex((message, index) => index >= from && predicate(message))
      if (index >= 0) return index
      await Bun.sleep(5)
    }
    throw new Error(`Missing ${label}; received ${frames.slice(from).map(frame => frame.type).join(', ')}`)
  }
  async function wait<Type extends ServerMessage['type']>(type: Type, from: number): Promise<Message<Type>> {
    const index = await waitFor(message => message.type === type, type, from)
    return frames[index] as Message<Type>
  }
  // Request a reply on this socket after the causative operation has settled.
  // Everything sent on it before the barrier appears before that reply.
  async function throughBarrier(from: number): Promise<WorkspaceMessage[]> {
    const start = frames.length
    send({ type: 'team-workspace-setup-preview', teamPath })
    const end = await waitFor(message => message.type === 'team-workspace-setup-preview-result', 'workspace barrier', start)
    expect(frames[end]).toMatchObject({ type: 'team-workspace-setup-preview-result', teamPath, ok: true })
    return frames.slice(from, end).filter(isProjection)
  }
  async function open(options: Pick<Extract<ClientMessage, { type: 'team-workspace-open' }>, 'scope' | 'closedRows' | 'requestId'> = {}) {
    const start = frames.length
    send({ type: 'team-workspace-open', teamPath, ...options })
    await waitFor(isProjection, 'workspace open reply', start)
    const replies = await throughBarrier(start)
    expect(replies.map(message => message.type)).toEqual([options.scope === 'attention' ? 'team-workspace-attention' : 'team-workspace-snapshot'])
    return replies[0]!
  }
  async function setStatus(taskId: string, status: TaskStatus) {
    const start = frames.length
    send({ type: 'team-task-status', teamPath, taskId, status, requestId: `${taskId}:${status}` })
    expect(await wait('team-task-result', start)).toMatchObject({ teamPath, requestId: `${taskId}:${status}`, task: { id: taskId, status } })
  }
  await wait('sessions', 0)
  return { socket, frames, open, send, wait, setStatus, throughBarrier }
}

// @covers: team-workspace › The Sessions-mode marker subscribes to attention only › A change outside attention sends nothing
// @covers: team-workspace › Closed task rows are sent only to a view that lists them › A task that closes leaves the default snapshot
// @covers: team-workspace › The workspace directory names only sessions the snapshot names › A killed accountable session keeps its name
test('OW1 subscriber pair: bootstrap isolates attention, closed rows and directory across opens and real task publications', async () => {
  const full = await connect()
  const marker = await connect()
  const initial = await full.open() as Message<'team-workspace-snapshot'>
  expect(initial).toMatchObject({ type: 'team-workspace-snapshot', teamPath, teamId, closedRows: false })
  expect(initial.tasks.map(row => row.id).sort()).toEqual(['task-baseline', 'task-open'])
  expect(initial.tasks.find(row => row.id === 'task-open')?.accountable).toEqual({
    kind: 'session', id: 'chat-open-accountable', label: 'Open accountable',
  })
  expect(initial.directory).toEqual([{ sessionId: 'chat-open-accountable', name: 'Open accountable', group: null }])
  expect(initial.attention.map(item => [item.kind, item.impact.taskId])).toEqual([['pending-acceptance', 'task-baseline']])
  expect(await marker.open({ scope: 'attention', requestId: 'attention-ignores-id' })).toEqual({
    type: 'team-workspace-attention', teamPath, teamId, attention: initial.attention,
  })

  const fullStart = full.frames.length
  const markerStart = marker.frames.length
  await full.setStatus('task-open', 'done')
  const changed = await full.wait('team-workspace', fullStart)
  expect(changed.tasks.map(row => row.id)).toEqual(['task-baseline'])
  expect(changed.directory).toEqual([])
  expect(changed.attention).toEqual(initial.attention)
  expect(await marker.throughBarrier(markerStart)).toEqual([])

  const closed = await full.open({ scope: 'full', closedRows: true, requestId: 'tasks-current' }) as Message<'team-workspace-snapshot'>
  expect(closed.closedRows).toBe(true)
  expect(closed.requestId).toBe('tasks-current')
  expect(closed.tasks.map(row => [row.id, row.status]).sort()).toEqual([
    ['task-baseline', 'open'], ['task-cancelled', 'cancelled'], ['task-done', 'done'], ['task-open', 'done'],
  ])
  expect(closed.directory.map(entry => entry.sessionId).sort()).toEqual(['chat-done-accountable', 'chat-open-accountable'])

  // Reopening this task makes its durable, unaccepted result need a human.
  // The status command uses the real task service and onTaskChange wiring.
  const afterFull = full.frames.length
  const afterMarker = marker.frames.length
  await full.setStatus('task-done', 'open')
  const taskPush = await full.wait('team-workspace', afterFull)
  expect(taskPush).not.toHaveProperty('requestId')
  expect(taskPush.tasks.find(row => row.id === 'task-done')).toMatchObject({ status: 'open', stage: 'awaiting-acceptance' })
  expect(taskPush.attention.map(item => item.impact.taskId).sort()).toEqual(['task-baseline', 'task-done'])
  expect(await full.throughBarrier(afterFull)).toEqual([taskPush])
  expect(await marker.wait('team-workspace-attention', afterMarker)).toEqual({
    type: 'team-workspace-attention', teamPath, teamId, attention: taskPush.attention,
  })
  expect((await marker.throughBarrier(afterMarker)).map(message => message.type)).toEqual(['team-workspace-attention'])

  marker.socket.close()
  const reconnected = await connect()
  expect(await reconnected.open({ scope: 'attention' })).toEqual({
    type: 'team-workspace-attention', teamPath, teamId, attention: taskPush.attention,
  })
  const reopened = await reconnected.open({ scope: 'full' }) as Message<'team-workspace-snapshot'>
  expect(reopened.closedRows).toBe(false)
  expect(reopened.tasks.map(row => row.id).sort()).toEqual(['task-baseline', 'task-done'])

  const refused = reconnected.frames.length
  const unknown = path.join(root, 'unknown')
  reconnected.send({ type: 'team-workspace-open', teamPath: unknown, scope: 'attention' })
  expect(await reconnected.wait('error', refused)).toEqual({ type: 'error', message: `unknown-team: ${unknown}` })
  expect(await reconnected.throughBarrier(refused)).toEqual([])
}, 12_000)

// @covers: team-workspace › Full opens correlate their direct snapshots › Only the direct full snapshot carries the request ID
test('OW1 echo and RSV1: a large full snapshot compresses at bootstrap and each reopen echoes its own ID', async () => {
  const peer = await openRawWebSocket(port, true)
  try {
    expect(peer.negotiated).toBe(true)
    for (const requestId of ['full-first', 'full-next', undefined]) {
      const offset = peer.frames.length
      peer.send(JSON.stringify({ type: 'team-workspace-open', teamPath, requestId }))
      const deadline = Date.now() + 3_000
      let frame: (typeof peer.frames)[number] | undefined
      while (Date.now() < deadline && !frame) {
        frame = peer.frames.slice(offset).find(item => item.text.includes('"type":"team-workspace-snapshot"'))
        if (!frame) await Bun.sleep(5)
      }
      if (!frame) throw new Error(`No full snapshot for ${requestId ?? 'untagged open'}`)
      const message = JSON.parse(frame.text) as Message<'team-workspace-snapshot'>
      expect(message).toMatchObject({ type: 'team-workspace-snapshot', teamPath, teamId, closedRows: false })
      expect(message.requestId).toBe(requestId)
      expect(Object.hasOwn(message, 'requestId')).toBe(requestId !== undefined)
      expect(Buffer.byteLength(frame.text)).toBeGreaterThan(20_000)
      expect(frame.compressed).toBe(true)
    }
  } finally {
    peer.destroy()
  }
})
