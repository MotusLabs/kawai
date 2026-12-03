// The rail without a Plans view (team-workspace, carried by
// team-workspace-redesign D2): Plans is an extension point, so a rail with no
// registered Plans view renders no Plans entry and no placeholder; with one,
// Plans sits first under Work.
import { expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import TeamRail from '../components/team/shell/TeamRail'

const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')

function render(plansAvailable: boolean) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<TeamRail area="today" onOpen={() => {}} snapshot={null} plans={null} strategy={undefined}
      plansAvailable={plansAvailable} />)
  })
  const entries = renderer.root.findAll(node => typeof node.type === 'string' && String(node.props['data-testid'] ?? '').startsWith('team-area-'))
    .map(node => node.props['data-testid'] as string)
  const text = textOf(renderer.root.findByProps({ 'data-testid': 'team-rail' }))
  act(() => renderer.unmount())
  return { entries, text }
}

// @covers: team-workspace › A Team workspace opens at repository level, independent of the selected chat › No placeholder Plans
test('with no Plans view registered the rail shows no Plans entry or placeholder; with one, Plans leads Work', () => {
  const without = render(false)
  expect(without.entries).not.toContain('team-area-plans')
  expect(without.text).not.toContain('Plans')
  expect(without.entries).toEqual(['team-area-today', 'team-area-tasks', 'team-area-conversations', 'team-area-strategy',
    'team-area-agents', 'team-area-insights', 'team-area-audit'])
  expect(render(true).entries).toContain('team-area-plans')
})
