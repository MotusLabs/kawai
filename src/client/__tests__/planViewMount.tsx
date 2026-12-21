// The Plans view's test mount (teamPlansView.test.tsx, teamPlansList.test.tsx):
// renders TeamPlansView
// over the plan store's view of a team, records what it sends and focuses, and
// tears every mounted renderer down with `unmountPlanViews`.
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import TeamPlansView from '../components/team/TeamPlansView'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'

const renderers: TestRenderer.ReactTestRenderer[] = []

/** Unmount every view a test mounted and reset the stores they read. */
export const unmountPlanViews = () => {
  // A left-mounted view consumes attention reveals outside act(), so every
  // renderer goes away with its test.
  for (const renderer of renderers) act(() => renderer.unmount())
  renderers.length = 0
  useTeamPlanStore.setState({ views: {}, reveal: null })
  // The list's toggle and search outlive a view, so they reset with it.
  useTeamWorkspaceStore.setState({ views: {} })
}

export const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')

export const mount = (setup: () => void = () => {}, teamPath = '/repo') => {
  useTeamPlanStore.getState().open(teamPath)
  act(() => { setup() })
  const sent: ClientMessage[] = []
  const focused: string[] = []
  let renderer!: TestRenderer.ReactTestRenderer
  let connected = true
  // Stable like the host's socket sender, so re-renders do not re-run the subscriptions.
  const sendMessage = (message: ClientMessage) => { sent.push(message) }
  const element = (epoch = 0) => <TeamPlansView teamPath={teamPath} view={useTeamPlanStore.getState().views[teamPath]!} sendMessage={sendMessage}
    connected={connected} connectionEpoch={epoch} sessions={[]} />
  act(() => {
    renderer = TestRenderer.create(element(), { createNodeMock: node => ({ focus: () => focused.push(String(node.props.id ?? node.props['data-testid'] ?? node.type)) }) })
  })
  renderers.push(renderer)
  const rerender = (next: { connected?: boolean; epoch?: number } = {}) => {
    if (next.connected !== undefined) connected = next.connected
    act(() => { renderer.update(element(next.epoch ?? 0)) })
  }
  const byId = (testId: string) => renderer.root.findByProps({ 'data-testid': testId })
  const has = (testId: string) => renderer.root.findAllByProps({ 'data-testid': testId }).length > 0
  // The listed plans, top to bottom.
  const rows = () => renderer.root.findAll(node => String(node.props['data-testid'] ?? '').startsWith('plan-row-')).map(node => node.props['data-testid'].slice('plan-row-'.length))
  return { renderer, sent, focused, rerender, byId, has, rows }
}
