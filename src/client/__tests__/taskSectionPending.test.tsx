// Task-detail-pending-feedback, table C × PS1–PS6: sends through the
// mounted TeamTaskDetail and settles through the real team's frame handler.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { act, type ReactTestInstance } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { HumanTaskDetail } from '@shared/teamTasks'
import { useTeamTaskStore, type TaskAction } from '../stores/teamTaskStore'
import { K, REFUSED, resetTaskViews, resultFrame, store, task, view } from './support/teamTaskRekeyFixtures'
import { mountTasks, offerWorkers, resetTaskHarness, startTaskHarness, textOf } from './support/teamTaskRekeyHarness'
import { sectionDetail, sectionDraft, sectionResult } from './support/taskSectionFixtures'
import { fireEvent } from './support/taskFieldEvents'

beforeEach(startTaskHarness)
afterEach(resetTaskHarness)

type Panel = Awaited<ReturnType<typeof mountTasks>>
type Locator = (panel: Panel) => ReactTestInstance

const button = (id: string): Locator => panel => panel.button(id)
const onRecord = (attr: string, id: string | number, testId: string): Locator => panel =>
  panel.renderer.root.find(node => typeof node.type === 'string' && node.props[attr] === id)
    .find(node => node.type === 'button' && node.props['data-testid'] === testId)
const resultButton = (id: string, testId: string) => onRecord('data-result-id', id, testId)
const findingButton = (id: string, testId: string) => onRecord('data-finding-id', id, testId)
const noticeButton = (revision: number, testId: string) => onRecord('data-revision', revision, testId)

const accept = button('task-accept-confirm-button')
const recheck = resultButton('R1', 'task-recheck')
const uphold = findingButton('F1', 'task-uphold-dispute')
const reject = findingButton('F1', 'task-reject-dispute')
const notify = noticeButton(3, 'task-notify')
const retry = noticeButton(3, 'task-retry-notification')
const save = button('task-save-draft')
const toggle = (panel: Panel, name: string) => choose(panel.button(`task-section-toggle-${name}`))

function visible(node: ReactTestInstance): boolean {
  for (let parent: ReactTestInstance | null = node; parent; parent = parent.parent) {
    if (typeof parent.type === 'string' && parent.props.hidden) return false
  }
  return true
}

const choose = (node: ReactTestInstance) => {
  expect(node.props.disabled, textOf(node)).not.toBe(true)
  act(() => node.props.onClick())
}

function expectButton(node: ReactTestInstance, label: string, disabled: boolean, busy = false) {
  expect(textOf(node)).toBe(label)
  expect(node.props.disabled).toBe(disabled)
  expect(node.props['aria-busy']).toBe(busy ? 'true' : undefined)
}

const detailFrame = (detail: HumanTaskDetail): Extract<ServerMessage, { type: 'team-task-detail' }> =>
  ({ type: 'team-task-detail', teamPath: K, teamId: 'team', directory: [], detail })

async function mount(detail = sectionDetail()) {
  store().open(K, detail.task.id)
  store().applyDetail(detailFrame(detail))
  return mountTasks(K, detail.task.id)
}

function openAccept(panel: Panel, reason = 'Reason X') {
  choose(resultButton('R1', 'task-accept')(panel))
  panel.change('Acceptance reason', reason)
}

function openRoleRequest(panel: Panel, opener: string, label: string, instructions: string) {
  panel.click(opener)
  panel.change(`${label} role`, 'G')
  panel.change(`${label} instructions`, instructions)
}

function editDirection(panel: Panel) {
  panel.change('Draft direction', 'Edited direction')
  panel.change('Rationale', 'Draft rationale')
}

type Command = Extract<ClientMessage, { taskId: string; requestId: string }>

interface Row {
  id: string
  control: Locator
  label: string
  action: TaskAction
  message: { type: Command['type'] } & Record<string, unknown>
  peer: Locator
  otherRecord?: Locator
  prepare?: (panel: Panel) => void
  draftBase?: number
  notifyOnPublish?: boolean
}

const handoffRows: Row[] = ([
  ['review', 'Request review'], ['qa', 'Request QA'], ['fix', 'Return for fixes'],
] as const).map(([kind, label]): Row => ({
  id: `C3 ${kind}`, control: button('task-handoff-send'), label: `Send ${label.toLowerCase()}`, action: `handoff:${kind}:R1`,
  message: { type: 'team-task-handoff', kind, resultId: 'R1', target: { kind: 'group', id: 'G' }, instructions: 'Check the result' },
  peer: recheck, prepare: panel => openRoleRequest(panel, `task-handoff-${kind}`, label, 'Check the result'),
}))

const tableC: Row[] = [
  { id: 'C1', control: accept, label: 'Accept result', action: 'accept:R1', peer: recheck, prepare: openAccept,
    message: { type: 'team-task-accept-result', resultId: 'R1', reason: 'Reason X' } },
  { id: 'C2', control: recheck, label: 'Recheck', action: 'recheck:R1', peer: accept, prepare: openAccept,
    otherRecord: resultButton('R0', 'task-recheck'), message: { type: 'team-task-recheck', resultId: 'R1' } },
  ...handoffRows,
  { id: 'C4', control: uphold, label: 'Uphold F1', action: 'decide-dispute:A:F1:uphold', peer: reject,
    otherRecord: findingButton('F2', 'task-uphold-dispute'), message: { type: 'team-task-decide-dispute', findingId: 'F1', decision: 'uphold', rationale: 'Disposition F1' } },
  { id: 'C5', control: reject, label: 'Reject F1', action: 'decide-dispute:A:F1:reject', peer: uphold,
    otherRecord: findingButton('F2', 'task-reject-dispute'), message: { type: 'team-task-decide-dispute', findingId: 'F1', decision: 'reject', rationale: 'Disposition F1' } },
  { id: 'C6', control: button('task-release-confirm-button'), label: 'Release and hand off', action: 'release:A', peer: save,
    prepare: panel => openRoleRequest(panel, 'task-release', 'Review', 'Review after release'),
    message: { type: 'team-task-release', target: 'G', instructions: 'Review after release' } },
  { id: 'C7', control: notify, label: 'Notify', action: 'notify:A:3:notify', peer: retry,
    otherRecord: noticeButton(2, 'task-notify'), message: { type: 'team-task-notify', revision: 3 } },
  { id: 'C8', control: retry, label: 'Retry notification', action: 'notify:A:3:retry', peer: notify,
    otherRecord: noticeButton(2, 'task-retry-notification'), message: { type: 'team-task-notify', revision: 3 } },
  { id: 'C9', control: button('handoff-publish'), label: 'Publish prepared revision', action: 'handoff-publish:H-A',
    peer: button('handoff-edit'), message: { type: 'team-task-handoff-publish', handoffId: 'H-A' } },
  { id: 'C9 notify', control: button('handoff-publish'), label: 'Publish and notify', action: 'handoff-publish:H-A', notifyOnPublish: true,
    peer: button('handoff-edit'), message: { type: 'team-task-handoff-publish', handoffId: 'H-A' } },
  { id: 'C10', control: button('handoff-edit'), label: 'Edit before publishing', action: 'handoff-load:H-A',
    peer: button('handoff-publish'), message: { type: 'team-task-handoff-load-draft', handoffId: 'H-A', replace: false } },
  { id: 'C11', control: button('handoff-replace-yes'), label: 'Replace draft', action: 'handoff-replace:H-A', draftBase: 3,
    peer: button('handoff-publish'), prepare: panel => panel.click('handoff-edit'),
    message: { type: 'team-task-handoff-load-draft', handoffId: 'H-A', replace: true } },
  { id: 'C12', control: button('handoff-decline'), label: 'Decline', action: 'handoff-decline:H-A',
    peer: button('handoff-publish'), prepare: panel => panel.change('Decline reason', 'Keep the original'),
    message: { type: 'team-task-handoff-decline', handoffId: 'H-A', reason: 'Keep the original' } },
  { id: 'C13', control: save, label: 'Save draft', action: 'draft:save:A', peer: button('task-publish'),
    message: { type: 'team-task-draft', action: 'save', baseRevision: 3, direction: 'Edited direction', rationale: 'Draft rationale' } },
  { id: 'C14', control: button('task-publish'), label: 'Publish revision 4', action: 'publish:A:plain', peer: button('task-publish-notify'),
    message: { type: 'team-task-publish', baseRevision: 3, direction: 'Edited direction', rationale: 'Draft rationale', notify: false } },
  { id: 'C15', control: button('task-publish-notify'), label: 'Publish and notify', action: 'publish:A:notify', peer: button('task-publish'),
    message: { type: 'team-task-publish', baseRevision: 3, direction: 'Edited direction', rationale: 'Draft rationale', notify: true } },
  { id: 'C16', control: button('task-rebase-draft'), label: 'Rebase onto revision 3', action: 'draft:rebase:A', draftBase: 2, peer: save,
    message: { type: 'team-task-draft', action: 'rebase' } },
  { id: 'C17', control: button('task-discard-draft'), label: 'Discard draft', action: 'draft:discard:A', draftBase: 3, peer: save,
    message: { type: 'team-task-draft', action: 'discard' } },
]

// @covers: team-command-feedback › Task detail sections show their own request in flight › Cancel waits with its confirmation
test('PS11: each confirmation’s Cancel or Close waits only with its own send', async () => {
  const rows = [
    { id: 'C1', label: 'Cancel' }, { id: 'C3 review', label: 'Close' },
    { id: 'C6', label: 'Cancel' }, { id: 'C11', label: 'Keep my draft' },
  ]
  for (const { id, label } of rows) {
    resetTaskViews()
    const row = tableC.find(candidate => candidate.id === id)!
    const panel = await mount(sectionDetail('A', row.draftBase ? sectionDraft(row.draftBase) : null))
    row.prepare?.(panel)
    expectButton(panel.byLabel(label), label, false)
    choose(row.control(panel))
    const [sent] = panel.frames(row.message.type)
    expectButton(panel.byLabel(label), label, true)
    panel.result(resultFrame(sent!.requestId, { error: REFUSED }))
    expectButton(panel.byLabel(label), label, false)
    panel.unmount()
  }
})

// @covers: team-command-feedback › Task detail sections show their own request in flight › Accept result shows its pending label
// @covers: team-command-feedback › Task detail sections show their own request in flight › One dispute decision reads pending
// @covers: team-command-feedback › Task detail sections show their own request in flight › The result clears the label
test('Table C × PS1–PS6: the sending control alone shows its pending label and settles on its own result', async () => {
  for (const row of tableC) {
    resetTaskViews()
    const panel = await mount(sectionDetail('A', row.draftBase ? sectionDraft(row.draftBase) : null, row.notifyOnPublish))
    panel.change('Rationale for F1', 'Disposition F1')
    panel.change('Rationale for F2', 'Disposition F2')
    editDirection(panel)
    row.prepare?.(panel)
    const crossSection: Locator = panel => panel.byLabel('Mark active')
    const peers = [row.peer, crossSection, ...(row.otherRecord ? [row.otherRecord] : [])].map(locate => {
      const node = locate(panel)
      expect(node.props.disabled, row.id).toBe(false)
      return { locate, label: textOf(node) }
    })

    // Drive a peer's real request while the tested control stays on screen.
    // C6 is the only requesting control in Release.
    const blockers = [crossSection, ...(row.id === 'C6' ? [] : [row.peer]), ...(row.otherRecord ? [row.otherRecord] : [])]
    for (const locate of blockers) {
      choose(locate(panel))
      const ids = Object.keys(view().pending)
      expect(ids, row.id).toHaveLength(1)
      expectButton(row.control(panel), row.label, true)
      panel.result(resultFrame(ids[0]!))
      expectButton(row.control(panel), row.label, false)
    }

    for (const error of [undefined, REFUSED]) {
      expectButton(row.control(panel), row.label, false)
      const count = panel.frames(row.message.type).length
      choose(row.control(panel))
      const frames = panel.frames(row.message.type)
      expect(frames, row.id).toHaveLength(count + 1)
      const sent = frames[count]!
      expect(sent, row.id).toMatchObject({ ...row.message, teamPath: K, taskId: 'A' })
      expect(typeof sent.requestId, row.id).toBe('string')
      expect(view().pending, row.id).toEqual({ [sent.requestId]: row.action })
      expectButton(row.control(panel), 'Working…', true, true)
      for (const { locate, label } of peers) expectButton(locate(panel), label, true)
      const working = panel.renderer.root.findAll(node => node.type === 'button' && node.props['aria-busy'] === 'true')
      expect(working, row.id).toHaveLength(1)

      panel.result(resultFrame(`unrelated-${sent.requestId}`, { error: 'Unrelated refusal' }))
      expectButton(row.control(panel), 'Working…', true, true)
      panel.result(resultFrame(sent.requestId, error === undefined ? {} : { error }))
      expectButton(row.control(panel), row.label, false)
      for (const { locate, label } of peers) expectButton(locate(panel), label, false)
      const alerts = panel.renderer.root.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
      expect(alerts, row.id).toEqual(error === undefined ? [] : [error])
      expect(view().pending, row.id).toEqual({})
    }
    panel.unmount()
  }
})

// @covers: team-command-feedback › Task detail sections show their own request in flight › An equal finding id on another task does not read pending
test('PS12: task B’s F1 has plain decisions while task A’s Uphold F1 waits', async () => {
  const next = sectionDetail('B')
  const panel = await mount({ ...sectionDetail(), subtasks: [next.task] })
  panel.change('Rationale for F1', 'Only for task A')
  choose(uphold(panel))
  const [sent] = panel.frames('team-task-decide-dispute')
  expect(sent).toMatchObject({ taskId: 'A', findingId: 'F1', decision: 'uphold', rationale: 'Only for task A' })
  expectButton(uphold(panel), 'Working…', true, true)
  choose(panel.byLabel('Task B'))
  panel.result(detailFrame(next))
  expectButton(uphold(panel), 'Uphold F1', true)
  expectButton(reject(panel), 'Reject F1', true)
})

test('a saved rebase keeps unsaved text and follows the confirmed base and lineage', async () => {
  const stale = { ...sectionDraft(2), handoffId: 'H-A', lineageId: 'linked' }
  const panel = await mount(sectionDetail('A', stale))
  editDirection(panel)
  panel.click('task-rebase-draft')
  const [sent] = panel.frames('team-task-draft')
  expect(sent).toMatchObject({ action: 'rebase', taskId: 'A', observedDraft: 'linked' })
  panel.result(detailFrame(sectionDetail('A', { ...sectionDraft(), updatedAt: 'rebased' })))
  expectButton(panel.button('task-rebase-draft'), 'Working…', true, true)
  panel.result(resultFrame(sent!.requestId))
  expect(panel.buttons('task-rebase-draft')).toHaveLength(0)
  expect(panel.renderer.root.findAllByProps({ 'data-testid': 'task-draft-stale' })).toHaveLength(0)
  expect(panel.field('Draft direction').props.value).toBe('Edited direction')
  panel.click('task-publish')
  expect(panel.frames('team-task-publish')).toMatchObject([{ baseRevision: 3, direction: 'Edited direction', fromDraft: true }])
  expect(panel.frames('team-task-publish')[0]).not.toHaveProperty('observedDraft')
})

test('the replace question closes after its loaded draft and result arrive', async () => {
  const panel = await mount(sectionDetail('A', sectionDraft()))
  panel.click('handoff-edit')
  panel.click('handoff-replace-yes')
  const [sent] = panel.frames('team-task-handoff-load-draft')
  expect(sent).toMatchObject({ handoffId: 'H-A', replace: true })
  panel.result(detailFrame(sectionDetail('A', { ...sectionDraft(), handoffId: 'H-A', lineageId: 'loaded' })))
  expectButton(panel.button('handoff-replace-yes'), 'Working…', true, true)
  panel.result(resultFrame(sent!.requestId))
  expect(panel.buttons('handoff-replace-yes')).toHaveLength(0)
})

// @covers: team-command-feedback › Task detail sections show their own request in flight › A collapsed section shows the label again
test('PS7: Notify reads Working again after Publications is collapsed and expanded', async () => {
  const panel = await mount()
  choose(notify(panel))
  const [sent] = panel.frames('team-task-notify')
  expect(sent).toMatchObject({ taskId: 'A', revision: 3, requestKey: expect.any(String) })
  expectButton(notify(panel), 'Working…', true, true)
  toggle(panel, 'Publications')
  expect(panel.buttons('task-notify').filter(visible)).toHaveLength(0)
  toggle(panel, 'Publications')
  expectButton(notify(panel), 'Working…', true, true)
  // Leaving the view while collapsed also destroys component-local state.
  toggle(panel, 'Publications')
  panel.unmount()
  const reopened = await mountTasks(K, 'A')
  expect(reopened.buttons('task-notify').filter(visible)).toHaveLength(0)
  toggle(reopened, 'Publications')
  expectButton(notify(reopened), 'Working…', true, true)
  reopened.result(resultFrame(sent!.requestId))
  expectButton(notify(reopened), 'Notify', false)
})

test('PS8: Save draft shows its pending label only on the sending task after a selection round trip', async () => {
  const a = { ...sectionDetail(), subtasks: [task('B')] }
  const b = sectionDetail('B')
  const panel = await mount(a)
  editDirection(panel)
  choose(save(panel))
  const [sent] = panel.frames('team-task-draft')
  expect(sent).toMatchObject({ taskId: 'A', action: 'save', direction: 'Edited direction' })
  choose(panel.byLabel('Task B'))
  panel.result(detailFrame({ ...b, task: { ...b.task, parentId: 'A' } }))
  expectButton(save(panel), 'Save draft', true)
  choose(panel.byLabel('A'))
  panel.result(detailFrame(a))
  expectButton(save(panel), 'Working…', true, true)
  panel.result(resultFrame(sent!.requestId))
  expectButton(save(panel), 'Save draft', false)
})

test('PS10: a detached wait disables the task controls without lighting the matching control', async () => {
  const panel = await mount()
  choose(notify(panel))
  const [sent] = panel.frames('team-task-notify')
  expectButton(notify(panel), 'Working…', true, true)
  // Inject a detached id on the same value to exercise the label guard.
  // PS17 covers a confirmation detached by a real team-key move.
  act(() => {
    const current = view()
    useTeamTaskStore.setState({ views: { [K]: { ...current, detached: { [sent!.requestId]: true } } } })
  })
  expectButton(notify(panel), 'Notify', true)
  expectButton(recheck(panel), 'Recheck', true)
  expect(panel.renderer.root.findAll(node => node.type === 'button' && node.props['aria-busy'] === 'true')).toHaveLength(0)
  panel.result(resultFrame(sent!.requestId))
  expectButton(notify(panel), 'Notify', false)
})

// @covers: team-command-feedback › Task detail sections show their own request in flight › A confirmation keeps its reason across a collapse
test('PS13: a pending acceptance retains its reason when Results remounts', async () => {
  const panel = await mount()
  openAccept(panel)
  choose(accept(panel))
  expect(panel.frames('team-task-accept-result')).toMatchObject([{ taskId: 'A', resultId: 'R1', reason: 'Reason X' }])
  toggle(panel, 'Results')
  expect(panel.buttons('task-accept-confirm-button')).toHaveLength(0)
  toggle(panel, 'Results')
  expect(panel.field('Acceptance reason').props.value).toBe('Reason X')
  expectButton(accept(panel), 'Working…', true, true)
})

test('PS15: collapsed Release and Findings keep their inputs and the pending release', async () => {
  const panel = await mount()
  panel.change('Rationale for F1', 'Typed disposition')
  openRoleRequest(panel, 'task-release', 'Review', 'Instructions I')
  panel.click('task-release-confirm-button')
  expect(panel.frames('team-task-release')).toMatchObject([{ taskId: 'A', instructions: 'Instructions I', target: 'G' }])
  toggle(panel, 'Release')
  toggle(panel, 'Findings')
  expect(visible(panel.field('Review instructions'))).toBe(false)
  expect(visible(panel.field('Rationale for F1'))).toBe(false)
  toggle(panel, 'Release')
  toggle(panel, 'Findings')
  expect(panel.field('Review instructions').props.value).toBe('Instructions I')
  expect(panel.field('Rationale for F1').props.value).toBe('Typed disposition')
  expectButton(panel.button('task-release-confirm-button'), 'Working…', true, true)
})

// @covers: team-command-feedback › Task detail sections show their own request in flight › A sent reason cannot be edited while its request waits
test('PS19: a change event cannot edit the sent acceptance reason', async () => {
  const panel = await mount()
  openAccept(panel)
  choose(accept(panel))
  expect(panel.frames('team-task-accept-result')).toMatchObject([{ taskId: 'A', resultId: 'R1', reason: 'Reason X' }])
  expect(panel.field('Acceptance reason').props.disabled).toBe(true)
  fireEvent.change(panel.field('Acceptance reason'), { target: { value: 'Reason Z' } })
  expect(panel.field('Acceptance reason').props.value).toBe('Reason X')
  expect(view().resultForms?.A?.accepting).toEqual({ resultId: 'R1', reason: 'Reason X' })
  expectButton(accept(panel), 'Working…', true, true)
})

test('PS21: a sent handoff and a sent release keep every role request field', async () => {
  const rows = [
    { label: 'Request review', opener: 'task-handoff-review', send: 'task-handoff-send', type: 'team-task-handoff',
      payload: { kind: 'review', resultId: 'R1', target: { kind: 'group', id: 'G' } } },
    { label: 'Review', opener: 'task-release', send: 'task-release-confirm-button', type: 'team-task-release', payload: { target: 'G' } },
  ] as const
  for (const row of rows) {
    resetTaskViews()
    const panel = await mount()
    act(() => offerWorkers(K))
    openRoleRequest(panel, row.opener, row.label, 'Instructions H')
    panel.change(`${row.label} worker`, 'w1/model')
    panel.change(`${row.label} expected response`, 'Response H')
    panel.click(row.send)
    const [sent] = panel.frames(row.type)
    expect(sent).toMatchObject({ ...row.payload, taskId: 'A', instructions: 'Instructions H', expectedResponse: 'Response H', worker: 'w1/model' })
    for (const [field, sentValue, edited] of [
      ['role', 'G', ''], ['worker', 'w1/model', 'w2/model'],
      ['instructions', 'Instructions H', 'Instructions Z'], ['expected response', 'Response H', 'Response Z'],
    ]) {
      const label = `${row.label} ${field}`
      expect(panel.field(label).props.disabled).toBe(true)
      fireEvent.change(panel.field(label), { target: { value: edited! } })
      expect(panel.field(label).props.value).toBe(sentValue)
    }
    if (row.type === 'team-task-handoff') {
      // Even a call to the disabled opener must leave the sent kind in the store.
      act(() => panel.button('task-handoff-qa').props.onClick())
      expect(view().resultForms?.A?.handoff).toMatchObject({
        kind: 'review', resultId: 'R1', request: { target: 'G', worker: 'w1/model', instructions: 'Instructions H', expectedResponse: 'Response H' },
      })
    }
    expectButton(panel.button(row.send), 'Working…', true, true)
    panel.result(resultFrame(sent!.requestId, { error: REFUSED }))
    panel.change(`${row.label} instructions`, 'Instructions Z')
    expect(panel.field(`${row.label} instructions`).props.value).toBe('Instructions Z')
    panel.unmount()
  }
})

// @covers: team-command-feedback › Task detail sections show their own request in flight › A refusal re-enables editing the sent input
test('PS22: a refused accept makes the same confirmation editable again', async () => {
  const panel = await mount()
  openAccept(panel)
  choose(accept(panel))
  const [sent] = panel.frames('team-task-accept-result')
  expect(sent).toMatchObject({ reason: 'Reason X', resultId: 'R1' })
  panel.result(resultFrame(sent!.requestId, { error: REFUSED }))
  expect(panel.renderer.root.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)).toEqual([REFUSED])
  expect(panel.field('Acceptance reason').props.disabled).toBe(false)
  fireEvent.change(panel.field('Acceptance reason'), { target: { value: 'Reason Z' } })
  expect(panel.field('Acceptance reason').props.value).toBe('Reason Z')
  expect(view().resultForms?.A?.accepting).toEqual({ resultId: 'R1', reason: 'Reason Z' })
  expect(view().pending).toEqual({})
  expectButton(accept(panel), 'Accept result', false)
})

test('PS23: a pending handoff belongs to its result and a new result opens a fresh form', async () => {
  const panel = await mount()
  openRoleRequest(panel, 'task-handoff-review', 'Request review', 'Instructions H')
  panel.click('task-handoff-send')
  const [sent] = panel.frames('team-task-handoff')
  expect(sent).toMatchObject({ kind: 'review', resultId: 'R1', instructions: 'Instructions H' })
  panel.result(detailFrame({ ...sectionDetail(), results: [
    sectionResult('R2', 'A', { supersedesResultId: 'R1' }), sectionResult('R1', 'A', { supersededBy: 'R2' }),
  ] }))
  const reviewR2 = resultButton('R2', 'task-handoff-review')
  expectButton(reviewR2(panel), 'Request review', true)
  expect(panel.renderer.root.findAllByProps({ 'data-testid': 'task-handoff-form' })).toHaveLength(0)
  expect(view().pending).toEqual({ [sent!.requestId]: 'handoff:review:R1' })
  expect(view().resultForms?.A?.handoff).toMatchObject({ resultId: 'R1', request: { instructions: 'Instructions H' } })
  panel.result(resultFrame(sent!.requestId, { error: REFUSED }))
  choose(reviewR2(panel))
  expect(panel.field('Request review instructions').props.value).toBe('')
  expect(panel.field('Request review instructions').props.disabled).toBe(false)
  expect(view().resultForms?.A?.handoff).toMatchObject({ resultId: 'R2', request: { instructions: '' } })
})

test('mounted dispute, decline and direction inputs ignore edits to their sent values', async () => {
  const panel = await mount()
  const cases = [
    { control: uphold, fields: [['Rationale for F1', 'Dispute rationale']], type: 'team-task-decide-dispute' },
    { control: button('handoff-decline'), fields: [['Decline reason', 'Decline rationale']], type: 'team-task-handoff-decline' },
    { control: save, fields: [['Draft direction', 'Edited direction'], ['Draft acceptance criteria', 'Criterion'], ['Rationale', 'Justification'],
      ['Draft implementation contract', 'Contract text']], type: 'team-task-draft' },
  ] as const
  for (const { control, fields, type } of cases) {
    for (const [field, original] of fields) panel.change(field, original)
    choose(control(panel))
    const sent = panel.frames(type).at(-1)!
    for (const [field, original] of fields) {
      expect(panel.field(field).props.disabled).toBe(true)
      fireEvent.change(panel.field(field), { target: { value: 'Attempted change' } })
      expect(panel.field(field).props.value).toBe(original)
    }
    panel.result(resultFrame(sent.requestId, { error: REFUSED }))
    for (const [field] of fields) expect(panel.field(field).props.disabled).toBe(false)
  }
})
