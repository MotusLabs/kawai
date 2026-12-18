// design.md table R rows R6-R7 (team-pending-feedback D10), one test per row
// over a shared table, through the real ChatConnections and
// MetricsConnections with a real reader and report service. A refresh that
// carries a `requestId` is answered to its sender by exactly one
// `process-metrics-refresh-result` on every outcome, with no untagged
// `error`; row R7 pins the frames an unkeyed refresh or an open keeps (I1).
import { expect, spyOn, test } from 'bun:test'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import { ChatConnections } from '../chat/ChatConnections'
import { MetricsReader } from '../metrics/computeMetrics'
import { ProcessReportService } from '../metrics/reportService'
import { unknownTeamError } from '../../shared/team'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import { END, Seed, TEAM } from './metricsSeed'

const KNOWN = '/repo'
const R = 'req-r'
/** What a refresh's result says when a newer request superseded it; the client shows no alert for it. */
const SUPERSEDED = 'Superseded by a newer metrics request'
/** The three refusal reasons of a refresh, each with the text of its untagged error. */
const REFUSALS = [
  { teamPath: '/nowhere', fields: { teamPath: '/nowhere' }, text: unknownTeamError('/nowhere') },
  { teamPath: KNOWN, fields: { window: '30d' }, text: 'Unknown metrics window: 30d' },
  { teamPath: KNOWN, fields: { slice: { kind: 'model' } }, text: 'Unknown slice kind "model". Allowed: group, profile, groupFileHash, memoryFile.' },
] as const
type Result = Extract<ServerMessage, { type: 'process-metrics-refresh-result' }>
type Reason = (typeof REFUSALS)[number]
/** The result of the keyed refresh `requestId` names, superseded. */
const supersededResult = (requestId: string): Result =>
  ({ type: 'process-metrics-refresh-result', teamPath: KNOWN, requestId, ok: false, error: SUPERSEDED, superseded: true })
const OK_RESULT: Result = { type: 'process-metrics-refresh-result', teamPath: KNOWN, requestId: R, ok: true }

function setup() {
  const s = new Seed()
  s.task('t1', 3 * 24)
  s.status('t1', 'active', 'done', 24)
  let now = END
  const metrics = new MetricsReader(s.db, () => now)
  // A held team resolution: the next request that resolves waits until it is released.
  let holdNext = false
  let entered: (() => void) | null = null
  let releaseHeld: (() => void) | null = null
  const teamScopes = {
    resolve: async (path: string) => {
      if (holdNext) {
        holdNext = false
        await new Promise<void>(resolve => { releaseHeld = resolve; entered?.(); entered = null })
      }
      return path === KNOWN ? { teamId: TEAM } : null
    },
  }
  const reports = new ProcessReportService(s.db, metrics, { now: () => now })
  const manager = { whenRestored: () => Promise.resolve(), teamScopes, metrics, reports } as unknown as ChatSessionManager
  const connections = new ChatConnections(manager)
  const messages: ServerMessage[] = []
  /** A second client with the same view: never the sender of a result. */
  const others: ServerMessage[] = []
  const sender = { send: (message: ServerMessage) => messages.push(message) }
  const other = { send: (message: ServerMessage) => others.push(message) }
  const send = (message: ClientMessage) => connections.handle(sender, message)
  const view = (fields: object = {}) => ({ window: '7d' as const, slice: null, ...fields })
  const refresh = (requestId?: string, fields: object = {}): ClientMessage =>
    ({ type: 'process-metrics-refresh', teamPath: KNOWN, ...view(fields), ...(requestId === undefined ? {} : { requestId }) })
  const open = (fields: object = {}): ClientMessage => ({ type: 'process-metrics-open', teamPath: KNOWN, ...view(fields) })
  const results = () => messages.filter((frame): frame is Result => frame.type === 'process-metrics-refresh-result')
  const errors = () => messages.filter(frame => frame.type === 'error')
  const snapshots = () => messages.filter(frame => frame.type === 'process-metrics-snapshot')
  /** The result of the keyed refresh refused for `reason`. */
  const refused = (reason: Reason): Result =>
    ({ type: 'process-metrics-refresh-result', teamPath: reason.teamPath, requestId: R, ok: false, error: reason.text })
  /** The next request's team resolution waits until `release()`; the promise tells once it waits. */
  const hold = () => {
    holdNext = true
    return new Promise<void>(resolve => { entered = resolve })
  }
  const release = () => releaseHeld?.()
  /** Sends `message` with its team resolution held, lets `newer()` supersede it, and releases it. */
  const supersededBy = async (message: ClientMessage, newer: () => Promise<void>) => {
    const held = hold()
    const waiting = send(message)
    await held
    await newer()
    release()
    await waiting
  }
  return { s, connections, messages, others, other, send, view, refresh, open, results, errors, snapshots, refused, metrics, supersededBy }
}
type Harness = ReturnType<typeof setup>

interface Row {
  readonly id: string
  /** Table R's columns, verbatim. */
  readonly sequence: string
  readonly result: string
  /** Drives the row and asserts its "Result". */
  readonly run: (h: Harness) => Promise<void>
}

/** design.md table R rows R6-R7, verbatim. */
const TABLE_R: readonly Row[] = [
  {
    id: 'R6', sequence: 'server: a keyed refresh refused for each of the three reasons / superseded by a newer open / answered',
    result: 'one `process-metrics-refresh-result` each, after the snapshot when answered; no untagged `error`',
    async run(h) {
      // Refused for each of the three reasons: one result each, with the text of the untagged error, and no snapshot.
      for (const reason of REFUSALS) await h.send(h.refresh(R, reason.fields))
      expect(h.results()).toEqual(REFUSALS.map(h.refused))
      expect(h.snapshots()).toEqual([])
      // Superseded by a newer open while its team resolved: one result, and only the open's snapshot.
      await h.send(h.open())
      const before = h.messages.length
      await h.supersededBy(h.refresh(R), () => h.send(h.open({ window: '1d' })))
      expect(h.messages.slice(before)).toEqual([expect.objectContaining({ type: 'process-metrics-snapshot', window: '1d' }), supersededResult(R)])
      // Answered: its snapshot, then `ok: true` on the same connection and nowhere else.
      await h.connections.handle(h.other, h.open())
      const from = h.messages.length, otherFrom = h.others.length
      await h.send(h.refresh(R))
      expect(h.messages.slice(from)).toEqual([
        expect.objectContaining({ type: 'process-metrics-snapshot', teamPath: KNOWN, teamId: TEAM }),
        OK_RESULT,
      ])
      expect(h.others.slice(otherFrom)).toEqual([])
      expect(h.results()).toHaveLength(REFUSALS.length + 2)
      // No untagged error on any of them.
      expect(h.errors()).toEqual([])
      h.s.db.close()
    },
  },
  {
    id: 'R7', sequence: 'server: an unkeyed refresh or any open', result: 'as at e6ee19f3',
    async run(h) {
      // An unkeyed refresh: a snapshot and nothing else when answered, the untagged error when refused.
      await h.send(h.open())
      await h.send(h.refresh())
      expect(h.snapshots()).toHaveLength(2)
      expect(h.messages).toHaveLength(2)
      for (const reason of REFUSALS) await h.send(h.refresh(undefined, reason.fields))
      expect(h.errors().map(frame => frame.message)).toEqual(REFUSALS.map(reason => reason.text))
      // Superseded: nothing.
      const before = h.messages.length
      await h.supersededBy(h.refresh(), () => h.send(h.open()))
      expect(h.messages.slice(before)).toEqual([expect.objectContaining({ type: 'process-metrics-snapshot' })])
      // Any open, one carrying a stray request id too: a snapshot, or the untagged error.
      const opened = h.messages.length
      await h.send(h.open())
      await h.send({ ...h.open(), requestId: R } as ClientMessage)
      for (const reason of REFUSALS) await h.send({ type: 'process-metrics-open', teamPath: KNOWN, ...h.view(reason.fields) } as ClientMessage)
      expect(h.messages.slice(opened).map(frame => frame.type)).toEqual(['process-metrics-snapshot', 'process-metrics-snapshot', ...REFUSALS.map(() => 'error' as const)])
      // No frame of these paths is a result or carries a request id.
      expect(h.results()).toEqual([])
      expect(h.messages.filter(frame => 'requestId' in frame)).toEqual([])
      h.s.db.close()
    },
  },
]

const row = (id: string): Row => TABLE_R.find(row => row.id === id)!

// One test per table row, titled by its id and outcome so a coverage map can cite it.
// @covers: team-command-feedback › Metrics Refresh answers with its own result › A refused refresh shows inline
// @covers: team-command-feedback › Metrics Refresh answers with its own result › A superseded refresh releases quietly
test('R6: a keyed refresh is answered by exactly one result', () => row('R6').run(setup()))
test('R7: an unkeyed refresh or an open answers as at the base', () => row('R7').run(setup()))

test('a keyed refresh superseded by a newer keyed refresh or by a close is answered as superseded', async () => {
  const h = setup()
  await h.send(h.open())
  // A newer keyed refresh: it is answered after its own snapshot; the older one only as superseded.
  const first = h.messages.length
  await h.supersededBy(h.refresh('req-older'), () => h.send(h.refresh(R, { window: '1d' })))
  expect(h.messages.slice(first).map(frame => frame.type === 'process-metrics-refresh-result' ? frame.requestId : frame.type)).toEqual([
    'process-metrics-snapshot', R, 'req-older',
  ])
  expect(h.results()).toStrictEqual([OK_RESULT, supersededResult('req-older')])
  // A newer close of the same view.
  const second = h.messages.length
  await h.supersededBy(h.refresh('req-closed'), () => h.send({ type: 'process-metrics-close', teamPath: KNOWN }))
  expect(h.messages.slice(second)).toEqual([supersededResult('req-closed')])
  expect(h.errors()).toEqual([])
  h.s.db.close()
})

test('a keyed refresh whose snapshot computation throws is refused once, and the throw still reaches the caller', async () => {
  const h = setup()
  const read = spyOn(h.metrics, 'read').mockImplementation(() => { throw new Error('database is locked') })
  try {
    await expect(h.send(h.refresh(R))).rejects.toThrow('database is locked')
    expect(h.messages).toEqual([{ type: 'process-metrics-refresh-result', teamPath: KNOWN, requestId: R, ok: false, error: 'database is locked' }])
  } finally { read.mockRestore() }
  h.s.db.close()
})

test('an unkeyed refresh still throws from its computation unanswered', async () => {
  const h = setup()
  const read = spyOn(h.metrics, 'read').mockImplementation(() => { throw new Error('database is locked') })
  try {
    await expect(h.send(h.refresh())).rejects.toThrow('database is locked')
    expect(h.messages).toEqual([])
  } finally { read.mockRestore() }
  h.s.db.close()
})

test('a request id that is an empty string or not a string keeps the untagged answers', async () => {
  const h = setup()
  for (const requestId of ['', null, 42]) {
    await h.send({ ...h.refresh(), requestId } as ClientMessage)
    await h.send({ ...h.refresh(undefined, { teamPath: '/nowhere' }), requestId } as ClientMessage)
  }
  expect(h.messages).toStrictEqual([
    expect.objectContaining({ type: 'process-metrics-snapshot' }), { type: 'error', message: unknownTeamError('/nowhere') },
    expect.objectContaining({ type: 'process-metrics-snapshot' }), { type: 'error', message: unknownTeamError('/nowhere') },
    expect.objectContaining({ type: 'process-metrics-snapshot' }), { type: 'error', message: unknownTeamError('/nowhere') },
  ])
  expect(h.results()).toEqual([])
  h.s.db.close()
})
