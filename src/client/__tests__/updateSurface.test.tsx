import { afterEach, describe, expect, jest, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { ServerMessage, UpdateState } from '@shared/types'
import TopBar from '../components/team/shell/TopBar'
import UpdatePanel from '../components/UpdatePanel'
import { useSessionStore } from '../stores/sessionStore'
import { useUpdateStore } from '../stores/updateStore'

const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')

const withTarget = (base: string, tag = `v${base}-12`): UpdateState => ({
  current: '1.0.0-3',
  target: { tag, base, htmlUrl: `https://github.com/MotusLabs/kawai/releases/tag/${tag}` },
})
const current: UpdateState = { current: '1.0.0-3', target: null }

afterEach(() => {
  useUpdateStore.setState({ update: null, panelOpen: false })
  useSessionStore.setState({ connectionEpoch: 0 })
})

describe('header update chip', () => {
  // Created inside act(): a renderer created bare misses later act()-wrapped
  // store updates under react-test-renderer in bun.
  const header = (mode: 'sessions' | 'team' = 'sessions', compact = false) => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <TopBar mode={mode} markers={{ team: 0, sessions: 0 }} onSessions={() => {}} onTeam={() => {}} teamAvailable
          connectionStatus="connected" onOpenSettings={() => {}} version="1.0.0-3" heading="KAWAI" compact={compact} />)
    })
    return renderer
  }

  // @covers: app-updates › Update availability appears as a persistent header chip › Chip appears when an update is found
  test('appears naming the target base while an update is reported, in Sessions and in Team mode', () => {
    act(() => { useUpdateStore.setState({ update: withTarget('1.1.0', 'v1.1.0-12') }) })
    for (const mode of ['sessions', 'team'] as const) {
      const renderer = header(mode)
      const bar = renderer.root.findByProps({ 'data-testid': `top-bar-${mode}` })
      const chip = bar.findByProps({ 'data-testid': 'update-chip' })
      expect(textOf(chip)).toContain('1.1.0')
      expect(chip.props.title).toContain('v1.1.0-12')
      expect(chip.props.title).toContain('1.0.0-3')
      renderer.unmount()
    }
  })

  // @covers: app-updates › Update availability appears as a persistent header chip › The phone chip is an icon
  test('on a phone the chip is an icon named for the target version, in both modes', () => {
    act(() => { useUpdateStore.setState({ update: withTarget('1.1.0', 'v1.1.0-12') }) })
    for (const mode of ['sessions', 'team'] as const) {
      const renderer = header(mode, true)
      const chip = renderer.root.findByProps({ 'data-testid': 'update-chip' })
      expect(textOf(chip)).toBe('')
      expect(chip.findAll(node => typeof node.type !== 'string')).toHaveLength(1)
      expect(chip.props['aria-label']).toBe('Update available: 1.1.0')
      renderer.unmount()
    }
  })

  // @covers: app-updates › Update availability appears as a persistent header chip › Chip clears after a successful update
  test('is absent while the running base is current, and clears when a restarted server reports it current', () => {
    act(() => { useUpdateStore.setState({ update: current }) })
    const renderer = header()
    expect(renderer.root.findAllByProps({ 'data-testid': 'update-chip' })).toHaveLength(0)
    renderer.unmount()
    // A shown chip clears when the restarted server's information (re-read on
    // every reconnect) reports no newer base.
    act(() => { useUpdateStore.setState({ update: withTarget('1.1.0') }) })
    const updated = header()
    expect(updated.root.findAllByProps({ 'data-testid': 'update-chip' })).toHaveLength(1)
    act(() => { useUpdateStore.getState().setFromServerInfo(current) })
    expect(updated.root.findAllByProps({ 'data-testid': 'update-chip' })).toHaveLength(0)
    updated.unmount()
  })

  // @covers: app-updates › Update availability appears as a persistent header chip › Chip is not a toast
  test('is persistent, not a toast: still shown long after the state lands', () => {
    jest.useFakeTimers()
    try {
      act(() => { useUpdateStore.setState({ update: withTarget('1.1.0') }) })
      const renderer = header()
      // Far past any transient-notification timeout the chip remains.
      act(() => { jest.advanceTimersByTime(30_000) })
      expect(renderer.root.findAllByProps({ 'data-testid': 'update-chip' })).toHaveLength(1)
      renderer.unmount()
    } finally {
      jest.useRealTimers()
    }
  })

  test('clicking the chip opens the update panel', () => {
    act(() => { useUpdateStore.setState({ update: withTarget('1.1.0') }) })
    const renderer = header()
    act(() => { renderer.root.findByProps({ 'data-testid': 'update-chip' }).props.onClick() })
    expect(useUpdateStore.getState().panelOpen).toBe(true)
    renderer.unmount()
  })
})

describe('update panel', () => {
  test('open shows the target and a primary action; dismiss closes', () => {
    act(() => {
      useUpdateStore.setState({ update: withTarget('1.2.0', 'v1.2.0-7'), panelOpen: true })
    })
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => { renderer = TestRenderer.create(<UpdatePanel />) })
    const dialog = renderer.root.findByProps({ role: 'dialog' })
    expect(dialog.props['aria-modal']).toBe('true')
    expect(textOf(dialog)).toContain('1.2.0')
    expect(textOf(dialog)).toContain('v1.2.0-7')
    expect(textOf(renderer.root.findByProps({ 'data-testid': 'update-install' }))).toBe('Update now')
    act(() => { renderer.root.findAllByType('button').find(b => textOf(b) === 'Not now')!.props.onClick() })
    expect(useUpdateStore.getState().panelOpen).toBe(false)
    renderer.unmount()
  })

  test('the action is offered only while an update is reported', () => {
    // Panel open but no target: nothing renders.
    act(() => { useUpdateStore.setState({ update: current, panelOpen: true }) })
    let empty!: TestRenderer.ReactTestRenderer
    act(() => { empty = TestRenderer.create(<UpdatePanel />) })
    expect(empty.root.findAllByProps({ 'data-testid': 'update-install' })).toHaveLength(0)
    empty.unmount()

    // Target withdrawn mid-panel: the panel closes with it.
    act(() => { useUpdateStore.setState({ update: withTarget('1.2.0'), panelOpen: true }) })
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => { renderer = TestRenderer.create(<UpdatePanel />) })
    expect(renderer.root.findAllByProps({ 'data-testid': 'update-install' })).toHaveLength(1)
    act(() => {
      useUpdateStore.getState().apply({ type: 'update-state', update: current } satisfies ServerMessage)
    })
    expect(renderer.root.findAllByProps({ 'data-testid': 'update-install' })).toHaveLength(0)
    expect(useUpdateStore.getState().panelOpen).toBe(false)
    renderer.unmount()
  })

  test('Update now posts the install route and awaits the restart; errors surface', async () => {
    const calls: Array<{ url: string; method: string }> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET' })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch
    try {
      act(() => { useUpdateStore.setState({ update: withTarget('1.2.0'), panelOpen: true }) })
      let renderer!: TestRenderer.ReactTestRenderer
      act(() => { renderer = TestRenderer.create(<UpdatePanel />) })
      await act(async () => { renderer.root.findByProps({ 'data-testid': 'update-install' }).props.onClick() })
      expect(calls).toEqual([{ url: '/api/update/install', method: 'POST' }])
      expect(textOf(renderer.root.findByProps({ 'data-testid': 'update-install' }))).toBe('Restarting…')
      renderer.unmount()
    } finally {
      globalThis.fetch = originalFetch
    }

    // A refused update keeps the action available and names the error.
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'checksum missing' }), { status: 409 })) as unknown as typeof fetch
    try {
      act(() => { useUpdateStore.setState({ update: withTarget('1.2.0'), panelOpen: true }) })
      let failed!: TestRenderer.ReactTestRenderer
      act(() => { failed = TestRenderer.create(<UpdatePanel />) })
      await act(async () => { failed.root.findByProps({ 'data-testid': 'update-install' }).props.onClick() })
      expect(textOf(failed.root.findByProps({ role: 'alert' }))).toContain('checksum missing')
      expect(textOf(failed.root.findByProps({ 'data-testid': 'update-install' }))).toBe('Update now')
      failed.unmount()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('a restart that outlasts the settle window recovers to a retryable failure', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch
    jest.useFakeTimers()
    try {
      act(() => { useUpdateStore.setState({ update: withTarget('1.2.0'), panelOpen: true }) })
      let renderer!: TestRenderer.ReactTestRenderer
      act(() => { renderer = TestRenderer.create(<UpdatePanel />) })
      await act(async () => { renderer.root.findByProps({ 'data-testid': 'update-install' }).props.onClick() })
      expect(textOf(renderer.root.findByProps({ 'data-testid': 'update-install' }))).toBe('Restarting…')

      // The POST resolved, the socket never dropped, and the target is still
      // offered: the restart verb failed server-side. The panel must not lock.
      await act(async () => { jest.advanceTimersByTime(10_000) })
      expect(textOf(renderer.root.findByProps({ role: 'alert' }))).toContain('restart may have failed')
      // The hint names the renamed log (task 5.5), never the legacy one.
      expect(textOf(renderer.root.findByProps({ role: 'alert' }))).toContain('Check ~/.kawai/kawai.log for update_restart_failed')
      expect(textOf(renderer.root.findByProps({ role: 'alert' }))).not.toContain('agentboard')
      expect(textOf(renderer.root.findByProps({ 'data-testid': 'update-install' }))).toBe('Update now')
      renderer.unmount()
    } finally {
      jest.useRealTimers()
      globalThis.fetch = originalFetch
    }
  })

  test('a reconnect onto the old build re-arms the settle window', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch
    jest.useFakeTimers()
    try {
      act(() => { useUpdateStore.setState({ update: withTarget('1.2.0'), panelOpen: true }) })
      let renderer!: TestRenderer.ReactTestRenderer
      act(() => { renderer = TestRenderer.create(<UpdatePanel />) })
      await act(async () => { renderer.root.findByProps({ 'data-testid': 'update-install' }).props.onClick() })

      // The socket drops and reconnects near the end of the first window; the
      // server it lands on still offers the target, so the re-armed window
      // must also expire into the recoverable failure.
      await act(async () => { jest.advanceTimersByTime(9_000) })
      act(() => { useSessionStore.setState({ connectionEpoch: 1 }) })
      expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
      await act(async () => { jest.advanceTimersByTime(9_000) })
      expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
      await act(async () => { jest.advanceTimersByTime(1_000) })
      expect(textOf(renderer.root.findByProps({ role: 'alert' }))).toContain('restart may have failed')
      renderer.unmount()
    } finally {
      jest.useRealTimers()
      globalThis.fetch = originalFetch
    }
  })

  test('the panel stays dismissible while restarting', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch
    try {
      act(() => { useUpdateStore.setState({ update: withTarget('1.2.0'), panelOpen: true }) })
      let renderer!: TestRenderer.ReactTestRenderer
      act(() => { renderer = TestRenderer.create(<UpdatePanel />) })
      await act(async () => { renderer.root.findByProps({ 'data-testid': 'update-install' }).props.onClick() })
      const close = renderer.root.findAllByType('button').find(b => textOf(b) === 'Close')!
      expect(close.props.disabled).toBeFalsy()
      act(() => { close.props.onClick() })
      expect(useUpdateStore.getState().panelOpen).toBe(false)
      renderer.unmount()
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
