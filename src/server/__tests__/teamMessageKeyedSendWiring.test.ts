// OW3 (team-pending-feedback task 2.3, design.md "Production wiring"): the
// send rows S2, S6 and S9–S13 driven in one sequence through the production
// composition — ChatConnections routing to MessageConnections, with a real
// TeamMailbox, MailboxStore and MessageFeed over a fresh database — while a
// second connection holds a live Threads watch on the team. Beyond each
// row's answer it asserts what the watch observed: one `team-messages` push
// per committed message, none for a replay, a refusal or a rolled-back
// write, and never a message that does not exist. S12 and S13 use two more
// real connections.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import { keyedSendFixture, type KeyedSendFixture, type SendResult } from './helpers/keyedSendFixture'

let f: KeyedSendFixture
beforeEach(async () => { f = await keyedSendFixture() })
afterEach(() => { f.close() })

type Send = Extract<ClientMessage, { type: 'team-message-send' }>
let requests = 0
const keyed = (commandId: string, fields: Partial<Send> = {}): Send => ({
  type: 'team-message-send', teamPath: f.project, requestId: `req-${++requests}`, commandId,
  to: { kind: 'group', id: 'devs' }, body: 'Note', ...fields,
})

test('OW3: keyed sends through the real MessageConnections, TeamMailbox, MailboxStore and MessageFeed answer S2, S6 and S9–S13, and a live Threads watch sees only committed messages', async () => {
  const watcher = f.connect()
  await watcher.handle({ type: 'team-messages-open', teamPath: f.project })
  const pushed = () => watcher.frames
    .filter((frame): frame is Extract<ServerMessage, { type: 'team-messages' }> => frame.type === 'team-messages')
    .flatMap(frame => frame.messages.map(message => message.id))
  const client = f.connect()
  const answer = (results: SendResult[], request: Send) => {
    const found = results.filter(result => result.requestId === request.requestId)
    expect(found).toHaveLength(1)
    return found[0]!
  }
  const committedIds = () => f.rows().messages.map(message => message.id as string)

  // S9: the announcement rejects after commit; M is answered and pushed once.
  f.announce.reject = true
  const s9 = keyed('k-s9')
  await client.handle(s9)
  const m9 = answer(client.results(), s9)
  expect(m9.error).toBeUndefined()
  expect(pushed()).toEqual([m9.message!.id])
  f.announce.reject = false

  // S2: the resend replays M and pushes nothing.
  const s2 = keyed('k-s9')
  await client.handle(s2)
  expect(answer(client.results(), s2)).toMatchObject({ replayed: true, message: { id: m9.message!.id } })
  expect(pushed()).toEqual([m9.message!.id])

  // S6 and S10: two pairs parked at their awaits, both past the lookup; each
  // resumed send re-checks, so the first of a pair to resume commits.
  const gate = f.holdPrepares()
  const s6 = [keyed('k-s6'), keyed('k-s6')]
  const s10 = [keyed('k-s10', { body: 'p' }), keyed('k-s10', { body: 'p2' })]
  const parked = [...s6, ...s10]
  const running = parked.map(request => client.handle(request))
  await gate.parked(4)
  const settled = () => parked.filter(request => client.results().some(result => result.requestId === request.requestId)).length
  for (const position of [3, 1, 0, 2]) {
    const before = settled()
    gate.release(position)
    while (settled() === before) await new Promise(resolve => setTimeout(resolve, 0))
  }
  await Promise.all(running)
  gate.free()
  const pair6 = s6.map(request => answer(client.results(), request))
  expect(pair6.filter(result => result.replayed === true)).toHaveLength(1)
  expect(pair6.every(result => result.error === undefined)).toBe(true)
  expect(pair6[0]!.message!.id).toBe(pair6[1]!.message!.id)
  const m6 = pair6[0]!.message!.id
  const pair10 = s10.map(request => answer(client.results(), request))
  const won10 = pair10.filter(result => result.message !== undefined)
  expect(won10).toHaveLength(1)
  expect(pair10.filter(result => result.error !== undefined)).toEqual([
    expect.objectContaining({ field: 'body', error: 'Command k-s10 was already used with a different body' }),
  ])
  const m10 = won10[0]!.message!.id
  expect([...pushed()].sort()).toEqual([m9.message!.id, m6, m10].sort())

  // S11: a ledger failure rolls back; the watch sees nothing.
  f.db.exec("CREATE TRIGGER fail_ledger BEFORE INSERT ON team_message_commands BEGIN SELECT RAISE(ABORT, 'injected ledger failure'); END")
  const s11 = keyed('k-s11')
  await client.handle(s11)
  expect(answer(client.results(), s11).error).toContain('injected ledger failure')
  f.db.exec('DROP TRIGGER fail_ledger')
  expect(pushed()).toHaveLength(3)

  // S12: a frame dropped before dispatch on connection 1; connection 2 sends once.
  const first = f.connect()
  first.close()
  const second = f.connect()
  const s12 = keyed('k-s12')
  await second.handle(s12)
  const m12 = answer(second.results(), s12)
  expect(m12.replayed).toBeUndefined()

  // S13: committed after connection 3 closed; connection 4 replays it.
  const gate13 = f.holdPrepares()
  const third = f.connect()
  const lost = third.handle(keyed('k-s13'))
  await gate13.parked(1)
  third.close()
  gate13.release(0)
  await lost
  gate13.free()
  expect(third.results()).toEqual([])
  const fourth = f.connect()
  const s13 = keyed('k-s13')
  await fourth.handle(s13)
  const m13 = answer(fourth.results(), s13)
  expect(m13.replayed).toBe(true)

  // Every push names a committed message, each exactly once; one row per key.
  expect([...pushed()].sort()).toEqual([m9.message!.id, m6, m10, m12.message!.id, m13.message!.id].sort())
  expect(committedIds().sort()).toEqual([...pushed()].sort())
  expect(f.rows().commands.map(row => [row.command_id, row.message_id]).sort()).toEqual([
    ['k-s10', m10], ['k-s12', m12.message!.id], ['k-s13', m13.message!.id], ['k-s6', m6], ['k-s9', m9.message!.id],
  ].sort())
})
