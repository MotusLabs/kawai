// The chat header's Team button for a chat outside every repository
// (chat-header, team-workspace-redesign D1): the team is the chat's own
// directory, and the button opens Team mode there — through the same
// entry-point opener App passes, on Today the first time.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { Session } from '@shared/types'
import ChatView from '../components/chat/ChatView'
import { resetTeamLocationForTests, teamEntryLocation, useTeamLocationStore } from '../hooks/useTeamLocation'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { useWorkspaceStore } from '../stores/workspaceStore'

afterEach(() => {
  resetTeamLocationForTests()
  useTeamWorkspaceStore.setState(useTeamWorkspaceStore.getInitialState())
  useWorkspaceStore.setState({ snapshot: null })
})

const plainChat = { id: 'chat-plain', name: 'Notes', projectPath: '/tmp/notes/', status: 'waiting', kind: 'chat' } as unknown as Session
const repository = {
  id: '/repo/.git', name: 'repo', commonDir: '/repo/.git', stale: false, branches: [],
  worktrees: [{ id: '/repo/.git::/repo', repositoryId: '/repo/.git', path: '/repo', branch: 'main', headRevision: 'aaaaaaa',
    detached: false, isMain: true, dirty: false, openspec: { changes: [], stale: false } }],
}

// App's `openTeamPage` (useTeamPageRoute): navigate to the team's entry location.
const openTeamPage = (teamKey: string) => useTeamLocationStore.getState().navigate(teamEntryLocation(teamKey))

function Harness() {
  return <ChatView session={plainChat} sendMessage={() => {}} connectionStatus="connected" connectionEpoch={0} error={null}
    onClose={() => {}} onKill={() => {}} onOpenTeam={openTeamPage} />
}

// @covers: chat-header › Team views open from one Team button › Plain-directory team
test('a chat in a plain directory opens Team mode for that directory\'s team, on Today', () => {
  useWorkspaceStore.setState({ snapshot: { repositories: [repository], generatedAt: '2026-01-01T00:00:00.000Z' } as never })
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { renderer = TestRenderer.create(<Harness />) })
  expect(useTeamLocationStore.getState().location).toBeNull()
  act(() => { renderer.root.findByProps({ 'data-testid': 'chat-team-button' }).props.onClick() })
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: '/tmp/notes', tab: 'today' })
  act(() => renderer.unmount())
})
