import { expect, test } from 'bun:test'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import type { AttentionItem, TeamMemberRow, TeamTaskRow, TeamWorkspaceSnapshot } from '../../shared/teamWorkspace'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import { WorkspaceConnections } from '../team/workspaceConnections'
import { WorkspaceRead } from '../team/workspaceRead'

const teamPath = '/projection-fixture'
const teamId = 'projection-fixture'
const bucket = { items: [] }
const row = (id: string, status: TeamTaskRow['status'] = 'open', sessionId?: string): TeamTaskRow => ({
  id, title: id, status, stage: status === 'done' || status === 'cancelled' ? null : 'unstarted',
  accountable: sessionId ? { kind: 'session', id: sessionId, label: sessionId } : null, groupId: null, worktree: null,
  waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false,
})
const directoryRow = (sessionId: string) => ({ sessionId, name: `Name of ${sessionId}`, group: null })
const item = (id: string, chatId = 'attention-chat'): AttentionItem => ({
  id, kind: 'approval', cause: id, owner: { kind: 'human', id: null, label: 'Human' }, impact: {},
  nextAction: 'Answer', link: { kind: 'chat', id: chatId }, requiresHuman: true,
})
const member = (sessionId: string): TeamMemberRow => ({
  id: 'group', label: 'Group', description: 'Fixture', canCreateTasks: false, max: 1, profiles: [],
  approval: 'manual', approvalSource: 'built-in', strategy: 'first-available',
  onLimit: { parkIfResetWithinMs: 0, otherwise: 'release' }, warnings: [], sources: [],
  members: [{ sessionId, name: sessionId, spawned: false, profile: 'default', status: 'waiting', taskId: null }],
})
function snapshot(input: Partial<TeamWorkspaceSnapshot> = {}): TeamWorkspaceSnapshot {
  return {
    tasks: [], attention: [], members: [], approvalDefault: null, autoRequestedBy: [], directory: [],
    summary: {
      since: '2026-10-17T00:00:00.000Z', completedResults: bucket, capacityWaits: bucket, approvals: bucket,
      uncertainDeliveries: bucket, finishedTurnsWithoutResult: bucket, outbound: bucket, landings: bucket,
      stops: bucket, stallAlerts: bucket, decisions: bucket, overrides: bucket, leadRevisions: bucket, leadPlanActions: bucket,
    }, ...input,
  }
}

function setup(payload: TeamWorkspaceSnapshot) {
  const manager = { teamScopes: { resolve: async (input: string) => {
    expect(input).toBe(teamPath)
    return { teamId, groupsRoot: teamPath }
  } } } as unknown as ChatSessionManager
  const read = new WorkspaceRead(manager)
  let reads = 0
  read.snapshot = team => {
    expect(team).toEqual({ teamId, groupsRoot: teamPath })
    reads++
    return payload
  }
  const workspace = new WorkspaceConnections(manager, read)
  return {
    read, reads: () => reads,
    async publish() { workspace.publish(teamId); await workspace.settled() },
    connect() {
      const frames: ServerMessage[] = []
      const peer = { send: (frame: ServerMessage) => frames.push(frame) }
      return {
        take: () => frames.splice(0),
        open: (options: Omit<Extract<ClientMessage, { type: 'team-workspace-open' }>, 'type' | 'teamPath'> = {}) =>
          workspace.handle(peer, { type: 'team-workspace-open', teamPath, ...options }),
      }
    },
  }
}

// @covers: team-workspace › The Sessions-mode marker subscribes to attention only › Sessions mode receives attention only
// @covers: team-workspace › Closed task rows are sent only to a view that lists them › Today receives open rows only
test('S1–S11: scopes, replacements and per-subscriber keys follow one shared team read', async () => {
  const statuses = ['open', 'open', 'open', 'active', 'active', 'blocked', 'done', 'done', 'done', 'done', 'cancelled', 'cancelled'] as const
  const payload = snapshot({ tasks: statuses.map((status, index) => row(`task-${index}`, status)), attention: [item('one'), item('two')] })
  const app = setup(payload)
  const attention = app.connect(), open = app.connect(), tasks = app.connect()
  await attention.open({ scope: 'attention' })
  await open.open()
  await tasks.open({ scope: 'full', closedRows: true })
  expect(attention.take(), 'S1').toEqual([{ type: 'team-workspace-attention', teamPath, teamId, attention: payload.attention }])
  expect(open.take(), 'S2').toEqual([{ type: 'team-workspace-snapshot', teamPath, teamId, ...payload, closedRows: false, tasks: payload.tasks.slice(0, 6) }])
  expect(tasks.take(), 'S3').toEqual([{ type: 'team-workspace-snapshot', teamPath, teamId, ...payload, closedRows: true }])
  payload.tasks[0] = { ...payload.tasks[0]!, stage: 'implementing' }
  const reads = app.reads()
  await app.publish()
  expect(app.reads() - reads).toBe(1)
  expect(attention.take(), 'S4').toEqual([])
  expect(open.take()).toMatchObject([{ type: 'team-workspace', tasks: [{ id: 'task-0', stage: 'implementing' }, ...payload.tasks.slice(1, 6)] }])
  tasks.take()
  payload.attention = [...payload.attention, item('three')]
  payload.tasks[0] = row('task-0', 'done')
  await app.publish()
  expect(attention.take(), 'S5/S11').toEqual([{ type: 'team-workspace-attention', teamPath, teamId, attention: payload.attention }])
  expect(open.take(), 'S6/S11').toMatchObject([{ type: 'team-workspace', closedRows: false, tasks: payload.tasks.slice(1, 6), attention: payload.attention }])
  expect(tasks.take(), 'S11').toMatchObject([{ type: 'team-workspace', closedRows: true, tasks: payload.tasks, attention: payload.attention }])
  payload.tasks[6] = { ...payload.tasks[6]!, title: 'changed closed title' }
  await app.publish()
  expect(open.take(), 'S7').toEqual([])
  expect(attention.take(), 'S7 marker').toEqual([])
  expect(tasks.take(), 'S8').toMatchObject([{ type: 'team-workspace', tasks: payload.tasks }])
  await open.open({ closedRows: true, requestId: 'full-reopen' })
  expect(open.take(), 'S9').toMatchObject([{ type: 'team-workspace-snapshot', closedRows: true, requestId: 'full-reopen', tasks: payload.tasks }])
  await app.publish()
  expect(open.take(), 'same projection after tagged reopen').toEqual([])
  await attention.open({ scope: 'full' })
  expect(attention.take(), 'S10').toMatchObject([{ type: 'team-workspace-snapshot', closedRows: false, tasks: payload.tasks.slice(1, 6) }])
  payload.tasks[1] = { ...payload.tasks[1]!, title: 'after scope change' }
  await app.publish()
  expect(attention.take(), 'S10 push').toMatchObject([{ type: 'team-workspace', tasks: payload.tasks.slice(1, 6) }])
})

// @covers: team-workspace › The workspace directory names only sessions the snapshot names › A large team history stays out of the snapshot
// @covers: team-workspace › The workspace directory names only sessions the snapshot names › Summary links and role IDs stay out of the directory
test('D1–D7: only known task, attention chat-link and member references survive projection', () => {
  const base = snapshot()
  const defaults = {
    tasks: [row('open-1', 'open', 'open-chat'), row('open-2', 'active', 'other-open'), row('done', 'done', 'done-chat'), row('unknown', 'open', 'unknown')],
    attention: [item('attention')], members: [member('member-chat')], autoRequestedBy: ['role-id'],
    summary: { ...base.summary, finishedTurnsWithoutResult: { items: [
      { id: 'summary', label: 'Summary only', link: { kind: 'chat' as const, id: 'summary-only' } },
    ] } },
  }
  const ids = ['open-chat', 'other-open', 'done-chat', 'attention-chat', 'member-chat', 'summary-only', 'role-id']
  const directory = [...ids, ...Array.from({ length: 1064 }, (_, i) => `unused-${i}`)].map(directoryRow)
  const full = snapshot({ ...defaults, directory })
  const { read } = setup(full)
  expect(read.projectFull(full, false).directory, 'D1').toEqual(['open-chat', 'other-open', 'attention-chat', 'member-chat'].map(directoryRow))
  for (const [id, input, closedRows, expected] of [
    ['D2', { tasks: [row('unknown', 'open', 'unknown')] }, false, []],
    ['D3', { tasks: [row('done', 'done', 'done-chat')] }, false, []],
    ['D4', { tasks: [row('done', 'done', 'done-chat')] }, true, ['done-chat']],
    ['D5', { attention: [item('attention')] }, false, ['attention-chat']],
    ['D6', { members: [member('member-chat')] }, false, ['member-chat']],
    ['D7', { summary: defaults.summary, autoRequestedBy: defaults.autoRequestedBy }, false, []],
  ] as const) {
    const projected = read.projectFull(snapshot({ ...input, directory } as Partial<TeamWorkspaceSnapshot>), closedRows)
    expect(projected.directory, id).toEqual(expected.map(directoryRow))
  }
})

test('Z1: the attention message stays below 8 KiB with 800 done rows and 1,000 directory entries', async () => {
  const app = setup(snapshot({
    tasks: Array.from({ length: 800 }, (_, i) => row(`task-${i}`, 'done', `chat-${i}`)),
    directory: Array.from({ length: 1_000 }, (_, i) => directoryRow(`chat-${i}`)),
    attention: Array.from({ length: 5 }, (_, i) => item(`item-${i}`, `chat-${i}`)),
  }))
  const peer = app.connect()
  await peer.open({ scope: 'attention' })
  const frames = peer.take()
  expect(frames).toHaveLength(1)
  expect(frames[0]).toMatchObject({ type: 'team-workspace-attention', attention: Array.from({ length: 5 }, (_, i) => item(`item-${i}`, `chat-${i}`)) })
  expect(Buffer.byteLength(JSON.stringify(frames[0]))).toBeLessThanOrEqual(8 * 1024)
  await peer.open()
  expect(peer.take()).toMatchObject([{
    type: 'team-workspace-snapshot', tasks: [], directory: Array.from({ length: 5 }, (_, i) => directoryRow(`chat-${i}`)),
  }])
})
