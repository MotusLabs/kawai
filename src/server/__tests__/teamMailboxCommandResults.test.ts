// design.md table M (the mailbox command handler with a request id) and rows
// H6-H7 (team-pending-feedback D2, D3), one test per row over a shared table,
// through the real MailboxConnections inside ChatConnections. A keyed command
// answers exactly one correlated result to its sender and no untagged
// `error`; rows M8 and H7 pin the frames a sender without the id keeps (I1).
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import { ChatConnections } from '../chat/ChatConnections'
import { MailboxStore } from '../team/mailboxStore'
import { schemaDb } from './schemaDb'

const KNOWN = '/repo'
const UNKNOWN = '/elsewhere'
const R = 'req-1'
const STALE = 'Message state changed; this action is no longer available'
const NOT_OURS = 'Message does not belong to this team'
const ACTIONS = ['cancel', 'retry', 'discard'] as const
type Action = (typeof ACTIONS)[number]
type Result = Extract<ServerMessage, { type: 'team-mailbox-result' }>
type Outcome = { ok: true } | { ok: false; error: string }

let db: Database
let store: MailboxStore
let connections: ChatConnections
let messages: ServerMessage[]
/** What a second client with the same Delivery view receives. */
let others: ServerMessage[]
/** `messages.length` when the dispatcher was last asked for a pass. */
let notifiedAt: number
let handOffs: Array<{ messageId: string; target: { kind: string; id: string } }>
const sender = { send: (message: ServerMessage) => messages.push(message) }
const other = { send: (message: ServerMessage) => others.push(message) }

beforeEach(() => {
  messages = []; others = []; notifiedAt = -1; handOffs = []
  db = schemaDb(':memory:')
  // `dev` exists and `gone` does not, so mail addressed to `gone` cannot be retried.
  store = new MailboxStore(db, { recipientExists: id => id === 'dev' })
  const manager = {
    has: (id: string) => id === 'dev',
    whenRestored: () => Promise.resolve(),
    teams: { teamOf: () => ({ teamId: 'team' }), catalogForTeam: () => ({ groups: new Map([['devs', {}]]) }) },
    teamScopes: { resolve: async (teamPath: string) => teamPath === KNOWN ? { teamId: 'team', groupsRoot: KNOWN } : undefined },
    mailbox: { store },
    dispatcher: { notify: () => { notifiedAt = messages.length } },
    routingState: () => ({ rules: null, decisions: [] }),
    teamRoster: () => [],
    waitingFor: () => ({}),
    handOff: (messageId: string, target: { kind: string; id: string }) => {
      handOffs.push({ messageId, target })
      if (store.get(messageId)?.state !== 'parked') throw new Error('Only parked work can be handed off')
      return { id: `forwarded-${handOffs.length}` }
    },
  } as unknown as ChatSessionManager
  connections = new ChatConnections(manager)
  // The store's own publication: a snapshot that can reach the socket before
  // a result the handler sends later (M9).
  store.subscribe((team, message) => connections.publishMailbox(team, message))
})
afterEach(() => db.close())

const command = (action: Action, messageId: string, requestId?: string, teamPath = KNOWN): ClientMessage =>
  ({ type: `team-mailbox-${action}` as const, teamPath, messageId, ...(requestId === undefined ? {} : { requestId }) })
const handOff = (messageId: string, target: { kind: 'group' | 'session'; id: string }, requestId?: string, teamPath = KNOWN): ClientMessage =>
  ({ type: 'team-mailbox-hand-off', teamPath, messageId, target, ...(requestId === undefined ? {} : { requestId }) })
const run = (message: ClientMessage) => connections.handle(sender, message)
/** Both clients open Delivery for the known team. */
const open = async () => {
  await run({ type: 'team-mailbox-open', teamPath: KNOWN })
  await connections.handle(other, { type: 'team-mailbox-open', teamPath: KNOWN })
}
/** A queued message of the team, for the `devs` group. */
const queued = (teamId = 'team') => store.enqueue({ teamId, fromSession: 'lead', fromGroup: null, toKind: 'group', toId: 'devs', originPath: KNOWN, body: 'Work' })
/** A dead letter addressed to a session that no longer exists. */
const toGone = () => {
  const dead = store.enqueue({ teamId: 'team', fromSession: 'lead', fromGroup: null, toKind: 'session', toId: 'gone', originPath: KNOWN, body: 'Work' })
  store.deadLetter(dead.id, 'undelivered')
  return dead
}
/** Parked work and the resume message that will wake it. */
const parkedWork = () => {
  const work = queued(); store.claim(work.id, 'dev'); store.markPushed(work.id); store.markDelivered(work.id)
  const resume = store.enqueue({ teamId: 'team', toKind: 'session', toId: 'dev', fromSession: 'dev', fromGroup: null, originPath: KNOWN, body: 'resume', deliverAt: '2099-01-01T00:00:00.000Z' })
  store.park(work.id, '2099-01-01T00:00:00.000Z', resume.id)
  return { work, resume }
}
const frames = <T extends ServerMessage['type']>(type: T) => messages.filter((frame): frame is Extract<ServerMessage, { type: T }> => frame.type === type)
const results = () => frames('team-mailbox-result')
const errors = () => frames('error')
const snapshots = () => frames('team-mailbox-snapshot')
/** The result a keyed command's sender expects. */
const answer = (messageId: string, action: Action, outcome: Outcome, teamPath = KNOWN): Result =>
  ({ type: 'team-mailbox-result', teamPath, requestId: R, messageId, action, ...outcome })

/**
 * One keyed command as the sender sees it (M9): the result, then the snapshot
 * the handler itself publishes, and before them nothing but snapshots the
 * store's own publication sent. The other client gets those snapshots and
 * never the result.
 */
const sentInOrder = async (message: ClientMessage, expected: Result, storePublishes: boolean) => {
  const from = messages.length, otherFrom = others.length
  await run(message)
  // The result was sent before the handler asked for a dispatch: it is the
  // last frame before that point, and its own snapshot follows it.
  const at = notifiedAt - 1
  expect(messages.slice(at)).toEqual([expected, expect.objectContaining({ type: 'team-mailbox-snapshot', teamPath: KNOWN, teamId: 'team' })])
  const preceding = messages.slice(from, at)
  expect(preceding.every(frame => frame.type === 'team-mailbox-snapshot')).toBe(true)
  expect(preceding.length > 0).toBe(storePublishes)
  expect(others.slice(otherFrom).map(frame => frame.type)).toEqual(preceding.concat(messages.slice(at + 1)).map(frame => frame.type))
}

interface Row {
  readonly id: string
  /** Table M's columns, verbatim. */
  readonly team: string
  readonly message: string
  readonly outcome: string
  readonly answer: string
  /** Drives the row and asserts its "Answer to sender". */
  readonly run: () => Promise<void>
}

/** design.md table M, the mailbox command handler with `requestId` R, verbatim. */
const TABLE_M: readonly Row[] = [
  {
    id: 'M1', team: 'known', message: 'own', outcome: 'cancel succeeds',
    answer: '`team-mailbox-result` R `cancel` `ok: true`; the subscribed Delivery snapshot omits M; a Threads view may still show M\'s row, with no actions',
    async run() {
      await open()
      const mail = queued()
      await run(command('cancel', mail.id, R))
      expect(results()).toEqual([answer(mail.id, 'cancel', { ok: true })])
      expect(errors()).toEqual([])
      expect(store.get(mail.id)?.state).toBe('cancelled')
      // The next Delivery snapshot after the result omits M, as does the last.
      expect(messages[messages.indexOf(results()[0]!) + 1]).toMatchObject({ type: 'team-mailbox-snapshot', messages: [] })
      expect(snapshots().at(-1)?.messages).toEqual([])
    },
  },
  {
    id: 'M2', team: 'known', message: 'own', outcome: 'cancel refused',
    answer: 'R `ok: false`, `cancelRefusalText` or the stale text; no `error` frame',
    async run() {
      await open()
      // The stale text: the work was unparked a moment before the cancel.
      const unparked = parkedWork(); store.unpark(unparked.work.id)
      // `cancelRefusalText`: the linked resume of parked work.
      const linked = parkedWork()
      await run(command('cancel', unparked.work.id, R))
      await run(command('cancel', linked.resume.id, R))
      expect(results()).toEqual([
        answer(unparked.work.id, 'cancel', { ok: false, error: STALE }),
        answer(linked.resume.id, 'cancel', {
          ok: false,
          error: `This is the resume message of parked work ${linked.work.id}. Cancel the parked message ${linked.work.id} instead; it cancels the resume with it.`,
        }),
      ])
      expect(errors()).toEqual([])
      expect(store.get(unparked.work.id)?.state).toBe('delivered')
      expect(store.get(linked.resume.id)?.state).toBe('queued')
    },
  },
  {
    id: 'M3', team: 'known', message: 'own', outcome: 'retry refused, killed recipient',
    answer: 'R `ok: false`, "Cannot retry: the recipient session no longer exists"',
    async run() {
      await open()
      const dead = toGone()
      await run(command('retry', dead.id, R))
      expect(results()).toEqual([answer(dead.id, 'retry', { ok: false, error: 'Cannot retry: the recipient session no longer exists' })])
      expect(errors()).toEqual([])
      expect(store.get(dead.id)).toMatchObject({ state: 'dead', reason: 'killed-recipient' })
    },
  },
  {
    id: 'M4', team: 'known', message: 'own', outcome: 'discard on a queued message',
    answer: 'R `ok: false`, stale text',
    async run() {
      await open()
      const mail = queued()
      await run(command('discard', mail.id, R))
      expect(results()).toEqual([answer(mail.id, 'discard', { ok: false, error: STALE })])
      expect(errors()).toEqual([])
      expect(store.get(mail.id)?.state).toBe('queued')
    },
  },
  {
    id: 'M5', team: 'known', message: 'foreign or unknown', outcome: '—',
    answer: 'R `ok: false`, "Message does not belong to this team"; nothing changes',
    async run() {
      await open()
      const foreign = queued('other')
      const events = store.eventsFor(foreign.id).length
      for (const messageId of [foreign.id, 'missing']) {
        for (const action of ACTIONS) {
          const from = messages.length
          await run(command(action, messageId, R))
          expect(messages.slice(from)).toEqual([answer(messageId, action, { ok: false, error: NOT_OURS })])
        }
      }
      expect(errors()).toEqual([])
      // Nothing changes: the foreign row and its history, the dispatch, the views.
      expect(store.get(foreign.id)).toMatchObject({ teamId: 'other', state: 'queued' })
      expect(store.eventsFor(foreign.id)).toHaveLength(events)
      expect(snapshots()).toHaveLength(1)
      expect(others).toHaveLength(1)
    },
  },
  {
    id: 'M6', team: 'unknown', message: '*', outcome: '—',
    answer: 'R `ok: false`, the `unknownTeamError` text',
    async run() {
      const mail = queued()
      for (const action of ACTIONS) {
        await run(command(action, mail.id, R, UNKNOWN))
        expect(results().at(-1)).toEqual(answer(mail.id, action, { ok: false, error: 'unknown-team: /elsewhere' }, UNKNOWN))
      }
      // A keyed hand-off names its own result frame instead (D3).
      await run(handOff(mail.id, { kind: 'group', id: 'devs' }, R, UNKNOWN))
      expect(frames('team-mailbox-hand-off-result')).toEqual([
        { type: 'team-mailbox-hand-off-result', teamPath: UNKNOWN, messageId: mail.id, requestId: R, ok: false, error: 'unknown-team: /elsewhere' },
      ])
      expect(results()).toHaveLength(ACTIONS.length)
      expect(errors()).toEqual([])
      expect(messages).toHaveLength(ACTIONS.length + 1)
      expect(store.get(mail.id)?.state).toBe('queued')
      expect(handOffs).toEqual([])
      expect(notifiedAt).toBe(-1)
    },
  },
  {
    id: 'M7', team: 'known', message: 'own', outcome: 'retry and discard succeed',
    answer: 'R `ok: true` with the matching `action`',
    async run() {
      await open()
      const dead = queued(); store.deadLetter(dead.id, 'undelivered')
      await run(command('retry', dead.id, R))
      expect(store.get(dead.id)).toMatchObject({ state: 'queued', reason: null })
      store.deadLetter(dead.id, 'undelivered')
      await run(command('discard', dead.id, R))
      expect(results()).toEqual([answer(dead.id, 'retry', { ok: true }), answer(dead.id, 'discard', { ok: true })])
      expect(errors()).toEqual([])
      expect(store.get(dead.id)?.state).toBe('discarded')
    },
  },
  {
    id: 'M8', team: '*', message: '*', outcome: 'no `requestId`',
    answer: 'as e6ee19f3: an `error` frame on refusal, nothing on success',
    async run() {
      // An unknown team, then every success and every refusal of the three commands.
      await run(command('cancel', queued().id, undefined, UNKNOWN))
      await open()
      await run(command('cancel', queued().id))
      const retried = queued(); store.deadLetter(retried.id, 'undelivered')
      await run(command('retry', retried.id))
      store.deadLetter(retried.id, 'undelivered')
      await run(command('discard', retried.id))
      const unparked = parkedWork(); store.unpark(unparked.work.id)
      await run(command('cancel', unparked.work.id))
      await run(command('retry', toGone().id))
      await run(command('discard', queued().id))
      await run(command('cancel', queued('other').id))
      expect(errors().map(frame => frame.message)).toEqual([
        'unknown-team: /elsewhere', STALE, 'Cannot retry: the recipient session no longer exists', STALE, NOT_OURS,
      ])
      expect(results()).toEqual([])
      // No frame of the legacy path carries a request id.
      expect(messages.filter(frame => 'requestId' in frame)).toEqual([])
      expect(store.get(retried.id)?.state).toBe('discarded')
      expect(store.get(unparked.work.id)?.state).toBe('delivered')
    },
  },
  {
    id: 'M9', team: 'known', message: 'own', outcome: '*',
    answer: 'on the sending connection, the result frame precedes the snapshot the handler itself publishes; a snapshot or push from an independent store-driven publication may precede the result',
    async run() {
      await open()
      // Each action, with the store publishing while it runs and with it not.
      const cancelled = queued()
      await sentInOrder(command('cancel', cancelled.id, R), answer(cancelled.id, 'cancel', { ok: true }), true)
      const gone = toGone()
      await sentInOrder(command('retry', gone.id, R), answer(gone.id, 'retry', { ok: false, error: 'Cannot retry: the recipient session no longer exists' }), true)
      const stillQueued = queued()
      await sentInOrder(command('discard', stillQueued.id, R), answer(stillQueued.id, 'discard', { ok: false, error: STALE }), false)
      expect(errors()).toEqual([])
    },
  },
]

const row = (id: string): Row => TABLE_M.find(row => row.id === id)!

// One test per table row, titled by its id and outcome so a coverage map can cite it.
// @covers: team-command-feedback › Mailbox commands answer with a correlated result › A cancel succeeds
test('M1: a keyed cancel succeeds', () => row('M1').run())
test('M2: a keyed cancel is refused', () => row('M2').run())
test('M3: a keyed retry is refused for a killed recipient', () => row('M3').run())
test('M4: a keyed discard on a queued message is refused', () => row('M4').run())
// @covers: team-command-feedback › Mailbox commands answer with a correlated result › A foreign message is refused
test('M5: a keyed command for a foreign or unknown message is refused', () => row('M5').run())
test('M6: a keyed command for an unknown team is refused', () => row('M6').run())
test('M7: a keyed retry and a keyed discard succeed', () => row('M7').run())
// @covers: team-command-feedback › Senders without the new ids keep today's answers › A legacy mailbox refusal
test('M8: a command without a request id answers as at the base', () => row('M8').run())
test('M9: the result precedes the snapshot the handler publishes', () => row('M9').run())

// The spec's retry refusal, which table M leaves to the killed recipient.
// @covers: team-command-feedback › Mailbox commands answer with a correlated result › A retry is refused
test('a keyed retry for a message that is no longer dead or uncertain is refused', async () => {
  await open()
  const mail = queued()
  await run(command('retry', mail.id, R))
  expect(results()).toEqual([answer(mail.id, 'retry', { ok: false, error: STALE })])
  expect(errors()).toEqual([])
  expect(store.get(mail.id)?.state).toBe('queued')
})

/**
 * Every outcome of a hand-off, in order: an unknown team, a foreign message,
 * an unknown group, an unknown session, work that is not parked, parked work.
 */
const handOffOutcomes = async (requestId?: string) => {
  const unknownTeam = queued().id
  await run(handOff(unknownTeam, { kind: 'group', id: 'devs' }, requestId, UNKNOWN))
  await open()
  const foreign = queued('other').id
  await run(handOff(foreign, { kind: 'group', id: 'devs' }, requestId))
  const work = queued().id
  await run(handOff(work, { kind: 'group', id: 'nope' }, requestId))
  await run(handOff(work, { kind: 'session', id: 'stranger' }, requestId))
  await run(handOff(work, { kind: 'group', id: 'devs' }, requestId))
  const parked = parkedWork().work.id
  await run(handOff(parked, { kind: 'group', id: 'devs' }, requestId))
  // Only the two valid targets reach the manager, with the request's ids.
  expect(handOffs).toEqual([
    { messageId: work, target: { kind: 'group', id: 'devs' } },
    { messageId: parked, target: { kind: 'group', id: 'devs' } },
  ])
  return { unknownTeam, foreign, work, parked }
}

// The server half of the scenario: the form's reading belongs to the client slice.
// @covers: team-command-feedback › Hand off echoes its request and keeps an earlier success › A hand-off success shows inline
test('H6: a keyed hand-off echoes its request id on every outcome', async () => {
  const ids = await handOffOutcomes(R)
  expect(frames('team-mailbox-hand-off-result')).toEqual([
    { type: 'team-mailbox-hand-off-result', teamPath: UNKNOWN, messageId: ids.unknownTeam, requestId: R, ok: false, error: 'unknown-team: /elsewhere' },
    { type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId: ids.foreign, requestId: R, ok: false, error: NOT_OURS },
    { type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId: ids.work, requestId: R, ok: false, error: 'Unknown group in this team: nope' },
    { type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId: ids.work, requestId: R, ok: false, error: 'Unknown session in this team: stranger' },
    { type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId: ids.work, requestId: R, ok: false, error: 'Only parked work can be handed off' },
    { type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId: ids.parked, requestId: R, ok: true, forwardedId: 'forwarded-2' },
  ])
  expect(errors()).toEqual([])
})

test('H7: a hand-off without a request id answers with the frame of the base', async () => {
  const ids = await handOffOutcomes()
  // The two early refusals are untagged errors, exactly as before.
  expect(errors().map(frame => frame.message)).toEqual(['unknown-team: /elsewhere', NOT_OURS])
  // Today's frames: no request id key at all, not even an undefined one.
  expect(frames('team-mailbox-hand-off-result').map(frame => 'requestId' in frame)).toEqual([false, false, false, false])
  expect(frames('team-mailbox-hand-off-result').at(-1)).toStrictEqual({
    type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId: ids.parked, ok: true, forwardedId: 'forwarded-2',
  })
  expect(frames('team-mailbox-hand-off-result').flatMap(frame => frame.ok ? [] : [frame.error])).toEqual([
    'Unknown group in this team: nope', 'Unknown session in this team: stranger', 'Only parked work can be handed off',
  ])
})

test('a keyed command whose action throws is refused once, and the throw still reaches the caller', async () => {
  await open()
  const mail = queued()
  const shown = snapshots().length
  const action = spyOn(store, 'cancelResult').mockImplementation(() => { throw new Error('database is locked') })
  try {
    await expect(run(command('cancel', mail.id, R))).rejects.toThrow('database is locked')
    expect(results()).toEqual([answer(mail.id, 'cancel', { ok: false, error: 'database is locked' })])
    expect(errors()).toEqual([])
    // The action did not run to its end: no dispatch and no snapshot follow.
    expect(notifiedAt).toBe(-1)
    expect(snapshots()).toHaveLength(shown)
  } finally { action.mockRestore() }
})

test('a command without a request id still throws from its action unanswered', async () => {
  await open()
  const mail = queued()
  const shown = snapshots().length
  const action = spyOn(store, 'cancelResult').mockImplementation(() => { throw new Error('database is locked') })
  try {
    await expect(run(command('cancel', mail.id))).rejects.toThrow('database is locked')
    expect(messages.filter(frame => frame.type === 'error' || frame.type === 'team-mailbox-result')).toEqual([])
    expect(snapshots()).toHaveLength(shown)
  } finally { action.mockRestore() }
})

// Checkpoint 1 advice: the row lookup runs before the action and can fail as it can.
test('a throwing row lookup refuses a keyed command once and leaves an unkeyed one unanswered, and the throw still reaches the caller', async () => {
  await open()
  const mail = queued()
  const shown = snapshots().length
  const lookup = spyOn(store, 'get').mockImplementation(() => { throw new Error('database is locked') })
  const LOCKED = 'database is locked'
  const commands = [
    command('cancel', mail.id, R), command('retry', mail.id, R), command('discard', mail.id, R),
    handOff(mail.id, { kind: 'group', id: 'devs' }, R),
  ]
  const answers: ServerMessage[] = [
    answer(mail.id, 'cancel', { ok: false, error: LOCKED }),
    answer(mail.id, 'retry', { ok: false, error: LOCKED }),
    answer(mail.id, 'discard', { ok: false, error: LOCKED }),
    { type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId: mail.id, requestId: R, ok: false, error: LOCKED },
  ]
  const from = messages.length
  try {
    // Keyed: each of the four commands is answered with the thrown message, and nothing follows the answer.
    for (const [at, message] of commands.entries()) {
      await expect(run(message)).rejects.toThrow(LOCKED)
      expect(messages.slice(from)).toEqual(answers.slice(0, at + 1))
    }
    // Unkeyed: answered by nothing, as at the base.
    for (const message of [command('cancel', mail.id), handOff(mail.id, { kind: 'group', id: 'devs' })]) {
      await expect(run(message)).rejects.toThrow(LOCKED)
    }
    expect(messages.slice(from)).toStrictEqual(answers)
    // No dispatch pass and no snapshot of this handler followed any of them.
    expect(notifiedAt).toBe(-1)
    expect(snapshots()).toHaveLength(shown)
  } finally { lookup.mockRestore() }
  // Nothing ran: the message is as it was.
  expect(store.get(mail.id)?.state).toBe('queued')
})

test('a request id that is an empty string or not a string keeps the untagged answers', async () => {
  await open()
  const mail = queued()
  for (const requestId of ['', null, 42]) {
    await run({ type: 'team-mailbox-discard', teamPath: KNOWN, messageId: mail.id, requestId } as unknown as ClientMessage)
  }
  expect(errors().map(frame => frame.message)).toEqual([STALE, STALE, STALE])
  expect(results()).toEqual([])
  await run({ type: 'team-mailbox-hand-off', teamPath: KNOWN, messageId: mail.id, requestId: '', target: { kind: 'group', id: 'nope' } } as unknown as ClientMessage)
  expect(messages.at(-1)).toStrictEqual({
    type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId: mail.id, ok: false, error: 'Unknown group in this team: nope',
  })
})
/** I1 with Delivery views open (review finding F1): a command or a hand-off
 * without a request id answers frame for frame and in order as at the base:
 * before the answer only snapshots the store's own publication sent, then the
 * answer, then the snapshot this handler publishes to every open view, when it
 * does not return before that. */
const snapshotFrame = () => expect.objectContaining({ type: 'team-mailbox-snapshot', teamPath: KNOWN, teamId: 'team' })
const error = (message: string): ServerMessage => ({ type: 'error', message })
const handOffFrame = (messageId: string, outcome: { ok: true; forwardedId: string } | { ok: false; error: string }): ServerMessage =>
  ({ type: 'team-mailbox-hand-off-result', teamPath: KNOWN, messageId, ...outcome })
const deadLetter = () => { const mail = queued(); store.deadLetter(mail.id, 'undelivered'); return mail.id }
const legacyAnswer = async (label: string, message: ClientMessage, frame: ServerMessage | null, snapshot: boolean) => {
  const from = messages.length, otherFrom = others.length
  await run(message)
  const sent = messages.slice(from), tail = snapshot ? (frame === null ? 1 : 2) : 1
  expect(sent.slice(0, -tail).every(item => item.type === 'team-mailbox-snapshot'), label).toBe(true)
  expect(sent.slice(-tail), label).toStrictEqual(frame === null ? [snapshotFrame()] : snapshot ? [frame, snapshotFrame()] : [frame])
  // The other view gets the same frames without the answer; a command asks for its dispatch right before the snapshot, a hand-off publishes without asking.
  expect(others.slice(otherFrom).map(item => item.type), label).toEqual(sent.map(item => item.type).filter(type => type !== frame?.type))
  if (snapshot && message.type !== 'team-mailbox-hand-off') expect(messages.slice(notifiedAt), label).toEqual([snapshotFrame()])
}

// @covers: team-command-feedback › Senders without the new ids keep today's answers › A legacy mailbox refusal
test('a command or hand-off without a request id answers with the frames of the base, in order, to every open Delivery view', async () => {
  // Every message exists before the views open, so the frames after the open are the command's alone.
  const mail = queued(), unparked = parkedWork().work.id, parked = parkedWork().work.id, gone = toGone(), foreign = queued('other').id, dead = [deadLetter(), deadLetter()]
  store.unpark(unparked)
  await open()
  // A discard of a queued message is refused while the store publishes nothing: exactly these frames, then the snapshot alone to the second view.
  const from = messages.length, otherFrom = others.length
  await run(command('discard', mail.id))
  expect(messages.slice(from)).toStrictEqual([error(STALE), snapshotFrame()]); expect(others.slice(otherFrom)).toStrictEqual([snapshotFrame()])
  // Each row: what was sent, the frame that answers it, and whether this handler's snapshot follows.
  const rows: Array<[string, ClientMessage, ServerMessage | null, boolean]> = [
    ['a cancel of unparked work', command('cancel', unparked), error(STALE), true],
    ['a retry of a dead letter for a gone session', command('retry', gone.id), error('Cannot retry: the recipient session no longer exists'), true],
    ['a hand-off of work that is not parked', handOff(mail.id, { kind: 'group', id: 'devs' }), handOffFrame(mail.id, { ok: false, error: 'Only parked work can be handed off' }), true],
    ['a cancel of a message of another team', command('cancel', foreign), error(NOT_OURS), false],
    ['a cancel for an unknown team', command('cancel', mail.id, undefined, UNKNOWN), error('unknown-team: /elsewhere'), false],
    ['a hand-off to an unknown group', handOff(mail.id, { kind: 'group', id: 'nope' }), handOffFrame(mail.id, { ok: false, error: 'Unknown group in this team: nope' }), false],
    ['a hand-off to an unknown session', handOff(mail.id, { kind: 'session', id: 'stranger' }), handOffFrame(mail.id, { ok: false, error: 'Unknown session in this team: stranger' }), false],
    ['a hand-off for an unknown team', handOff(mail.id, { kind: 'group', id: 'devs' }, undefined, UNKNOWN), error('unknown-team: /elsewhere'), false],
    ['a cancel of a queued message', command('cancel', mail.id), null, true],
    ['a retry of a dead letter', command('retry', dead[0]), null, true],
    ['a discard of a dead letter', command('discard', dead[1]), null, true],
    ['a hand-off of parked work', handOff(parked, { kind: 'group', id: 'devs' }), handOffFrame(parked, { ok: true, forwardedId: 'forwarded-2' }), true],
  ]
  for (const [label, message, frame, snapshot] of rows) await legacyAnswer(label, message, frame, snapshot)
  expect(results()).toEqual([])
})
