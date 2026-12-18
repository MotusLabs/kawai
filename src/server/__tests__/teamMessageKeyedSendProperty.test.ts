// Property P-S (team-pending-feedback I2/I1, task 2.3): for any interleaving
// of keyed sends, the number of messages written equals the number of
// distinct command ids first committed; every replay answers its first
// message id, and no payload drift writes. Each case draws, from one seeded
// stream (seed 0x5e4d, case index mixed in), 1–4 command ids, 1–3 payloads,
// a session recipient that toggles between unknown and known, announcements
// that reject at random, and pairs of sends parked at their awaits and
// resumed in either order. The cases run through the real ChatConnections,
// MessageConnections, TeamMailbox, MailboxStore and MessageFeed over a fresh
// database (helpers/keyedSendFixture.ts), and a model predicts every answer
// and every team_messages, team_message_events and team_message_commands
// row; the snapshot is compared whole after each case.
import { expect, test } from 'bun:test'
import type { ClientMessage } from '../../shared/types'
import { keyedSendFixture, type Client, type KeyedSendFixture, type SendResult } from './helpers/keyedSendFixture'
import { propertyCases } from './helpers/propertyCases'

const SEED = 0x5e4d
const CASES = 200

/** mulberry32: a small seeded generator, so a case reproduces from its index. */
function generator(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p }
}

type Send = Extract<ClientMessage, { type: 'team-message-send' }>
type Step =
  | { kind: 'toggle' }
  | { kind: 'send'; command: number; payload: number; reject: boolean }
  | { kind: 'pair'; sends: Array<{ command: number; payload: number }>; reject: boolean; order: [number, number] }

interface Case { commands: number; payloads: number; known: boolean; steps: Step[] }

function draw(index: number): Case {
  const random = generator(SEED ^ Math.imul(index + 1, 0x9e3779b1))
  const commands = 1 + random.int(4)
  const payloads = 1 + random.int(3)
  const steps: Step[] = []
  const length = 2 + random.int(9)
  for (let i = 0; i < length; i += 1) {
    const pick = random.int(10)
    const one = () => ({ command: random.int(commands), payload: random.int(payloads) })
    if (pick < 2) steps.push({ kind: 'toggle' })
    else if (pick < 6) steps.push({ kind: 'send', ...one(), reject: random.chance(0.3) })
    else steps.push({ kind: 'pair', sends: [one(), one()], reject: random.chance(0.3), order: random.chance(0.5) ? [0, 1] : [1, 0] })
  }
  return { commands, payloads, known: random.chance(0.5), steps }
}

/** What the model says one send answers. */
type Expected =
  | { kind: 'commit' }
  | { kind: 'replay'; messageId: string }
  | { kind: 'drift' }
  | { kind: 'refused' }

interface Model {
  known: boolean
  ledger: Map<string, { body: string; messageId: string }>
}

const commandId = (command: number) => `cmd-${command}`
const bodyOf = (payload: number) => `payload ${payload}`

/** The model's answer for a send that reaches the lookup now (step 1 or the step 3 re-check). */
function recorded(model: Model, command: string, body: string): Expected | null {
  const entry = model.ledger.get(command)
  if (!entry) return null
  return entry.body === body ? { kind: 'replay', messageId: entry.messageId } : { kind: 'drift' }
}

function check(answer: SendResult, expected: Expected, model: Model, command: string, body: string) {
  switch (expected.kind) {
    case 'replay':
      expect(answer.error).toBeUndefined()
      expect(answer.replayed).toBe(true)
      expect(answer.message!.id).toBe(expected.messageId)
      return
    case 'drift':
      expect(answer.message).toBeUndefined()
      expect(answer.field).toBe('body')
      expect(answer.error).toBe(`Command ${command} was already used with a different body`)
      return
    case 'refused':
      expect(answer.message).toBeUndefined()
      expect(answer.error).toBe('Unknown recipient session: dev')
      return
    case 'commit':
      expect(answer.error).toBeUndefined()
      expect(answer.replayed).toBeUndefined()
      expect(answer.message!.body).toBe(body)
      model.ledger.set(command, { body, messageId: answer.message!.id })
  }
}

const answered = (client: Client, request: Send) => client.results().some(result => result.requestId === request.requestId)

/** Spin the event loop until `done()` holds; a send that never settles fails the case. */
async function until(done: () => boolean) {
  for (let spin = 0; spin < 1000; spin += 1) {
    if (done()) return
    await new Promise(resolve => setTimeout(resolve, 0))
  }
  throw new Error('sends neither answered nor parked')
}

async function runCase(f: KeyedSendFixture, drawn: Case) {
  const model: Model = { known: drawn.known, ledger: new Map() }
  f.setRecipient(model.known)
  const client = f.connect()
  let requests = 0
  const keyed = (command: number, payload: number): Send => ({
    type: 'team-message-send', teamPath: f.project, requestId: `req-${++requests}`,
    commandId: commandId(command), to: { kind: 'session', id: 'dev' }, body: bodyOf(payload),
  })
  const answerOf = (request: Send) => {
    const found = client.results().filter(result => result.requestId === request.requestId)
    expect(found).toHaveLength(1)
    return found[0]!
  }
  for (const step of drawn.steps) {
    if (step.kind === 'toggle') {
      model.known = !model.known
      f.setRecipient(model.known)
      continue
    }
    if (step.kind === 'send') {
      f.announce.reject = step.reject
      const request = keyed(step.command, step.payload)
      const expected = recorded(model, request.commandId!, request.body) ?? (model.known ? { kind: 'commit' } : { kind: 'refused' })
      await client.handle(request)
      check(answerOf(request), expected as Expected, model, request.commandId!, request.body)
      continue
    }
    f.announce.reject = step.reject
    const gate = f.holdPrepares()
    const pair = step.sends.map(send => keyed(send.command, send.payload))
    // Step 1 for both happens before either commits.
    const early = pair.map(request => recorded(model, request.commandId!, request.body) ?? (model.known ? null : { kind: 'refused' } as Expected))
    const done = pair.map(request => client.handle(request))
    // Each send either answers at once (step 1, or a refusal in step 2) or parks after its checks.
    await until(() => pair.filter(request => answered(client, request)).length + gate.count() === pair.length)
    const parkedRequests = pair.filter((_, index) => early[index] === null)
    expect(gate.count()).toBe(parkedRequests.length)
    for (const [index, request] of pair.entries()) {
      if (early[index]) check(answerOf(request), early[index]!, model, request.commandId!, request.body)
    }
    // Resume the parked sends in the drawn order of arrival; each re-checks
    // at its resume, and the send that answers next is the one resumed.
    const order = parkedRequests.length === 2 ? step.order : parkedRequests.length === 1 ? [0] : []
    for (const position of order) {
      const pending = parkedRequests.filter(request => !answered(client, request))
      gate.release(position)
      await until(() => pending.some(request => answered(client, request)))
      const request = pending.find(candidate => answered(client, candidate))!
      const expected = recorded(model, request.commandId!, request.body) ?? { kind: 'commit' as const }
      check(answerOf(request), expected, model, request.commandId!, request.body)
    }
    await Promise.all(done)
    gate.free()
  }
  // The whole snapshot: one message per committed command id, its one `sent`
  // event, and one ledger row naming it; nothing else in any table.
  const rows = f.rows()
  const committed = [...model.ledger.entries()]
  expect(rows.messages.map(message => message.id).sort()).toEqual(committed.map(([, entry]) => entry.messageId).sort())
  for (const message of rows.messages) {
    const entry = committed.find(([, value]) => value.messageId === message.id)!
    expect(message).toMatchObject({ team_id: f.team.teamId, to_kind: 'session', to_id: 'dev', body: entry[1].body, from_kind: 'human' })
  }
  expect(rows.events.map(event => [event.message_id, event.kind]).sort()).toEqual(committed.map(([, entry]) => [entry.messageId, 'sent']).sort())
  expect(rows.commands.map(row => [row.team_id, row.command_id, row.message_id, JSON.parse(String(row.payload)).body]).sort()).toEqual(
    committed.map(([command, entry]) => [f.team.teamId, command, entry.messageId, entry.body]).sort())
}

test('P-S: for any interleaving of keyed sends, one message per first-committed command id, replays answer it and drift writes nothing (seed 0x5e4d, 200 declared cases)', async () => {
  for (let index = 0; index < propertyCases(CASES); index += 1) {
    const f = await keyedSendFixture({ memory: true })
    try {
      await runCase(f, draw(index))
    } catch (error) {
      throw new Error(`P-S case ${index} (seed 0x5e4d): ${JSON.stringify(draw(index))}\n${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    } finally {
      f.close()
    }
  }
}, 120_000)
