import { afterEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ComponentProps } from 'react'
import TopBar from '../components/team/shell/TopBar'
import TeamAreaMenu from '../components/team/shell/TeamAreaMenu'

const globalAny = globalThis as typeof globalThis & {
  navigator?: Navigator
}

const originalNavigator = globalAny.navigator

afterEach(() => {
  globalAny.navigator = originalNavigator
})

// The page header both shells share (TopBar): the context heading, its
// version tooltip, the connection dot, the Tailscale address, and the
// slots each shell fills.
type BarProps = Partial<ComponentProps<typeof TopBar>>
const Header = (props: BarProps & { connectionStatus: ComponentProps<typeof TopBar>['connectionStatus'] }) =>
  <TopBar mode="sessions" markers={{ team: 0, sessions: 0 }} onSessions={() => {}} onTeam={() => {}} teamAvailable heading="KAWAI" {...props} />

describe('TopBar', () => {
  test('renders the connected status dot', () => {
    const renderer = TestRenderer.create(<Header connectionStatus="connected" />)
    const statusDot = renderer.root.findAllByType('span').find((node) =>
      typeof node.props.className === 'string' &&
      node.props.className.includes('rounded-full')
    )
    if (!statusDot) {
      throw new Error('Expected status dot')
    }
    expect(statusDot.props.className).toContain('bg-working')
    act(() => {
      renderer.unmount()
    })
  })

  test('renders the shell slots: start after the heading, end before Settings and the connection state', () => {
    const renderer = TestRenderer.create(<Header connectionStatus="connected" onOpenSettings={() => {}}
      start={<span data-testid="slot-start" />} end={<span data-testid="slot-end" />} />)
    const order = renderer.root.findAll(node => typeof node.type === 'string' &&
      ['context-heading', 'slot-start', 'slot-end', 'connection-state'].includes(node.props['data-testid'])
      || node.props['aria-label'] === 'Settings' && node.type === 'button')
      .map(node => node.props['data-testid'] ?? node.props['aria-label'])
    expect(order).toEqual(['context-heading', 'slot-start', 'slot-end', 'Settings', 'connection-state'])
    act(() => {
      renderer.unmount()
    })
  })

  test('the compact bar is a whole 48 px with 44 px mode targets, hides Settings and the Tailscale address', () => {
    const renderer = TestRenderer.create(<Header connectionStatus="connected" onOpenSettings={() => {}} tailscaleIp="100.64.1.2" compact />)
    const header = renderer.root.findByProps({ 'data-testid': 'top-bar-sessions' })
    expect(String(header.props.className).split(/\s+/)).toContain('h-[48px]')
    expect(String(renderer.root.findByProps({ 'data-testid': 'mode-sessions' }).props.className)).toContain('min-h-[44px]')
    expect(renderer.root.findAll(node => node.props['aria-label'] === 'Settings')).toHaveLength(0)
    expect(renderer.root.findAll(node => node.props.title === 'Tailscale IP - click to copy remote access URL')).toHaveLength(0)
    act(() => {
      renderer.unmount()
    })
  })

  test('the Team areas menu opens the areas the bottom bar leaves out', () => {
    const opened: string[] = []
    const renderer = TestRenderer.create(<TeamAreaMenu area="today" onOpen={area => { opened.push(area) }} />)
    act(() => { renderer.root.findByProps({ 'data-testid': 'team-compact-menu' }).props.onClick() })
    act(() => { renderer.root.findByProps({ 'data-testid': 'team-menu-insights' }).props.onClick() })
    expect(opened).toEqual(['insights'])
    expect(renderer.root.findAllByProps({ 'data-testid': 'team-compact-menu-list' })).toHaveLength(0)
    act(() => {
      renderer.unmount()
    })
  })

  test('shows disconnected status styling', () => {
    const renderer = TestRenderer.create(
      <Header connectionStatus="disconnected" onOpenSettings={() => {}} tailscaleIp={null} heading="KAWAI" />
    )

    const statusDot = renderer.root.findAllByType('span').find((node) =>
      typeof node.props.className === 'string' &&
      node.props.className.includes('rounded-full')
    )
    if (!statusDot) {
      throw new Error('Expected status dot')
    }

    expect(statusDot.props.className).toContain('bg-danger')

    act(() => {
      renderer.unmount()
    })
  })

  test('displays tailscale IP when provided', () => {
    const renderer = TestRenderer.create(
      <Header connectionStatus="connected" onOpenSettings={() => {}} tailscaleIp="100.64.1.2" heading="KAWAI" />
    )

    const buttons = renderer.root.findAllByType('button')
    const ipButton = buttons.find((node) =>
      node.props.title === 'Tailscale IP - click to copy remote access URL'
    )
    expect(ipButton).toBeDefined()

    // Check that the IP text is rendered inside a span
    const ipSpan = renderer.root.findAllByType('span').find((node) =>
      Array.isArray(node.children) && node.children.includes('100.64.1.2')
    )
    expect(ipSpan).toBeDefined()

    act(() => {
      renderer.unmount()
    })
  })

  test('does not display tailscale IP when null', () => {
    const renderer = TestRenderer.create(
      <Header connectionStatus="connected" onOpenSettings={() => {}} tailscaleIp={null} heading="KAWAI" />
    )

    const spans = renderer.root.findAllByType('span')
    const ipSpan = spans.find((node) =>
      Array.isArray(node.children) && node.children.some((c) => typeof c === 'string' && c.includes('100.'))
    )
    expect(ipSpan).toBeUndefined()

    act(() => {
      renderer.unmount()
    })
  })

  test('shows the server version as a tooltip on the title', () => {
    const renderer = TestRenderer.create(
      <Header connectionStatus="connected" onOpenSettings={() => {}} tailscaleIp={null} version="1.0.0-17" heading="kawai" />
    )

    expect(renderer.root.findByType('h1').props.title).toBe('Kawai v1.0.0-17')

    act(() => {
      renderer.unmount()
    })
  })

  test('renders the context label as the heading, one line, with the version tooltip', () => {
    const renderer = TestRenderer.create(
      <Header connectionStatus="connected" onOpenSettings={() => {}} tailscaleIp={null} version="1.0.0-17" heading="Manga Studio 日本" />
    )

    const heading = renderer.root.findByType('h1')
    expect(heading.children).toEqual(['Manga Studio 日本'])
    expect(heading.props.title).toBe('Kawai v1.0.0-17')
    // A long name truncates on one line instead of widening the header (D4).
    expect(heading.props.className).toContain('truncate')
    expect(heading.props.className).toContain('min-w-0')

    act(() => {
      renderer.unmount()
    })
  })

  test('omits the title tooltip without a version', () => {
    const renderer = TestRenderer.create(
      <Header connectionStatus="connected" onOpenSettings={() => {}} tailscaleIp={null} heading="KAWAI" />
    )

    expect(renderer.root.findByType('h1').props.title).toBeUndefined()

    act(() => {
      renderer.unmount()
    })
  })
})
