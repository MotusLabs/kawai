// design.md table Q (the chat request handler with a `clientRequestId`), one
// test per row over a shared table, through the real ChatConnections. A keyed
// chat-approval, chat-answer or chat-question-hold is answered to its sender
// by exactly one chat-request-result and no untagged `error`, also at the
// unknown-session guard; rows Q5 and Q8 pin the frames a sender without the id
// keeps (team-pending-feedback D4, I1).
import type { ChatEvent } from '../../shared/chat'
import { beforeEach, expect, test } from 'bun:test'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import type { ChatActionResult, ChatSessionManager } from '../chat/ChatSessionManager'
import { ChatConnections } from '../chat/ChatConnections'

const SESSION = 'chat-1'
/** A session the manager no longer has: removed after its request rendered. */
const REMOVED = 'removed-1'
const C = 'client-1'
const E = 'Request is no longer pending'
const ACTIONS = ['approval', 'answer', 'hold'] as const
type Action = (typeof ACTIONS)[number]
type Result = Extract<ServerMessage, { type: 'chat-request-result' }>
type Verdict = { ok: true } | { ok: false; error: string }
/** A command of each action; `args` is what the manager gets after the ids. */
type Command = { readonly requestId: string; readonly args: unknown[]; readonly make: (clientRequestId?: string, sessionId?: string) => ClientMessage }
const keyed = <T extends object>(clientRequestId: string | undefined, fields: T): T => ({ ...fields, ...(clientRequestId === undefined ? {} : { clientRequestId }) } as T)
const ANSWERS = { Q: { text: 'A' } }
const COMMANDS: Record<Action, Command> = {
  approval: {
    requestId: 'approval-1', args: ['allow'],
    make: (clientRequestId, sessionId = SESSION) => keyed(clientRequestId, { type: 'chat-approval', sessionId, requestId: 'approval-1', decision: 'allow' }),
  },
  answer: {
    requestId: 'question-1', args: [ANSWERS],
    make: (clientRequestId, sessionId = SESSION) => keyed(clientRequestId, { type: 'chat-answer', sessionId, requestId: 'question-1', answers: ANSWERS }),
  },
  hold: {
    requestId: 'question-1', args: [],
    make: (clientRequestId, sessionId = SESSION) => keyed(clientRequestId, { type: 'chat-question-hold', sessionId, requestId: 'question-1' }),
  },
}

let manager: ChatSessionManager
let connections: ChatConnections
let messages: ServerMessage[]
/** A second client attached to the same session. */
let others: ServerMessage[]
/** The manager's answer per action, and what it was asked. */
let verdicts: Record<Action, Verdict>
let thrown: Partial<Record<Action, unknown>>
let calls: Array<{ action: Action; args: unknown[] }>
const sender = { send: (message: ServerMessage) => messages.push(message) }
const other = { send: (message: ServerMessage) => others.push(message) }
const SNAPSHOT: Extract<ServerMessage, { type: 'chat-snapshot' }> = {
  type: 'chat-snapshot', sessionId: SESSION, profileId: 'default', events: [],
  pendingRequests: [{ kind: 'approval', requestId: 'approval-1', tool: 'Bash', input: {}, at: 'now' }],
  status: 'permission', throughSequence: 0,
  commands: { status: 'unavailable', commands: [] }, activity: null, contextUsage: null, usage: null, workers: [], backgroundTasks: [], notifications: [], model: null,
  historyHasOlder: true, historyStartId: 'hist-start',
}

const act = (action: Action, ...args: unknown[]): ChatActionResult => {
  calls.push({ action, args })
  if (thrown[action] !== undefined) throw thrown[action]
  return { ...verdicts[action] }
}

beforeEach(() => {
  messages = []; others = []; calls = []; thrown = {}
  verdicts = { approval: { ok: true }, answer: { ok: true }, hold: { ok: true } }
  manager = {
    isArchived: () => false,
    whenRestored: () => Promise.resolve(),
    teams: { teamOf: () => undefined },
    loadHistory: async () => {},
    has: (id: string) => id === SESSION,
    profileIdOf: () => 'default',
    providerIdOf: () => 'default',
    getSnapshot: (id: string) => ({ ...SNAPSHOT, sessionId: id }),
    getHistoryPage: () => null,
    start: () => Promise.resolve({ ok: true }),
    resolveApproval: (...args: unknown[]) => act('approval', ...args),
    answerQuestion: (...args: unknown[]) => act('answer', ...args),
    holdQuestion: (...args: unknown[]) => act('hold', ...args),
  } as unknown as ChatSessionManager
  connections = new ChatConnections(manager)
})

const run = (message: ClientMessage) => connections.handle(sender, message)
/** Both clients attach to the session, so both are subscribed to it. */
const attachBoth = async () => {
  await run({ type: 'chat-attach', sessionId: SESSION })
  await connections.handle(other, { type: 'chat-attach', sessionId: SESSION })
  expect(others).toEqual([SNAPSHOT])
  messages = []; others = []
}
const results = () => messages.filter((frame): frame is Result => frame.type === 'chat-request-result')
const errors = () => messages.filter(frame => frame.type === 'error')
/** The result a keyed command's sender expects. */
const answer = (action: Action, outcome: Verdict, sessionId = SESSION): Result =>
  ({ type: 'chat-request-result', sessionId, requestId: COMMANDS[action].requestId, clientRequestId: C, action, ...outcome })
/** The manager's call of one command, as table Q's rows repeat it. */
const call = (action: Action, sessionId = SESSION) =>
  ({ action, args: [sessionId, COMMANDS[action].requestId, ...COMMANDS[action].args] })

interface Row {
  readonly id: string
  /** Table Q's columns, verbatim. */
  readonly command: string
  readonly result: string
  readonly answer: string
  /** Drives the row and asserts its "Answer to sender". */
  readonly run: () => Promise<void>
}

/** design.md table Q, the chat request handler with `clientRequestId` C, verbatim. */
const TABLE_Q: readonly Row[] = [
  {
    id: 'Q1', command: '`chat-approval`', result: 'ok', answer: '`chat-request-result` C `approval` `ok: true`',
    async run() {
      await run(COMMANDS.approval.make(C))
      expect(results()).toEqual([answer('approval', { ok: true })])
      expect(errors()).toEqual([])
      expect(calls).toEqual([call('approval')])
    },
  },
  {
    id: 'Q2', command: '`chat-approval`', result: 'refused E', answer: 'C `ok: false` E; no `error` frame',
    async run() {
      verdicts.approval = { ok: false, error: E }
      await run(COMMANDS.approval.make(C))
      expect(results()).toEqual([answer('approval', { ok: false, error: E })])
      expect(errors()).toEqual([])
      expect(calls).toEqual([call('approval')])
    },
  },
  {
    id: 'Q3', command: '`chat-answer`', result: 'ok / refused E', answer: 'C `answer` `ok: true` / `ok: false` E',
    async run() {
      await run(COMMANDS.answer.make(C))
      verdicts.answer = { ok: false, error: E }
      await run(COMMANDS.answer.make(C))
      expect(results()).toEqual([answer('answer', { ok: true }), answer('answer', { ok: false, error: E })])
      expect(errors()).toEqual([])
      expect(calls).toEqual([call('answer'), call('answer')])
    },
  },
  {
    id: 'Q4', command: '`chat-question-hold`', result: 'ok / refused E', answer: 'C `hold` `ok: true` / `ok: false` E',
    async run() {
      await run(COMMANDS.hold.make(C))
      verdicts.hold = { ok: false, error: E }
      await run(COMMANDS.hold.make(C))
      expect(results()).toEqual([answer('hold', { ok: true }), answer('hold', { ok: false, error: E })])
      expect(errors()).toEqual([])
      expect(calls).toEqual([call('hold'), call('hold')])
    },
  },
  {
    id: 'Q5', command: 'any of the three', result: '`*`, no `clientRequestId`', answer: 'as e6ee19f3',
    async run() {
      // Each command succeeds, then is refused, without the id.
      for (const action of ACTIONS) {
        const from = messages.length
        await run(COMMANDS[action].make())
        expect(messages.slice(from)).toEqual([])
        verdicts[action] = { ok: false, error: E }
        await run(COMMANDS[action].make())
        expect(messages.slice(from)).toStrictEqual([{ type: 'error', message: E }])
      }
      expect(results()).toEqual([])
      // No frame of the legacy path carries a client request id, not even an undefined one.
      expect(messages.filter(frame => 'clientRequestId' in frame)).toEqual([])
      expect(calls).toEqual(ACTIONS.flatMap(action => [call(action), call(action)]))
    },
  },
  {
    id: 'Q6', command: 'any', result: '`*`', answer: 'no other connection attached to the session receives the frame',
    async run() {
      await attachBoth()
      // Each action, answered and refused, from the sender while the other client is attached.
      for (const action of ACTIONS) {
        for (const verdict of [{ ok: true }, { ok: false, error: E }] as const) {
          verdicts[action] = { ...verdict }
          await run(COMMANDS[action].make(C))
          expect(results().at(-1)).toEqual(answer(action, verdict))
        }
      }
      expect(results()).toHaveLength(2 * ACTIONS.length)
      expect(others).toEqual([])
      // The other client is attached: an event broadcast to the session reaches it.
      const event: ChatEvent = { id: 'event-1', sequence: 1, at: 'now', type: 'assistant_delta', turnId: 'turn-1', messageId: 'message-1', delta: 'x' }
      connections.publish(SESSION, event)
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(others).toHaveLength(1)
      expect(others[0]).toMatchObject({ type: 'chat-events', sessionId: SESSION, events: [event] })
    },
  },
  {
    id: 'Q7', command: 'each of the three', result: 'the session is unknown (removed after its request rendered)',
    answer: 'C `ok: false`, "Unknown chat session <id>", with the chat `requestId` and the action; no `error` frame',
    async run() {
      for (const action of ACTIONS) {
        await run(COMMANDS[action].make(C, REMOVED))
        expect(results().at(-1)).toEqual(answer(action, { ok: false, error: `Unknown chat session ${REMOVED}` }, REMOVED))
      }
      expect(results()).toHaveLength(ACTIONS.length)
      expect(errors()).toEqual([])
      // Nothing reaches the manager for a session it does not have.
      expect(calls).toEqual([])
    },
  },
  {
    id: 'Q8', command: 'each of the three', result: 'the session is unknown, no `clientRequestId`', answer: 'the untagged `error` as at e6ee19f3',
    async run() {
      for (const action of ACTIONS) await run(COMMANDS[action].make(undefined, REMOVED))
      expect(messages).toStrictEqual(ACTIONS.map(() => ({ type: 'error', message: `Unknown chat session ${REMOVED}` })))
      expect(results()).toEqual([])
      expect(calls).toEqual([])
    },
  },
]

const row = (id: string): Row => TABLE_Q.find(row => row.id === id)!

// One test per table row, titled by its id and outcome so a coverage map can cite it.
// @covers: team-command-feedback › Chat request commands answer with a correlated result › An approval succeeds
test('Q1: a keyed approval succeeds', () => row('Q1').run())
test('Q2: a keyed approval is refused', () => row('Q2').run())
// @covers: team-command-feedback › Chat request commands answer with a correlated result › An answer is refused
test('Q3: a keyed answer succeeds or is refused', () => row('Q3').run())
test('Q4: a keyed hold succeeds or is refused', () => row('Q4').run())
// @covers: team-command-feedback › Senders without the new ids keep today's answers › A legacy approval success
test('Q5: a command without a client request id answers as at the base', () => row('Q5').run())
test('Q6: no other connection attached to the session receives the result', () => row('Q6').run())
// @covers: team-command-feedback › Chat request commands answer with a correlated result › A removed session answers with a result
test('Q7: a keyed command for a removed session is answered with a result', () => row('Q7').run())
test('Q8: a command without a client request id for a removed session answers the untagged error', () => row('Q8').run())

test('a keyed chat request whose action throws is refused once, and the throw still reaches the caller', async () => {
  for (const action of ACTIONS) {
    thrown[action] = new Error('driver is gone')
    const from = messages.length
    await expect(run(COMMANDS[action].make(C))).rejects.toThrow('driver is gone')
    expect(messages.slice(from)).toEqual([answer(action, { ok: false, error: 'driver is gone' })])
  }
  expect(calls).toEqual(ACTIONS.map(action => call(action)))
})

test('a chat request without a client request id still throws from its action unanswered', async () => {
  thrown.answer = new Error('driver is gone')
  await expect(run(COMMANDS.answer.make())).rejects.toThrow('driver is gone')
  expect(messages).toEqual([])
})

test('a client request id that is an empty string or not a string keeps the untagged answers', async () => {
  verdicts.hold = { ok: false, error: E }
  for (const clientRequestId of ['', null, 42]) {
    await run(keyed(clientRequestId as string, { type: 'chat-question-hold', sessionId: SESSION, requestId: 'question-1' }) as ClientMessage)
    await run(keyed(clientRequestId as string, { type: 'chat-question-hold', sessionId: REMOVED, requestId: 'question-1' }) as ClientMessage)
  }
  expect(messages).toStrictEqual([
    { type: 'error', message: E }, { type: 'error', message: `Unknown chat session ${REMOVED}` },
    { type: 'error', message: E }, { type: 'error', message: `Unknown chat session ${REMOVED}` },
    { type: 'error', message: E }, { type: 'error', message: `Unknown chat session ${REMOVED}` },
  ])
  expect(results()).toEqual([])
})
