// startupPreflight.test.ts - Table T rows T7 and T8 for startup pruning
// (rename-agentboard-to-kawai Decision 3): orphaned per-connection viewers
// under the managed `kawai-ws-` and the legacy `agentboard-ws-` prefixes are
// killed while their session group keeps a member that is not pruned;
// attached ones, base sessions (the configured base even under a ws prefix),
// other names, ungrouped (independent) ws-named sessions, and viewers whose
// group has no surviving member never are (I3). Each kill runs under the
// server-side guard (`wsPruneGuard`) for the viewer's stable session id.
import { afterEach, describe, expect, test } from 'bun:test'
import { config } from '../config'
import { literalPattern, pruneOrphanedWsSessions, wsPruneGuard } from '../startupPreflight'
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
 * and a session's id is `$` plus its row index. Returns the names of the
 * sessions the prune asked the server to kill under its guard (the mock's
 * server always lets the guard pass; the real guard runs on a private socket
 * in tmuxSessionRename.integration.test.ts).
 */
function runPrune(sessions: Row[], commands: string[][] = []): string[] {
  const killed: string[] = []
  const listing = sessions
    .map(([name, attached, group], index) => [`$${index}`, name, String(attached), group === null ? '0' : '1', group ?? ''].join(TMUX_FIELD_SEPARATOR))
    .join('\n')
  bunAny.spawnSync = ((args: string[]) => {
    commands.push(args)
    const subcommand = args[1] === '-u' ? args[2] : args[1]
    if (subcommand === 'kill-session') throw new Error('an unguarded kill-session')
    if (subcommand === 'if-shell') {
      const target = args[args.indexOf('-t') + 1]!
      expect(args.at(-1)).toBe(`kill-session -t '${target}'`)
      killed.push(sessions[Number(target.slice(1))]![0])
    }
    return {
      exitCode: subcommand === 'has-session' ? 1 : 0,
      stdout: Buffer.from(subcommand === 'list-sessions' ? listing : ''),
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

  // Review F3 round 2 and F5: the kill is conditional on the server, for every group name.
  test('I3: every kill runs under the server-side guard for its viewer id and group, including a group named work+ops', () => {
    config.tmuxSession = 'kawai'
    config.pruneWsSessions = true
    const commands: string[][] = []
    expect(runPrune([
      ['kawai', 0, 'kawai'],
      ['kawai-ws-a', 0, 'kawai'],
      ['work+ops', 0, 'work+ops'],
      ['agentboard-ws-review', 0, 'work+ops'],
    ], commands)).toEqual(['kawai-ws-a', 'agentboard-ws-review'])
    const guarded = commands.filter((args) => args[1] === 'if-shell')
    expect(guarded.map((args) => args.slice(0, 5))).toEqual([
      ['tmux', 'if-shell', '-F', '-t', '$1'],
      ['tmux', 'if-shell', '-F', '-t', '$3'],
    ])
    expect(guarded[0]![5]).toBe(wsPruneGuard('$1', 'kawai', 'kawai', ['kawai-ws-', 'agentboard-ws-'])!)
    expect(guarded[1]![5]).toBe(wsPruneGuard('$3', 'work+ops', 'kawai', ['kawai-ws-', 'agentboard-ws-'])!)
  })

  // Review F5: every name enters the guard as one exact literal pattern; only a non-id viewer is refused.
  test('the guard matches group, base and prefixes as exact literal patterns and refuses only a viewer that is not a session id', () => {
    expect(wsPruneGuard('kawai-ws-a', 'kawai', 'kawai', ['kawai-ws-'])).toBeNull()
    expect(literalPattern('#[literal]')).toBe('[#]\\[literal\\]')
    expect(literalPattern('a,b}c*d?e\\f')).toBe('a[#,]b[#}]c\\*d\\?e\\\\f')
    expect(literalPattern('work+ops')).toBe('work+ops')
    const guard = wsPruneGuard('$1', '#[literal]', 'b*s', ['b*s-ws-'])!
    expect(guard).toContain('#{m:[#]\\[literal\\],#{session_group}}')
    expect(guard).toContain('#{==:#{m:b\\*s,#{session_name}},0}')
    expect(guard).toContain('#{m:b\\*s-ws-*,#{session_name}}')
    expect(guard).not.toContain('#{==:#{session_group}')
  })

  test('pruning disabled kills nothing', () => {
    config.pruneWsSessions = false
    expect(runPrune([['kawai', 0, 'kawai'], ['agentboard-ws-abc', 0, 'kawai']])).toEqual([])
  })
})
