// startupPreflight.test.ts - Table T rows T7 and T8 for startup pruning
// (rename-agentboard-to-kawai Decision 3): orphaned per-connection sessions
// under the managed `kawai-ws-` and the legacy `agentboard-ws-` prefixes are
// killed; attached ones, base sessions, and other names never are.
import { afterEach, describe, expect, test } from 'bun:test'
import { config } from '../config'
import { pruneOrphanedWsSessions } from '../startupPreflight'
import { TMUX_FIELD_SEPARATOR } from '../tmuxFormat'

const bunAny = Bun as typeof Bun & { spawnSync: typeof Bun.spawnSync }
const originalSpawnSync = bunAny.spawnSync
const originalSession = config.tmuxSession
const originalPrune = config.pruneWsSessions

afterEach(() => {
  bunAny.spawnSync = originalSpawnSync
  config.tmuxSession = originalSession
  config.pruneWsSessions = originalPrune
})

function runPrune(sessions: [string, number][]): string[] {
  const killed: string[] = []
  const listing = sessions.map(([name, attached]) => `${name}${TMUX_FIELD_SEPARATOR}${attached}`).join('\n')
  bunAny.spawnSync = ((args: string[]) => {
    const subcommand = args[1] === '-u' ? args[2] : args[1]
    if (subcommand === 'kill-session') killed.push(args[args.indexOf('-t') + 1]!)
    return {
      exitCode: 0,
      stdout: Buffer.from(subcommand === 'list-sessions' ? listing : ''),
      stderr: Buffer.from(''),
    } as ReturnType<typeof Bun.spawnSync>
  }) as typeof Bun.spawnSync
  pruneOrphanedWsSessions()
  return killed
}

describe('pruneOrphanedWsSessions — T7/T8', () => {
  // @covers: runtime-naming › Legacy per-connection tmux sessions are pruned › Leftover legacy viewer sessions are removed
  test('T7: orphaned kawai-ws-* and agentboard-ws-* are pruned; T8: base sessions never are', () => {
    config.tmuxSession = 'kawai'
    config.pruneWsSessions = true
    const killed = runPrune([
      ['kawai', 0],
      ['agentboard', 0],
      ['kawai-ws-a', 0],
      ['agentboard-ws-abc', 0],
      ['agentboard-ws-live', 1],
      ['agentboard-dev', 0],
      ['work', 0],
    ])
    expect(killed).toEqual(['kawai-ws-a', 'agentboard-ws-abc'])
  })

  test('T7 under a TMUX_SESSION override still prunes the legacy prefix', () => {
    config.tmuxSession = 'work'
    config.pruneWsSessions = true
    expect(runPrune([['work-ws-1', 0], ['agentboard-ws-2', 0], ['kawai-ws-3', 0], ['work', 0]])).toEqual(['work-ws-1', 'agentboard-ws-2'])
  })

  test('pruning disabled kills nothing', () => {
    config.pruneWsSessions = false
    expect(runPrune([['agentboard-ws-abc', 0]])).toEqual([])
  })
})
