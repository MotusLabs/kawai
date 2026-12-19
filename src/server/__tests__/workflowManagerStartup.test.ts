// The digest scheduler starts once chatConnections exists (startup
// process_digest_failed, 2026-12-19): the manager through a real
// ChatSessionManager and ChatConnections over a database where a digest is
// due at startup — the scheduler's heartbeat predates the scheduled instant,
// as after downtime. Bootstrap's callbacks close over a `chatConnections`
// that the line after the constructor declares, so the construction under
// test declares its connection the same way: a callback that runs inside the
// constructor reaches an uninitialized binding. At the base the constructor
// started the scheduler, its catch-up logged `process_digest_failed` once per
// known team, and the Metrics republish never reached the connection. Table D
// row DG-8 runs here for each team.
import { afterEach, expect, setSystemTime, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ServerMessage } from '../../shared/types'
import { ChatConnections } from '../chat/ChatConnections'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import { fixtureQueryFactory } from '../chat/developmentFixture'
import type { SessionDatabase } from '../db'
import { logger } from '../logger'
import { DigestStore } from '../metrics/workflow/digestStore'
import { knownWorkflowTeams } from '../metrics/workflow/processWorkflow'
import { SessionDirectory } from '../team/sessionDirectory'
import { SessionRegistry } from '../SessionRegistry'
import { freshTestDatabase } from './helpers/testDatabase'

type Snapshot = Extract<ServerMessage, { type: 'process-metrics-snapshot' }>
type Records = { digests: unknown[][]; misses: unknown[][] }

/** The heartbeat of the shutdown before the downtime: Jan 1 08:00, before that day's 09:00 (UTC, the default). */
const DOWN_AT = '2026-01-01T08:00:00.000Z'

let root: string | undefined
let db: SessionDatabase | undefined
let manager: ChatSessionManager | null = null
let warn: ReturnType<typeof spyOn> | undefined
const spies: Array<{ mockRestore: () => void }> = []

afterEach(() => {
  manager?.shutdown()
  manager = null
  for (const spy of spies.splice(0)) spy.mockRestore()
  warn = undefined
  db?.close()
  setSystemTime()
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = undefined
})

const at = (iso: string) => setSystemTime(new Date(iso))

/**
 * A database as a restart after downtime finds it: each team has an archived
 * chat session (so its views resolve), and the scheduler's heartbeat is the
 * shutdown at `heartbeat`, the row `DigestScheduler.stop` writes. Returns
 * the teams in the scheduler's order.
 */
function afterDowntime(names: string[], heartbeat = DOWN_AT): string[] {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-workflow-startup-')))
  db = freshTestDatabase(path.join(root, 'sessions.db'))
  const teams = names.map(name => path.join(root!, name))
  const directory = new SessionDirectory(db.db)
  db.db.transaction(() => {
    for (const [index, projectPath] of teams.entries()) {
      fs.mkdirSync(projectPath)
      const sessionId = `session-${index}`
      db!.insertChatSession({ sessionId, name: `Session ${index}`, sdkSessionId: null, projectPath, status: 'waiting', createdAt: heartbeat, lastActivityAt: heartbeat })
      db!.updateChatSession(sessionId, { archivedAt: heartbeat })
      directory.upsert(projectPath, { sessionId, name: `Session ${index}`, group: null }, heartbeat)
    }
    new DigestStore(db!.db).setState('heartbeat', String(Date.parse(heartbeat)))
  })()
  expect(knownWorkflowTeams(db.db)).toEqual(teams)
  return teams
}

/** The manager over that database; `onProcessReportChange` is the callback the digest path reaches. */
function managerOptions(onProcessReportChange?: (teamId: string) => void) {
  return {
    db: db!, registry: new SessionRegistry(), authCheck: () => true, profileCatalogHome: root!, onEvent: () => {},
    providerUsageFetch: (async () => { throw new Error('no provider pulls') }) as unknown as typeof fetch,
    queryFactory: fixtureQueryFactory,
    ...(onProcessReportChange ? { onProcessReportChange } : {}),
  }
}

const digestFailures = () => (warn?.mock.calls ?? []).filter((call: unknown[]) => call[0] === 'process_digest_failed')

/** A team's digest and missed-interval records: dates, kinds and instants, and whether a miss names its catch-up. */
function records(teamId: string): Records {
  const store = manager!.workflow.digests.store
  return {
    digests: store.digests(teamId).map(digest => [digest.localDate, digest.kind, digest.scheduledAt, digest.generatedAt]),
    misses: store.misses(teamId).map(miss => [miss.downFrom, miss.downUntil, miss.skippedDates, miss.catchUpDigestId !== null]),
  }
}

/** DG-8 at a restart `at`: one catch-up for the latest due date (Jan 3 09:00) and one missed interval naming Jan 1 and Jan 2. */
const catchUp = (at: string): Records => ({
  digests: [['2026-01-03', 'catch-up', '2026-01-03T09:00:00.000Z', at]],
  misses: [[DOWN_AT, at, ['2026-01-01', '2026-01-02'], true]],
})

const heartbeat = () => {
  const beat = new DigestStore(db!.db).state('heartbeat')
  return beat === null ? null : new Date(Number(beat)).toISOString()
}

async function openView(connections: ChatConnections, teamPath: string) {
  const sent: ServerMessage[] = []
  await connections.handle({ send: message => sent.push(message) }, { type: 'process-metrics-open', teamPath, window: '7d', slice: null })
  return () => sent.filter((message): message is Snapshot => message.type === 'process-metrics-snapshot')
}

// @covers: process-recommendations › Each team receives one daily reassessment digest › Restart after scheduled time
test('a digest due at startup: building the manager logs no process_digest_failed and calls no callback; the start republishes once per team', async () => {
  const teams = afterDowntime(['team-a', 'team-b'])
  const reached: string[] = []
  at('2026-01-03T10:00:00Z')
  warn = spyOn(logger, 'warn'); spies.push(warn)
  // Bootstrap's shape: the callback reads the connection that the line after the constructor declares.
  manager = new ChatSessionManager(managerOptions(teamId => { reached.push(teamId); connections.publishMetrics(teamId) }))
  const connections = new ChatConnections(manager)
  // At the base the constructor's catch-up logged one failure per team ("Cannot access 'connections' before initialization").
  expect(digestFailures()).toEqual([])
  expect(reached).toEqual([])
  expect(teams.map(teamId => records(teamId))).toEqual(teams.map(() => ({ digests: [], misses: [] })))

  await manager.whenRestored()
  const snapshots = await openView(connections, teams[0]!)
  expect(snapshots()).toHaveLength(1)
  expect(snapshots()[0]!.workflow!.digests).toEqual([])

  manager.startProcessWorkflow()
  expect(digestFailures()).toEqual([])
  // Once for each team that got a digest.
  expect(reached).toEqual(teams)
  // The republish reached the connection: team-a's open view got one new snapshot, carrying the catch-up.
  expect(snapshots()).toHaveLength(2)
  expect(snapshots()[1]!.workflow!.digests.map(digest => [digest.localDate, digest.kind])).toEqual([['2026-01-03', 'catch-up']])
  // DG-8 for each team: the records the base writes.
  expect(teams.map(records)).toEqual(teams.map(() => catchUp('2026-01-03T10:00:00.000Z')))

  // A second start does nothing: no timer, no callback, and no duplicate digest for that date.
  const armed = spyOn(globalThis, 'setInterval'); spies.push(armed)
  manager.startProcessWorkflow()
  expect(armed.mock.calls).toHaveLength(0)
  expect(reached).toEqual(teams)
  expect(teams.map(records)).toEqual(teams.map(() => catchUp('2026-01-03T10:00:00.000Z')))
})

test('shutdown before the start leaves the heartbeat, so the downtime stays owed to the next start; after a start, shutdown writes it', async () => {
  const [team] = afterDowntime(['team-a'])
  at('2026-01-03T10:00:00Z')
  manager = new ChatSessionManager(managerOptions())
  await manager.whenRestored()
  manager.shutdown()
  manager = null
  // The base wrote Jan 3 10:00 here: its constructor had started the scheduler.
  expect(heartbeat()).toBe(DOWN_AT)

  // The whole downtime is still owed when the next start runs an hour later.
  at('2026-01-03T11:00:00Z')
  manager = new ChatSessionManager(managerOptions(teamId => connections.publishMetrics(teamId)))
  const connections = new ChatConnections(manager)
  manager.startProcessWorkflow()
  expect(records(team!)).toEqual(catchUp('2026-01-03T11:00:00.000Z'))

  at('2026-01-03T12:00:00Z')
  manager.shutdown()
  manager = null
  expect(heartbeat()).toBe('2026-01-03T12:00:00.000Z')
})
