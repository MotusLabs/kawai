// Store oracles for task-detail-pending-feedback, design table RK.
import { beforeEach, expect, test } from 'bun:test'
import { useTeamTaskStore, type TaskView } from '../stores/teamTaskStore'

const M = '/repo/worktree'
const K = '/repo'
const PUBLISH = 'publish:T'
const NOTIFY = 'notify:T:3'
const REFUSED = 'Refused E'
const store = useTeamTaskStore.getState
const view = (teamPath = K): TaskView => store().views[teamPath]!
const reply = (requestId: string, error?: string, teamPath = K) =>
  store().applyResult({ type: 'team-task-result', teamPath, requestId, ...(error === undefined ? {} : { error }) })

beforeEach(() => { useTeamTaskStore.setState({ views: {} }) })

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
    useTeamTaskStore.setState({ views: {} })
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
