// Task-detail-pending-feedback W1–W3: the merged Tasks view, client frames,
// and the app's reconnect release with Tasks or Today on screen.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { act } from 'react-test-renderer'
import type { HumanTaskDetail, RevisionRecipient } from '@shared/teamTasks'
import { useTeamLocationStore } from '../hooks/useTeamLocation'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import {
  K, M, REFUSED, createFields, detail, editedAssignment, formState, originalAssignment, preview, publication, resetTaskViews, resultFrame, store, task, view,
} from './support/teamTaskRekeyFixtures'
import {
  CREATE, CREATE_ASSIGN, PREVIEW, RETRY_ASSIGN, beginMountedAssignment, mountTasks, mountTodayAcceptance, offerWorkers,
  resetTaskHarness, setStatus, startTaskHarness, textOf,
} from './support/teamTaskRekeyHarness'

beforeEach(startTaskHarness)
afterEach(resetTaskHarness)

const keptFields = { title: 'Kept draft', direction: 'Kept direction' }
const ASSIGN = 'task-assign-send'
type MountedTasks = Awaited<ReturnType<typeof mountTasks>>

function showDetail(teamPath: string, id: string, extra: Partial<HumanTaskDetail> = {}): void {
  store().open(teamPath, id)
  store().applyDetail({ type: 'team-task-detail', teamPath, teamId: 'team', detail: { ...detail(id), ...extra }, directory: [] })
}

function expectPlainCreate(panel: MountedTasks, disabled: boolean): void {
  expect(textOf(panel.button(CREATE))).toBe('Create task')
  expect(panel.button(CREATE).props.disabled).toBe(disabled)
  expect(panel.button(CREATE).props['aria-busy']).toBeUndefined()
}

// @covers: team-command-feedback › A team-key move keeps the task view's waits › The Tasks area on screen keeps its form
test('RK7: the Tasks location on screen keeps its selection and typed create form', async () => {
  showDetail(M, 'A')
  showDetail(K, 'B')
  store().setDraft(M, { ...createFields, acceptance: 'Acceptance A' })
  store().setDraft(K, keptFields)
  const panel = await mountTasks(M, 'A')
  act(() => rekeyTeamViewsForTests(M, K))
  expect(useTeamLocationStore.getState().location).toEqual({ teamKey: K, tab: 'tasks', id: 'A' })
  expect(panel.renderer.root.findByProps({ 'data-testid': 'task-detail' }).props['data-task-id']).toBe('A')
  act(() => panel.byLabel('All tasks').props.onClick())
  for (const [label, value] of [['Task title', createFields.title], ['Task direction', createFields.direction], ['Acceptance criteria', 'Acceptance A']] as const) {
    expect(panel.field(label).props.value).toBe(value)
  }
  expectPlainCreate(panel, false)
  panel.create()
  expect(panel.frames('team-task-create')).toEqual([expect.objectContaining({
    teamPath: K, ...createFields, acceptance: 'Acceptance A', requestKey: expect.any(String),
  })])
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A background create settles without touching the form
// @covers: team-command-feedback › A team-key move keeps the task view's waits › A background refusal shows on the view
test('RK11–RK13: a dropped create stays a plain disabled button and settles only its own wait', async () => {
  for (const outcome of ['waiting', 'success', 'refused'] as const) {
    resetTaskViews()
    clearTeamKeyAliases()
    store().open(M)
    store().setDraft(M, createFields)
    store().open(K)
    store().setDraft(K, keptFields)
    store().armFlow(K, 'create')
    const kept = formState(view())
    const panel = await mountTasks(M)
    panel.create()
    const [c] = panel.frames('team-task-create')
    expect(c).toMatchObject({ teamPath: M, ...createFields, requestKey: expect.any(String) })
    await panel.navigate(K)
    act(() => rekeyTeamViewsForTests(M, K))
    panel.sent.length = 0
    expectPlainCreate(panel, true)
    expect(view().flow?.requestKey).not.toBe(c!.requestKey)
    if (outcome !== 'waiting') {
      panel.result(resultFrame(c!.requestId, outcome === 'refused' ? { error: REFUSED } : { task: task('T') }, M))
      expectPlainCreate(panel, false)
      expect(view().pending).toEqual({})
      const alerts = panel.renderer.root.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf)
      expect(alerts).toEqual(outcome === 'refused' ? [REFUSED] : [])
    }
    expect(formState(view())).toEqual(kept)
    expect(panel.field('Task title').props.value).toBe(keptFields.title)
    expect(panel.sent).toEqual([])
    panel.unmount()
  }
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A resend after the move replays the key
// @covers: team-command-feedback › A team-key move keeps the task view's waits › A changed payload after the move mints a new key
// @covers: team-command-feedback › A team-key move keeps the task view's waits › A key with an unknown outcome replays with its sent payload
test('RK15/RK19: Publish carries the released key and payload through the move', async () => {
  showDetail(M, 'T')
  showDetail(K, 'T')
  const panel = await mountTasks(M, 'T')
  const fields = { taskId: 'T', baseRevision: 3, direction: 'Publish X', acceptance: '', rationale: 'Reason X', notify: false, fromDraft: false }
  const publish = (direction: string) => {
    panel.change('Draft direction', direction)
    panel.change('Rationale', fields.rationale)
    panel.click('task-publish')
    return panel.frames('team-task-publish').at(-1)!
  }
  const first = publish(fields.direction)
  expect(first).toMatchObject({ teamPath: M, ...fields, requestKey: expect.any(String) })
  expect(panel.button('task-publish').props.disabled).toBe(true)
  await setStatus('disconnected')
  await setStatus('connected')
  await act(async () => rekeyTeamViewsForTests(M, K))
  expect(publish(fields.direction)).toMatchObject({ teamPath: K, ...fields, requestKey: first.requestKey })
  await setStatus('disconnected')
  await setStatus('connected')
  const changed = publish('Publish Z')
  expect(changed).toMatchObject({ teamPath: K, ...fields, direction: 'Publish Z', requestKey: expect.any(String) })
  expect(changed.requestKey).not.toBe(first.requestKey)
  expect(panel.frames('team-task-publish')).toHaveLength(3)
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A succeeded key is not replayed
test('RK27: a successful Retry notification retires the key that its resend used', async () => {
  showDetail(M, 'T', { publications: publication('failed') })
  showDetail(K, 'T', { publications: publication('failed') })
  const panel = await mountTasks(M, 'T')
  const retry = () => {
    panel.click('task-retry-notification')
    return panel.frames('team-task-notify').at(-1)!
  }
  const first = retry()
  expect(first).toMatchObject({ teamPath: M, taskId: 'T', revision: 3, requestKey: expect.any(String) })
  expect(panel.button('task-retry-notification').props.disabled).toBe(true)
  await setStatus('disconnected')
  await setStatus('connected')
  await act(async () => rekeyTeamViewsForTests(M, K))
  const replay = retry()
  expect(replay).toMatchObject({ teamPath: K, taskId: 'T', revision: 3, requestKey: first.requestKey })
  const publishNotice = (state: RevisionRecipient['noticeState']) => panel.result({
    type: 'team-task-detail', teamPath: K, teamId: 'team', detail: { ...detail('T'), publications: publication(state) }, directory: [],
  })
  publishNotice('queued')
  panel.result(resultFrame(replay.requestId, { revision: 3 }))
  publishNotice('failed')
  const next = retry()
  expect(next).toMatchObject({ teamPath: K, taskId: 'T', revision: 3, requestKey: expect.any(String) })
  expect(next.requestKey).not.toBe(first.requestKey)
  expect(panel.frames('team-task-notify')).toHaveLength(3)
})

function prepareDetailAssign(panel: MountedTasks): void {
  panel.change('Assignment target kind', 'group')
  panel.change('Assignment group', 'G')
  panel.change('Assignment instruction', 'Detail instruction')
}

const assignmentRows = [
  { id: 'RK24', sender: M, result: {} },
  { id: 'RK25', sender: M, result: { error: REFUSED } },
  { id: 'RK37', sender: K, result: {} },
]

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A detail assign from the other view leaves the create form
// @covers: team-command-feedback › A team-key move keeps the task view's waits › The kept view's own detail assign shows its result
test('RK24/RK25/RK37: detail Assign results follow the presentation that sent them', async () => {
  for (const { id, sender, result } of assignmentRows) {
    resetTaskViews()
    clearTeamKeyAliases()
    showDetail(M, 'A')
    showDetail(K, 'B')
    store().setDraft(K, keptFields)
    store().armFlow(K, 'create')
    const panel = await mountTasks(sender, sender === M ? 'A' : 'B')
    prepareDetailAssign(panel)
    if (sender === M) {
      panel.click(ASSIGN)
      await panel.navigate(K, 'B')
      prepareDetailAssign(panel)
    }
    panel.click('task-detail-preview-button')
    const p = panel.frames('team-task-preview').at(-1)!
    expect(p, id).toMatchObject({ teamPath: K, taskId: 'B', target: { kind: 'group', id: 'G' } })
    panel.result({ type: 'team-task-preview-result', teamPath: K, requestId: p.requestId, preview: preview('G') })
    if (sender === K) {
      act(() => store().begin(M, 'unrelated-note', 'note'))
      panel.click(ASSIGN)
    }
    const [assign] = panel.frames('team-task-assign')
    expect(panel.frames('team-task-assign'), id).toHaveLength(1)
    expect(assign, id).toMatchObject({
      teamPath: sender, taskId: sender === M ? 'A' : 'B', target: { kind: 'group', id: 'G' },
      instruction: 'Detail instruction', requestKey: expect.any(String),
    })
    const kept = formState(view())
    act(() => rekeyTeamViewsForTests(M, K))
    expect(textOf(panel.button(ASSIGN)), id).toBe(sender === K ? 'Working…' : 'Assign / send task')
    expect(panel.button(ASSIGN).props.disabled, id).toBe(true)
    expect(panel.button(ASSIGN).props['aria-busy'], id).toBe(sender === K ? 'true' : undefined)
    panel.result(resultFrame(assign!.requestId, result, sender))
    expect(formState(view()), id).toEqual(sender === M ? kept : { ...kept, preview: null, assignResult: { requestId: assign!.requestId, error: null } })
    expect(panel.renderer.root.findAllByProps({ 'data-testid': 'task-assign-preview' }), id).toHaveLength(sender === M ? 1 : 0)
    expect(panel.renderer.root.findAll(node => node.type === 'p' && node.props.role === 'alert').map(textOf), id)
      .toEqual(id === 'RK25' ? [REFUSED] : [])
    expect(panel.button(ASSIGN).props.disabled, id).toBe(sender === K)
    if (sender === K) panel.result(resultFrame('unrelated-note', {}, M))
    expect(panel.button(ASSIGN).props.disabled, id).toBe(false)
    panel.unmount()
  }
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A lost assignment replays its own payload
test('RK41: the mounted dispatch effect replays the sent assignment after reconnect', async () => {
  const { panel, expectedAssign } = await beginMountedAssignment()
  panel.change('Assignment worker', editedAssignment.worker)
  panel.change('Assignment instruction', editedAssignment.instruction)
  expect(view().draft).toMatchObject(editedAssignment)
  panel.sent.length = 0
  await setStatus('disconnected')
  await setStatus('connected')
  expect(panel.frames('team-task-create')).toEqual([])
  expect(panel.buttons(CREATE)).toEqual([])
  expect(panel.buttons(CREATE_ASSIGN)).toEqual([])
  expect(textOf(panel.button(RETRY_ASSIGN))).toBe('Retry assignment')
  expect(panel.button(RETRY_ASSIGN).props.disabled).toBe(true)
  expect(panel.frames('team-task-assign')).toEqual([expect.objectContaining(expectedAssign)])
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A create from a form the merge dropped sends no assign
test('RK40/RK52: a discarded create-and-assign flow never dispatches after the move', async () => {
  for (const { id, committed } of [{ id: 'RK40', committed: false }, { id: 'RK52', committed: true }]) {
    resetTaskViews()
    clearTeamKeyAliases()
    store().open(M)
    store().setDraft(M, { ...createFields, ...originalAssignment })
    offerWorkers(M)
    store().open(K)
    store().setDraft(K, keptFields)
    store().armFlow(K, 'create')
    const kept = formState(view())
    const panel = await mountTasks(M)
    panel.click(CREATE_ASSIGN)
    const [c] = panel.frames('team-task-create')
    expect(c, id).toMatchObject({ teamPath: M, ...createFields, requestKey: expect.any(String) })
    if (committed) {
      panel.result(resultFrame(c!.requestId, { task: task('T') }, M))
      expect(panel.frames('team-task-assign'), id).toEqual([expect.objectContaining({
        teamPath: M, taskId: 'T', requestKey: c!.requestKey, target: { kind: 'group', id: 'G' }, worker: 'w1', instruction: 'I',
      })])
      panel.change('Assignment worker', editedAssignment.worker)
    }
    const owed = committed ? panel.frames('team-task-assign')[0]!.requestId : c!.requestId
    await panel.navigate(K)
    act(() => rekeyTeamViewsForTests(M, K))
    expect(view().detached, id).toEqual({ [owed]: true })
    expectPlainCreate(panel, true)
    panel.sent.length = 0
    if (!committed) panel.result(resultFrame(c!.requestId, { task: task('T') }, M))
    expect(panel.frames('team-task-assign'), id).toEqual([])
    await setStatus('disconnected')
    await setStatus('connected')
    panel.result({ type: 'team-tasks-snapshot', teamPath: K, teamId: 'team', tasks: [task('T')] })
    expect(formState(view()), id).toEqual(kept)
    expectPlainCreate(panel, false)
    expect(panel.frames('team-task-assign'), id).toEqual([])
    expect(panel.frames('team-task-create'), id).toEqual([])
    const row = panel.renderer.root.find(node => node.type === 'article' && node.props['data-task-id'] === 'T')
    if (!committed) {
      act(() => row.findAllByType('button')[0]!.props.onClick())
      panel.result({ type: 'team-task-detail', teamPath: K, teamId: 'team', directory: [], detail: detail('T') })
      expect(textOf(panel.renderer.root.findByProps({ 'data-testid': 'task-outstanding-assignment' })), id).toBe('Unassigned')
    }
    panel.unmount()
  }
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A committed create hands its key to the first assign
// @covers: team-command-feedback › A team-key move keeps the task view's waits › An unchanged retry after a refused assignment reuses the key
// @covers: team-command-feedback › A team-key move keeps the task view's waits › A changed retry after a refused assignment takes a new key
test('RK43/RK45/RK46: first assign and unchanged retry share the create key, edited retry re-keys', async () => {
  for (const row of ['RK43', 'RK45', 'RK46']) {
    resetTaskViews()
    const { panel, expectedAssign } = await beginMountedAssignment()
    expect(panel.buttons(CREATE_ASSIGN), row).toHaveLength(0)
    expect(panel.button(RETRY_ASSIGN).props.disabled, row).toBe(true)
    if (row !== 'RK46') {
      if (row === 'RK43') {
        panel.change('Assignment worker', editedAssignment.worker)
        panel.change('Assignment instruction', editedAssignment.instruction)
        await setStatus('disconnected')
        await setStatus('connected')
        expect(panel.frames('team-task-assign').at(-1), row).toMatchObject(expectedAssign)
      }
      panel.result(resultFrame(panel.frames('team-task-assign').at(-1)!.requestId, { error: REFUSED }))
      expect(textOf(panel.renderer.root.find(node => node.type === 'p' && node.props.role === 'alert')), row).toBe(REFUSED)
      panel.click(RETRY_ASSIGN)
      const frame = panel.frames('team-task-assign').at(-1)!
      expect(frame, row).toMatchObject(row === 'RK45' ? expectedAssign : {
        ...expectedAssign, worker: editedAssignment.worker, instruction: editedAssignment.instruction, requestKey: expect.any(String),
      })
      if (row === 'RK43') expect(frame.requestKey, row).not.toBe(expectedAssign.requestKey)
    }
    expect(panel.frames('team-task-create'), row).toHaveLength(1)
    expect(panel.frames('team-task-assign'), row).toHaveLength(row === 'RK43' ? 3 : row === 'RK45' ? 2 : 1)
    panel.unmount()
  }
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › An unchanged Create after a refusal reuses its key
test('RK44: a refused Create resend preserves the released leg and its key', async () => {
  store().open(K)
  store().setDraft(K, createFields)
  const panel = await mountTasks(K)
  panel.create()
  const [released] = panel.frames('team-task-create')
  expect(released?.requestKey).toEqual(expect.any(String))
  await setStatus('disconnected')
  expect(view().pending).toEqual({})
  await setStatus('connected')
  panel.create()
  const refused = panel.frames('team-task-create')[1]!
  expect(refused.requestId).not.toBe(released!.requestId)
  panel.result(resultFrame(refused.requestId, { error: REFUSED }))
  expect(textOf(panel.renderer.root.find(node => node.type === 'p' && node.props.role === 'alert'))).toBe(REFUSED)
  expect(view().flow?.legs).toEqual({ [released!.requestId]: 'create' })
  expectPlainCreate(panel, false)
  panel.create()
  const expected = expect.objectContaining({ teamPath: K, ...createFields, requestKey: released!.requestKey })
  expect(panel.frames('team-task-create')).toEqual([expected, expected, expected])
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › An unchanged Create after a refusal reuses its key
test('RK47: an unchanged Create after refusal sends the same key and fields', async () => {
  store().open(K)
  store().setDraft(K, createFields)
  const panel = await mountTasks(K)
  panel.create()
  const [first] = panel.frames('team-task-create')
  expect(first).toMatchObject({ teamPath: K, ...createFields, requestKey: expect.any(String) })
  panel.result(resultFrame(first!.requestId, { error: REFUSED }))
  expectPlainCreate(panel, false)
  panel.create()
  expect(panel.frames('team-task-create')).toHaveLength(2)
  expect(panel.frames('team-task-create')[1]).toMatchObject({ teamPath: K, ...createFields, requestKey: first!.requestKey })
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A dropped form's create key is never sent again
test('RK35: after a real key move and reconnect, Create never sends the discarded flow’s key', async () => {
  for (const keptRefused of [false, true]) {
    resetTaskViews()
    clearTeamKeyAliases()
    await setStatus('connected')
    store().open(M)
    store().setDraft(M, createFields)
    store().open(K)
    store().setDraft(K, { title: 'Kept draft', direction: 'Kept direction' })
    const panel = await mountTasks(M)
    panel.create()
    const [dropped] = panel.frames('team-task-create')
    expect(dropped).toMatchObject({ teamPath: M, requestKey: expect.any(String), ...createFields })
    await panel.navigate(K)
    let keptKey: string | undefined
    if (keptRefused) {
      panel.change('Task title', createFields.title)
      panel.change('Task direction', createFields.direction)
      panel.create()
      const kept = panel.frames('team-task-create').at(-1)!
      expect(kept).toMatchObject({ teamPath: K, requestKey: expect.any(String), ...createFields })
      keptKey = kept.requestKey
      panel.result(resultFrame(kept.requestId, { error: REFUSED }))
      panel.change('Task title', 'Kept draft')
    }
    act(() => rekeyTeamViewsForTests(M, K))
    expect(view().detached).toEqual({ [dropped!.requestId]: true })
    expect(textOf(panel.button(CREATE))).toBe('Create task')
    expect(panel.button(CREATE).props.disabled).toBe(true)
    expect(panel.button(CREATE).props['aria-busy']).toBeUndefined()
    panel.sent.length = 0
    await setStatus('disconnected')
    await setStatus('connected')
    expect(panel.frames('team-task-create')).toEqual([])
    panel.change('Task title', createFields.title)
    panel.change('Task direction', createFields.direction)
    panel.create()
    const frames = panel.frames('team-task-create')
    expect(frames).toEqual([expect.objectContaining({ teamPath: K, ...createFields, requestKey: keptKey ?? expect.any(String) })])
    expect(panel.sent.some(frame => 'requestKey' in frame && frame.requestKey === dropped!.requestKey)).toBe(false)
    panel.unmount()
  }
})

test('RK23/RK33: the socket drop releases merged waits and re-enables Preview', async () => {
  const unmounted = '/unmounted'
  store().open(M)
  store().setDraft(M, { ...createFields, targetKind: 'group', targetId: 'G' })
  store().open(K)
  store().setDraft(K, { title: 'Kept draft', direction: 'Kept direction', targetKind: 'group', targetId: 'G' })
  store().armFlow(K, 'create')
  const panel = await mountTasks(M)
  panel.click(PREVIEW)
  const [p] = panel.frames('team-task-preview')
  expect(p).toMatchObject({ teamPath: M, target: { kind: 'group', id: 'G' } })
  panel.create()
  const [c] = panel.frames('team-task-create')
  expect(c).toMatchObject({ teamPath: M, ...createFields })
  await panel.navigate(K)
  act(() => {
    store().command(K, 'publish:B', 'Direction B', 'r')
    store().begin(K, 'r', 'publish:T:plain')
    store().open(unmounted)
    store().beginPreview(unmounted, 'hidden-preview')
    store().begin(unmounted, 'hidden-note', 'note')
    rekeyTeamViewsForTests(M, K)
  })
  expect(view().pending).toEqual({ r: 'publish:T:plain', [c!.requestId]: 'create' })
  expect(view().previewPending).toEqual({ [p!.requestId]: true })
  expect(view().detached).toEqual({ [c!.requestId]: true, [p!.requestId]: true })
  expect(panel.button(PREVIEW).props.disabled).toBe(true)
  const { commands, flow, commandRequests } = view()
  await setStatus('disconnected')
  for (const key of [K, unmounted]) {
    const { pending, previewPending, detached } = view(key)
    expect([pending, previewPending, detached]).toEqual([{}, {}, {}])
  }
  expect(view().flow).toBe(flow)
  expect(view().commands).toBe(commands)
  expect(view().commandRequests).toBe(commandRequests)
  await setStatus('connected')
  expect(textOf(panel.button(PREVIEW))).toBe('Preview dispatch')
  expect(panel.button(PREVIEW).props.disabled).toBe(false)
  expect(panel.button(CREATE).props.disabled).toBe(false)
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A dropped connection releases an unmounted view's waits
test('RK32: Today’s Accept result wait releases even while the item is collapsed', async () => {
  const { sent, button, click, acceptanceIsMounted } = mountTodayAcceptance()
  await click('attention-expand')
  expect(sent).toContainEqual({ type: 'team-task-open', teamPath: K, taskId: 'T' })
  await click('task-accept')
  await click('task-accept-confirm-button')
  const accepts = sent.filter(frame => frame.type === 'team-task-accept-result')
  expect(accepts).toEqual([expect.objectContaining({ teamPath: K, taskId: 'T', resultId: 'R', requestId: expect.any(String) })])
  expect(button('task-accept-confirm-button').props.disabled).toBe(true)
  await click('attention-expand')
  expect(acceptanceIsMounted()).toBe(false)
  expect(view().pending).toEqual({ [accepts[0]!.requestId]: 'accept:R' })
  await setStatus('disconnected')
  await setStatus('connected')
  await click('attention-expand')
  expect(view().pending).toEqual({})
  for (const [id, label] of [['task-accept', 'Accept result'], ['task-recheck', 'Recheck']] as const) {
    expect(textOf(button(id))).toBe(label)
    expect(button(id).props.disabled).toBe(false)
    expect(button(id).props['aria-busy']).toBeUndefined()
  }
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › No assign leg is sent while disconnected
test('RK34: the mounted form waits for a connection before resending the assign leg', async () => {
  const { panel, expectedAssign } = await beginMountedAssignment()
  const [first] = panel.frames('team-task-assign')
  expect(view().pending).toEqual({ [first!.requestId]: 'assign:flow' })
  const flow = view().flow
  panel.sent.length = 0
  for (const status of ['disconnected', 'reconnecting'] as const) {
    await setStatus(status)
    expect(view().flow).toBe(flow)
    expect(view().pending).toEqual({})
    expect(panel.frames('team-task-assign')).toEqual([])
    expect(panel.button(RETRY_ASSIGN).props.disabled).toBe(true)
  }
  await setStatus('connected')
  expect(panel.frames('team-task-create')).toEqual([])
  expect(panel.frames('team-task-assign')).toEqual([expect.objectContaining(expectedAssign)])
  expect(panel.frames('team-task-assign')[0]!.requestId).not.toBe(first!.requestId)
})

// @covers: team-command-feedback › A team-key move keeps the task view's waits › A moved request keeps the controls disabled
test('RK22: the router settles the old-key result on the merged Tasks view', async () => {
  for (const [first, last] of [[K, M], [M, K]] as const) {
    resetTaskViews()
    clearTeamKeyAliases()
    store().open(M)
    store().open(K)
    store().setDraft(K, keptFields)
    store().begin(M, 'moved-note', 'note')
    store().begin(K, 'kept-status', 'status:active')
    const panel = await mountTasks(K)
    act(() => rekeyTeamViewsForTests(M, K))
    expect(store().views[M]).toBeUndefined()
    expectPlainCreate(panel, true)
    const id = (teamPath: string) => teamPath === M ? 'moved-note' : 'kept-status'
    panel.result(resultFrame(id(first), {}, first))
    expect(Object.keys(view().pending)).toEqual([id(last)])
    expectPlainCreate(panel, true)
    panel.result(resultFrame(id(last), {}, last))
    expect(view().pending).toEqual({})
    expectPlainCreate(panel, false)
    expect(panel.frames('team-task-create')).toEqual([])
    panel.unmount()
  }
})
