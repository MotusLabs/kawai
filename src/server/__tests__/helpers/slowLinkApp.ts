// Disposable child for the real workspace WebSocket tests. Only host I/O
// is replaced. Task writes, team resolution, publication and sockets use bootstrap.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { mock } from 'bun:test'
import { refuseWithoutPrivateTmuxSocket } from './fixtureTmuxSocket'
import type { Serve, Server } from 'bun'
import type { TerminalProxyOptions } from '../../terminal'

const root = process.argv[2]
assert(root && path.basename(root).startsWith('kawai-slow-link-fixture-'))
const database = path.join(root, 'team.db')
assert.equal(process.env.KAWAI_DB_PATH, database)
assert.equal(process.env.HOME, root)
assert.equal(process.env.KAWAI_PROJECT_DIR, root)
// Before any tmux call: the startup listing must ask tmux on this fixture's
// own socket directory (runTmux passes this env through).
refuseWithoutPrivateTmuxSocket(root)
const project = path.join(root, 'team')
mkdirSync(project)
const { cleanGitEnv } = await import('../../git/gitCommand')
const init = spawnSync('git', ['init', '-q', project], { env: cleanGitEnv(), encoding: 'utf8' })
assert.equal(init.status, 0, init.stderr)
const teamId = path.join(project, '.git')

const { freshTestDatabase } = await import('./testDatabase')
const { TaskStore } = await import('../../team/taskStore')
const { AssignmentStore } = await import('../../team/assignmentStore')
const { MailboxStore } = await import('../../team/mailboxStore')
const { SessionDirectory } = await import('../../team/sessionDirectory')
const db = freshTestDatabase(database)
const now = '2026-10-17T00:00:00.000Z'
db.insertChatSession({
  sessionId: 'chat-fixture-archived', name: 'Archived fixture', sdkSessionId: null,
  projectPath: project, status: 'waiting', createdAt: now, lastActivityAt: now,
})
db.updateChatSession('chat-fixture-archived', { archivedAt: now })
if (process.env.KAWAI_STATIC_DIR) {
  db.insertChatSession({
    sessionId: 'chat-fixture-live', name: 'Live fixture', sdkSessionId: null,
    projectPath: project, status: 'waiting', createdAt: now, lastActivityAt: now,
  })
}
const directory = new SessionDirectory(db.db)
db.db.transaction(() => {
  directory.upsert(teamId, { sessionId: 'chat-open-accountable', name: 'Open accountable', group: null }, now)
  directory.upsert(teamId, { sessionId: 'chat-done-accountable', name: 'Done accountable', group: null }, now)
  for (let index = 0; index < 1069; index++) {
    directory.upsert(teamId, { sessionId: `chat-unreferenced-${index}`, name: `Archive ${index}`, group: null }, now)
  }
})()
const mail = new MailboxStore(db.db)
const assignments = new AssignmentStore(db.db, mail)
const tasks = new TaskStore(db.db, mail, assignments)
const creator = { kind: 'human', sessionId: null } as const
function addTask(id: string, title: string, accountable?: string, group?: string) {
  const task = tasks.create({ id, title, teamId, creator, direction: 'Fixture task' }, now)
  if (accountable) {
    const instruction = mail.enqueue({
      teamId, toKind: group ? 'group' : 'session', toId: group ?? accountable, fromSession: null, fromGroup: null,
      originPath: project, body: task.direction, taskId: task.id,
    }, now)
    assignments.insert({
      teamId, taskId: task.id, requestKey: `assign-${id}`, targetKind: group ? 'group' : 'session', targetId: group ?? accountable,
      role: group ?? null, instruction: task.direction, messageId: instruction.id, creator,
    }, now)
    assert(mail.claim(instruction.id, accountable, now))
    assert(mail.markDelivered(instruction.id, now))
  }
  return task
}
const open = addTask('task-open', 'Open fixture task', 'chat-open-accountable')
const done = addTask('task-done', 'Done fixture task', 'chat-done-accountable', 'fixture-devs')
const cancelled = addTask('task-cancelled', 'Cancelled fixture task')
const baseline = addTask('task-baseline', 'Baseline acceptance ' + 'é'.repeat(10_000))
assert.equal(tasks.setStatus(done.id, 'done')?.status, 'done')
assert.equal(tasks.setStatus(cancelled.id, 'cancelled')?.status, 'cancelled')
assert.equal(tasks.derived(open.id).assignment?.state, 'delivered')
for (const task of [baseline, done]) {
  tasks.results.insert({
    teamId, taskId: task.id, summary: 'Fixture result', commit: null, diff: 'fixture.patch', worktree: null,
    tests: [], limitations: null, taskRevision: task.revision,
    submittedBy: { kind: 'agent', sessionId: 'chat-done-accountable' },
  }, now)
}
assignments.close()
db.close()

const { config } = await import('../../config')
assert.equal(config.hostname, '127.0.0.1')
assert.equal(config.tmuxSession, 'slow-link-fixture')
assert.deepEqual(config.remoteHosts, [])
mock.module('../../prerequisites', () => ({ ensureTmux() {} }))
const { SessionManager } = await import('../../SessionManager')
SessionManager.prototype.ensureSession = () => ({ canPruneWsSessions: false, rewriteLegacyTargets: false, renamedLegacySession: false })
SessionManager.prototype.scrubLeakedGlobalEnvironment = () => []
const { SessionRefreshLoop } = await import('../../refresh/SessionRefreshLoop')
SessionRefreshLoop.prototype.start = () => {}
SessionRefreshLoop.prototype.completeStartupVerification = async () => {}
const terminal = { ...await import('../../terminal') }
mock.module('../../terminal', () => ({
  ...terminal,
  resolveTerminalMode: () => 'pty',
  createTerminalProxy(options: TerminalProxyOptions) {
    assert.equal(options.baseSession, config.tmuxSession)
    assert.equal(typeof options.onData, 'function')
    return { start: async () => {}, dispose: async () => {} }
  },
}))
const serverInfo = { ...await import('../../routes/serverInfo') }
mock.module('../../routes/serverInfo', () => ({ ...serverInfo, getTailscaleIp: () => null }))
mock.module('../../updates/updateChecker', () => ({
  startUpdateChecker(options: { onChange: unknown }) {
    assert.equal(typeof options.onChange, 'function')
    return { getState: () => null }
  },
}))
const preflight = { ...await import('../../startupPreflight') }
mock.module('../../startupPreflight', () => ({
  ...preflight,
  checkPortAvailable(port: number) { assert.equal(port, config.port) },
}))
const serve = Bun.serve.bind(Bun)
Bun.serve = function <Data = undefined, Routes extends string = never>(options: Serve.Options<Data, Routes>): Server<Data> {
  assert.equal(options.port, config.port)
  assert.equal(options.hostname, '127.0.0.1')
  const server = serve<Data, Routes>({ ...options, port: 0 })
  process.send?.({ port: server.port })
  return server
}
const { startServer } = await import('../../bootstrap')
startServer()
