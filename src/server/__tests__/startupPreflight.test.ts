// startupPreflight.test.ts - Table T rows T7 and T8 for startup pruning
// (rename-agentboard-to-kawai Decision 3): orphaned per-connection viewers
// under the managed `kawai-ws-` and the legacy `agentboard-ws-` prefixes are
// killed while their session group keeps a member that is not pruned;
// attached ones, base sessions (the configured base even under a ws prefix),
// other names, ungrouped (independent) ws-named sessions, and viewers whose
// group has no surviving member in a listing taken just before the kill never
// are (I3). Kills target the stable session id.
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

type Row = [string, number, string | null]

/**
 * Rows of `[name, attached, group]`; a null group lists the session ungrouped,
 * and a session's id is `$` plus its name. The first `list-sessions` returns
 * `sessions`; call n (1-based) returns `later[n - 1]`, else the last listing.
 * Returns the names of the killed sessions, mapped back from the kill target.
 */
function runPrune(sessions: Row[], later: Row[][] = []): string[] {
  const killed: string[] = []
  const listings = [sessions, ...later]
  let lists = 0
  const render = (rows: Row[]) => rows
    .map(([name, attached, group]) => [`$${name}`, name, String(attached), group === null ? '0' : '1', group ?? ''].join(TMUX_FIELD_SEPARATOR))
    .join('\n')
  bunAny.spawnSync = ((args: string[]) => {
    const subcommand = args[1] === '-u' ? args[2] : args[1]
    if (subcommand === 'kill-session') {
      const target = args[args.indexOf('-t') + 1]!
      expect(target.startsWith('$')).toBe(true)
      killed.push(target.slice(1))
    }
    const listing = subcommand === 'list-sessions' ? render(listings[Math.min(lists++, listings.length - 1)]!) : ''
    return {
      exitCode: 0,
      stdout: Buffer.from(listing),
      stderr: Buffer.from(''),
    } as ReturnType<typeof Bun.spawnSync>
  }) as typeof Bun.spawnSync
  pruneOrphanedWsSessions()
  return killed
}

describe('pruneOrphanedWsSessions — T7/T8', () => {
  // @covers: runtime-naming › Legacy per-connection tmux sessions are pruned › Leftover legacy viewer sessions are removed
  test('T7: orphaned kawai-ws-* and agentboard-ws-* viewers of a live base are pruned; T8: base sessions never are', () => {
    config.tmuxSession = 'kawai'
    config.pruneWsSessions = true
    const killed = runPrune([
      ['kawai', 0, 'kawai'],
      ['agentboard', 0, 'agentboard'],
      ['kawai-ws-a', 0, 'kawai'],
      ['agentboard-ws-abc', 0, 'agentboard'],
      ['agentboard-ws-live', 1, 'agentboard'],
      ['agentboard-dev', 0, null],
      ['work', 0, null],
    ])
    expect(killed).toEqual(['kawai-ws-a', 'agentboard-ws-abc'])
  })

  // Review F3: a ws-prefixed session whose windows live nowhere else is never killed.
  test('I3: an ungrouped ws-named session and viewers whose group has no surviving member keep their windows', () => {
    config.tmuxSession = 'kawai'
    config.pruneWsSessions = true
    expect(runPrune([
      ['kawai', 0, 'kawai'],
      ['agentboard-ws-independent', 0, null],
      ['kawai-ws-independent', 0, null],
      ['kawai-ws-orphan-a', 0, 'gone-base'],
      ['agentboard-ws-orphan-b', 0, 'gone-base'],
      // An attached viewer keeps its group alive, so the unattached one may go.
      ['agentboard-ws-held', 1, 'held-base'],
      ['agentboard-ws-spare', 0, 'held-base'],
    ])).toEqual(['agentboard-ws-spare'])
  })

  test('T7 under a TMUX_SESSION override still prunes the legacy prefix', () => {
    config.tmuxSession = 'work'
    config.pruneWsSessions = true
    expect(runPrune([
      ['work-ws-1', 0, 'work'], ['agentboard-ws-2', 0, 'work'], ['kawai-ws-3', 0, 'work'], ['work', 0, 'work'],
    ])).toEqual(['work-ws-1', 'agentboard-ws-2'])
  })

  // Review F3 round 2: a configured base under a ws prefix is never pruned (T8).
  test('T8: a configured base whose name carries the legacy ws prefix is never pruned', () => {
    config.tmuxSession = 'agentboard-ws-work'
    config.pruneWsSessions = true
    expect(runPrune([
      ['agentboard-ws-work', 0, 'agentboard-ws-work'],
      ['peer', 0, 'agentboard-ws-work'],
      ['agentboard-ws-work-ws-1', 0, 'agentboard-ws-work'],
    ])).toEqual(['agentboard-ws-work-ws-1'])
  })

  // Review F3 round 2: each kill is decided on a fresh listing, never the first snapshot (I3).
  test('I3: a base that disappears after the first listing keeps its last viewer; a viewer gone or reattached meanwhile is skipped', () => {
    config.tmuxSession = 'kawai'
    config.pruneWsSessions = true
    expect(runPrune(
      [['kawai', 0, 'kawai'], ['agentboard-ws-viewer', 0, 'kawai']],
      [[['agentboard-ws-viewer', 0, 'kawai']]],
    )).toEqual([])
    expect(runPrune(
      [['kawai', 0, 'kawai'], ['kawai-ws-a', 0, 'kawai'], ['kawai-ws-b', 0, 'kawai'], ['kawai-ws-c', 0, 'kawai']],
      [
        [['kawai', 0, 'kawai'], ['kawai-ws-a', 1, 'kawai'], ['kawai-ws-b', 0, 'kawai'], ['kawai-ws-c', 0, 'kawai']],
        [['kawai', 0, 'kawai'], ['kawai-ws-a', 1, 'kawai'], ['kawai-ws-c', 0, 'kawai']],
        [['kawai', 0, 'kawai'], ['kawai-ws-a', 1, 'kawai'], ['kawai-ws-c', 0, 'kawai']],
      ],
    )).toEqual(['kawai-ws-c'])
  })

  test('pruning disabled kills nothing', () => {
    config.pruneWsSessions = false
    expect(runPrune([['kawai', 0, 'kawai'], ['agentboard-ws-abc', 0, 'kawai']])).toEqual([])
  })
})
