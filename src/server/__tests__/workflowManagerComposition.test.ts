// Checkpoint 2 (process-workflow-observability D3/D5, invariant I4): the
// process workflow through a real ChatSessionManager and ChatConnections, two
// manager lifetimes over one database, with the system clock set by the test.
// The manager's start method starts the digest scheduler (startup catch-up)
// once `boot` has its router, as bootstrap does after chatConnections exists,
// and shutdown stops it (the heartbeat); the router delivers the human's
// workflow commands to the metrics handler; the Metrics subscription carries
// the digests; the team's agents get the read-only workflow tool. Table D
// rows DG-8, DG-1 and DG-4 run here end to end, UTC 09:00 (the default).
import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { WorkflowSnapshot } from '../../shared/processRecommendations'
import type { ServerMessage } from '../../shared/types'
import { ChatConnections } from '../chat/ChatConnections'
import { CHAT_CONNECTION_TYPES } from '../chat/chatConnectionTypes'
import { ChatSessionManager } from '../chat/ChatSessionManager'
import { fixtureQueryFactory } from '../chat/developmentFixture'
import { initDatabase, type SessionDatabase } from '../db'
import { cleanGitEnv } from '../git/gitCommand'
import { teamToolTable, type MailboxServerServices } from '../team/mailboxTools'
import { SessionRegistry } from '../SessionRegistry'

type Snapshot = Extract<ServerMessage, { type: 'process-metrics-snapshot' }>
type Result = Extract<ServerMessage, { type: 'process-proposal-result' }>

let root: string | undefined
let db: SessionDatabase | undefined
let manager: ChatSessionManager | null = null
afterEach(() => {
  manager?.shutdown()
  manager = null
  db?.close()
  setSystemTime()
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = undefined
})

const at = (iso: string) => setSystemTime(new Date(iso))

async function boot(repo: string, published: string[]) {
  const router: { current: ChatConnections | null } = { current: null }
  manager = new ChatSessionManager({
    db: db!, registry: new SessionRegistry(), authCheck: () => true, profileCatalogHome: root!, onEvent: () => {},
    providerUsageFetch: (async () => { throw new Error('no provider pulls') }) as unknown as typeof fetch,
    queryFactory: fixtureQueryFactory,
    onProcessReportChange: teamId => { published.push(teamId); router.current?.publishMetrics(teamId) },
  })
  await manager.whenRestored()
  router.current = new ChatConnections(manager)
  // Bootstrap's order: the catch-up runs once the router its republish reaches exists.
  manager.startProcessWorkflow()
  return router.current
}

async function open(router: ChatConnections, repo: string) {
  const sent: ServerMessage[] = []
  const connection = { send: (message: ServerMessage) => sent.push(message) }
  await router.handle(connection, { type: 'process-metrics-open', teamPath: repo, window: '7d', slice: null })
  return { sent, connection, snapshot: () => sent.filter((m): m is Snapshot => m.type === 'process-metrics-snapshot').at(-1)! }
}

const digests = (s: Snapshot) => s.workflow!.digests.map(d => ({ date: d.localDate, kind: d.kind })).sort((a, b) => a.date.localeCompare(b.date))

// @covers: process-recommendations › Each team receives one daily reassessment digest › Restart after scheduled time
// @covers: process-recommendations › Recommendations share the existing Metrics and report surfaces › Agent reads advice
test('CP2: the manager starts and stops the digest scheduler; DG-8, DG-1 and DG-4 reach the Metrics subscription; commands route; agents read', async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-workflow-manager-')))
  const repo = path.join(root, 'repo')
  const git = spawnSync('git', ['init', '--quiet', repo], { env: cleanGitEnv(), encoding: 'utf8' })
  if (git.status !== 0) throw new Error(git.stderr)
  fs.mkdirSync(path.join(repo, '.kawai/groups'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.kawai/groups/lead.md'), '---\nmax: 1\n---\nLead the team')
  db = initDatabase({ path: path.join(root, 'sessions.db') })
  const published: string[] = []

  // Lifetime 1: up Dec 31 20:00, a lead session makes the team known, down Jan 1 08:00.
  at('2025-12-31T20:00:00Z')
  let router = await boot(repo, published)
  const lead = await manager!.createAvailableSession({ projectPath: repo, groupId: 'lead' })
  if (!lead.ok) throw new Error(lead.error)
  const team = (await manager!.teams.resolvedTeamOf(lead.session.id))!.teamId
  at('2026-01-01T08:00:00Z')
  manager!.shutdown()
  manager = null

  // DG-8: back Jan 3 10:00 with no digest yet → one catch-up for Jan 3 and a
  // missed interval from the shutdown heartbeat naming Jan 1 and Jan 2.
  at('2026-01-03T10:00:00Z')
  router = await boot(repo, published)
  let view = await open(router, repo)
  expect(digests(view.snapshot())).toEqual([{ date: '2026-01-03', kind: 'catch-up' }])
  expect(view.snapshot().workflow!.misses.map(m => [m.downFrom, m.downUntil, m.skippedDates])).toEqual([
    ['2026-01-01T08:00:00.000Z', '2026-01-03T10:00:00.000Z', ['2026-01-01', '2026-01-02']],
  ])
  expect(view.snapshot().workflow!.digests[0]).toMatchObject({ source: 'system', teamId: team })

  // DG-1: the scheduler's tick at Jan 4 09:00 writes one for that date and republishes.
  at('2026-01-04T09:00:30Z')
  const before = published.length
  manager!.workflow.digests.tick()
  expect(published.length).toBeGreaterThan(before)
  expect(digests(view.snapshot())).toEqual([{ date: '2026-01-03', kind: 'catch-up' }, { date: '2026-01-04', kind: 'scheduled' }])

  // A human command over the chat connection reaches the workflow by key and republishes.
  await router.handle(view.connection, {
    type: 'process-workflow-settings', teamPath: repo, commandId: 'cmd-settings', timeZone: 'UTC', localTime: '09:00', cadence: 'daily',
    usageRetentionDays: 120, detailRetentionDays: 21,
  })
  const result = view.sent.filter((m): m is Result => m.type === 'process-proposal-result').at(-1)!
  expect(result).toMatchObject({ kind: 'workflow-settings', commandId: 'cmd-settings' })
  expect(result.error ?? null).toBeNull()
  expect(view.snapshot().workflow!.settings).toMatchObject({ usageRetentionDays: 120, detailRetentionDays: 21, version: 1 })
  for (const type of ['process-advice-decide', 'process-intervention-link', 'process-workflow-settings', 'process-experiment']) {
    expect((CHAT_CONNECTION_TYPES as readonly string[]).includes(type)).toBe(true)
  }

  // The team's agents read the same workflow through the tool table the
  // manager hands a session (its teamServices), bound to the session's team.
  const services = (manager as unknown as { teamServices: () => MailboxServerServices }).teamServices()
  const tool = teamToolTable(manager!.mailbox, lead.session.id, services).find(spec => spec.name === 'process_workflow_get')
  expect(tool).toBeDefined()
  const read = await tool!.handler({}) as WorkflowSnapshot
  expect(read.digests.map(d => d.localDate).sort()).toEqual(['2026-01-03', '2026-01-04'])
  expect(read.settings).toEqual(view.snapshot().workflow!.settings)
  expect(teamToolTable(manager!.mailbox, lead.session.id, services).map(spec => spec.name)
    .filter(name => /workflow|digest|experiment|advice|intervention/.test(name))).toEqual(['process_workflow_get'])

  // DG-4: down Jan 4 09:30 → Jan 7 10:00 over three due dates → one, for the latest; the two earlier named.
  at('2026-01-04T09:30:00Z')
  manager!.shutdown()
  manager = null
  at('2026-01-07T10:00:00Z')
  router = await boot(repo, published)
  view = await open(router, repo)
  expect(digests(view.snapshot()).map(d => d.date)).toEqual(['2026-01-03', '2026-01-04', '2026-01-07'])
  expect(digests(view.snapshot()).at(-1)!.kind).toBe('catch-up')
  expect(view.snapshot().workflow!.misses.map(m => m.skippedDates)).toContainEqual(['2026-01-05', '2026-01-06'])
})
