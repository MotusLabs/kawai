// The real row renderers of one mailbox message (team-pending-feedback OW2),
// in the same `data-rendering` slots as the harness's `Renderings`, so the
// table C tests run unchanged against them:
// - Delivery: Conversations › Delivery (`ConversationsView` → `TeamMailboxView` rows);
// - Threads detail: Conversations › Threads with the thread selected
//   (`ConversationsView` → `TeamMessagesView`'s selected-thread detail);
// - Threads list: `TeamMessagesView`'s list rows over the same store view.
//   One page shows the list or the selected thread, never both, so this
//   second instance reads the store's view with the selection masked and
//   renders the actions the way `ConversationsView` does;
// - Today: `TodayView` over the accepted workspace snapshot in the store,
//   as `TeamWorkspaceView` passes it, with M's delivery item expanded so its
//   `DeliveryControl` renders. Delivery's collapsed sections are expanded at mount.
// The harness accessors scope each slot to M (`scopeToMessage`).
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import ConversationsView from '../../components/team/ConversationsView'
import MailboxActions from '../../components/team/MailboxActions'
import TeamMessagesView from '../../components/team/TeamMessagesView'
import TodayView from '../../components/team/today/TodayView'
import { useTeamMessageStore } from '../../stores/teamMessageStore'
import { useTeamWorkspaceDataStore } from '../../stores/teamWorkspaceDataStore'
import { useTeamWorkspaceStore } from '../../stores/teamWorkspaceStore'
import { TEAM, workspaceSnapshot } from './teamCommandHarness'

const GROUPS = [{ id: 'devs', label: 'Devs' }]

function ThreadsList({ send }: { send: (next: ClientMessage) => void }) {
  const view = useTeamMessageStore(state => state.views[TEAM])
  if (!view) return null
  return <TeamMessagesView teamPath={TEAM} view={{ ...view, selectedThreadId: null }} sendMessage={send} connected
    renderActions={(row, rendering) => <MailboxActions teamPath={TEAM} row={row} sendMessage={send} disabled={false}
      groups={['devs']} rendering={rendering} />} />
}

function Today({ send }: { send: (next: ClientMessage) => void }) {
  const snapshot = useTeamWorkspaceDataStore(state => state.views[TEAM]?.snapshot) ?? workspaceSnapshot([])
  return <TodayView teamKey={TEAM} snapshot={snapshot} navigate={() => {}} sendMessage={send} connected connectionEpoch={0}
    sessions={[]} groups={['devs']} />
}

export function RealHosts({ sent }: { messageId: string; sent: ClientMessage[] }) {
  const send = (next: ClientMessage) => { sent.push(next) }
  return <div>
    <div data-rendering="delivery"><ConversationsView teamKey={TEAM} sub="delivery" selectedId={undefined} sendMessage={send}
      connected connectionEpoch={0} sessions={[]} groups={GROUPS} navigate={() => {}} /></div>
    <div data-rendering="threads-list"><ThreadsList send={send} /></div>
    <div data-rendering="threads-detail"><ConversationsView teamKey={TEAM} sub="threads" selectedId="t-1" sendMessage={send}
      connected connectionEpoch={0} sessions={[]} groups={GROUPS} navigate={() => {}} /></div>
    <div data-rendering="today"><Today send={send} /></div>
  </div>
}

export function mountRealHosts(messageId: string, sent: ClientMessage[]): TestRenderer.ReactTestRenderer {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    useTeamWorkspaceStore.getState().open(TEAM)
    renderer = TestRenderer.create(<RealHosts messageId={messageId} sent={sent} />)
  })
  // Delivery starts its non-action sections (Pending, Scheduled, …) collapsed; a user expands them.
  for (const toggle of renderer.root.findAll(node => node.type === 'button' && String(node.props['data-testid']).startsWith('mailbox-section-toggle-')
    && node.props['aria-expanded'] === false)) act(() => { toggle.props.onClick() })
  return renderer
}
