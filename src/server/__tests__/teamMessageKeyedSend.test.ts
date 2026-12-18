// The keyed team message send (team-pending-feedback D5, task 2.2): table S
// committed verbatim, each row run through the real ChatConnections and
// MessageConnections with a real TeamMailbox, MailboxStore and MessageFeed
// over a fresh database (helpers/keyedSendFixture.ts). Every row asserts
// its answer and every team_messages, team_message_events and
// team_message_commands row it leaves. S6 and S10 park both sends after
// their checks through the fixture's gate and resume them in both orders;
// S12 and S13 run over two connections.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { ClientMessage } from '../../shared/types'
import { keyedSendFixture, type KeyedSendFixture, type SendResult } from './helpers/keyedSendFixture'

// Table S (design.md "S — keyed team message send (`commandId` K, team T)"), verbatim.
const S = [
  { id: 'S1', ledger: 'none', payload: '—', outcome: 'accepted', answer: '`message` M', writes: 'one message, one ledger row, its events' },
  { id: 'S2', ledger: 'M, payload p', payload: 'equal', outcome: '—', answer: '`message` M, `replayed: true`', writes: 'none' },
  { id: 'S3', ledger: 'M, payload p', payload: 'differs first in f', outcome: '—', answer: '`error` naming f, `field: f`', writes: 'none' },
  { id: 'S4', ledger: 'none', payload: '—', outcome: 'refused E in the checks', answer: '`error` E', writes: 'none' },
  { id: 'S5', ledger: 'none, then S4, then the cause fixed', payload: '—', outcome: 'accepted', answer: '`message` M', writes: 'one message, one ledger row' },
  { id: 'S6', ledger: 'none; two sends with K interleaved at their awaits, both past the lookup', payload: 'equal', outcome: '—', answer: 'both answer M; the second with `replayed: true`', writes: 'one message, one ledger row' },
  { id: 'S7', ledger: 'K recorded in team T′ ≠ T', payload: '—', outcome: 'accepted', answer: '`message` M', writes: 'one message in T' },
  { id: 'S8', ledger: 'no `commandId`', payload: '—', outcome: 'accepted twice', answer: 'two messages', writes: 'two messages, no ledger rows' },
  { id: 'S9', ledger: 'none', payload: '—', outcome: 'committed; the announcement rejects', answer: '`message` M (no `error`); a resend answers M with `replayed: true`', writes: 'one message, one ledger row' },
  { id: 'S10', ledger: 'none; two sends with K and payloads p, p′ interleaved as in S6', payload: 'differs in f', outcome: '—', answer: 'the first answers M; the second `error` naming f', writes: 'one message, one ledger row' },
  { id: 'S11', ledger: 'none', payload: '—', outcome: 'the ledger insert throws inside the commit transaction (injected), with a Threads watch open on the team and a dispatcher `enqueued` listener', answer: '`error`', writes: 'no message, event or ledger row; the watch received no `team-messages` push; the listener and `MailboxStore.subscribe` were not called; no workspace publish for the message' },
  { id: 'S12', ledger: 'none; the first frame with K was dropped before dispatch (connection 1 closed)', payload: '—', outcome: 'the resend with K on connection 2 is accepted', answer: '`message` M, no `replayed`', writes: 'one message, one ledger row' },
  { id: 'S13', ledger: 'M; the first frame with K committed on connection 1, whose result send went to the closed connection', payload: 'equal', outcome: 'the resend with K on connection 2', answer: '`message` M, `replayed: true`', writes: 'one message, one ledger row' },
] as const

type RowId = (typeof S)[number]['id']
const ran = new Set<RowId>()
/** Mark a row as exercised by the running test; every row must be, once. */
const exercise = (id: RowId) => {
  expect(ran.has(id)).toBe(false)
  ran.add(id)
  return S.find(entry => entry.id === id)!
}

const K = 'cmd-k'

let f: KeyedSendFixture
beforeEach(async () => { f = await keyedSendFixture() })
afterEach(() => { f.close() })

let requests = 0
type Send = Extract<ClientMessage, { type: 'team-message-send' }>
const keyed = (fields: Partial<Send> = {}): Send => ({
  type: 'team-message-send', teamPath: f.project, requestId: `req-${++requests}`, commandId: K,
  to: { kind: 'group', id: 'devs' }, body: 'Rework the parser', ...fields,
})
const resultOf = (results: SendResult[], request: Send) => {
  const found = results.filter(result => result.requestId === request.requestId)
  expect(found).toHaveLength(1)
  return found[0]!
}

test('S1: a first keyed send is accepted with one message, one ledger row and its events', async () => {
  exercise('S1')
  const client = f.connect()
  const request = keyed()
  await client.handle(request)
  const result = resultOf(client.results(), request)
  expect(result.error).toBeUndefined()
  expect(result.replayed).toBeUndefined()
  expect(result.message).toMatchObject({ toKind: 'group', toId: 'devs', body: 'Rework the parser', fromKind: 'human' })
  const rows = f.rows()
  expect(rows.messages.map(message => message.id)).toEqual([result.message!.id])
  expect(rows.events.map(event => [event.message_id, event.kind])).toEqual([[result.message!.id, 'sent']])
  expect(rows.commands).toEqual([{
    team_id: f.team.teamId, command_id: K, message_id: result.message!.id, created_at: expect.any(String),
    payload: JSON.stringify({ to: { kind: 'group', id: 'devs' }, inReplyTo: null, body: 'Rework the parser', taskId: null, urgent: false, tags: [] }),
  }])
})

/** A keyed reply to a seeded agent message, with its own key. */
const keyedReply = (parentId: string, fields: Partial<Send> = {}): Send => keyed({ commandId: 'cmd-reply', to: undefined, inReplyTo: parentId, body: 'Done', ...fields })

test('S1: a first keyed reply is accepted through prepareReply with one message, one ledger row and its events', async () => {
  f.setRecipient(true)
  const parent = f.parent('Please review')
  const before = f.rows()
  const client = f.connect()
  const request = keyedReply(parent.id)
  await client.handle(request)
  const result = resultOf(client.results(), request)
  expect(result.error).toBeUndefined()
  expect(result.replayed).toBeUndefined()
  expect(f.prepares).toEqual({ send: 0, reply: 1 })
  // The reply joins the parent's thread and goes back to its sender.
  expect(result.message).toMatchObject({ inReplyTo: parent.id, threadId: parent.threadId, toKind: 'session', toId: 'dev', body: 'Done', fromKind: 'human' })
  const rows = f.rows()
  expect(rows.messages.map(message => message.id)).toEqual([...before.messages.map(message => message.id), result.message!.id])
  expect(rows.events.filter(event => event.message_id === result.message!.id).map(event => event.kind)).toEqual(['sent'])
  expect(rows.commands).toEqual([{
    team_id: f.team.teamId, command_id: 'cmd-reply', message_id: result.message!.id, created_at: expect.any(String),
    payload: JSON.stringify({ to: null, inReplyTo: parent.id, body: 'Done', taskId: null, urgent: false, tags: [] }),
  }])
})

// @covers: team-command-feedback › A keyed team message send replays › A resend replays
test('S2: a resend with an equal payload answers M with replayed and writes nothing', async () => {
  exercise('S2')
  f.setRecipient(true)
  const parent = f.parent('Please review')
  const client = f.connect()
  const toDev = { kind: 'session' as const, id: 'dev' }
  await client.handle(keyed({ to: toDev }))
  const reply = keyedReply(parent.id)
  await client.handle(reply)
  const first = client.results()[0]!.message!
  const firstReply = resultOf(client.results(), reply).message!
  const before = f.rows()
  const announcements = f.announce.calls
  expect(f.prepares).toEqual({ send: 1, reply: 1 })
  // The recipient is gone now: a replay that ran the checks would be refused.
  f.setRecipient(false)
  // Equal payloads: the same frame, `to` with its keys reversed, and urgent
  // and tags sent as their defaults instead of omitted.
  const equal: Array<[Send, string]> = [
    [keyed({ to: toDev }), first.id],
    [keyed({ to: { id: 'dev', kind: 'session' } as Send['to'] }), first.id],
    [keyed({ to: toDev, urgent: false, tags: [] }), first.id],
    [keyedReply(parent.id), firstReply.id],
    [keyedReply(parent.id, { urgent: false, tags: [] }), firstReply.id],
  ]
  for (const [resend, messageId] of equal) {
    await client.handle(resend)
    const second = resultOf(client.results(), resend)
    expect(second.error).toBeUndefined()
    expect(second.replayed).toBe(true)
    expect(second.message).toEqual(f.store.get(messageId)!)
  }
  // Answered at the lookup: no check ran, and no message, event, ledger row
  // or announcement is added.
  expect(f.prepares).toEqual({ send: 1, reply: 1 })
  expect(f.rows()).toEqual(before)
  expect(f.announce.calls).toBe(announcements)
})

// @covers: team-command-feedback › A keyed team message send replays › A changed payload is refused
test('S3: a resend whose payload differs is refused naming the first differing field and writes nothing', async () => {
  exercise('S3')
  const client = f.connect()
  await client.handle(keyed({ body: 'B' }))
  const before = f.rows()
  // Each field in D5's order, alone, and two at once (the first one is named).
  const drifts: Array<[Partial<Send>, string]> = [
    [{ to: { kind: 'group', id: 'owners' }, body: 'B' }, 'to'],
    [{ to: undefined, inReplyTo: before.messages[0]!.id as string, body: 'B' }, 'to'],
    [{ body: 'B2' }, 'body'],
    [{ body: 'B', taskId: 'task-x' }, 'taskId'],
    [{ body: 'B', urgent: true }, 'urgent'],
    [{ body: 'B', tags: ['t'] }, 'tags'],
    [{ body: 'B2', urgent: true }, 'body'],
  ]
  for (const [fields, field] of drifts) {
    const request = keyed(fields)
    await client.handle(request)
    const result = resultOf(client.results(), request)
    expect(result).toEqual({
      type: 'team-message-send-result', teamPath: f.project, requestId: request.requestId,
      error: `Command ${K} was already used with a different ${field}`, field,
    })
  }
  expect(f.rows()).toEqual(before)
  // A keyed reply, then the same key against a second existing parent: the
  // drift names inReplyTo, and no check runs.
  f.setRecipient(true)
  const parents = [f.parent('First'), f.parent('Second')]
  const reply = keyedReply(parents[0]!.id)
  await client.handle(reply)
  expect(resultOf(client.results(), reply).message!.inReplyTo).toBe(parents[0]!.id)
  const afterReply = f.rows()
  const prepares = { ...f.prepares }
  const moved = keyedReply(parents[1]!.id)
  await client.handle(moved)
  expect(resultOf(client.results(), moved)).toEqual({
    type: 'team-message-send-result', teamPath: f.project, requestId: moved.requestId,
    error: 'Command cmd-reply was already used with a different inReplyTo', field: 'inReplyTo',
  })
  expect(f.prepares).toEqual(prepares)
  expect(f.rows()).toEqual(afterReply)
})

// @covers: team-command-feedback › A keyed team message send replays › A refused send records nothing
test('S4: a keyed send refused in the checks answers its error and records nothing', async () => {
  exercise('S4')
  const client = f.connect()
  const request = keyed({ to: { kind: 'session', id: 'dev' } })
  await client.handle(request)
  expect(resultOf(client.results(), request)).toEqual({
    type: 'team-message-send-result', teamPath: f.project, requestId: request.requestId,
    error: 'Unknown recipient session: dev',
  })
  expect(f.rows()).toEqual({ messages: [], events: [], commands: [] })
})

// @covers: team-command-feedback › A keyed team message send replays › A refused send records nothing
test('S5: after a refusal and the cause fixed, the same key is evaluated afresh and sends once', async () => {
  exercise('S5')
  const client = f.connect()
  const refused = keyed({ to: { kind: 'session', id: 'dev' } })
  await client.handle(refused)
  expect(resultOf(client.results(), refused).error).toBe('Unknown recipient session: dev')
  f.setRecipient(true)
  const resend = keyed({ to: { kind: 'session', id: 'dev' } })
  await client.handle(resend)
  const result = resultOf(client.results(), resend)
  expect(result.error).toBeUndefined()
  expect(result.replayed).toBeUndefined()
  const rows = f.rows()
  expect(rows.messages.map(message => [message.id, message.to_id])).toEqual([[result.message!.id, 'dev']])
  expect(rows.commands.map(command => [command.command_id, command.message_id])).toEqual([[K, result.message!.id]])
})

/** Two keyed sends parked after their checks, resumed in `order`; answers in send order. */
async function interleaved(first: Send, second: Send, order: [number, number]) {
  const gate = f.holdPrepares()
  const client = f.connect()
  const done = [client.handle(first), client.handle(second)]
  await gate.parked(2)
  // Both passed the lookup with no row recorded for their key.
  expect(f.rows().commands.filter(entry => entry.command_id === first.commandId)).toEqual([])
  gate.release(order[0]); await done[order[0]]
  gate.release(order[1]); await done[order[1]]
  gate.free()
  return [resultOf(client.results(), first), resultOf(client.results(), second)] as const
}

// @covers: team-command-feedback › A keyed team message send replays › Two concurrent sends write one message
test('S6: two equal keyed sends parked at their awaits write one message, and the later commit replays it', async () => {
  exercise('S6')
  for (const order of [[0, 1], [1, 0]] as Array<[number, number]>) {
    const rowsBefore = f.rows().messages.length
    const command = `cmd-${order.join('')}`
    const answers = await interleaved(keyed({ commandId: command }), keyed({ commandId: command }), order)
    const winner = answers[order[0]]!
    const loser = answers[order[1]]!
    expect(winner.error).toBeUndefined()
    expect(winner.replayed).toBeUndefined()
    expect(loser.error).toBeUndefined()
    expect(loser.replayed).toBe(true)
    expect(loser.message!.id).toBe(winner.message!.id)
    const rows = f.rows()
    expect(rows.messages).toHaveLength(rowsBefore + 1)
    expect(rows.commands.filter(entry => entry.command_id === command).map(entry => entry.message_id)).toEqual([winner.message!.id])
    expect(rows.events.filter(event => event.message_id === winner.message!.id).map(event => event.kind)).toEqual(['sent'])
  }
})

test('S7: a key recorded in another team does not replay here; the send is accepted in this team', async () => {
  exercise('S7')
  const client = f.connect()
  const there = keyed({ teamPath: f.elsewhere, body: 'There' })
  await client.handle(there)
  const elsewhere = resultOf(client.results(), there).message!
  const here = keyed({ body: 'Here' })
  await client.handle(here)
  const result = resultOf(client.results(), here)
  expect(result.error).toBeUndefined()
  expect(result.replayed).toBeUndefined()
  expect(result.message!.id).not.toBe(elsewhere.id)
  expect(result.message!.teamId).toBe(f.team.teamId)
  const rows = f.rows()
  expect(rows.messages.filter(message => message.team_id === f.team.teamId).map(message => message.id)).toEqual([result.message!.id])
  expect(rows.commands.map(command => [command.team_id, command.command_id, command.message_id]).sort()).toEqual([
    [f.other.teamId, K, elsewhere.id], [f.team.teamId, K, result.message!.id],
  ].sort())
})

// @covers: team-command-feedback › Senders without the new ids keep today's answers › A legacy send is not deduplicated
test('S8: two sends without a commandId are both accepted as at the base, with no ledger rows', async () => {
  exercise('S8')
  const client = f.connect()
  const unkeyed = () => ({ ...keyed(), commandId: undefined })
  const first = unkeyed()
  const second = unkeyed()
  await client.handle(first)
  await client.handle(second)
  const answers = [resultOf(client.results(), first), resultOf(client.results(), second)]
  for (const [index, answer] of answers.entries()) {
    // Exactly the base answer: no replayed, no field.
    expect(Object.keys(answer).sort()).toEqual(['message', 'requestId', 'teamPath', 'type'])
    expect(answer.requestId).toBe([first, second][index]!.requestId)
  }
  expect(answers[0]!.message!.id).not.toBe(answers[1]!.message!.id)
  const rows = f.rows()
  expect(rows.messages).toHaveLength(2)
  expect(rows.commands).toEqual([])
})

// @covers: team-command-feedback › A keyed team message send replays › A failed announcement still answers the message
test('S9: a committed send whose announcement rejects answers M without an error, and a resend replays M', async () => {
  exercise('S9')
  const client = f.connect()
  f.announce.reject = true
  const request = keyed()
  await client.handle(request)
  const result = resultOf(client.results(), request)
  expect(f.announce.calls).toBe(1)
  expect(result.error).toBeUndefined()
  expect(result.message!.id).toBeDefined()
  expect(result.message).toEqual(f.store.get(result.message!.id)!)
  expect(client.frames.some(frame => frame.type === 'error')).toBe(false)
  const before = f.rows()
  expect(before.messages.map(message => message.id)).toEqual([result.message!.id])
  expect(before.commands.map(command => command.message_id)).toEqual([result.message!.id])
  const resend = keyed()
  await client.handle(resend)
  const replay = resultOf(client.results(), resend)
  expect(replay.replayed).toBe(true)
  expect(replay.message!.id).toBe(result.message!.id)
  // The replay announces nothing again.
  expect(f.announce.calls).toBe(1)
  expect(f.rows()).toEqual(before)
})

// @covers: team-command-feedback › A keyed team message send replays › A drifting concurrent send is refused
test('S10: two keyed sends with different bodies parked at their awaits write one message; the later is refused naming body', async () => {
  exercise('S10')
  for (const order of [[0, 1], [1, 0]] as Array<[number, number]>) {
    const command = `cmd-${order.join('')}`
    const rowsBefore = f.rows().messages.length
    const answers = await interleaved(keyed({ commandId: command, body: 'p' }), keyed({ commandId: command, body: 'p2' }), order)
    const winner = answers[order[0]]!
    const loser = answers[order[1]]!
    expect(winner.error).toBeUndefined()
    expect(winner.message!.body).toBe(order[0] === 0 ? 'p' : 'p2')
    expect(loser.message).toBeUndefined()
    expect(loser.error).toBe(`Command ${command} was already used with a different body`)
    expect(loser.field).toBe('body')
    const rows = f.rows()
    expect(rows.messages).toHaveLength(rowsBefore + 1)
    expect(rows.commands.filter(entry => entry.command_id === command).map(entry => entry.message_id)).toEqual([winner.message!.id])
  }
})

// @covers: team-command-feedback › A keyed team message send replays › A failed ledger write leaves no trace
test('S11: a ledger insert that throws in the commit transaction rolls the message back, and nothing is announced or pushed', async () => {
  exercise('S11')
  const task = f.tasks.create({ teamId: f.team.teamId, title: 'Parser', direction: 'd', creator: { kind: 'human', sessionId: null } })
  const watcher = f.connect()
  await watcher.handle({ type: 'team-messages-open', teamPath: f.project })
  expect(watcher.frames.map(frame => frame.type)).toEqual(['team-messages-snapshot'])
  const enqueued: string[] = []
  const changed: string[] = []
  const releaseEnqueued = f.store.subscribeEnqueued(message => enqueued.push(message.id))
  const releaseChanged = f.store.subscribe((_team, message) => changed.push(message?.id ?? '?'))
  // The failure is raised only once the tentative message carries its
  // affinity task, so it fires after enqueue's nested transaction wrote it.
  f.db.exec(`CREATE TRIGGER fail_ledger BEFORE INSERT ON team_message_commands
    WHEN (SELECT affinity_task FROM team_messages WHERE id = NEW.message_id) IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'injected ledger failure'); END`)
  const before = f.rows()
  const client = f.connect()
  // A group with task affinity: enqueue opens its own nested transaction.
  const request = keyed({ to: { kind: 'group', id: 'owners' }, taskId: task.id })
  await client.handle(request)
  const result = resultOf(client.results(), request)
  expect(result.message).toBeUndefined()
  expect(result.error).toContain('injected ledger failure')
  expect(f.rows()).toEqual(before)
  expect(watcher.frames.map(frame => frame.type)).toEqual(['team-messages-snapshot'])
  expect(enqueued).toEqual([])
  expect(changed).toEqual([])
  expect(f.announce.calls).toBe(0)
  // The control: without the injected failure the same send takes enqueue's
  // nested path (its affinity column is written) and is announced once.
  f.db.exec('DROP TRIGGER fail_ledger')
  const resend = keyed({ to: { kind: 'group', id: 'owners' }, taskId: task.id })
  await client.handle(resend)
  const accepted = resultOf(client.results(), resend).message!
  expect(f.rows().messages.map(message => [message.id, message.affinity_task])).toEqual([[accepted.id, task.id]])
  expect(enqueued).toEqual([accepted.id])
  expect(watcher.frames.filter(frame => frame.type === 'team-messages')).toHaveLength(1)
  expect(f.announce.calls).toBe(1)
  releaseEnqueued(); releaseChanged()
})

// @covers: team-command-feedback › A keyed team message send replays › A resend after a lost frame sends once
test('S12: a first frame dropped before dispatch leaves no row, and the resend on a second connection is accepted without replayed', async () => {
  exercise('S12')
  const first = f.connect()
  first.close()
  expect(f.rows()).toEqual({ messages: [], events: [], commands: [] })
  const second = f.connect()
  const resend = keyed()
  await second.handle(resend)
  const result = resultOf(second.results(), resend)
  expect(result.error).toBeUndefined()
  expect(result.replayed).toBeUndefined()
  const rows = f.rows()
  expect(rows.messages.map(message => message.id)).toEqual([result.message!.id])
  expect(rows.commands.map(command => command.message_id)).toEqual([result.message!.id])
})

// @covers: team-command-feedback › A keyed team message send replays › A resend after a lost result replays
test('S13: a send committed after its connection closed loses its result, and the resend on a second connection replays M', async () => {
  exercise('S13')
  const gate = f.holdPrepares()
  const first = f.connect()
  const pending = first.handle(keyed())
  await gate.parked(1)
  first.close()
  gate.release(0)
  await pending
  // The result went to the closed connection.
  expect(first.results()).toEqual([])
  const committed = f.rows()
  expect(committed.messages).toHaveLength(1)
  const second = f.connect()
  const resend = keyed()
  await second.handle(resend)
  const result = resultOf(second.results(), resend)
  expect(result.replayed).toBe(true)
  expect(result.message!.id).toBe(committed.messages[0]!.id as string)
  expect(f.rows()).toEqual(committed)
})

// Runs last in file order: every row of table S was exercised by exactly one test above.
test('table S: every row has run exactly once', () => {
  expect([...ran].sort()).toEqual(S.map(entry => entry.id).sort())
})
