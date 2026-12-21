// Task-detail-pending-feedback P1–P3. The generated send log is the
// command oracle; P3 watches the mounted form's actual wire payloads.
import { expect, test } from 'bun:test'
import { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'
import { releaseStrandedWaits } from '../protocol/connectionWaits'
import { useTeamTaskStore, type TaskAction } from '../stores/teamTaskStore'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import {
  K, M, REFUSED, createFields, detail, editedAssignment, formState, originalAssignment, preview,
  reply, resetTaskViews, resultFrame, store, task, view,
} from './support/teamTaskRekeyFixtures'
import { CREATE_ASSIGN, RETRY_ASSIGN, mountTasks, offerWorkers, resetTaskHarness, setStatus, startTaskHarness } from './support/teamTaskRekeyHarness'

const CASES = 200
const teams = [M, K] as const
type TeamKey = (typeof teams)[number]
const payloads = ['X', 'Y', 'Z'] as const
const slots = [['publish:T', 'publish:T:plain'], ['notify:T:3', 'notify:T:3:notify'], ['release:T', 'release:T']] as const
const ordinaryActions = ['note', 'status:active', 'assign', 'assign:retry', 'assign:reassign', 'accept:R', 'create', 'create-assign'] as const

/** Mulberry32. A reduced run uses the first cases of the full stream. */
function random(seed: number) {
  let state = seed >>> 0
  const int = (limit: number) => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), state | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return Math.floor(((t ^ (t >>> 14)) >>> 0) * limit / 4_294_967_296)
  }
  return {
    int,
    pick: <T>(values: readonly T[]): T => values[int(values.length)]!,
    shuffle: <T>(values: readonly T[]): T[] => {
      const shuffled = [...values]
      for (let end = shuffled.length - 1; end > 0; end--) {
        const index = int(end + 1)
        const selected = shuffled[index]!
        shuffled[index] = shuffled[end]!
        shuffled[end] = selected
      }
      return shuffled
    },
  }
}
type Random = ReturnType<typeof random>
type CommandOutcome = 'owed' | 'released' | 'refused'
interface CommandSend {
  team: TeamKey
  id: string
  slot: string
  action: TaskAction
  payload: string
  outcome: CommandOutcome
}

function generateMerge(rng: Random) {
  const shown = rng.int(2) === 0
  const sides = teams.map((team, side) => {
    const name = side === 0 ? 'moved' : 'kept'
    let pendingBudget = rng.int(5)
    const commands = rng.shuffle(slots).slice(0, rng.int(4)).map(([slot, action], index): CommandSend => {
      const outcome = rng.pick<CommandOutcome>(pendingBudget > 0 ? ['owed', 'released', 'refused'] : ['released', 'refused'])
      if (outcome === 'owed') pendingBudget--
      return { team, id: `${name}-command-${index}`, slot, action, payload: rng.pick(payloads), outcome }
    })
    let hasCreate = false
    const actions = Array.from({ length: pendingBudget }, (_, index) => {
      let action: TaskAction = rng.pick(ordinaryActions)
      if (action === 'create' || action === 'create-assign') {
        if (hasCreate) action = 'note'
        else hasCreate = true
      }
      return { id: `${name}-action-${index}`, action }
    })
    const previews = Array.from({ length: rng.int(3) }, (_, index) => `${name}-preview-${index}`)
    return { team, name, actions, commands, previews }
  })
  const sends = sides.flatMap(side => side.commands)
  // Put lost sends on the wire first, then let the drop release just those
  // requests. Interleave the two teams in each phase to exercise global seq.
  const released = rng.shuffle(sends.filter(send => send.outcome === 'released'))
  const next = rng.shuffle(sends.filter(send => send.outcome !== 'released'))
  return { shown, sides, released, next }
}
type MergeScenario = ReturnType<typeof generateMerge>

function installMerge(scenario: MergeScenario): Map<string, string> {
  resetTaskViews()
  for (const side of scenario.sides) {
    const { team, name, actions } = side
    store().open(team, name)
    store().applyDetail({ type: 'team-task-detail', teamPath: team, teamId: 'team', detail: detail(name), directory: [] })
    store().setDraft(team, { title: name, direction: `Direction for ${name}` })
    store().armFlow(team, actions.some(({ action }) => action === 'create-assign') ? 'create-and-assign' : 'create')
    store().beginPreview(team, `${name}-shown-preview`)
    store().applyPreviewResult({
      type: 'team-task-preview-result', teamPath: team, requestId: `${name}-shown-preview`, preview: preview(name),
    })
  }
  const keys = new Map<string, string>()
  const send = (record: CommandSend) => {
    keys.set(record.id, store().command(record.team, record.slot, record.payload, record.id))
    store().begin(record.team, record.id, record.action)
    if (record.outcome === 'refused') reply(record.id, REFUSED, record.team)
  }
  for (const record of scenario.released) send(record)
  releaseStrandedWaits('disconnected')
  for (const record of scenario.next) send(record)
  for (const side of scenario.sides) {
    for (const { id, action } of side.actions) store().begin(side.team, id, action)
    for (const id of side.previews) store().beginPreview(side.team, id)
  }
  store().rekey(M, K, scenario.shown)
  return keys
}

function expectedCommand(scenario: MergeScenario, slot: string, payload: string): CommandSend | undefined {
  // The fixture knows send order without reading commandRequests or its seq.
  const matching = [...scenario.released, ...scenario.next].findLast(record =>
    record.slot === slot && record.payload === payload && record.outcome !== 'refused')
  if (matching) return matching
  const [moved, kept] = scenario.sides.map(side => side.commands.find(record => record.slot === slot))
  let lead = kept ?? moved
  if (moved?.outcome === 'owed' && kept?.outcome !== 'owed') lead = moved
  return lead?.payload === payload ? lead : undefined
}

function outstanding(scenario: MergeScenario) {
  const pending = new Map<string, TaskAction>()
  for (const side of scenario.sides) {
    for (const { id, action } of side.actions) pending.set(id, action)
    for (const record of side.commands) if (record.outcome === 'owed') pending.set(record.id, record.action)
  }
  return { pending, previews: new Set(scenario.sides.flatMap(side => side.previews)) }
}

function deliver(requestId: string, isPreview: boolean, refused: boolean): void {
  if (isPreview) {
    store().applyPreviewResult({
      type: 'team-task-preview-result', teamPath: K, requestId,
      ...(refused ? { error: REFUSED } : { preview: preview('reply') }),
    })
  } else store().applyResult(resultFrame(requestId, refused ? { error: REFUSED } : { task: task('T') }))
}

test('P1: 200 seeded merges keep all waits and choose the key in the generated send log (0x7a5c)', () => {
  const rng = random(0x7a5c)
  for (let index = 0; index < propertyCases(CASES); index++) {
    const label = `P1 case ${index}`
    const scenario = generateMerge(rng)
    const keys = installMerge(scenario)
    expect(new Set(keys.values()).size, label).toBe(keys.size)
    const mergedViews = store().views
    const { pending, previews } = outstanding(scenario)
    const checkWaits = () => {
      expect(view().pending, label).toEqual(Object.fromEntries(pending))
      expect(view().previewPending, label).toEqual(Object.fromEntries([...previews].map(id => [id, true])))
      expect(Object.keys(view().pending).length > 0, label).toBe(pending.size > 0)
    }
    checkWaits()
    for (const [slot] of slots) {
      for (const payload of payloads) {
        const expected = expectedCommand(scenario, slot, payload)
        if (!expected) continue
        expect(store().command(K, slot, payload, 'probe'), `${label} ${slot} ${payload}`).toBe(keys.get(expected.id)!)
        useTeamTaskStore.setState({ views: mergedViews })
      }
    }
    for (const id of rng.shuffle([...pending.keys(), ...previews])) {
      const isPreview = previews.delete(id)
      if (!isPreview) pending.delete(id)
      deliver(id, isPreview, rng.int(2) === 0)
      checkWaits()
    }
  }
})

function backgroundRequests(scenario: MergeScenario) {
  // Both generated presentations have a typed and armed form.
  const loser = scenario.sides[scenario.shown ? 1 : 0]!
  return [
    ...loser.actions.filter(({ action }) => action === 'create' || action === 'create-assign' || action.startsWith('assign'))
      .map(({ id }) => ({ id, isPreview: false })),
    ...loser.previews.map(id => ({ id, isPreview: true })),
  ]
}

test('P2: 200 seeded merges leave the kept form untouched on background results (0x7a5d)', () => {
  const rng = random(0x7a5d)
  for (let index = 0; index < propertyCases(CASES); index++) {
    let scenario = generateMerge(rng)
    while (backgroundRequests(scenario).length === 0) scenario = generateMerge(rng)
    const rows = rng.shuffle(backgroundRequests(scenario))
    installMerge(scenario)
    expect(Object.keys(view().detached ?? {}).sort(), `P2 case ${index}`).toEqual(rows.map(row => row.id).sort())
    const mergedViews = store().views
    const expected = structuredClone(formState(view()))
    for (const { id, isPreview } of rows) {
      for (const refused of [false, true]) {
        const error = view().error
        deliver(id, isPreview, refused)
        const label = `P2 case ${index}, ${id}, refused=${refused}`
        expect(formState(view()), label).toEqual(expected)
        expect(view().error, label).toBe(refused && !isPreview ? REFUSED : error)
        expect(view().detached?.[id], label).toBeUndefined()
        useTeamTaskStore.setState({ views: mergedViews })
      }
    }
  }
})

function checkCommandSequence(rng: Random, index: number): void {
  resetTaskViews()
  for (const key of teams) store().open(key)
  let merged = false
  let sequence = 0
  const succeeded = new Set<string>()
  const waiting = new Map<string, { team: TeamKey; key: string }>()
  const send = (team: TeamKey, payload: string) => {
    const id = `publish-${++sequence}`
    const key = store().command(team, 'publish:T', payload, id)
    expect(succeeded.has(key), `P3 command case ${index}, send ${sequence}`).toBe(false)
    waiting.set(id, { team, key })
    store().begin(team, id, 'publish:T:plain')
    return { id, key }
  }
  const drop = () => {
    releaseStrandedWaits('disconnected')
    waiting.clear()
  }
  const merge = () => {
    store().rekey(M, K, rng.int(2) === 0)
    for (const request of waiting.values()) request.team = K
    merged = true
  }
  const settle = (id: string, refused: boolean) => {
    const request = waiting.get(id)!
    waiting.delete(id)
    reply(id, refused ? REFUSED : undefined, request.team)
    if (!refused) succeeded.add(request.key)
  }
  // Guarantee a released alias of a succeeded key, on either side of the move.
  const payload = rng.pick(payloads)
  const first = send(M, payload)
  drop()
  if (rng.int(2) === 0) merge()
  const second = send(merged ? K : M, payload)
  expect(second.key, `P3 command case ${index}`).toBe(first.key)
  settle(second.id, false)
  send(merged ? K : M, payload)
  for (let step = 0; step < 16; step++) {
    switch (rng.pick(['send', 'send', 'drop', 'merge', 'result', 'result'])) {
      case 'send': {
        const team = merged ? K : rng.pick(teams)
        if (![...waiting.values()].some(request => request.team === team)) send(team, rng.pick(payloads))
        break
      }
      case 'drop':
        drop()
        break
      case 'merge':
        if (!merged) merge()
        break
      case 'result':
        if (waiting.size > 0) settle(rng.pick([...waiting.keys()]), rng.int(2) === 0)
        break
    }
  }
}

type FlowFrame = Extract<ClientMessage, { type: 'team-task-create' | 'team-task-assign' }>
type CreateFrame = Extract<FlowFrame, { type: 'team-task-create' }>
type AssignFrame = Extract<FlowFrame, { type: 'team-task-assign' }>

async function checkFlowSequence(rng: Random, index: number): Promise<void> {
  const label = `P3 mounted flow case ${index}`
  const path = rng.pick(['keep-before-commit', 'keep-after-commit', 'drop-before-commit', 'drop-after-commit', 'no-move'] as const)
  const dropsFlow = path.startsWith('drop')
  const createRetry = rng.pick(['none', 'lost unchanged', 'lost edited', 'refused unchanged', 'refused edited'] as const)
  const assignRetry = rng.pick(['none', 'unchanged', 'edited'] as const)
  const editAssign = rng.int(2) === 0
  resetTaskViews()
  clearTeamKeyAliases()
  await setStatus('connected')
  store().open(M)
  store().setDraft(M, { ...createFields, ...originalAssignment })
  offerWorkers(M)
  if (path !== 'no-move') {
    store().open(K)
    store().setDraft(K, { ...createFields, ...originalAssignment })
    offerWorkers(K)
  }
  const panel = await mountTasks(M)
  const succeeded = new Set<string>()
  const discarded = new Set<string>()
  const assignPayloads = new Map<string, Pick<AssignFrame, 'taskId' | 'target' | 'instruction'> & { worker: string | undefined }>()
  let read = 0
  let team: TeamKey = M
  const leg = (frame: FlowFrame) => `${frame.type}:${frame.requestKey}`
  const observe = () => {
    const frames = panel.sent.slice(read)
    read = panel.sent.length
    for (const frame of frames) {
      if (frame.type !== 'team-task-create' && frame.type !== 'team-task-assign') continue
      const key = frame.requestKey!
      expect(key, label).toEqual(expect.any(String))
      expect(succeeded.has(leg(frame)), label).toBe(false)
      expect(discarded.has(key), label).toBe(false)
      if (frame.type === 'team-task-assign') {
        const actual = { taskId: frame.taskId, target: frame.target, worker: frame.worker, instruction: frame.instruction }
        if (assignPayloads.has(key)) expect(actual, label).toEqual(assignPayloads.get(key)!)
        else assignPayloads.set(key, actual)
      }
    }
  }
  const sendCreate = (): CreateFrame => {
    const count = panel.frames('team-task-create').length
    panel.click(CREATE_ASSIGN)
    observe()
    const frames = panel.frames('team-task-create')
    expect(frames, label).toHaveLength(count + 1)
    expect(frames[count]!.teamPath, label).toBe(team)
    return frames[count]!
  }
  const settle = (frame: FlowFrame, refused = false, created = 'T') => {
    if (!refused) succeeded.add(leg(frame))
    panel.result(resultFrame(frame.requestId, refused ? { error: REFUSED } : { task: task(created) }, frame.teamPath))
    observe()
  }
  const reconnect = async () => {
    await setStatus('disconnected')
    observe()
    await setStatus('connected')
    observe()
  }
  const merge = async (key: string) => {
    if (dropsFlow) {
      discarded.add(key)
      await panel.navigate(K)
    }
    await act(async () => rekeyTeamViewsForTests(M, K))
    team = K
    observe()
  }

  try {
    let created = sendCreate()
    if (createRetry !== 'none') {
      if (createRetry.startsWith('lost')) await reconnect()
      else settle(created, true)
      const edited = createRetry.endsWith('edited')
      if (edited) panel.change('Task title', 'Edited title')
      const again = sendCreate()
      expect(again.title, label).toBe(edited ? 'Edited title' : created.title)
      if (edited) expect(again.requestKey, label).not.toBe(created.requestKey)
      else expect(again.requestKey, label).toBe(created.requestKey)
      created = again
    }
    if (path.endsWith('before-commit')) await merge(created.requestKey!)
    if (path === 'drop-before-commit') {
      if (rng.int(2) === 0) settle(created)
      await reconnect()
      expect(panel.frames('team-task-assign'), label).toHaveLength(0)
      panel.change('Task title', created.title)
      sendCreate()
      return
    }
    settle(created)
    const [assigned] = panel.frames('team-task-assign')
    expect(panel.frames('team-task-assign'), label).toHaveLength(1)
    expect(assigned, label).toMatchObject({
      requestKey: created.requestKey, teamPath: team, target: { kind: 'group', id: 'G' }, taskId: 'T', worker: 'w1', instruction: 'I',
    })
    if (editAssign) {
      panel.change('Assignment worker', editedAssignment.worker)
      panel.change('Assignment instruction', editedAssignment.instruction)
    }
    if (path.endsWith('after-commit')) await merge(created.requestKey!)
    await reconnect()
    if (path === 'drop-after-commit') {
      expect(panel.frames('team-task-assign'), label).toHaveLength(1)
      panel.change('Task title', created.title)
      sendCreate()
      return
    }
    expect(panel.frames('team-task-assign'), label).toHaveLength(2)
    let latestAssign = panel.frames('team-task-assign').at(-1)!
    expect(latestAssign.requestKey, label).toBe(assigned!.requestKey)
    if (assignRetry !== 'none') {
      settle(latestAssign, true)
      const fields = assignRetry === 'edited' ? editedAssignment : originalAssignment
      panel.change('Assignment worker', fields.worker)
      panel.change('Assignment instruction', fields.instruction)
      panel.click(RETRY_ASSIGN)
      observe()
      expect(panel.frames('team-task-assign'), label).toHaveLength(3)
      latestAssign = panel.frames('team-task-assign').at(-1)!
      expect(latestAssign, label).toMatchObject({ teamPath: team, worker: fields.worker, instruction: fields.instruction })
      if (assignRetry === 'edited') expect(latestAssign.requestKey, label).not.toBe(assigned!.requestKey)
      else expect(latestAssign.requestKey, label).toBe(assigned!.requestKey)
    }
    settle(latestAssign)
    expect(view(team).flow, label).toBeNull()
    act(() => {
      panel.byLabel('All tasks').props.onClick()
      store().setDraft(team, { title: created.title, direction: created.direction, ...originalAssignment })
    })
    const next = sendCreate()
    settle(next, false, 'T-next')
    expect(panel.frames('team-task-assign').at(-1), label).toMatchObject({ taskId: 'T-next', requestKey: next.requestKey })
  } finally {
    panel.unmount()
  }
}

test('P3: 200 seeded command and mounted flow sequences never replay succeeded or discarded keys (0x7a5e)', async () => {
  const rng = random(0x7a5e)
  startTaskHarness()
  try {
    for (let index = 0; index < propertyCases(CASES); index++) {
      checkCommandSequence(rng, index)
      await checkFlowSequence(rng, index)
    }
  } finally {
    resetTaskHarness()
  }
})
