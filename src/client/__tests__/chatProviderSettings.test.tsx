// The Settings credential section (provider-credential-store S5, U table at
// the client): a write-only editor over /api/settings/credentials. A fake
// server keeps the store's VALUES server-side only and answers with
// value-free listings, so every assertion that no value renders back is
// against a server that really holds one. The name rows (refuse-proto-env-name)
// go further: the form talks to the real credential routes over a real store.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { CredentialListing, CredentialListingRow } from '@shared/credentials'
import SettingsModal from '../components/SettingsModal'
import ChatProviderSettings, { type ChatProviderSettingsHandle } from '../components/ChatProviderSettings'
import { STORE_NAME } from '../../server/chat/credentialStoreDocument'
import { CredentialComposition } from '../../server/chat/credentialComposition'
import { createCredentialStore } from '../../server/chat/credentialStore'
import { mountCredentialRoutes } from '../../server/routes/credentials'
import { Hono } from 'hono'
import { createRef } from 'react'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

interface Recorded {
  method: string
  path: string
  body: unknown
}

const SECRET = 'zq7-unshaped-sentinel'
const originalFetch = globalThis.fetch
let requests: Recorded[]
/** The fake server's store: name → {kind, value} (values never leave it). */
let store: Map<string, { kind: 'launch-env' | 'secret-source'; value: string }>
let failNext: { status: number; code: string; error: string } | null
let durable: boolean
/** Homes of the real servers a test started (removed after each test). */
let serverHomes: string[]
/** Rows the fake listing adds after the store's (a seed-sourced row). */
let extraRows: CredentialListingRow[]

function listing(): CredentialListing {
  const rows: CredentialListingRow[] = [...store.entries()].map(([name, entry]) => ({
    name, kind: entry.kind, state: entry.value === '' ? 'blank' : 'set', source: 'store', overriding: false, collision: false,
  }))
  rows.push(...extraRows)
  return { store: { ok: true }, rows, migration: { state: 'none', text: null, skipped: [], ignored: [] } }
}

beforeEach(() => {
  requests = []
  failNext = null
  durable = true
  serverHomes = []
  extraRows = []
  store = new Map([['ANTHROPIC_AUTH_TOKEN', { kind: 'secret-source', value: SECRET }], ['ANTHROPIC_BASE_URL', { kind: 'launch-env', value: 'https://gw.example' }]])
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (!url.includes('/api/settings/credentials')) {
      return Response.json(url.includes('history-max-age-hours') ? { hours: 24 } : { enabled: true })
    }
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    const path = url.replace('/api/settings/credentials', '')
    requests.push({ method, path, body })
    if (failNext) {
      const { status, code, error } = failNext
      failNext = null
      return Response.json({ code, error }, { status })
    }
    const name = decodeURIComponent(path.split('/')[1] ?? '')
    let applied = true
    if (method === 'PUT') store.set(name, { kind: body.kind ?? 'launch-env', value: body.value })
    else if (method === 'DELETE') applied = store.delete(name)
    else if (method === 'POST') store.set(name, { kind: body.kind, value: store.get(name)!.value })
    else return Response.json(listing())
    return Response.json({
      applied, durable: applied && durable,
      message: !applied ? 'Nothing changed.' : durable ? 'Saved. It applies at the next agent launch.' : 'Saved, but the store could not confirm the write reached the disk.',
      listing: listing(),
    })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  for (const home of serverHomes) fs.rmSync(home, { recursive: true, force: true })
})

/** The real credential routes over a real store in a disposable home — the
 * form's server. The component has no name rule of its own (A3,
 * refuse-proto-env-name), so these rows take their refusals from the server
 * code, never from a hand-written answer. */
function realServer(): { storePath: string; names: () => string[] } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-cred-form-'))
  serverHomes.push(home)
  const storePath = path.join(home, '.kawai', 'credentials.json')
  const store = createCredentialStore(storePath, { retainSecretNames: { retainSecretName: () => {} } })
  const app = new Hono()
  mountCredentialRoutes(app, {
    store, composition: new CredentialComposition({ store, seed: {} }),
    registered: () => new Set(), migration: () => ({ state: 'none', text: null, skipped: [], ignored: [] }),
  })
  const other = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes('/api/settings/credentials') ? app.request(String(input), init) : other(input, init)) as typeof fetch
  return { storePath, names: () => store.list().entries.map(entry => entry.name).sort() }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

async function render(): Promise<TestRenderer.ReactTestRenderer> {
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(<ChatProviderSettings />)
    await settle()
  })
  return renderer
}

const byTestId = (renderer: TestRenderer.ReactTestRenderer, id: string) =>
  renderer.root.findAllByProps({ 'data-testid': id }).filter((n) => typeof n.type === 'string')
const byLabel = (renderer: TestRenderer.ReactTestRenderer, label: string) =>
  renderer.root.findAll((n) => typeof n.type === 'string' && n.props['aria-label'] === label)[0]!
const button = (renderer: TestRenderer.ReactTestRenderer, text: string, within?: TestRenderer.ReactTestInstance) =>
  (within ?? renderer.root).findAll((n) => n.type === 'button' && n.children.join('') === text)[0]!
const rendered = (renderer: TestRenderer.ReactTestRenderer) => JSON.stringify(renderer.toJSON())

async function click(node: TestRenderer.ReactTestInstance): Promise<void> {
  await act(async () => {
    node.props.onClick()
    await settle()
  })
}

async function type(node: TestRenderer.ReactTestInstance, value: string): Promise<void> {
  await act(async () => {
    node.props.onChange({ target: { value } })
  })
}

describe('ChatProviderSettings — the write-only credential section', () => {
  test('lists every variable with kind, state, and source, and renders no stored value', async () => {
    const renderer = await render()
    const row = byTestId(renderer, 'credential-row-ANTHROPIC_AUTH_TOKEN')[0]!
    expect(JSON.stringify(row.children.map(String))).toBeDefined()
    expect(rendered(renderer)).toContain('Secret source')
    expect(rendered(renderer)).toContain('Saved here')
    expect(rendered(renderer)).not.toContain(SECRET)
    expect(rendered(renderer)).not.toContain('https://gw.example')
    renderer.unmount()
  })

  // rename-agentboard-to-kawai task 1.5: a seed-sourced row names the
  // variable by its Kawai name (mutant: the legacy name left in the label).
  test('a seed-sourced row names KAWAI_CHAT_ENV as its source', async () => {
    extraRows = [{ name: 'SEED_ONLY', kind: 'launch-env', state: 'set', source: 'seed', overriding: false, collision: false }]
    const renderer = await render()
    expect(byTestId(renderer, 'credential-row-SEED_ONLY')).toHaveLength(1)
    expect(rendered(renderer)).toContain('KAWAI_CHAT_ENV')
    expect(rendered(renderer)).not.toContain('AGENTBOARD')
    renderer.unmount()
  })

  // Preserved: the Settings Chat tab names this section by its label
  // (tests/e2e/settings-tabs.spec.ts), so the credential editor keeps it.
  test('the section keeps its Claude Chat Provider label', async () => {
    const renderer = await render()
    const labels = renderer.root.findAllByType('label').map(node => node.children.join(''))
    expect(labels).toContain('Claude Chat Provider')
    renderer.unmount()
  })

  // @covers: provider-credentials › The credential UI is write-only › Replace requires retyping
  test('replace requires retyping: every value input starts empty and is empty again after a save', async () => {
    const renderer = await render()
    const input = () => byLabel(renderer, 'New value for ANTHROPIC_AUTH_TOKEN')
    expect(input().props.value).toBe('')
    expect(input().props.type).toBe('password')
    expect(byLabel(renderer, 'New value for ANTHROPIC_BASE_URL').props.value).toBe('')
    await type(input(), 'replacement')
    await click(button(renderer, 'Set', byTestId(renderer, 'credential-row-ANTHROPIC_AUTH_TOKEN')[0]!))
    expect(requests.at(-1)).toEqual({ method: 'PUT', path: '/ANTHROPIC_AUTH_TOKEN', body: { value: 'replacement', kind: 'secret-source' } })
    expect(input().props.value).toBe('')
    expect(rendered(renderer)).not.toContain('replacement')
    // A remount (reopening Settings) starts empty too.
    renderer.unmount()
    const again = await render()
    expect(byLabel(again, 'New value for ANTHROPIC_AUTH_TOKEN').props.value).toBe('')
    again.unmount()
  })

  // @covers: provider-credentials › The credential UI is write-only › Errors carry fixed safe text only
  test('a refusal shows the server\'s fixed text only and keeps what was typed', async () => {
    const renderer = await render()
    await type(byLabel(renderer, 'New variable name'), 'lower_secret')
    await type(byLabel(renderer, 'New variable value'), SECRET)
    failNext = { status: 400, code: 'name-not-catalog', error: 'A secret source needs an upper-case name (A-Z, 0-9, _), like a catalog binding.' }
    await click(byTestId(renderer, 'credential-add')[0]!)
    const error = byTestId(renderer, 'chat-provider-error')[0]!
    expect(error.props.role).toBe('alert')
    expect(error.children.join('')).toBe('A secret source needs an upper-case name (A-Z, 0-9, _), like a catalog binding.')
    expect(byLabel(renderer, 'New variable name').props.value).toBe('lower_secret')
    renderer.unmount()
  })

  test('a non-JSON failure renders a fixed sentence, never the response text', async () => {
    const renderer = await render()
    globalThis.fetch = (async () => new Response(`<html>${SECRET}</html>`, { status: 502 })) as unknown as typeof fetch
    await click(button(renderer, 'Blank', byTestId(renderer, 'credential-row-ANTHROPIC_BASE_URL')[0]!))
    expect(byTestId(renderer, 'chat-provider-error')[0]!.children.join('')).toBe('The credential request failed.')
    expect(rendered(renderer)).not.toContain(SECRET)
    renderer.unmount()
  })

  test('a successful response that is not a listing renders the fixed failure, never a crash', async () => {
    // A server (or a stub) answering another shape: the section stays mounted.
    globalThis.fetch = (async () => Response.json({ profiles: [], errors: [], enabled: true })) as unknown as typeof fetch
    const renderer = await render()
    expect(byTestId(renderer, 'chat-provider-error')[0]!.children.join('')).toBe('The credential request failed.')
    await type(byLabel(renderer, 'New variable name'), 'PCS_SHAPE')
    await click(byTestId(renderer, 'credential-add')[0]!)
    expect(byTestId(renderer, 'chat-provider-error')[0]!.children.join('')).toBe('The credential request failed.')
    expect(byLabel(renderer, 'New variable name').props.value).toBe('PCS_SHAPE')
    renderer.unmount()
  })

  test('an applied but not durable save shows its warning and sends nothing more', async () => {
    const renderer = await render()
    durable = false
    await type(byLabel(renderer, 'New value for ANTHROPIC_BASE_URL'), 'https://new.example')
    await click(button(renderer, 'Set', byTestId(renderer, 'credential-row-ANTHROPIC_BASE_URL')[0]!))
    expect(byTestId(renderer, 'credential-not-durable')[0]!.children.join('')).toContain('could not confirm')
    expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(1)
    renderer.unmount()
  })

  test('blank, clear, and reclassify are explicit acts with their own requests', async () => {
    const renderer = await render()
    const row = () => byTestId(renderer, 'credential-row-ANTHROPIC_BASE_URL')[0]!
    await click(button(renderer, 'Blank', row()))
    expect(requests.at(-1)).toEqual({ method: 'PUT', path: '/ANTHROPIC_BASE_URL', body: { value: '', kind: 'launch-env' } })
    expect(rendered(renderer)).toContain('blank')
    await click(byLabel(renderer, 'Make ANTHROPIC_BASE_URL a secret source'))
    expect(requests.at(-1)).toEqual({ method: 'POST', path: '/ANTHROPIC_BASE_URL/reclassify', body: { kind: 'secret-source' } })
    await click(byLabel(renderer, 'Clear ANTHROPIC_BASE_URL'))
    expect(requests.at(-1)).toEqual({ method: 'DELETE', path: '/ANTHROPIC_BASE_URL', body: null })
    expect(byTestId(renderer, 'credential-row-ANTHROPIC_BASE_URL')).toHaveLength(0)
    renderer.unmount()
  })

  test('Enter sets the typed value instead of submitting the modal form', async () => {
    const renderer = await render()
    await type(byLabel(renderer, 'New value for ANTHROPIC_BASE_URL'), 'https://enter.example')
    let prevented = false
    await act(async () => {
      byLabel(renderer, 'New value for ANTHROPIC_BASE_URL').props.onKeyDown({ key: 'Enter', preventDefault: () => { prevented = true } })
      await settle()
    })
    expect(prevented).toBe(true)
    expect(requests.at(-1)!.method).toBe('PUT')
    renderer.unmount()
  })

  test('Enter on an untouched or emptied value input sends nothing and leaves the saved entry (F2)', async () => {
    const renderer = await render()
    const enter = async (label: string) => {
      await act(async () => {
        byLabel(renderer, label).props.onKeyDown({ key: 'Enter', preventDefault: () => {} })
        await settle()
      })
    }
    await enter('New value for ANTHROPIC_BASE_URL')
    await type(byLabel(renderer, 'New value for ANTHROPIC_BASE_URL'), 'https://typed.example')
    await type(byLabel(renderer, 'New value for ANTHROPIC_BASE_URL'), '')
    await enter('New value for ANTHROPIC_BASE_URL')
    // The new-variable inputs share Add's name guard.
    await enter('New variable name')
    await enter('New variable value')
    expect(requests.filter((r) => r.method !== 'GET')).toEqual([])
    expect(store.get('ANTHROPIC_BASE_URL')).toEqual({ kind: 'launch-env', value: 'https://gw.example' })
    renderer.unmount()
  })

  // Every Object.prototype name the store's launch-env name grammar accepts
  // (constructor, toString, …): an untouched row reads no inherited value
  // through the one typed-value accessor (F2). __proto__ is not one of them:
  // the store refuses the name (refuse-proto-env-name), so its form row below
  // is the refusal.
  const PROTOTYPE_NAMES = Object.getOwnPropertyNames(Object.prototype).filter(name => STORE_NAME.test(name)).sort()
  const untouchedRow = (name: string) => async () => {
    store.set(name, { kind: 'launch-env', value: 'zq-stored' })
    const handle = createRef<ChatProviderSettingsHandle>()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<ChatProviderSettings ref={handle} />)
      await settle()
    })
    const input = byLabel(renderer, `New value for ${name}`)
    const set = button(renderer, 'Set', byTestId(renderer, `credential-row-${name}`)[0]!)
    expect({ value: input.props.value, setDisabled: set.props.disabled }).toEqual({ value: '', setDisabled: true })
    await act(async () => {
      input.props.onKeyDown({ key: 'Enter', preventDefault: () => {} })
      await settle()
    })
    let saved: boolean | undefined
    await act(async () => {
      saved = await handle.current!.save()
      await settle()
    })
    expect(saved).toBe(true)
    expect(requests.filter((r) => r.method !== 'GET')).toEqual([])
    expect(store.get(name)).toEqual({ kind: 'launch-env', value: 'zq-stored' })
    expect(byTestId(renderer, 'chat-provider-error')).toHaveLength(0)
    renderer.unmount()
  }
  // Literal titles, one per name, so each row is citable at the commit.
  test('an untouched __defineGetter__ row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('__defineGetter__'))
  test('an untouched __defineSetter__ row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('__defineSetter__'))
  test('an untouched __lookupGetter__ row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('__lookupGetter__'))
  test('an untouched __lookupSetter__ row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('__lookupSetter__'))
  // The form against the real server: type a name and a value, pick the kind, Add.
  const addVariable = async (name: string, kind: 'launch-env' | 'secret-source' = 'launch-env') => {
    const server = realServer()
    const renderer = await render()
    await type(byLabel(renderer, 'New variable name'), name)
    await type(byLabel(renderer, 'New variable value'), SECRET)
    await act(async () => { byLabel(renderer, 'New variable kind').props.onChange({ target: { value: kind } }) })
    await click(byTestId(renderer, 'credential-add')[0]!)
    return { renderer, server }
  }
  const INVALID_NAME = 'The variable name is not a valid environment variable name.'

  // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Store writes refuse `__proto__`
  test('the form shows the server\'s invalid-name refusal for __proto__ as either kind, and nothing is stored', async () => {
    for (const kind of ['launch-env', 'secret-source'] as const) {
      const { renderer, server } = await addVariable('__proto__', kind)
      const alert = byTestId(renderer, 'chat-provider-error')[0]!
      expect({ kind, role: alert.props.role, text: alert.children.join('') }).toEqual({ kind, role: 'alert', text: INVALID_NAME })
      // No row and no store file; the typed name stays. As after any
      // refusal, the typed value stays in its own password input, nowhere else.
      expect(byTestId(renderer, 'credential-row-__proto__')).toHaveLength(0)
      expect(alert.children.join('')).not.toContain(SECRET)
      expect(byLabel(renderer, 'New variable value').props.type).toBe('password')
      expect(byLabel(renderer, 'New variable value').props.value).toBe(SECRET)
      expect(byLabel(renderer, 'New variable name').props.value).toBe('__proto__')
      expect(server.names()).toEqual([])
      expect(fs.existsSync(server.storePath)).toBe(false)
      renderer.unmount()
    }
  })

  const savedRow = (name: string) => async () => {
    const { renderer, server } = await addVariable(name)
    expect(byTestId(renderer, 'chat-provider-error')).toHaveLength(0)
    expect(byTestId(renderer, 'credential-outcome')[0]!.children.join('')).toBe('Saved. It applies at the next agent launch.')
    const row = byTestId(renderer, `credential-row-${name}`)[0]!
    expect(row.findAll((n) => typeof n.type === 'string' && n.props.className === 'text-muted')[0]!.children.join(''))
      .toBe('Launch variable · set · Saved here')
    // Listed by name only, on screen and in a fresh input.
    expect(rendered(renderer)).not.toContain(SECRET)
    expect(byLabel(renderer, `New value for ${name}`).props.value).toBe('')
    expect(server.names()).toEqual([name])
    expect(JSON.parse(fs.readFileSync(server.storePath, 'utf8'))).toEqual({ version: 1, entries: { [name]: { kind: 'launch-env', value: SECRET } } })
    renderer.unmount()
  }
  test('the form saves constructor as a launch variable and lists it by name only', savedRow('constructor'))
  test('the form saves prototype as a launch variable and lists it by name only', savedRow('prototype'))
  test('the form saves a mixed-case legacy name as a launch variable and lists it by name only', savedRow('Mixed_Legacy_Name'))
  test('an untouched constructor row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('constructor'))
  test('an untouched hasOwnProperty row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('hasOwnProperty'))
  test('an untouched isPrototypeOf row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('isPrototypeOf'))
  test('an untouched propertyIsEnumerable row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('propertyIsEnumerable'))
  test('an untouched toLocaleString row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('toLocaleString'))
  test('an untouched toString row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('toString'))
  test('an untouched valueOf row starts empty with Set disabled, and Enter and Save write nothing (F2)', untouchedRow('valueOf'))

  const REFUSED = '__proto__'
  test('the prototype-name table covers constructor and every other admitted Object.prototype name, with __proto__ refused', () => {
    // Exactly the names with a literal test above: a runtime adding one fails here.
    expect(PROTOTYPE_NAMES).toEqual(['__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__', 'constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'toString', 'valueOf'])
    // The rule itself refuses the exact spelling, whatever the table above.
    expect(STORE_NAME.test(REFUSED)).toBe(false)
  })

  test('a __proto__ migration skip says the name is not a variable name, never that the store holds it', async () => {
    const base = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/api/settings/credentials')) return base(input, init)
      return Response.json({
        store: { ok: true }, rows: [],
        migration: { state: 'complete', text: null, skipped: ['OLD_NAME', '__proto__'], ignored: [] },
      } satisfies CredentialListing)
    }) as typeof fetch
    const renderer = await render()
    expect(byTestId(renderer, 'credential-migration-skipped')[0]!.children.join(''))
      .toBe('Legacy Settings OLD_NAME not migrated: the store already holds OLD_NAME. Legacy Settings __proto__ not migrated: __proto__ is not a valid variable name.')
    renderer.unmount()
  })

  test('the listing shows a store failure, migration skips, and a collision by name only', async () => {
    const base = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/api/settings/credentials')) return base(input, init)
      return Response.json({
        store: { ok: false, reason: 'malformed', text: 'The user credential store is malformed; repair or remove it by hand. Lower sources apply meanwhile.' },
        rows: [{ name: 'RELAY_KEY', kind: 'launch-env', state: 'set', source: 'store', overriding: false, collision: true }],
        migration: { state: 'pending', text: 'Migration pending.', skipped: ['OLD_NAME'], ignored: [] },
      } satisfies CredentialListing)
    }) as typeof fetch
    const renderer = await render()
    expect(byTestId(renderer, 'credential-store-state')[0]!.children.join('')).toContain('malformed')
    expect(byTestId(renderer, 'credential-migration-skipped')[0]!.children.join('')).toBe('Legacy Settings OLD_NAME not migrated: the store already holds OLD_NAME.')
    expect(byTestId(renderer, 'credential-collision-RELAY_KEY')[0]!.children.join('')).toContain('registered credential name')
    expect(byTestId(renderer, 'credential-migration')[0]!.children.join('')).toBe('Migration pending.')
    expect(byTestId(renderer, 'credential-migration-ignored')).toHaveLength(0)
    renderer.unmount()
  })

  test('a complete migration lists residual ignored names and no pending text (table M, M2)', async () => {
    const base = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/api/settings/credentials')) return base(input, init)
      return Response.json({
        store: { ok: true },
        rows: [],
        migration: { state: 'complete', text: 'Legacy Settings values found after the migration are not used.', skipped: [], ignored: ['RESIDUAL_A', 'RESIDUAL_B'] },
      } satisfies CredentialListing)
    }) as typeof fetch
    const renderer = await render()
    expect(byTestId(renderer, 'credential-migration')).toHaveLength(0)
    expect(byTestId(renderer, 'credential-migration-ignored')[0]!.children.join('')).toBe('Legacy Settings values found after the migration are not used: RESIDUAL_A, RESIDUAL_B.')
    renderer.unmount()
  })
})

describe('SettingsModal credential save', () => {
  for (const failure of [null, { status: 500, code: 'write-failed', error: 'The user credential store could not be written; the previous contents stand.' }]) {
    test(failure ? 'keeps the modal and the typed value on a save failure' : 'Save sends the typed value before closing; reopening starts empty', async () => {
      let closed = 0
      let renderer!: TestRenderer.ReactTestRenderer
      const onClose = () => { closed++ }
      await act(async () => {
        renderer = TestRenderer.create(<SettingsModal isOpen onClose={onClose} />)
        await settle()
      })
      await act(async () => {
        renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.children.join('') === 'Chat')[0]?.props.onClick()
        await settle()
      })
      const value = () => byLabel(renderer, 'New value for ANTHROPIC_BASE_URL')
      await type(value(), 'https://saved.example')
      failNext = failure
      await act(async () => {
        await renderer.root.findByType('form').props.onSubmit({ preventDefault() {} })
      })
      expect(requests.filter((r) => r.method === 'PUT')).toEqual([
        { method: 'PUT', path: '/ANTHROPIC_BASE_URL', body: { value: 'https://saved.example', kind: 'launch-env' } },
      ])
      expect(closed).toBe(failure ? 0 : 1)
      if (failure) {
        expect(value().props.value).toBe('https://saved.example')
        expect(byTestId(renderer, 'chat-provider-error')[0]!.children.join('')).toBe(failure.error)
      } else {
        expect(store.get('ANTHROPIC_BASE_URL')!.value).toBe('https://saved.example')
      }
      await act(async () => { renderer.unmount() })
    })
  }

  test('an applied but not durable modal Save keeps the modal open on the warning, consumes the input once, and the next Save closes (F3)', async () => {
    let closed = 0
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(<SettingsModal isOpen onClose={() => { closed++ }} />)
      await settle()
    })
    await act(async () => {
      renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.children.join('') === 'Chat')[0]?.props.onClick()
      await settle()
    })
    durable = false
    await type(byLabel(renderer, 'New value for ANTHROPIC_BASE_URL'), 'https://unconfirmed.example')
    const submit = async () => {
      await act(async () => {
        await renderer.root.findByType('form').props.onSubmit({ preventDefault() {} })
      })
    }
    await submit()
    expect(closed).toBe(0)
    expect(byTestId(renderer, 'credential-not-durable')[0]!.children.join('')).toContain('could not confirm')
    expect(byLabel(renderer, 'New value for ANTHROPIC_BASE_URL').props.value).toBe('')
    await submit()
    expect(closed).toBe(1)
    expect(requests.filter((r) => r.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/ANTHROPIC_BASE_URL', body: { value: 'https://unconfirmed.example', kind: 'launch-env' } },
    ])
    await act(async () => { renderer.unmount() })
  })
})
