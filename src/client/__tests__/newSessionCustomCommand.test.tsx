// Custom command mode starts from /bin/bash (new-session-dialog-defaults,
// design.md rows C1–C8): picking or arrowing onto Custom, or opening with no
// presets, fills the command input with `/bin/bash`; an unmatched initial
// command keeps its own value, and a preset choice restores its command.
import { afterEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import NewSessionModal from '../components/NewSessionModal'
import { DEFAULT_PRESETS, type CommandPreset } from '../stores/settingsStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document

afterEach(() => {
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

function setupDom() {
  const textarea = { removeAttribute: () => {}, focus: () => {} }
  globalAny.document = { querySelector: () => textarea } as unknown as Document
  globalAny.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout,
  } as unknown as Window & typeof globalThis
}

interface Created {
  command: string | undefined
  autoStartAgent: string | undefined
}

/** One step of a row: what the user does after the open. */
type Step =
  | { click: string }
  | { arrowTo: string }
  | { type: string }
  | { submit: true }

interface Row {
  id: string
  presets: CommandPreset[]
  initialCommand?: string
  initialAutoStartChange?: string
  steps: Step[]
  input: string
  checkedChip: string
  created?: Created
}

function mount(row: Row) {
  setupDom()
  const created: Created[] = []
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(
      <NewSessionModal
        isOpen
        onClose={() => {}}
        onCreate={(_path, _name, command, _host, _change, autoStartAgent) => {
          created.push({ command, autoStartAgent })
        }}
        defaultProjectDir="/base"
        commandPresets={row.presets}
        defaultPresetId="claude"
        initialCommand={row.initialCommand}
        initialAutoStartChange={row.initialAutoStartChange}
      />
    )
  })
  // Generic opens preselect the agent kind; the command form is Terminal's.
  act(() => {
    renderer.root.findByProps({ 'aria-label': 'Session kind' }).props.onChange({ target: { value: 'terminal' } })
  })

  const group = () => renderer.root.findByProps({ 'data-testid': 'command-select' })
  const chips = () => group().findAllByType('button')
  const label = (chip: ReactTestInstance) => {
    const children = chip.props.children
    const parts: unknown[] = Array.isArray(children) ? children : [children]
    return parts.find((part) => typeof part === 'string') as string
  }
  const commandInput = () => renderer.root.findByProps({ placeholder: 'Enter command...' })

  const run = (step: Step) => {
    if ('click' in step) {
      const chip = chips().find((c) => label(c) === step.click)
      if (!chip) throw new Error(`no chip ${step.click}`)
      act(() => chip.props.onClick())
    } else if ('arrowTo' in step) {
      // Arrow right from the checked chip until the target is checked.
      for (let guard = 0; guard < chips().length; guard++) {
        const active = chips().find((c) => c.props['aria-checked'])!
        if (label(active) === step.arrowTo) return
        const currentTarget = { parentElement: { querySelectorAll: () => chips().map(() => ({ focus: () => {} })) } }
        act(() => active.props.onKeyDown({ key: 'ArrowRight', preventDefault: () => {}, currentTarget }))
      }
    } else if ('type' in step) {
      act(() => commandInput().props.onChange({ target: { value: step.type } }))
    } else {
      act(() => renderer.root.findByType('form').props.onSubmit({ preventDefault: () => {} }))
    }
  }

  return {
    run,
    created,
    input: () => commandInput().props.value as string,
    checkedChip: () => label(chips().find((c) => c.props['aria-checked'])!),
    startWith: () => renderer.root.findAllByProps({ 'data-testid': 'start-with-select' })[0]?.props.value as string | undefined,
    unmount: () => act(() => renderer.unmount()),
  }
}

// design.md "Acceptance oracles", rows C1–C8, verbatim.
const ROWS: Record<string, Row> = {
  C1: { id: 'C1', presets: DEFAULT_PRESETS, steps: [{ click: 'Custom' }], input: '/bin/bash', checkedChip: 'Custom' },
  C2: { id: 'C2', presets: DEFAULT_PRESETS, steps: [{ arrowTo: 'Custom' }], input: '/bin/bash', checkedChip: 'Custom' },
  C3: { id: 'C3', presets: [], steps: [], input: '/bin/bash', checkedChip: 'Custom' },
  C4: { id: 'C4', presets: DEFAULT_PRESETS, initialCommand: 'bun run dev', steps: [], input: 'bun run dev', checkedChip: 'Custom' },
  C5: { id: 'C5', presets: DEFAULT_PRESETS, initialCommand: 'claude', steps: [], input: 'claude', checkedChip: 'Claude' },
  C6: { id: 'C6', presets: DEFAULT_PRESETS, steps: [{ click: 'Custom' }, { click: 'Codex' }], input: 'codex', checkedChip: 'Codex' },
  C7: { id: 'C7', presets: DEFAULT_PRESETS, steps: [{ click: 'Custom' }, { type: 'zsh' }, { click: 'Custom' }], input: '/bin/bash', checkedChip: 'Custom' },
  C8: {
    id: 'C8', presets: DEFAULT_PRESETS, steps: [{ click: 'Custom' }, { submit: true }], input: '/bin/bash', checkedChip: 'Custom',
    created: { command: '/bin/bash', autoStartAgent: undefined },
  },
}

function check(row: Row) {
  const dialog = mount(row)
  for (const step of row.steps) dialog.run(step)
  if (row.created) {
    expect(dialog.created).toEqual([row.created])
  } else {
    expect({ input: dialog.input(), checkedChip: dialog.checkedChip() })
      .toEqual({ input: row.input, checkedChip: row.checkedChip })
  }
  dialog.unmount()
}

describe('NewSessionModal Custom command default (new-session-dialog-defaults)', () => {
  // @covers: workspace-navigation › Custom terminal command starts from /bin/bash › Picking Custom fills /bin/bash
  test('C1: clicking Custom fills /bin/bash', () => check(ROWS.C1!))

  // @covers: workspace-navigation › Custom terminal command starts from /bin/bash › Arrowing onto Custom fills /bin/bash
  test('C2: arrowing onto Custom fills /bin/bash', () => check(ROWS.C2!))

  // @covers: workspace-navigation › Custom terminal command starts from /bin/bash › No presets configured
  test('C3: an open with no presets starts in Custom with /bin/bash', () => check(ROWS.C3!))

  // @covers: workspace-navigation › Custom terminal command starts from /bin/bash › An unmatched initial command is not replaced
  test('C4: an unmatched initial command keeps its own value', () => check(ROWS.C4!))

  test('C5: a matching initial command selects its preset', () => check(ROWS.C5!))

  // @covers: workspace-navigation › Custom terminal command starts from /bin/bash › Leaving Custom restores the preset command
  test('C6: leaving Custom for a preset restores its command', () => check(ROWS.C6!))

  test('C7: re-picking Custom resets a typed command to /bin/bash', () => check(ROWS.C7!))

  // @covers: workspace-navigation › Custom terminal command starts from /bin/bash › Creating with the untouched default runs bash
  test('C8: creating with the untouched default sends /bin/bash', () => check(ROWS.C8!))

  // @covers: workspace-navigation › Custom terminal command starts from /bin/bash › Creating with the untouched default runs bash
  test('C8 from a change section: the first-prompt selector defaults to Nothing for /bin/bash', () => {
    const dialog = mount({ ...ROWS.C8!, initialAutoStartChange: 'add-auth' })
    dialog.run({ click: 'Custom' })
    expect(dialog.input()).toBe('/bin/bash')
    expect(dialog.startWith()).toBe('none')
    dialog.run({ submit: true })
    expect(dialog.created).toEqual([{ command: '/bin/bash', autoStartAgent: undefined }])
    dialog.unmount()
  })

  // @covers: workspace-navigation › Custom terminal command starts from /bin/bash › An edited custom command is kept
  test('an edited custom command is the one created', () => {
    const dialog = mount(ROWS.C1!)
    dialog.run({ click: 'Custom' })
    dialog.run({ type: 'htop' })
    dialog.run({ submit: true })
    expect(dialog.created).toEqual([{ command: 'htop', autoStartAgent: undefined }])
    dialog.unmount()
  })
})
