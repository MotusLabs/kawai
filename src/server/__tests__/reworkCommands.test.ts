// @reads: src/server/**/*.ts
// Tables RC and MG of team-workspace-redesign/design.md (D5): the rework
// threshold set and Let it continue over the real chat connection and
// workspace connection layer (RC1–RC6), the agent boundary (RC7: no
// kawai-team tool reaches either write), and migration 32 (MG1–MG3).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatSessionManager } from '../chat/ChatSessionManager'
import { ChatConnections } from '../chat/ChatConnections'
import { initDatabase, type SessionDatabase } from '../db'
import { MIGRATIONS } from '../dbSafety/migrations'
import { MailboxStore } from '../team/mailboxStore'
import { TaskStore } from '../team/taskStore'
import { TaskService } from '../team/TaskService'
import { AssignmentStore } from '../team/assignmentStore'
import { loadGroupCatalog } from '../team/groupCatalog'
import { TeamApprovalDefaults } from '../team/teamApprovalDefaults'
import { ReworkStore } from '../team/reworkStore'
import { TeamMailbox } from '../team/TeamMailbox'
import { createMailboxServer, teamToolTable } from '../team/mailboxTools'
import { teamToolSet } from '../chat/provider/codexRuntimeSupport'
import { bindToolSet } from '../../../packages/agent-runtime/src/tools/toolSet'
import type { TeamIdentity } from '../team/teamIdentity'
import type { ClientMessage, ServerMessage } from '../../shared/types'
import { freshTestDatabase } from './helpers/testDatabase'
import { useTeamReworkStore } from '../../client/stores/teamReworkStore'
import { useTeamWorkspaceDataStore } from '../../client/stores/teamWorkspaceDataStore'
import { handleTeamMessage } from '../../client/protocol/teamMessages'

let dir: string
let db: SessionDatabase
let store: TaskStore
let connections: ChatConnections
let messages: ServerMessage[]
const connection = { send: (message: ServerMessage) => { messages.push(message) } }

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-rework-commands-'))
  fs.mkdirSync(path.join(dir, '.kawai', 'groups'), { recursive: true })
  db = freshTestDatabase(path.join(dir, 'db.sqlite'))
  const mail = new MailboxStore(db.db)
  store = new TaskStore(db.db, mail, new AssignmentStore(db.db, mail))
  const tasks = new TaskService(store, { getSession: () => undefined })
  const catalog = loadGroupCatalog({ groupsRoot: dir, homeDir: dir })
  const approvalDefaults = new TeamApprovalDefaults(db.db)
  messages = []
  const teams = new Map<string, TeamIdentity>([['/repo', { teamId: 'team', groupsRoot: dir }], ['/other', { teamId: 'other', groupsRoot: dir }]])
  const manager = {
    whenRestored: () => Promise.resolve(),
    teamScopes: { resolve: async (teamPath: string) => teams.get(teamPath) },
    mailbox: { store: mail }, tasks, waitingFor: () => ({}), teamRecords: () => [], directory: { list: () => [] },
    getPendingRequests: () => [], groupProfileCounts: () => ({}),
    teamApprovalDefault: (teamId: string) => approvalDefaults.get(teamId),
    turnEnds: { finishedForTeam: () => [], since: () => [] }, recordOf: () => undefined, exhaustionEpisodes: () => [],
    planAttentionFacts: () => [], planSummaryRows: () => ({ landings: [], stops: [], stallAlerts: [], decisions: [], overrides: [], leadRevisions: [], leadPlanActions: [] }),
    validationDetail: { invalidate: () => {} },
    outboundAudit: { violationGroups: () => [], windowCounts: () => ({ allowed: 0, unknown: 0, violations: 0 }) },
    teams: { catalogForTeam: () => catalog, teamOf: () => undefined },
  } as unknown as ChatSessionManager
  connections = new ChatConnections(manager)
})
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const send = (message: ClientMessage, over = connection) => connections.handle(over, message)
const last = <T extends ServerMessage['type']>(type: T, from = messages) =>
  from.filter((message): message is Extract<ServerMessage, { type: T }> => message.type === type).at(-1)
/** A task sent back `rounds` times: that many results, each with failing findings (stage fixes-requested). */
async function stuckTask(rounds: number, teamId = 'team') {
  const task = await store.create({ teamId, title: 'Export', direction: 'CSV', creator: { kind: 'human', sessionId: null } }, '2026-10-14T00:00:00.000Z')
  for (let round = 0; round < rounds; round++) {
    const result = store.results.insert({ teamId, taskId: task.id, summary: 's', commit: null, diff: null, worktree: null, tests: [],
      limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'dev' } }, new Date(Date.UTC(2026, 9, 14, round)).toISOString())
    store.results.insertFindings({ teamId, taskId: task.id, resultId: result.id, handoffId: null, kind: 'review', verdict: 'fail',
      findings: 'no', author: { kind: 'agent', sessionId: 'reviewer' } }, new Date(Date.UTC(2026, 9, 14, round, 30)).toISOString())
  }
  return task
}
const watcher = async () => {
  const seen: ServerMessage[] = []
  const other = { send: (message: ServerMessage) => { seen.push(message) } }
  await connections.handle(other, { type: 'team-workspace-open', teamPath: '/repo' })
  return seen
}
const pushed = (seen: ServerMessage[]) => seen.filter(message => message.type === 'team-workspace' || message.type === 'team-workspace-snapshot').at(-1) as
  Extract<ServerMessage, { type: 'team-workspace' }> | undefined

describe('RC — the rework commands', () => {
  // @covers: team-workspace › The rework threshold is a team setting › Out of range
  test('RC1: 1, 11, 2.5, and a string are refused inline and nothing is stored', async () => {
    for (const rounds of [1, 11, 2.5, '4']) {
      await send({ type: 'team-workspace-rework-threshold-set', teamPath: '/repo', rounds: rounds as number })
      expect(last('team-workspace-rework-threshold-result')).toMatchObject({ teamPath: '/repo', ok: false })
    }
    expect(new ReworkStore(db.db).threshold('team')).toBe(3)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM team_settings').get()).toEqual({ n: 0 })
  })

  // @covers: team-workspace › The rework threshold is a team setting › Raising the threshold
  test('RC2: 4 is stored; a second subscribed view shows 4 and the stuck item follows the threshold', async () => {
    await stuckTask(3)
    const seen = await watcher()
    expect(pushed(seen)!.reworkAlertRounds).toBe(3)
    expect(pushed(seen)!.attention.map(item => item.kind)).toContain('rework-stuck')
    await send({ type: 'team-workspace-rework-threshold-set', teamPath: '/repo', rounds: 4 })
    await connections.flushWorkspace()
    expect(last('team-workspace-rework-threshold-result')).toEqual({ type: 'team-workspace-rework-threshold-result', teamPath: '/repo', ok: true, rounds: 4 })
    expect(pushed(seen)!.reworkAlertRounds).toBe(4)
    expect(pushed(seen)!.attention.map(item => item.kind)).not.toContain('rework-stuck')
    expect(pushed(seen)!.tasks[0]).toMatchObject({ reworkRounds: 3, reworkStuck: false })
  })

  // @covers: team-workspace › A task stuck in rework needs the human › Acknowledgement commands retain their response
  test('RC3: a replayed command id returns its original response after a later ack', async () => {
    const task = await stuckTask(3)
    await send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId: 'c1', taskId: task.id, rounds: 3, note: 'fine' })
    const first = last('team-workspace-rework-ack-result')!
    expect(first).toEqual({ type: 'team-workspace-rework-ack-result', teamPath: '/repo', commandId: 'c1', ok: true, taskId: task.id, rounds: 3 })
    // A fourth round, raised again, acknowledged under a new id.
    const result = store.results.insert({ teamId: 'team', taskId: task.id, summary: 's', commit: null, diff: null, worktree: null, tests: [],
      limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'dev' } }, '2026-10-14T08:00:00.000Z')
    store.results.insertFindings({ teamId: 'team', taskId: task.id, resultId: result.id, handoffId: null, kind: 'qa', verdict: 'fail',
      findings: 'no', author: { kind: 'agent', sessionId: 'qa' } }, '2026-10-14T08:30:00.000Z')
    await send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId: 'c2', taskId: task.id, rounds: 4 })
    expect(last('team-workspace-rework-ack-result')).toMatchObject({ commandId: 'c2', ok: true, rounds: 4 })
    await send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId: 'c1', taskId: task.id, rounds: 3, note: 'fine' })
    expect(last('team-workspace-rework-ack-result')).toEqual(first)
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM rework_acks').get()).toEqual({ n: 2 })
  })

  test('RC4: the same command id with a different payload is refused naming the field', async () => {
    const task = await stuckTask(3)
    const other = await stuckTask(3)
    await send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId: 'c1', taskId: task.id, rounds: 3 })
    for (const [change, field] of [[{ taskId: other.id }, 'taskId'], [{ rounds: 4 }, 'rounds'], [{ note: 'other' }, 'note']] as const) {
      await send(Object.assign({ type: 'team-workspace-rework-ack' as const, teamPath: '/repo', commandId: 'c1', taskId: task.id, rounds: 3 }, change))
      expect(last('team-workspace-rework-ack-result')).toMatchObject({ commandId: 'c1', ok: false, field })
    }
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM rework_acks').get()).toEqual({ n: 1 })
  })

  test('RC5: a task of another team is refused and nothing is recorded', async () => {
    const theirs = await stuckTask(3, 'other')
    await send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId: 'c1', taskId: theirs.id, rounds: 3 })
    expect(last('team-workspace-rework-ack-result')).toMatchObject({ ok: false, error: `Task ${theirs.id} is not a task of this team` })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM rework_acks').get()).toEqual({ n: 0 })
  })

  test('RC6: rounds that differ from the projected count, or an item no longer raised, are refused and the sender\'s view refreshed', async () => {
    const task = await stuckTask(3)
    await send({ type: 'team-workspace-open', teamPath: '/repo' })
    const before = messages.length
    await send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId: 'c1', taskId: task.id, rounds: 2 })
    await connections.flushWorkspace()
    expect(last('team-workspace-rework-ack-result')).toMatchObject({ ok: false })
    const stale = last('team-workspace-rework-ack-result')!
    expect(stale.ok === false ? stale.error : '').toContain('3 times now, not 2')
    // The unchanged read is resent to the stale sender.
    expect(messages.slice(before).some(message => message.type === 'team-workspace')).toBe(true)
    const quiet = await stuckTask(2)
    await send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId: 'c2', taskId: quiet.id, rounds: 2 })
    expect(last('team-workspace-rework-ack-result')).toMatchObject({ ok: false, error: 'This task no longer needs a rework decision' })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM rework_acks').get()).toEqual({ n: 0 })
  })

  // The Sol advisory's ack-concurrency cases (note-3c3455ae): both acks are
  // in flight across the team-path await before either records.
  test('concurrent acks: an identical pair records once and answers both alike; two keys for one raised item record only the first', async () => {
    const task = await stuckTask(3)
    const ack = (commandId: string) => send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId, taskId: task.id, rounds: 3 })
    await Promise.all([ack('c1'), ack('c1')])
    const answers = messages.filter(message => message.type === 'team-workspace-rework-ack-result')
    expect(answers).toHaveLength(2)
    expect(answers[1]).toEqual(answers[0])
    expect(answers[0]).toMatchObject({ ok: true })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM rework_acks').get()).toEqual({ n: 1 })
    const other = await stuckTask(3)
    messages = []
    const otherAck = (commandId: string) => send({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId, taskId: other.id, rounds: 3 })
    await Promise.all([otherAck('d1'), otherAck('d2')])
    const results = messages.filter(message => message.type === 'team-workspace-rework-ack-result')
    expect(results.map(message => message.ok)).toEqual([true, false])
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM rework_acks WHERE task_id = ?').get(other.id)).toEqual({ n: 1 })
  })
})

describe('RC8 — the real client store over the real connection', () => {
  test('a fresh workspace snapshot releases that team\'s waits whose answer was lost; another team\'s stay pending', async () => {
    useTeamReworkStore.setState({ thresholds: {}, acks: {} })
    useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
    const lost = () => {}
    useTeamReworkStore.getState().setThreshold(lost, '/repo', 4)
    useTeamReworkStore.getState().acknowledge(lost, '/repo', 'task-1', 3)
    useTeamReworkStore.getState().setThreshold(lost, '/other', 5)
    useTeamWorkspaceDataStore.getState().beginFullOpen('/repo', { requestId: 'rework-reconnect', closedRows: false, activation: {} })
    // The reconnect's open reply, through the real server and the client router.
    const browser = { send: (message: ServerMessage) => handleTeamMessage(message as never, {} as never) }
    await connections.handle(browser, { type: 'team-workspace-open', teamPath: '/repo', requestId: 'rework-reconnect' })
    const state = useTeamReworkStore.getState()
    expect(state.thresholds['/repo']).toMatchObject({ pending: false })
    expect(state.acks['/repo']!['task-1']).toMatchObject({ pending: false })
    expect(state.thresholds['/other']).toMatchObject({ pending: true })
  })


  test('RC8: the store sends both typed commands, the handlers answer, and the router applies the results and the snapshot', async () => {
    useTeamReworkStore.setState({ thresholds: {}, acks: {} })
    useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
    const task = await stuckTask(3)
    // The browser side: frames from the server go through the client's router into its stores.
    const browser = { send: (message: ServerMessage) => handleTeamMessage(message as never, {} as never) }
    const wire: ClientMessage[] = []
    const sendFromClient = (message: ClientMessage) => { wire.push(message); void connections.handle(browser, message) }
    useTeamWorkspaceDataStore.getState().beginFullOpen('/repo', { requestId: 'rework-open', closedRows: false, activation: {} })
    await connections.handle(browser, { type: 'team-workspace-open', teamPath: '/repo', requestId: 'rework-open' })
    expect(useTeamWorkspaceDataStore.getState().views['/repo']!.snapshot!.reworkAlertRounds).toBe(3)
    useTeamReworkStore.getState().setThreshold(sendFromClient, '/repo', 11)
    await connections.flushWorkspace()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(useTeamReworkStore.getState().thresholds['/repo']).toMatchObject({ pending: false })
    expect(useTeamReworkStore.getState().thresholds['/repo']!.error).toContain('2 to 10')
    useTeamReworkStore.getState().setThreshold(sendFromClient, '/repo', 4)
    await new Promise(resolve => setTimeout(resolve, 0))
    await connections.flushWorkspace()
    expect(useTeamReworkStore.getState().thresholds['/repo']).toEqual({ pending: false, error: null })
    expect(useTeamWorkspaceDataStore.getState().views['/repo']!.snapshot!.reworkAlertRounds).toBe(4)
    useTeamReworkStore.getState().setThreshold(sendFromClient, '/repo', 3)
    await new Promise(resolve => setTimeout(resolve, 0))
    await connections.flushWorkspace()
    useTeamReworkStore.getState().acknowledge(sendFromClient, '/repo', task.id, 3, 'ok')
    await new Promise(resolve => setTimeout(resolve, 0))
    await connections.flushWorkspace()
    const ack = useTeamReworkStore.getState().acks['/repo']![task.id]!
    expect(ack).toMatchObject({ pending: false, error: null, done: true, rounds: 3 })
    expect(wire.map(message => message.type)).toEqual(['team-workspace-rework-threshold-set', 'team-workspace-rework-threshold-set',
      'team-workspace-rework-threshold-set', 'team-workspace-rework-ack'])
    expect(wire.at(-1)).toEqual({ type: 'team-workspace-rework-ack', teamPath: '/repo', commandId: ack.commandId, taskId: task.id, rounds: 3, note: 'ok' })
    const snapshot = useTeamWorkspaceDataStore.getState().views['/repo']!.snapshot!
    expect(snapshot.attention.filter(item => item.kind === 'rework-stuck')).toEqual([])
    expect(snapshot.tasks[0]).toMatchObject({ reworkRounds: 3, reworkStuck: false })
  })
})

/** Every non-test server source file, relative to the repository root. */
function serverSources(): string[] {
  const root = path.resolve(import.meta.dir, '..')
  const out: string[] = []
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(full) } else if (entry.name.endsWith('.ts')) out.push(full)
    }
  }
  walk(root)
  return out.map(file => path.relative(path.resolve(root, '..', '..'), file)).sort()
}

describe('RC7: only the human reaches the rework writes', () => {
  // @covers: team-workspace › A task stuck in rework needs the human › Only the human acknowledges rework
  test('RC7: the writes are reached only from the human workspace commands', () => {
    const writers = serverSources().filter(file => {
      const text = fs.readFileSync(path.resolve(import.meta.dir, '..', '..', '..', file), 'utf8')
      return /setThreshold\(|\.record\(\{ teamId|INSERT INTO team_settings|INSERT INTO rework_acks|acknowledgeRework\(|setReworkThreshold\(/.test(text)
    })
    expect(writers).toEqual(['src/server/team/reworkCommands.ts', 'src/server/team/reworkStore.ts', 'src/server/team/workspaceConnections.ts'])
  })

  test('RC7: no registered kawai-team tool is named for rework, and an agent tool call cannot reach the commands', async () => {
    const mailbox = new TeamMailbox(new MailboxStore(db.db), { getSession: () => undefined, homeDir: dir })
    const server = await createMailboxServer(mailbox, 'dev', {})
    const registered = Object.keys((server.instance as unknown as { _registeredTools: Record<string, unknown> })._registeredTools)
    expect(registered.length).toBeGreaterThan(0)
    expect(registered.filter(name => /rework|threshold|settings/i.test(name))).toEqual([])
    await server.instance.close()
  })

  // Lead decision-7adee621: the managed agent tool surface both runtimes bind
  // (the shared team tool table through the package's tool set) refuses a
  // call by either command's name, and storage is unchanged.
  test('RC7: a Claude or Codex agent calling either command by name through the bound team tool set is refused and nothing is stored', async () => {
    const task = await stuckTask(3)
    const mailbox = new TeamMailbox(new MailboxStore(db.db), { getSession: () => undefined, homeDir: dir })
    const bound = bindToolSet(teamToolSet(teamToolTable(mailbox, 'dev', {})))!
    expect(bound.tools.length).toBeGreaterThan(0)
    const calls: Array<[string, unknown]> = [
      ['team-workspace-rework-ack', { teamPath: '/repo', commandId: 'c1', taskId: task.id, rounds: 3 }],
      ['team_workspace_rework_ack', { team_path: '/repo', command_id: 'c1', task_id: task.id, rounds: 3 }],
      ['team-workspace-rework-threshold-set', { teamPath: '/repo', rounds: 5 }],
      ['team_workspace_rework_threshold_set', { team_path: '/repo', rounds: 5 }],
    ]
    for (const [tool, args] of calls) {
      const result = await bound.invoke({ namespace: bound.namespace, tool, arguments: args, toolCallId: 't', turnId: null, runtimeSessionId: null } as never)
      expect([tool, result.isError, String(result.content).startsWith('Refused:')]).toEqual([tool, true, true])
    }
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM rework_acks').get()).toEqual({ n: 0 })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM team_settings').get()).toEqual({ n: 0 })
  })
})

describe('MG — migration 32', () => {
  test('MG1, MG3: from version 31 the migration creates team_settings and rework_acks and leaves team_approval_defaults untouched', () => {
    const migration = MIGRATIONS.find(entry => entry.name === 'team-rework-settings')!
    // Version 32, right after 31; later changes may register after it (process-workflow is 33).
    expect([migration.version, MIGRATIONS[MIGRATIONS.indexOf(migration) - 1]!.version]).toEqual([32, 31])
    const target = path.join(dir, 'upgrade.sqlite')
    initDatabase({ path: target, migrations: MIGRATIONS.filter(entry => entry.version < 32) }).close()
    const before = new Database(target)
    expect(before.prepare("SELECT name FROM sqlite_master WHERE name IN ('team_settings', 'rework_acks')").all()).toEqual([])
    before.prepare("INSERT INTO team_approval_defaults (team_id, policy, updated_at) VALUES ('team', 'auto', '2026-10-14T00:00:00.000Z')").run()
    before.close()
    const after = initDatabase({ path: target })
    expect(after.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('team_settings', 'rework_acks') ORDER BY name").all())
      .toEqual([{ name: 'rework_acks' }, { name: 'team_settings' }])
    // MG3: the approval defaults are untouched.
    expect(after.db.prepare('SELECT team_id, policy, updated_at FROM team_approval_defaults').all())
      .toEqual([{ team_id: 'team', policy: 'auto', updated_at: '2026-10-14T00:00:00.000Z' }])
    after.close()
  })

  test('MG2: an absent team_settings row reads as threshold 3; the table refuses values outside 2–10', () => {
    const rework = new ReworkStore(db.db)
    expect(rework.threshold('team')).toBe(3)
    expect(rework.ackedRounds('team')).toEqual(new Map())
    expect(() => db.db.prepare("INSERT INTO team_settings (team_id, rework_alert_rounds, updated_at) VALUES ('t', 1, '')").run()).toThrow()
    rework.setThreshold('team', 10)
    expect(rework.threshold('team')).toBe(10)
  })
})
