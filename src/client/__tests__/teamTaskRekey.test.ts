// Store oracles for task-detail-pending-feedback, design table RK.
import { beforeEach, expect, test } from 'bun:test'
import { emptyDraft, useTeamTaskStore, type TaskAction, type TaskCreateFlow } from '../stores/teamTaskStore'
import {
  K, M, REFUSED, createFields, createPayload, detail, editedAssignment, formState, originalAssignment, preview,
  reply, resetTaskViews, resultFrame, store, task, view,
} from './support/teamTaskRekeyFixtures'

const PUBLISH = 'publish:T'
const NOTIFY = 'notify:T:3'

beforeEach(resetTaskViews)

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
    after: [['lead', 'a'], ['send', 'again', 'Y', null], ['entries', 'a', 'again']] },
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
    after: [['lead', 'b'], ['send', 'again', 'X', 'a']] },
  { id: 'RK31', before: [[K, 'b', 'X', 'refused']], lead: 'b',
    after: [['entries'], ['send', 'again', 'X', 'b']] },
]

function sendCommand(teamPath: string, slot: string, payload: string, id: string): string {
  const key = store().command(teamPath, slot, payload, id)
  store().begin(teamPath, id, slot === NOTIFY ? 'notify' : 'publish')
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
  const moved = store().views[M]
  if (moved) {
    // Exercise result and resend rules on the records they will receive from a collision.
    const kept = view()
    useTeamTaskStore.setState({ views: { [K]: {
      ...kept,
      pending: { ...moved.pending, ...kept.pending },
      commands: { [slot]: { requestKey: keys[row.lead]!, payload: row.before.find(([, id]) => id === row.lead)![2] } },
      commandRequests: { ...moved.commandRequests, ...kept.commandRequests },
    } } })
  }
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

function present(teamPath: string, id: string): void {
  store().open(teamPath, id)
  store().applyDetail({ type: 'team-task-detail', teamPath, teamId: 'team', detail: detail(id), directory: [] })
  store().setDraft(teamPath, { title: `Draft ${id}`, direction: `Typed direction ${id}` })
  store().armFlow(teamPath, 'create')
  store().beginPreview(teamPath, `preview-${id}`)
  store().applyPreviewResult({ type: 'team-task-preview-result', teamPath, requestId: `preview-${id}`, preview: preview(id) })
  store().begin(teamPath, `prior-${id}`, 'assign:retry')
  reply(`prior-${id}`, 'Earlier detail assign error', teamPath)
}

// Result rows also run during the ownership commit, before rekey composes
// the input. The collision fixture supplies exactly the background ids.
function arrangeResultCollision(shown: boolean, detachedIds: string[]): void {
  const moved = view(M)
  const kept = view()
  useTeamTaskStore.setState({ views: { [K]: {
    ...(shown ? moved : kept), pending: { ...moved.pending, ...kept.pending },
    detached: Object.fromEntries(detachedIds.map(id => [id, true])),
  } } })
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
    if (row.dropped) arrangeResultCollision(row.shown ?? false, row.dropped)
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
    arrangeResultCollision(false, ['m'])
    expect(view().pending).toEqual({ m: 'create' })
    expect(view().flow?.requestKey).toBe(keptKey)
    store().reconnected(K)
    store().setDraft(K, createFields)
    expect(view().flow?.requestKey).toBe(keptKey)
    expect(view().flow?.requestKey).not.toBe(droppedKey)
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
