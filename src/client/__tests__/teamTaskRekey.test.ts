// Store oracles for task-detail-pending-feedback, design table RK.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { resetTeamLocationForTests, useTeamLocationStore } from '../hooks/useTeamLocation'
import { releaseStrandedWaits } from '../protocol/connectionWaits'
import { handleTeamMessage } from '../protocol/teamMessages'
import type { MessageRouterDeps } from '../protocol/types'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { emptyDraft, taskActionPending, type TaskAction, type TaskCreateFlow } from '../stores/teamTaskStore'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import {
  K, M, REFUSED, createFields, createPayload, detail, editedAssignment, formState, originalAssignment, preview,
  reply, resetTaskViews, resultFrame, store, task, view,
} from './support/teamTaskRekeyFixtures'

const PUBLISH = 'publish:T'
const NOTIFY = 'notify:T:3'

beforeEach(resetTaskViews)
afterEach(() => {
  clearTeamKeyAliases()
  resetTeamLocationForTests()
})

function move(shown = false, to = K): void {
  useTeamLocationStore.getState().navigate({ teamKey: M, tab: shown ? 'tasks' : 'today' })
  rekeyTeamViewsForTests(M, to)
}

type CommandState = 'owed' | 'released' | 'refused'
type CommandSend = readonly [teamPath: string, id: string, payload: string, state: CommandState]
type CommandStep =
  | ['lead', key: string]
  | ['send', requestId: string, payload: string, expectedKey: string | null]
  | ['result', requestId: string, outcome: 'ok' | 'refused']
  | ['entries', ...requestIds: string[]]

interface CommandRow {
  id: string
  slot?: typeof NOTIFY
  before: CommandSend[]
  lead: string
  after: CommandStep[]
}

const commandRows: CommandRow[] = [
  { id: 'RK15', before: [[M, 'a', 'X', 'released']], lead: 'a',
    after: [['send', 'again', 'X', 'a']] },
  { id: 'RK16', before: [[M, 'a', 'X', 'owed'], [K, 'b', 'Y', 'refused']], lead: 'a',
    after: [['send', 'again', 'Y', null], ['entries', 'a', 'again']] },
  { id: 'RK17', before: [[M, 'a', 'X', 'released'], [K, 'b', 'Y', 'owed']], lead: 'b',
    after: [['result', 'b', 'ok'], ['send', 'again', 'X', 'a']] },
  { id: 'RK18', before: [[M, 'a', 'X', 'released'], [K, 'b', 'Y', 'released']], lead: 'b',
    after: [['send', 'again-X', 'X', 'a'], ['send', 'again-Y', 'Y', 'b']] },
  { id: 'RK19', before: [[M, 'a', 'X', 'released'], [K, 'b', 'Y', 'released']], lead: 'b',
    after: [['send', 'changed', 'Z', null], ['entries', 'changed'], ['send', 'again-X', 'X', null]] },
  { id: 'RK20', before: [[M, 'a', 'X', 'owed'], [K, 'b', 'Y', 'released']], lead: 'a',
    after: [['send', 'changed', 'Z', null], ['entries', 'a', 'changed'], ['result', 'a', 'refused'], ['entries', 'changed'], ['lead', 'changed']] },
  { id: 'RK21', before: [[M, 'a', 'X', 'owed'], [K, 'b', 'Y', 'owed']], lead: 'b',
    after: [['result', 'a', 'ok'], ['lead', 'b'], ['entries', 'b']] },
  { id: 'RK27', slot: NOTIFY, before: [[K, 'a', 'retry', 'released']], lead: 'a',
    after: [['send', 'again', 'retry', 'a'], ['result', 'again', 'ok'], ['entries'], ['send', 'another', 'retry', null]] },
  { id: 'RK28', before: [[M, 'a', 'X', 'released'], [K, 'b', 'X', 'released']], lead: 'b',
    after: [['send', 'again', 'X', 'b'], ['entries', 'a', 'b', 'again']] },
  { id: 'RK29', before: [[M, 'a', 'X', 'released'], [K, 'b', 'X', 'released']], lead: 'b',
    after: [['send', 'again', 'X', 'b'], ['result', 'again', 'ok'], ['entries', 'a'], ['send', 'later', 'X', 'a']] },
  { id: 'RK30', before: [[M, 'a', 'X', 'released'], [K, 'b', 'X', 'refused']], lead: 'b',
    after: [['send', 'again', 'X', 'a']] },
  { id: 'RK31', before: [[K, 'b', 'X', 'refused']], lead: 'b',
    after: [['entries'], ['send', 'again', 'X', 'b']] },
]

function sendCommand(teamPath: string, slot: string, payload: string, id: string): string {
  const key = store().command(teamPath, slot, payload, id)
  store().begin(teamPath, id, slot === NOTIFY ? 'notify:T:3:retry' : 'publish:T:plain')
  return key
}

function arrangeCommands(row: CommandRow, slot: string): Record<string, string> {
  store().open(K)
  const keys: Record<string, string> = {}
  for (const [teamPath, id, payload, state] of row.before) {
    store().open(teamPath)
    keys[id] = sendCommand(teamPath, slot, payload, id)
    if (state === 'released') store().reconnected(teamPath)
    if (state === 'refused') reply(id, REFUSED, teamPath)
  }
  move()
  expect(view().commands[slot]?.requestKey, row.id).toBe(keys[row.lead])
  return keys
}

test('RK15–RK21 and RK27–RK31: command sends pick and retire the right key', () => {
  for (const row of commandRows) {
    resetTaskViews()
    const slot = row.slot ?? PUBLISH
    const keys = arrangeCommands(row, slot)
    for (const step of row.after) {
      switch (step[0]) {
        case 'lead':
          expect(view().commands[slot]?.requestKey, row.id).toBe(keys[step[1]])
          break
        case 'send': {
          const [, id, payload, expected] = step
          const outboundKey = sendCommand(K, slot, payload, id)
          if (expected === null) expect(Object.values(keys), row.id).not.toContain(outboundKey)
          else expect(outboundKey, row.id).toBe(keys[expected])
          expect(view().commandRequests[id], row.id).toEqual({ slot, payload, requestKey: outboundKey, seq: expect.any(Number) })
          keys[id] = outboundKey
          break
        }
        case 'result':
          reply(step[1], step[2] === 'refused' ? REFUSED : undefined)
          break
        case 'entries':
          expect(Object.keys(view().commandRequests).sort(), row.id).toEqual(step.slice(1).sort())
          break
      }
    }
  }
})

function armCreate(teamPath: string, mode: TaskCreateFlow['mode'], requestId: string): string {
  store().setDraft(teamPath, createFields)
  store().armFlow(teamPath, mode)
  sendCurrentCreate(teamPath, requestId)
  return view(teamPath).flow!.requestKey
}

function sendCurrentCreate(teamPath: string, requestId: string): void {
  store().flowSendCreate(teamPath, createPayload)
  store().begin(teamPath, requestId, view(teamPath).flow?.mode === 'create-and-assign' ? 'create-assign' : 'create')
}

function present(teamPath: string, id: string, withForm = true): void {
  store().open(teamPath, id)
  store().applyDetail({ type: 'team-task-detail', teamPath, teamId: 'team', detail: detail(id),
    directory: [{ sessionId: `session-${id}`, name: id, group: null }] })
  if (withForm) {
    store().setDraft(teamPath, { title: `Draft ${id}`, direction: `Typed direction ${id}` })
    store().armFlow(teamPath, 'create')
  }
  store().beginPreview(teamPath, `preview-${id}`)
  store().applyPreviewResult({ type: 'team-task-preview-result', teamPath, requestId: `preview-${id}`, preview: preview(id) })
  store().begin(teamPath, `prior-${id}`, 'assign:retry')
  reply(`prior-${id}`, `Earlier refusal ${id}`, teamPath)
}

interface OwnershipRow {
  id: string
  moved?: TaskAction
  kept?: TaskAction
  shown?: boolean
  dropped?: string[]
  results: ReadonlyArray<readonly [id: string, outcome: 'ok' | 'refused', writesAssignResult: boolean]>
}

const ownershipRows: OwnershipRow[] = [
  { id: 'RK24', moved: 'assign', dropped: ['m'], results: [['m', 'ok', false]] },
  { id: 'RK25', moved: 'assign', dropped: ['m'], results: [['m', 'refused', false]] },
  { id: 'RK26', kept: 'assign', results: [['k', 'ok', true]] },
  { id: 'RK37', moved: 'note', kept: 'assign', dropped: [], results: [['k', 'ok', true]] },
  { id: 'RK38', moved: 'assign', kept: 'assign', shown: true, dropped: ['k'], results: [['k', 'ok', false], ['m', 'ok', true]] },
  { id: 'RK40', moved: 'create-assign', dropped: ['m'], results: [['m', 'ok', false]] },
]

test('RK24–RK26, RK37–RK38 and RK40: only the owning request updates the form or assignment result', () => {
  for (const row of ownershipRows) {
    resetTaskViews()
    if (row.moved) {
      present(M, 'A')
      if (row.moved === 'create-assign') armCreate(M, 'create-and-assign', 'm')
      else store().begin(M, 'm', row.moved)
    }
    present(K, 'B')
    if (row.kept) store().begin(K, 'k', row.kept)
    if (row.dropped) {
      move(row.shown)
      expect(Object.keys(view().detached ?? {}), row.id).toEqual(row.dropped)
    }
    for (const [id, outcome, writesAssignResult] of row.results) {
      const before = view()
      const error = outcome === 'refused' ? REFUSED : undefined
      store().applyResult(resultFrame(id, { task: task('T'), ...(error ? { error } : {}) }))
      expect(Object.keys(view().pending).sort(), row.id).toEqual(Object.keys(before.pending).filter(key => key !== id).sort())
      expect(view().detached?.[id], row.id).toBeUndefined()
      expect(formState(view()), row.id).toEqual({
        ...formState(before),
        ...(writesAssignResult ? { assignResult: { requestId: id, error: null }, preview: null } : {}),
      })
      expect(view().error, row.id).toBe(error ?? (writesAssignResult ? null : before.error))
    }
  }
})

test('RK35: a lost create cannot supply the kept form’s key', () => {
  for (const keptRefused of [false, true]) {
    resetTaskViews()
    present(M, 'A')
    const droppedKey = armCreate(M, 'create', 'm')
    store().open(K)
    store().setDraft(K, { title: 'Typed kept form', direction: 'Kept direction' })
    const keptKey = keptRefused ? armCreate(K, 'create', 'k') : undefined
    if (keptKey) reply('k', REFUSED)
    move()
    expect(view().pending).toEqual({ m: 'create' })
    expect(view().flow?.requestKey).toBe(keptKey)
    store().reconnected(K)
    store().setDraft(K, createFields)
    expect(view().flow?.requestKey).toBe(keptKey)
    expect(view().flow?.requestKey).not.toBe(droppedKey)
  }
})

const wholeViewRows = [
  { id: 'RK1', to: K, fromExists: true, moves: true },
  { id: 'RK2 same key', to: M, fromExists: true, moves: false },
  { id: 'RK2 missing source', to: K, fromExists: false, moves: false },
]

test('RK1–RK2: a move without a second view keeps base behavior', () => {
  for (const { id, to, fromExists, moves } of wholeViewRows) {
    resetTaskViews()
    if (fromExists) {
      present(M, 'A')
      sendCommand(M, PUBLISH, 'X', 'r')
      store().beginPreview(M, 'p')
    } else present(K, 'B')
    const before = store().views
    move(true, to)
    if (moves) {
      expect(view(to), id).toBe(before[M]!)
      expect(store().views[M], id).toBeUndefined()
    } else expect(store().views, id).toBe(before)
  }
})

const waitRows = [
  { id: 'RK3', keptOwes: false, results: [] },
  { id: 'RK4', keptOwes: false, results: ['r'] },
  { id: 'RK5', keptOwes: true, results: ['k'] },
  { id: 'RK6', keptOwes: true, results: ['k', 'r'] },
]

test('RK3–RK6: each task wait keeps the controls disabled until its own result', () => {
  for (const { id, keptOwes, results } of waitRows) {
    resetTaskViews()
    store().open(M)
    store().open(K)
    store().begin(M, 'r', 'note')
    if (keptOwes) store().begin(K, 'k', 'status:active')
    move()
    const pending: Record<string, TaskAction> = keptOwes ? { r: 'note', k: 'status:active' } : { r: 'note' }
    expect(view().pending, id).toEqual(pending)
    expect(taskActionPending(view(), 'note'), id).toBe(true)
    for (const requestId of results) {
      reply(requestId)
      delete pending[requestId]
      expect(view().pending, id).toEqual(pending)
      expect(taskActionPending(view(), 'note'), id).toBe(pending.r !== undefined)
    }
  }
})

test('RK22: an old-key reply follows its moved view while the old key is absent', () => {
  for (const recreated of [false, true]) {
    resetTaskViews()
    store().open(M)
    store().open(K)
    store().begin(M, 'r', 'note')
    move()
    if (recreated) {
      store().open(M)
      store().begin(M, 'new', 'status:active')
    }
    handleTeamMessage(resultFrame(recreated ? 'new' : 'r', {}, M), {} as MessageRouterDeps)
    expect(view().pending).toEqual(recreated ? { r: 'note' } : {})
    if (recreated) expect(view(M).pending).toEqual({})
  }
})

const presentationRows = [
  { id: 'RK7', shown: true, empty: null, presentation: M, form: M },
  { id: 'RK8', shown: false, empty: null, presentation: K, form: K },
  { id: 'RK9', shown: true, empty: M, presentation: M, form: K },
  { id: 'RK10', shown: false, empty: K, presentation: K, form: M },
]

test('RK7–RK10: the presentation follows the screen and a typed form survives an empty one', () => {
  for (const { id, shown, empty, presentation, form } of presentationRows) {
    resetTaskViews()
    present(M, 'A', empty !== M)
    present(K, 'B', empty !== K)
    if (id === 'RK10') armCreate(M, 'create', 'c')
    store().applySnapshot({ type: 'team-tasks-snapshot', teamPath: K, teamId: 'team', tasks: [task('T')] })
    store().applyTargetsResult({ type: 'team-task-targets-result', teamPath: K, requestId: 'targets', targets: { worktrees: [{ root: K }], changes: [] } })
    store().applyCapacityResult({ type: 'team-task-capacity-result', teamPath: K, requestId: 'capacity',
      capacity: { computedAt: 'kept', groups: [], providers: [] } })
    const shownView = view(presentation)
    const { draft, flow } = view(form)
    const { tasks, loading, targets, targetsLoading, capacity } = view()
    move(shown)
    expect(view(), id).toMatchObject({
      ...formState(shownView), draft, flow, directory: shownView.directory, error: shownView.error,
      tasks, loading, targets, targetsLoading, capacity,
    })
    if (id === 'RK10') {
      expect(view().detached?.c, id).toBeUndefined()
      expect(taskActionPending(view(), 'create'), id).toBe(true)
      store().applyResult(resultFrame('c', { task: task('T') }))
      expect(view(), id).toMatchObject({ draft: emptyDraft(), flow: null, selectedTaskId: 'T', pending: {} })
    }
  }
})

test('RK52: a dropped flow’s sent assignment stays a background wait without a replay key', () => {
  store().open(M)
  const droppedKey = armCreate(M, 'create-and-assign', 'c')
  store().applyResult(resultFrame('c', { task: task('T') }, M))
  store().flowSendAssign(M, originalAssignment)
  store().begin(M, 's1', 'assign:flow')
  store().setDraft(M, editedAssignment)
  present(K, 'B')
  const kept = formState(view())
  move()
  expect(view()).toMatchObject({ pending: { s1: 'assign:flow' }, detached: { s1: true } })
  store().reconnected(K)
  expect(formState(view())).toEqual(kept)
  expect(view().flow?.requestKey).not.toBe(droppedKey)
})

const backgroundRows = [
  { id: 'RK11', result: 'none' },
  { id: 'RK12', result: 'success' },
  { id: 'RK13', result: 'refusal' },
  { id: 'RK14', result: 'preview' },
]

test('RK11–RK14: background requests keep their waits without taking the kept form', () => {
  for (const { id, result } of backgroundRows) {
    resetTaskViews()
    present(M, 'A')
    present(K, 'B')
    if (result === 'preview') {
      store().beginPreview(M, 'p')
      store().beginPreview(K, 'q')
    } else armCreate(M, 'create', 'c')
    const kept = view()
    const droppedKey = view(M).flow!.requestKey
    move()
    expect(view().flow?.requestKey, id).not.toBe(droppedKey)
    if (result === 'preview') {
      expect(view().detached, id).toEqual({ p: true })
      expect(view().previewPending, id).toEqual({ p: true, q: true })
      store().applyPreviewResult({ type: 'team-task-preview-result', teamPath: K, requestId: 'p', preview: preview('losing reply') })
      expect(view(), id).toMatchObject({ previewPending: { q: true }, preview: kept.preview, error: kept.error })
      store().applyPreviewResult({ type: 'team-task-preview-result', teamPath: K, requestId: 'q', preview: preview('winner reply') })
      expect(view().previewPending, id).toEqual({})
      expect(view().preview, id).toEqual(preview('winner reply'))
    } else {
      expect(view().detached, id).toEqual({ c: true })
      expect(view().pending, id).toEqual({ c: 'create' })
      expect(taskActionPending(view(), 'create'), id).toBe(false)
      if (result === 'none') continue
      store().applyResult(resultFrame('c', result === 'refusal' ? { error: REFUSED } : { task: task('T') }))
      expect(view().pending, id).toEqual({})
      expect(formState(view()), id).toEqual(formState(kept))
      expect(view().error, id).toBe(result === 'refusal' ? REFUSED : kept.error)
    }
    expect(view().detached, id).toEqual({})
  }
})

const createLegRows = [
  { id: 'RK39', mode: 'create-and-assign', lostFirst: true, refused: false },
  { id: 'RK44', mode: 'create-and-assign', lostFirst: true, refused: true },
  { id: 'RK46', mode: 'create-and-assign', lostFirst: false, refused: false },
  { id: 'RK47', mode: 'create', lostFirst: false, refused: true },
] as const

test('RK39 and RK44/RK46/RK47: a create succeeds once or keeps its key on refusal', () => {
  for (const { id, mode, lostFirst, refused } of createLegRows) {
    resetTaskViews()
    store().open(K)
    const key = armCreate(K, mode, 'r1')
    expect(view().flow?.legs, id).toEqual({ r1: 'create' })
    let last = 'r1'
    if (lostFirst) {
      store().reconnected(K)
      sendCurrentCreate(K, 'r2')
      last = 'r2'
      expect(view().flow, id).toMatchObject({ requestKey: key, legs: { r1: 'create', r2: 'create' } })
    }
    store().applyResult(resultFrame(last, refused ? { error: REFUSED } : { task: task('T') }))
    expect(view().pending, id).toEqual({})
    if (refused) {
      const legs: NonNullable<TaskCreateFlow['legs']> = lostFirst ? { r1: 'create' } : {}
      expect(view().flow, id).toMatchObject({ requestKey: key, legs, taskId: null, sentCreatePayload: createPayload })
      expect(view().flow?.legs, id).toEqual(legs)
      sendCurrentCreate(K, 'again')
      expect(view().flow, id).toMatchObject({ requestKey: key, sentCreatePayload: createPayload })
    } else {
      expect(view().flow, id).toMatchObject({ requestKey: key, taskId: 'T' })
      expect(view().flow?.legs, id).toEqual({})
      store().begin(K, 'assign', 'assign:flow')
      expect(view().flow, id).toMatchObject({ requestKey: key, taskId: 'T', legs: { assign: 'assign' } })
    }
  }
})

const assignLegRows = [
  { id: 'RK41', lost: true, changed: true, retry: false },
  { id: 'RK43', lost: true, changed: true, retry: true },
  { id: 'RK45', lost: false, changed: false, retry: true },
] as const

test('RK41 and RK43/RK45: the assign leg replays its payload and re-keys an edited refusal', () => {
  for (const { id, lost, changed, retry } of assignLegRows) {
    resetTaskViews()
    store().open(K)
    const key = armCreate(K, 'create-and-assign', 'c')
    store().setDraft(K, originalAssignment)
    store().applyResult(resultFrame('c', { task: task('T') }))
    store().flowSendAssign(K, originalAssignment)
    store().begin(K, 's1', 'assign:flow')
    if (changed) store().setDraft(K, editedAssignment)
    let last = 's1'
    if (lost) {
      store().reconnected(K)
      store().flowSendAssign(K, editedAssignment)
      store().begin(K, 's2', 'assign:flow')
      last = 's2'
      expect(view().flow, id).toMatchObject({ requestKey: key, taskId: 'T', sentPayload: originalAssignment })
      expect(view().flow?.legs, id).toEqual({ s1: 'assign', s2: 'assign' })
    }
    if (!retry) continue
    reply(last, REFUSED)
    expect(view().error, id).toBe(REFUSED)
    expect(view().flow, id).toMatchObject({ taskId: 'T', assignFailed: true })
    expect(view().flow?.legs, id).toEqual(lost ? { s1: 'assign' } : {})
    store().retryAssign(K)
    const armed = view().flow!
    if (changed) expect(armed.requestKey, id).not.toBe(key)
    else expect(armed.requestKey, id).toBe(key)
    expect(armed, id).toMatchObject({ taskId: 'T', assignFailed: false, sentPayload: changed ? editedAssignment : originalAssignment })
    store().begin(K, 'retry', 'assign:flow')
    reply('retry')
    expect(view(), id).toMatchObject({ flow: null, draft: emptyDraft(), selectedTaskId: 'T' })
  }
})

const releaseRows = [
  { id: 'RK23', action: 'publish:T:plain', kind: 'collision' },
  { id: 'RK32', action: 'accept:R', kind: 'unmounted' },
  { id: 'RK33', action: null, kind: 'preview' },
  { id: 'RK34', action: 'assign:flow', kind: 'assignment' },
] as const

test('RK23 and RK32–RK34: release clears all waits and keeps the current replay records', () => {
  for (const { id, action, kind } of releaseRows) {
    resetTaskViews()
    store().open(K)
    if (kind === 'collision' || kind === 'preview') {
      store().open(M)
      store().beginPreview(M, 'p')
      if (kind === 'collision') {
        armCreate(M, 'create', 'c')
        store().command(K, PUBLISH, 'X', 'r')
        store().armFlow(K, 'create')
      }
      move()
    }
    if (kind === 'assignment') {
      armCreate(K, 'create-and-assign', 'c')
      store().applyResult(resultFrame('c', { task: task('T') }))
      store().flowSendAssign(K, originalAssignment)
    }
    if (action) store().begin(K, 'r', action)
    const { flow, commandRequests } = view()
    releaseStrandedWaits('disconnected')
    const { pending, previewPending, detached } = view()
    expect([pending, previewPending, detached], id).toEqual([{}, {}, {}])
    expect(view().flow, id).toBe(flow)
    expect(view().commandRequests, id).toBe(commandRequests)
  }
})
