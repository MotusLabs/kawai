import { expect, test } from 'bun:test'
import type { ServerMessage } from '../../shared/types'
import type { TeamTaskRow, TeamWorkspaceSnapshot } from '../../shared/teamWorkspace'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import type { TeamIdentity } from '../team/teamIdentity'
import { WorkspaceConnections } from '../team/workspaceConnections'
import { WorkspaceRead } from '../team/workspaceRead'

const teamPath = '/slow-link-fixture'
const team: TeamIdentity = { teamId: 'fixture-team', groupsRoot: teamPath }
const openRow: TeamTaskRow = {
  id: 'task-open', title: 'Open', status: 'open', stage: 'unstarted', accountable: null,
  groupId: null, worktree: null, waitingReason: null, needsReevaluation: false,
  acknowledgement: null, nextAction: null, requiresHuman: false,
}
const doneRow: TeamTaskRow = { ...openRow, id: 'task-done', title: 'Done', status: 'done', stage: null }

function fixture() {
  type PendingResolve = ReturnType<typeof Promise.withResolvers<TeamIdentity>>
  const pending: { entered: () => void; result: PendingResolve }[] = []
  const manager = {
    teamScopes: {
      async resolve(path: string) {
        expect(path).toBe(teamPath)
        const delayed = pending.shift()
        if (!delayed) return team
        delayed.entered()
        return delayed.result.promise
      },
    },
  } as unknown as ChatSessionManager
  const read = new WorkspaceRead(manager)
  let tasks = [openRow, doneRow]
  read.snapshot = requestedTeam => {
    expect(requestedTeam).toEqual(team)
    return {
      tasks, attention: [], members: [], approvalDefault: null, autoRequestedBy: [], directory: [],
      summary: {
        since: '2026-10-17T00:00:00.000Z', completedResults: { items: [] }, capacityWaits: { items: [] },
        approvals: { items: [] }, uncertainDeliveries: { items: [] }, finishedTurnsWithoutResult: { items: [] },
        outbound: { items: [] }, landings: { items: [] }, stops: { items: [] }, stallAlerts: { items: [] },
        decisions: { items: [] }, overrides: { items: [] }, leadRevisions: { items: [] }, leadPlanActions: { items: [] },
      },
    } satisfies TeamWorkspaceSnapshot
  }
  const workspace = new WorkspaceConnections(manager, read)
  function connect() {
    const messages: ServerMessage[] = []
    const connection = { send: (message: ServerMessage) => { messages.push(message) } }
    return {
      messages,
      open: (scope: 'attention' | 'full', closedRows?: boolean) =>
        workspace.handle(connection, { type: 'team-workspace-open', teamPath, scope, ...(closedRows === undefined ? {} : { closedRows }) }),
      close: () => workspace.handle(connection, { type: 'team-workspace-close', teamPath }),
      disconnect: () => workspace.disconnect(connection),
    }
  }
  return {
    connect,
    delayNextResolve() {
      const entered = Promise.withResolvers<void>()
      const result = Promise.withResolvers<TeamIdentity>()
      pending.push({ entered: entered.resolve, result })
      return { entered: entered.promise, release: () => result.resolve(team) }
    },
    async changeTitle(title: string) {
      tasks = [{ ...openRow, title }, doneRow]
      workspace.publish(team.teamId)
      await workspace.settled()
    },
  }
}

test('S12: close, superseding open and disconnect beat a delayed open', async () => {
  const app = fixture()
  const peer = app.connect()
  await peer.close()
  await peer.open('full')
  expect(peer.messages.splice(0)).toMatchObject([{ type: 'team-workspace-snapshot', closedRows: false }])

  const delayed = app.delayNextResolve()
  const staleOpen = peer.open('attention')
  await delayed.entered
  await peer.close()
  await peer.open('full')
  delayed.release()
  await staleOpen
  expect(peer.messages.splice(0)).toMatchObject([{ type: 'team-workspace-snapshot', closedRows: false }])
  await app.changeTitle('Current scope sees this')
  expect(peer.messages.splice(0)).toMatchObject([{ type: 'team-workspace', closedRows: false, tasks: [{ title: 'Current scope sees this' }] }])
  await peer.close()
  await app.changeTitle('Closed scope sees nothing')
  expect(peer.messages).toEqual([])

  const disconnected = app.delayNextResolve()
  const pendingOpen = peer.open('full')
  await disconnected.entered
  peer.disconnect()
  disconnected.release()
  await pendingOpen
  expect(peer.messages).toEqual([])
})

// @covers: team-workspace › The Sessions-mode marker subscribes to attention only › A pending replacement open retires the old subscription
test('S13: a pending replacement stops old-scope pushes before the resolver answers', async () => {
  const app = fixture()
  const changing = app.connect()
  const other = app.connect()
  await changing.open('full', true)
  await other.open('full')
  expect(changing.messages.splice(0)).toMatchObject([{
    type: 'team-workspace-snapshot', closedRows: true, tasks: [{ id: 'task-open' }, { id: 'task-done' }],
  }])
  other.messages.length = 0

  const delayed = app.delayNextResolve()
  const pending = changing.open('full', false)
  await delayed.entered
  await app.changeTitle('Changed during resolve')
  expect(other.messages).toMatchObject([{ type: 'team-workspace', closedRows: false, tasks: [{ title: 'Changed during resolve' }] }])
  expect(changing.messages).toEqual([])
  delayed.release()
  await pending
  expect(changing.messages).toMatchObject([{
    type: 'team-workspace-snapshot', closedRows: false, tasks: [{ id: 'task-open', title: 'Changed during resolve' }],
  }])
})
