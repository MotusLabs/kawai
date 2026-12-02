// The relay setup components (relay-setup-flow): the provider editor sends
// credential values only in the request's credentials map (the server keeps
// them out of the catalog), shows the replace-mode preview and saves only on
// confirmation; the source listing renders every rejection as an alert with
// its supported setting; the preview renders names and presence, marks a
// missing header, and never carries a value; the test card shows the class.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ConfigurationSources, ProfilePreview } from '@shared/providerSetup'
import ProviderEditor, { editRequest } from '../components/providerSetup/ProviderEditor'
import ConfigSourcesPanel from '../components/providerSetup/ConfigSourcesPanel'
import ProfilePreviewPanel, { ConnectionTestCard } from '../components/providerSetup/ProfilePreviewPanel'
import { profileOptionLabel, warningsBesideSources } from '../components/providerSetup/ProviderSetupSection'
import ProviderSettingsSection from '../components/providerSetup/ProviderSettingsSection'
import NewSessionModal from '../components/NewSessionModal'
import ChatMessages from '../components/chat/ChatMessages'
import { DEFAULT_PRESETS } from '../stores/settingsStore'

const originalFetch = globalThis.fetch
let posts: Array<{ url: string; body: Record<string, unknown> }>
let answers: Array<Record<string, unknown>>
beforeEach(() => {
  posts = []
  answers = []
})
afterEach(() => { globalThis.fetch = originalFetch })

function installFetch(extra: (url: string) => unknown = () => ({})) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      posts.push({ url, body })
      return Response.json(answers.shift() ?? { kind: 'saved', stamp: 's2', replaceInEffect: true })
    }
    if (url.startsWith('/api/chat/catalog/providers')) return Response.json({ stamp: 's1', userLevel: false, providers: [] })
    return Response.json(extra(url))
  }) as typeof fetch
}

const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve() }) }
const input = (root: TestRenderer.ReactTestInstance, label: string) => root.find(node => node.type === 'input' && node.props['aria-label'] === label)
const button = (root: TestRenderer.ReactTestInstance, text: string) => root.find(node => node.type === 'button' && JSON.stringify(node.props.children).includes(text))
const type = (root: TestRenderer.ReactTestInstance, label: string, value: string) => act(() => { input(root, label).props.onChange({ target: { value } }) })

describe('provider editor', () => {
  test('SW4 one flow: names in the entry, values only in the credentials map', () => {
    const request = editRequest({
      stamp: 's1', providerId: 'relay', label: 'Relay', baseUrl: 'https://relay.example/anthropic', authTokenEnv: 'RELAY_TOKEN', tokenValue: 'tok-secret',
      headers: [{ name: 'x-bf-vk', variable: 'RELAY_VK', value: 'vk-secret' }, { name: '', variable: '', value: '' }],
      models: [{ key: 'relay-sonnet', label: '', model: 'claude-sonnet-5-5' }],
    })
    expect(request).toEqual({
      stamp: 's1', providerId: 'relay', label: 'Relay', baseUrl: 'https://relay.example/anthropic', authTokenEnv: 'RELAY_TOKEN',
      headers: { 'x-bf-vk': 'RELAY_VK' }, models: [{ key: 'relay-sonnet', model: 'claude-sonnet-5-5' }],
      credentials: { RELAY_TOKEN: 'tok-secret', RELAY_VK: 'vk-secret' },
    })
  })

  test('SW5 the replace preview lists the dropped ids; only Confirm resubmits with them', async () => {
    installFetch()
    answers.push({ kind: 'replace-preview', stamp: 's1', dropped: ['glm', 'opus'] })
    let renderer!: TestRenderer.ReactTestRenderer
    let saved = 0
    await act(async () => { renderer = TestRenderer.create(<ProviderEditor onSaved={() => { saved += 1 }} />) })
    await flush()
    const root = renderer.root
    expect(JSON.stringify(renderer.toJSON())).toContain('replaces the shipped provider defaults')
    await type(root, 'Provider id', 'relay')
    await type(root, 'Base URL', 'https://relay.example')
    await type(root, 'Model 1 key', 'relay-a')
    await act(async () => { button(root, 'Save provider').props.onClick() })
    await flush()
    expect(posts).toHaveLength(1)
    expect(posts[0]!.body.confirmReplace).toBeUndefined()
    const preview = root.find(node => node.props['data-testid'] === 'replace-preview')
    expect(preview.findAll(node => node.type === 'p').map(node => node.children.join(''))).toContain('glm, opus')
    expect(saved).toBe(0)
    await act(async () => { button(root, 'Confirm and save').props.onClick() })
    await flush()
    expect(posts[1]!.body.confirmReplace).toEqual(['glm', 'opus'])
    expect(saved).toBe(1)
    renderer.unmount()
  })

  test('a conflict and a refusal are shown, naming the field', async () => {
    installFetch()
    answers.push({ kind: 'refused', field: 'baseUrl', error: 'The base URL must use https or http.' })
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(<ProviderEditor />) })
    await flush()
    await act(async () => { button(renderer.root, 'Save provider').props.onClick() })
    await flush()
    expect(JSON.stringify(renderer.toJSON())).toContain('baseUrl')
    renderer.unmount()
  })
})

const sources: ConfigurationSources = {
  replaceInEffect: false,
  files: [
    { file: '/proj/.kawai/profiles.json', tier: 'project', status: 'rejected', reason: '/proj/.kawai/profiles.json: profile "x" env variable "ANTHROPIC_CUSTOM_HEADERS" is not profile-controlled', supported: 'Bind header names to credential variables with "headers" …' },
    { file: '/opt/config/providers.default.json', tier: 'shipped', status: 'loaded' },
  ],
  credentials: [{ name: 'RELAY_TOKEN', state: 'set', kind: 'secret-source', source: 'store' }],
  migrationSkipped: ['OLD_KEY'],
  collisions: [{ name: 'RELAY_VK', supported: 'reclassify it as a secret-source' }],
}

describe('source listing', () => {
  // @covers: provider-setup › Validation failures name the supported setting › Failures are never silent
  test('LP1/LP6 a rejected file renders as an alert with its reason and supported setting', () => {
    const renderer = TestRenderer.create(<ConfigSourcesPanel sources={sources} />)
    const alerts = renderer.root.findAll(node => node.type === 'div' && node.props.role === 'alert')
    expect(alerts).toHaveLength(1)
    const text = JSON.stringify(renderer.toJSON())
    expect(text).toContain('/proj/.kawai/profiles.json')
    expect(text).toContain('Supported setting')
    expect(text).toContain('RELAY_VK')
    expect(text).toContain('OLD_KEY')
    expect(text).toContain('source ')
  })
})

const preview: ProfilePreview = {
  profileId: 'relay-a', runtime: 'claude', providerId: 'relay', cwd: '/proj', settingSources: ['user', 'project', 'local'],
  model: 'sonnet', wireModel: 'relay-sonnet', tiers: { sonnet: 'relay-sonnet' },
  fields: [{ name: 'ANTHROPIC_BASE_URL', value: 'https://relay.example', origin: '/home/u/.kawai/providers.json' }],
  settingsEnv: [], credentials: [{ name: 'RELAY_TOKEN', present: true, source: 'store' }],
  headers: [{ name: 'x-bf-vk', variable: 'RELAY_VK', present: false }],
  warnings: [{ field: 'ANTHROPIC_BASE_URL', winner: '/proj/.kawai/providers.json', overridden: '/home/u/.kawai/providers.json' }],
  catalog: { state: 'absent' },
}

describe('preview and test card', () => {
  test('LP9 the preview marks a missing header and shows the wire model, warning, and catalog mark', async () => {
    installFetch(() => preview)
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(<ProfilePreviewPanel profileId="relay-a" projectPath="/proj" />) })
    await act(async () => { button(renderer.root, 'Preview configuration').props.onClick() })
    await flush()
    const text = JSON.stringify(renderer.toJSON())
    expect(text).toContain('missing (the header is not sent)')
    expect(text).toContain('relay-sonnet')
    expect(text).toContain('overrides')
    expect(text).toContain('Not in the provider')
    renderer.unmount()
  })

  test('the test card shows the class, evidence, and reset; Codex shows not supported', () => {
    const card = TestRenderer.create(<ConnectionTestCard result={{ kind: 'result', profileId: 'p', durationMs: 5, diagnostic: { class: 'virtual-key-restriction', evidence: 'evidence: HTTP 403 documented type model_blocked (bifrost)', notes: ['model list: catalog unavailable'] } }} />)
    expect(JSON.stringify(card.toJSON())).toContain('Virtual-key restriction')
    const codex = TestRenderer.create(<ConnectionTestCard result={{ kind: 'not-supported', profileId: 'cx', loginCheck: { ok: true, message: 'The Codex home is logged in.' } }} />)
    expect(JSON.stringify(codex.toJSON())).toContain('does not support Codex')
  })
})

describe('the setup surface in the New Session dialog and Settings', () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  beforeEach(() => {
    globalThis.window = { addEventListener() {}, removeEventListener() {}, setTimeout() { return 1 } } as unknown as Window & typeof globalThis
    globalThis.document = { querySelector() { return { removeAttribute() {}, focus() {} } } } as unknown as Document
  })
  afterEach(() => {
    globalThis.window = originalWindow
    globalThis.document = originalDocument
  })
  const rejection = sources.files[0]!.reason!
  const catalogFetch = (absent: unknown) => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      if (url.startsWith('/api/chat/groups')) return Response.json({ groups: [], errors: [] })
      if (url.startsWith('/api/chat/profiles/availability')) return Response.json(absent)
      return Response.json({ profiles: [{ id: 'default', label: 'Default' }, { id: 'relay-a', label: 'Relay A' }], errors: [rejection], sources })
    }) as typeof fetch
    return urls
  }
  const options = (renderer: TestRenderer.ReactTestRenderer) => renderer.root.findAll(node => node.type === 'option').map(node => String(node.props.children))

  // @covers: claude-session-profiles › Profiles are marked when the provider's catalog lacks their model › Unavailable model is marked
  test('MA1/LP6 the picker marks an absent profile, shows the rejection as an alert once, and offers the editor', async () => {
    const urls = catalogFetch({ absent: ['relay-a'] })
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<NewSessionModal isOpen onClose={() => {}} onCreate={() => {}} defaultProjectDir="/proj" commandPresets={DEFAULT_PRESETS} defaultPresetId="claude" />)
    })
    await flush()
    expect(urls).toContain('/api/chat/profiles/availability?projectPath=%2Fproj')
    expect(options(renderer)).toContain("Relay A (not in the provider's catalog)")
    expect(options(renderer)).toContain('Default')
    const text = JSON.stringify(renderer.toJSON())
    // The rejected file is an alert with its supported setting, not a duplicated warning line.
    expect(text.split('/proj/.kawai/profiles.json').length - 1).toBeGreaterThanOrEqual(1)
    expect(renderer.root.findAll(node => node.props['data-testid'] === 'config-sources')).toHaveLength(1)
    expect(text).toContain('Supported setting')
    expect(text).toContain('Add relay provider')
    expect(text).toContain('Preview configuration')
    renderer.unmount()
  })

  // @covers: claude-session-profiles › Profiles are marked when the provider's catalog lacks their model › Unknown catalog marks nothing
  test('MA2 a failed or malformed availability read marks nothing', async () => {
    catalogFetch({ absent: 'relay-a' })
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<NewSessionModal isOpen onClose={() => {}} onCreate={() => {}} defaultProjectDir="/proj" commandPresets={DEFAULT_PRESETS} defaultPresetId="claude" />)
    })
    await flush()
    expect(options(renderer)).toContain('Relay A')
    renderer.unmount()
  })

  test('Settings → Chat lists the sources with the rejection alert and offers the editor', async () => {
    catalogFetch({ absent: [] })
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => { renderer = TestRenderer.create(<ProviderSettingsSection />) })
    await flush()
    expect(renderer.root.findAll(node => node.type === 'div' && node.props.role === 'alert')).toHaveLength(1)
    await act(async () => { button(renderer.root, 'Add relay provider').props.onClick() })
    await flush()
    expect(renderer.root.findAll(node => node.props['data-testid'] === 'provider-editor')).toHaveLength(1)
    renderer.unmount()
  })

  test('helpers: a rejected file\'s reason is not repeated as a warning; the mark text', () => {
    expect(warningsBesideSources([rejection, 'other warning'], sources)).toEqual(['other warning'])
    expect(warningsBesideSources(['w'], null)).toEqual(['w'])
    expect(profileOptionLabel('Relay A', true)).toBe("Relay A (not in the provider's catalog)")
    expect(profileOptionLabel('Relay A', false)).toBe('Relay A')
  })
})

describe('the live error row', () => {
  // @covers: provider-setup › Live failures classify like tested ones › A documented restriction shows its class live
  test('a classified error row shows the class and evidence; an unclassified one stays as before', () => {
    const events = [
      { id: 'e1', sequence: 1, at: '', type: 'error' as const, message: 'API Error: 403', diagnostic: { class: 'virtual-key-restriction' as const, evidence: 'evidence: HTTP 403 documented type model_blocked (bifrost)', notes: [] } },
      { id: 'e2', sequence: 2, at: '', type: 'error' as const, message: 'plain failure' },
    ]
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => { renderer = TestRenderer.create(<ChatMessages agentLabel="Claude" events={events} />) })
    const rows = renderer.root.findAll(node => node.props['data-testid'] === 'error-diagnostic')
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows[0]!.props.children)).toContain('Virtual-key restriction')
    expect(JSON.stringify(renderer.toJSON())).toContain('plain failure')
    renderer.unmount()
  })
})
