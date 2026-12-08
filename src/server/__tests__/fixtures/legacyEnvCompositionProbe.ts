// legacyEnvCompositionProbe.ts - Child process for checkpoint 1.7 of
// rename-agentboard-to-kawai (legacyEnvComposition.test.ts). It loads the real
// `config.ts` from the environment its parent gives it, then builds the two
// production consumers bootstrap.ts builds: `RemoteSessionService` (whose
// poller takes `config.remoteHosts`) and `createWebSocketHandlers` (whose
// `perMessageDeflate` is `the hub's resolved mode`). The poller's `start`
// is replaced so no SSH command runs. It prints one JSON line on stdout.
import { RemoteSessionPoller } from '../../remoteSessions'

RemoteSessionPoller.prototype.start = function start() {}

const { RemoteSessionService } = await import('../../remote/RemoteSessionService')
const { createWebSocketHandlers } = await import('../../ws/socketHandlers')
const { ConnectionHub } = await import('../../ws/ConnectionHub')
const { config } = await import('../../config')

const remote = new RemoteSessionService({
  registry: {} as never,
  broadcast: () => {},
  send: () => {},
})
const handlers = createWebSocketHandlers({
  hub: new ConnectionHub({ wsDeflate: config.wsDeflate }),
  registry: {},
  remote,
  workspaceCoordinator: {},
  terminal: {},
  chatConnections: {},
  existingChatPeer: () => undefined,
  handleMessage: () => {},
} as never)

const result = {
  // The local host's own status row is always present; the rest are the
  // poller's hosts.
  remoteHosts: remote.getHostStatuses().map((status) => status.host).filter((host) => host !== config.hostLabel),
  wsDeflate: config.wsDeflate,
  perMessageDeflate: handlers.perMessageDeflate,
  chatEnvKeys: Object.keys(config.chatProviderEnv).sort(),
}
remote.stop()
process.stdout.write(`PROBE ${JSON.stringify(result)}\n`)
process.exit(0)
