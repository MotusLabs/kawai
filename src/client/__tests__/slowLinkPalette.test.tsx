import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { TeamTaskRow, TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import TeamShell from '../components/shell/TeamShell'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import type { TeamLocation } from '../utils/teamLocation'

let renderer: TestRenderer.ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  useTeamWorkspaceStore.setState({ views: {}, paletteOpen: false })
  resetTeamLocationForTests()
})

// @covers: team-workspace › Closed task rows are sent only to a view that lists them › The palette outside Tasks lists open tasks
// @covers: team-workspace › Closed task rows are sent only to a view that lists them › A stale Tasks snapshot cannot add a closed palette result
test('K1–K4: the real Team palette narrows closed rows immediately on leaving Tasks', () => {
  const teamPath = '/repo'
  const row = (id: string, status: TeamTaskRow['status']): TeamTaskRow => ({
    id, title: `Fixture ${id}`, status, stage: null, accountable: null, groupId: null, worktree: null,
    waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false,
  })
  const empty = { items: [] }
  const snapshot: TeamWorkspaceSnapshot = {
    tasks: [row('open', 'open'), row('done', 'done')], attention: [], members: [], directory: [],
    approvalDefault: null, autoRequestedBy: [],
    summary: { since: '2026-10-17T00:00:00Z', completedResults: empty, capacityWaits: empty, approvals: empty,
      uncertainDeliveries: empty, finishedTurnsWithoutResult: empty, outbound: empty,
      landings: empty, stops: empty, stallAlerts: empty, decisions: empty, overrides: empty, leadRevisions: empty, leadPlanActions: empty },
  }
  const outgoing: ClientMessage[] = []
  const sendMessage = (message: ClientMessage) => { outgoing.push(message) }
  const element = (location: TeamLocation) => <TeamShell location={location} sendMessage={sendMessage}
    connectionStatus="connected" connectionEpoch={1} markers={{ team: 0, sessions: 0 }}
    heading="Fixture" repositories={[]} onSessions={() => {}} onTeam={() => {}} />
  const go = (tab: 'today' | 'tasks') => act(() => {
    const location = { teamKey: teamPath, tab }
    useTeamLocationStore.getState().navigate(location)
    if (renderer) renderer.update(element(location))
    else renderer = TestRenderer.create(element(location))
  })
  const reply = (closedRows: boolean) => act(() => {
    const open = outgoing.filter(message => message.type === 'team-workspace-open').at(-1)!
    expect(open.closedRows === true).toBe(closedRows)
    useTeamWorkspaceDataStore.getState().apply({
      ...snapshot, type: 'team-workspace-snapshot', teamPath, teamId: 'team', closedRows, requestId: open.requestId!,
      tasks: closedRows ? snapshot.tasks : snapshot.tasks.slice(0, 1),
    })
  })
  const options = () => renderer!.root.findAllByProps({ 'data-testid': 'command-palette-option' }).map(node => node.props['data-entry-id'])
  go('today')
  reply(false)
  act(() => { useTeamWorkspaceStore.getState().setPaletteOpen(true) })
  const input = renderer!.root.findByProps({ 'data-testid': 'command-palette-input' })
  act(() => input.props.onChange({ target: { value: 'Fixture' } }))
  expect(options(), 'K1/K2').toEqual(['task:open'])
  go('tasks')
  reply(true)
  expect(options(), 'K3').toEqual(['task:open', 'task:done'])
  go('today')
  expect(options(), 'K4').toEqual(['task:open'])
})
