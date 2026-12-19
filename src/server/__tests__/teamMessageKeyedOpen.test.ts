// Keyed messages opens, server half (team-pending-feedback D7b, task 7.2):
// table K's server rows K8, K10 and K11 committed verbatim, each run through
// the real ChatConnections routing to MessageConnections with a real
// TeamMailbox, MailboxStore and MessageFeed (helpers/keyedSendFixture.ts).
// Only `team-message-send` reaches the send handler; a keyed open is
// answered by a snapshot echoing its id, an unknown team by an `error`
// echoing it, and a superseded open not at all. An open without `requestId`
// gets exactly the base's frames (I2).
import { afterEach, beforeEach, expect, test } from 'bun:test'
import path from 'node:path'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import { unknownTeamError } from '../../shared/team'
import type { TeamIdentity } from '../team/teamIdentity'
import { keyedSendFixture, type KeyedSendFixture } from './helpers/keyedSendFixture'

// Table K (design.md "K — the D7 controls (F7)"), the server rows, verbatim.
const K = [
  { id: 'K8', control: 'server round trip', given: '`team-messages-open` with `requestId` R through the real `MessageConnections.handle`', expected: 'one `team-messages-snapshot` with `requestId` R and the open\'s filters; no `team-message-send-result`; a later push for the team still arrives' },
  { id: 'K10', control: 'server, superseded', given: 'two `team-messages-open` frames for one view on one connection, R1 then R2, with team resolution held so that R2 replaces R1\'s token', expected: 'exactly one `team-messages-snapshot`, carrying R2; nothing for R1; no `error`' },
  { id: 'K11', control: 'server, refused', given: '`team-messages-open` with `requestId` R for an unknown team / the same without `requestId`', expected: 'one `error` with the unknown-team text and `requestId` R, and no snapshot / the `error` without `requestId`, as at e6ee19f3' },
] as const

type RowId = (typeof K)[number]['id']
const ran = new Set<RowId>()
const exercise = (id: RowId) => {
  expect(ran.has(id)).toBe(false)
  ran.add(id)
  return K.find(row => row.id === id)!
}

/** The keys a `team-messages-snapshot` carried at the base (e6ee19f3). */
const BASE_SNAPSHOT_KEYS = ['directory', 'filters', 'messages', 'nextCursor', 'tasks', 'teamId', 'teamPath', 'threadSizes', 'type']

let f: KeyedSendFixture
beforeEach(async () => { f = await keyedSendFixture() })
afterEach(() => { f.close() })

type Open = Extract<ClientMessage, { type: 'team-messages-open' }>
const snapshots = (frames: ServerMessage[]) =>
  frames.filter((frame): frame is Extract<ServerMessage, { type: 'team-messages-snapshot' }> => frame.type === 'team-messages-snapshot')

/** Send a few messages so the team has more than one page. */
const seed = async (count: number) => {
  for (let index = 0; index < count; index += 1) {
    await f.mailbox.send({ kind: 'human', team: f.team }, { to_kind: 'group', to_id: 'devs', body: `Seed ${index}` })
  }
}

// @covers: team-command-feedback › A stale messages page is dropped › A keyed open is answered by a snapshot
test('K8: a keyed open through the real MessageConnections answers one snapshot echoing R and its filters, no send result, and later pushes still arrive', async () => {
  exercise('K8')
  await seed(2)
  const client = f.connect()
  const open: Open = { type: 'team-messages-open', teamPath: f.project, filters: { state: 'queued' }, requestId: 'R' }
  await client.handle(open)
  // Routing by `'requestId' in message` would answer a send result here.
  expect(client.frames.map(frame => frame.type)).toEqual(['team-messages-snapshot'])
  const [snapshot] = snapshots(client.frames)
  expect(snapshot!.requestId).toBe('R')
  expect(snapshot!.filters).toEqual({ state: 'queued' })
  expect(snapshot!.messages.map(message => message.body).sort()).toEqual(['Seed 0', 'Seed 1'])
  expect(client.results()).toEqual([])
  // The subscription stands: a later send for the team is pushed.
  const sent = await f.mailbox.send({ kind: 'human', team: f.team }, { to_kind: 'group', to_id: 'devs', body: 'Later' })
  const pushes = client.frames.filter(frame => frame.type === 'team-messages')
  expect(pushes).toHaveLength(1)
  expect(pushes[0]).toMatchObject({ type: 'team-messages', teamPath: f.project, messages: [{ id: sent.id, body: 'Later' }] })
})

test('K8: a keyed cursor page echoes its own id and answers the requested page', async () => {
  // One more than the feed's first page (DEFAULT_PAGE_SIZE, 50).
  await seed(51)
  const client = f.connect()
  await client.handle({ type: 'team-messages-open', teamPath: f.project, requestId: 'first' })
  const first = snapshots(client.frames)[0]!
  expect(first.requestId).toBe('first')
  expect(first.messages).toHaveLength(50)
  await client.handle({ type: 'team-messages-open', teamPath: f.project, cursor: first.nextCursor!, requestId: 'page' })
  expect(client.frames.map(frame => frame.type)).toEqual(['team-messages-snapshot', 'team-messages-snapshot'])
  const page = snapshots(client.frames)[1]!
  expect(page.requestId).toBe('page')
  expect(page.messages.map(message => message.body)).toEqual(['Seed 0'])
  expect(client.results()).toEqual([])
})

/** Hold every team resolution until the test releases it, in arrival order. */
const holdResolves = () => {
  const real = f.teamScopes.resolve
  const parked: Array<() => void> = []
  const arrivals: Array<() => void> = []
  f.teamScopes.resolve = async (teamPath: string): Promise<TeamIdentity | undefined> => {
    await new Promise<void>(resolve => {
      parked.push(resolve)
      for (const arrived of arrivals.splice(0)) arrived()
    })
    return real(teamPath)
  }
  return {
    parked: async (count: number) => {
      while (parked.length < count) await new Promise<void>(resolve => arrivals.push(resolve))
    },
    release: (index: number) => parked[index]!(),
  }
}

/** K10's body: two keyed opens of one view, resolution held, resumed in `order`. */
async function supersededOpens(order: readonly [number, number]) {
  await seed(1)
  const client = f.connect()
  const gate = holdResolves()
  const first = client.handle({ type: 'team-messages-open', teamPath: f.project, filters: {}, requestId: 'R1' })
  const second = client.handle({ type: 'team-messages-open', teamPath: f.project, filters: { state: 'queued' }, requestId: 'R2' })
  await gate.parked(2)
  expect(client.frames).toEqual([])
  gate.release(order[0])
  gate.release(order[1])
  await Promise.all([first, second])
  expect(client.frames.map(frame => frame.type)).toEqual(['team-messages-snapshot'])
  expect(snapshots(client.frames)[0]).toMatchObject({ requestId: 'R2', filters: { state: 'queued' } })
  expect(client.frames.some(frame => frame.type === 'error')).toBe(false)
  expect(client.results()).toEqual([])
}

test('K10: two keyed opens of one view with resolution held answer exactly one snapshot, carrying R2, and nothing for R1 (R1 resumes first)', async () => {
  exercise('K10')
  await supersededOpens([0, 1])
})

test('K10: two keyed opens of one view with resolution held answer exactly one snapshot, carrying R2, and nothing for R1 (R2 resumes first)', async () => {
  await supersededOpens([1, 0])
})

// @covers: team-command-feedback › A stale messages page is dropped › A refused keyed open ends its wait
test('K11: a keyed open for an unknown team answers one error with the unknown-team text and R, and no snapshot; unkeyed, the error is as at the base', async () => {
  exercise('K11')
  const unknown = path.join(f.dir, 'unknown')
  const keyed = f.connect()
  await keyed.handle({ type: 'team-messages-open', teamPath: unknown, requestId: 'R' })
  expect(keyed.frames).toEqual([{ type: 'error', message: unknownTeamError(unknown), requestId: 'R' }])
  const unkeyed = f.connect()
  await unkeyed.handle({ type: 'team-messages-open', teamPath: unknown })
  // toEqual ignores an undefined property, so the key itself is checked too.
  expect(unkeyed.frames).toEqual([{ type: 'error', message: unknownTeamError(unknown) }])
  expect(Object.keys(unkeyed.frames[0]!).sort()).toEqual(['message', 'type'])
})

test('an open without requestId is answered as at the base: one snapshot with exactly the base keys and no send result', async () => {
  await seed(1)
  const client = f.connect()
  await client.handle({ type: 'team-messages-open', teamPath: f.project, filters: { state: 'queued' } })
  expect(client.frames.map(frame => frame.type)).toEqual(['team-messages-snapshot'])
  expect(Object.keys(client.frames[0]!).sort()).toEqual(BASE_SNAPSHOT_KEYS)
  expect(snapshots(client.frames)[0]).toMatchObject({ teamPath: f.project, teamId: f.team.teamId, filters: { state: 'queued' } })
  expect(client.results()).toEqual([])
})

test('a team-message-send still reaches the send handler', async () => {
  const client = f.connect()
  await client.handle({ type: 'team-message-send', teamPath: f.project, requestId: 'send-1', to: { kind: 'group', id: 'devs' }, body: 'Hello' })
  expect(client.results()).toHaveLength(1)
  expect(client.results()[0]).toMatchObject({ requestId: 'send-1', message: { body: 'Hello' } })
})

test('every K server row is exercised', () => {
  expect([...ran].sort()).toEqual(K.map(row => row.id).sort())
})
