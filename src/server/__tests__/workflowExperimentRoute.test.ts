// Table X through the production experiment route (process-workflow-observability
// D6, V1, invariant I4): a real ChatSessionManager and ChatConnections, the
// human's `process-experiment` commands sent over the chat connection. Each
// command must come back as a `process-proposal-result` of kind `experiment`
// and leave its persisted state (or its refusal with nothing stored); the
// Metrics subscription carries the stored experiment. Dropping the route
// (`WORKFLOW_MESSAGE_TYPES` without `process-experiment`) leaves no receipt.
import { afterEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ServerMessage } from '../../shared/types'
import { ChatConnections } from '../chat/ChatConnections'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import { fixtureQueryFactory } from '../chat/developmentFixture'
import { initDatabase, type SessionDatabase } from '../db'
import { cleanGitEnv } from '../git/gitCommand'
import { SessionRegistry } from '../SessionRegistry'
import { effectCounts } from './helpers/workflowFixtures'

type Snapshot = Extract<ServerMessage, { type: 'process-metrics-snapshot' }>
type Result = Extract<ServerMessage, { type: 'process-proposal-result' }>

let root: string | undefined
let db: SessionDatabase | undefined
let manager: ChatSessionManager | null = null
afterEach(() => {
  manager?.shutdown()
  manager = null
  db?.close()
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = undefined
})

const definition = (extra: Record<string, unknown> = {}) => ({
  title: 'Lower compaction threshold', kind: 'compaction', hypothesis: 'A lower threshold avoids exhaustion and accepts sooner.',
  baseline: { label: 'current', settings: { autoCompactWindow: 200000 } }, treatment: { label: 'lower', settings: { autoCompactWindow: 150000 } },
  scope: { groups: ['devs'] }, guardrails: { minFirstPassYield: 0.5 }, stopping: { maxDays: 14 }, ...extra,
})

async function boot() {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-experiment-route-')))
  const repo = path.join(root, 'repo')
  const git = spawnSync('git', ['init', '--quiet', repo], { env: cleanGitEnv(), encoding: 'utf8' })
  if (git.status !== 0) throw new Error(git.stderr)
  fs.mkdirSync(path.join(repo, '.kawai/groups'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.kawai/groups/lead.md'), '---\nmax: 1\n---\nLead the team')
  db = initDatabase({ path: path.join(root, 'sessions.db') })
  const router: { current: ChatConnections | null } = { current: null }
  manager = new ChatSessionManager({
    db, registry: new SessionRegistry(), authCheck: () => true, profileCatalogHome: root, onEvent: () => {},
    providerUsageFetch: (async () => { throw new Error('no provider pulls') }) as unknown as typeof fetch,
    queryFactory: fixtureQueryFactory,
    onProcessReportChange: teamId => router.current?.publishMetrics(teamId),
  })
  await manager.whenRestored()
  router.current = new ChatConnections(manager)
  const lead = await manager.createAvailableSession({ projectPath: repo, groupId: 'lead' })
  if (!lead.ok) throw new Error(lead.error)
  const team = (await manager.teams.resolvedTeamOf(lead.session.id))!.teamId
  const sent: ServerMessage[] = []
  const connection = { send: (message: ServerMessage) => sent.push(message) }
  await router.current.handle(connection, { type: 'process-metrics-open', teamPath: repo, window: '7d', slice: null })
  const raw = db.db
  const send = async (command: Record<string, unknown>): Promise<Result | undefined> => {
    const before = sent.length
    await router.current!.handle(connection, { type: 'process-experiment', teamPath: repo, ...command } as never)
    return sent.slice(before).find((m): m is Result => m.type === 'process-proposal-result' && m.commandId === command.commandId)
  }
  const count = (table: string) => (raw.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c
  const snapshot = () => sent.filter((m): m is Snapshot => m.type === 'process-metrics-snapshot').at(-1)!
  return { raw, team, send, count, snapshot }
}

test('Table X X-1 via the chat connection: a record scoping another team\'s task is refused with a receipt and nothing stored', async () => {
  const { raw, team, send, count } = await boot()
  const now = new Date().toISOString()
  raw.prepare(`INSERT INTO team_tasks (id, team_id, title, status, creator_kind, revision, created_at, updated_at)
    VALUES ('t-other', '/other/.git', 't-other', 'open', 'human', 1, ?, ?)`).run(now, now)

  const refused = await send({ action: 'record', definition: definition({ scope: { taskIds: ['t-other'] } }), commandId: 'x1-foreign' })
  expect(refused).toMatchObject({ kind: 'experiment', commandId: 'x1-foreign', error: "Unknown task of this team: t-other. An experiment's scope names only this team's tasks." })
  expect([count('process_experiments'), count('process_experiment_members')]).toEqual([0, 0])
  expect(raw.prepare(`SELECT COUNT(*) AS c FROM process_commands WHERE kind = 'experiment'`).get()).toEqual({ c: 0 })

  const stored = await send({ action: 'record', definition: definition(), commandId: 'x1-own' })
  expect(stored).toMatchObject({ kind: 'experiment', commandId: 'x1-own', replayed: false })
  expect(stored!.error ?? null).toBeNull()
  expect(raw.prepare(`SELECT team_id FROM process_experiments`).all()).toEqual([{ team_id: team }])
})

test('Table X X-2 via the chat connection: record, stop and complete store their states and start, switch, compact or interrupt no chat', async () => {
  const { raw, send, snapshot } = await boot()
  const before = effectCounts(raw)

  const a = await send({ action: 'record', definition: definition(), commandId: 'x2-a' })
  expect(a).toMatchObject({ kind: 'experiment', replayed: false })
  const [first] = snapshot().workflow!.experiments
  expect(first).toMatchObject({ state: 'recorded', definition: { title: 'Lower compaction threshold' } })
  expect(await send({ action: 'stop', experimentId: first!.id, commandId: 'x2-stop' })).toMatchObject({ kind: 'experiment', replayed: false })

  await send({ action: 'record', definition: definition({ kind: 'model' }), commandId: 'x2-b' })
  const second = snapshot().workflow!.experiments.find(e => e.id !== first!.id)!
  expect(await send({ action: 'complete', experimentId: second.id, commandId: 'x2-complete' })).toMatchObject({ kind: 'experiment', replayed: false })
  // A replayed key answers with the stored outcome and writes nothing new.
  expect(await send({ action: 'stop', experimentId: first!.id, commandId: 'x2-stop' })).toMatchObject({ kind: 'experiment', replayed: true })

  const states = Object.fromEntries(snapshot().workflow!.experiments.map(e => [e.id, e.state]))
  expect(states).toEqual({ [first!.id]: 'stopped', [second.id]: 'completed' })
  expect(raw.prepare(`SELECT command_id FROM process_commands WHERE kind = 'experiment' ORDER BY command_id`).all())
    .toEqual(['x2-a', 'x2-b', 'x2-complete', 'x2-stop'].map(command_id => ({ command_id })))
  expect(effectCounts(raw)).toEqual(before)
})
