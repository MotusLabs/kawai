// Child process for the digest startup oracle (startup process_digest_failed,
// 2026-12-19): the real bootstrap over a database that knows one team and
// whose scheduler heartbeat is days old, so a digest is due the moment the
// server starts — the state after downtime. Only host I/O is replaced, as in
// slowLinkApp and boundedChatApp: the manager, the workflow, the publication
// and the listener are bootstrap's own.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { mock } from 'bun:test'
import { refuseWithoutPrivateTmuxSocket } from './fixtureTmuxSocket'
import type { Serve, Server } from 'bun'
import type { TerminalProxyOptions } from '../../terminal'

const root = process.argv[2]
assert(root && path.basename(root).startsWith('kawai-digest-startup-'))
const database = path.join(root, 'sessions.db')
assert.equal(process.env.KAWAI_DB_PATH, database)
assert.equal(process.env.HOME, root)
// tmux commands go to a socket directory of this fixture's own (and no TMUX
// override), so the startup listing reads no session of the host's tmux
// server. Refuses before the first tmux call, before the base TMUX_TMPDIR
// assertion did.
refuseWithoutPrivateTmuxSocket(root)
// The instant the scheduler last ran, before the downtime.
const heartbeat = Number(process.env.KAWAI_DIGEST_STARTUP_HEARTBEAT)
assert(Number.isFinite(heartbeat) && heartbeat > 0)
const project = path.join(root, 'team')
mkdirSync(project)

const { freshTestDatabase } = await import('./testDatabase')
const { SessionDirectory } = await import('../../team/sessionDirectory')
const { DigestStore } = await import('../../metrics/workflow/digestStore')
const db = freshTestDatabase(database)
const now = new Date(heartbeat).toISOString()
// One archived chat session makes the directory a team Kawai has durable rows for.
const session = { sessionId: 'digest-fixture', name: 'Digest fixture' }
db.insertChatSession({ ...session, sdkSessionId: null, projectPath: project, status: 'waiting', createdAt: now, lastActivityAt: now })
db.updateChatSession(session.sessionId, { archivedAt: now })
new SessionDirectory(db.db).upsert(project, { ...session, group: null }, now)
// The row `DigestScheduler.stop` writes at shutdown.
new DigestStore(db.db).setState('heartbeat', String(heartbeat))
db.close()

const { config } = await import('../../config')
assert.equal(config.hostname, '127.0.0.1')
assert.equal(config.tmuxSession, 'digest-startup-fixture')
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
  // The OS picks an unused loopback port; the fetch and websocket callbacks
  // are exactly the ones bootstrap supplies.
  const server = serve<Data, Routes>({ ...options, port: 0 })
  process.send?.({ port: server.port })
  return server
}
const { startServer } = await import('../../bootstrap')
startServer()
