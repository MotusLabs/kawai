// tmuxSessionRename.integration.test.ts - Checkpoint 4.6 of
// rename-agentboard-to-kawai on a real tmux server behind a private
// TMUX_TMPDIR socket (never the owner's server, I4): the production
// `SessionManager.ensureSession` (default tmux runner and default legacy
// name) renames a windowed `agentboard` session to `kawai` with every window
// kept, and startup's own step (`ensureManagedSessionAtStartup`, the function
// bootstrap calls) moves the stored targets (T3). A raced rename (T5) leaves
// `agentboard` untouched and rewrites nothing. The production prune, run in a
// child launched on the same private socket, kills a grouped viewer whose
// base keeps its windows and never an independent or orphaned windowed
// session under a ws prefix, a configured base under a ws prefix, or the last
// holder of a group whose base goes away after the prune's listing; the
// server-side guard is checked directly on the same socket, for group names
// holding format and glob characters too, as exact literal patterns that no
// near-miss group or base matches (T7, T8, I3, review F5). beforeAll starts
// the private server with `exit-empty` off and keeps it alive for the whole
// file, so an emptying kill (each reset loop before a new setup) never
// leaves the next command to reach the socket while the server is shutting
// down (A3).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { SessionManager } from '../SessionManager'
import { config } from '../config'
import { initDatabase } from '../db'
import { ensureManagedSessionAtStartup, wsPruneGuard } from '../startupPreflight'
import { createTmuxTmpDir, isTmuxAvailable } from './testEnvironment'

const tmuxAvailable = isTmuxAvailable()

function makeRow(sessionId: string, currentWindow: string) {
  return {
    sessionId, logFilePath: `/tmp/${sessionId}.jsonl`, projectPath: '/tmp/p', slug: null,
    agentType: 'claude' as const, displayName: sessionId, createdAt: '2026-12-01T00:00:00.000Z',
    lastActivityAt: '2026-12-01T00:00:00.000Z', lastUserMessage: null, currentWindow, isPinned: false,
    lastResumeError: null, lastKnownLogSize: null, isCodexExec: false, launchCommand: null,
  }
}

if (!tmuxAvailable) {
  test.skip('tmux not available - skipping the tmux session rename checkpoint', () => {})
} else {
  describe('tmux session rename on a private tmux server', () => {
    let tmuxTmpDir = ''
    const originalTmpDir = process.env.TMUX_TMPDIR
    const originalOverridden = config.tmuxSessionOverridden

    function tmux(...args: string[]): string {
      const result = Bun.spawnSync(['tmux', ...args], {
        env: { ...process.env, TMUX_TMPDIR: tmuxTmpDir },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      if (result.exitCode !== 0) throw new Error(result.stderr.toString() || `tmux ${args[0]} failed`)
      return result.stdout.toString().trim()
    }

    function sessions(): string[] {
      try {
        return tmux('list-sessions', '-F', '#{session_name}').split('\n').filter(Boolean).sort()
      } catch {
        return []
      }
    }

    function windowIds(session: string): string[] {
      return tmux('list-windows', '-t', `=${session}`, '-F', '#{window_id}').split('\n').filter(Boolean)
    }

    beforeAll(() => {
      tmuxTmpDir = createTmuxTmpDir('kawai-rename-tmux-')
      // The production runner hands tmux `sanitizedTmuxEnv()` built from
      // process.env, so every tmux call below lands on the private socket.
      process.env.TMUX_TMPDIR = tmuxTmpDir
      config.tmuxSessionOverridden = false
      // Keep the private server alive for the whole file: tmux's exit-empty
      // default would end it whenever a reset (an emptying kill loop) removes
      // the last session, and the next command could then reach the socket
      // while that server is still shutting down ("server exited
      // unexpectedly", the flake the A3 test reproduces). One client call
      // starts the server and turns the option off before any session
      // exists; afterAll's kill-server still ends it.
      tmux('start-server', ';', 'set-option', '-s', 'exit-empty', 'off')
      expect(tmux('show-options', '-s', 'exit-empty')).toBe('exit-empty off')
    })

    afterAll(() => {
      try { tmux('kill-server') } catch { /* already gone */ }
      if (originalTmpDir === undefined) delete process.env.TMUX_TMPDIR
      else process.env.TMUX_TMPDIR = originalTmpDir
      config.tmuxSessionOverridden = originalOverridden
      fs.rmSync(tmuxTmpDir, { recursive: true, force: true })
    })

    test('T3: the production ensureSession renames agentboard to kawai and the targets follow', () => {
      tmux('new-session', '-d', '-s', 'agentboard', '-n', 'one', 'sleep 600')
      tmux('new-window', '-t', '=agentboard', '-n', 'two', 'sleep 600')
      tmux('new-window', '-t', '=agentboard', '-n', 'three', 'sleep 600')
      // I4 guard: the server we just started lives under the private directory.
      expect(tmux('display-message', '-p', '-t', '=agentboard', '#{socket_path}').startsWith(tmuxTmpDir)).toBe(true)
      const before = windowIds('agentboard')
      const pane = tmux('display-message', '-p', '-t', `=agentboard:${before[1]}`, '#{pane_pid}')

      const db = initDatabase({ path: ':memory:' })
      db.insertSession(makeRow('tracked', `agentboard:${before[1]}`))
      // Production runner and default legacy name; only the socket-recovery
      // and pid-file side effects are stubbed, so nothing outside the private
      // server is signalled or written.
      const manager = new SessionManager('kawai', { recoverTmuxSocket: () => false, rememberTmuxServerPid: () => {} })
      const results: unknown[] = []
      const ensureSession = manager.ensureSession.bind(manager)
      let prunes = 0
      ensureManagedSessionAtStartup({
        ensureSession: () => { const result = ensureSession(); results.push(result); return result },
        scrubLeakedGlobalEnvironment: () => manager.scrubLeakedGlobalEnvironment(),
      }, db, { managedSession: 'kawai', prune: () => { prunes++ } })

      expect(results).toEqual([{ canPruneWsSessions: true, rewriteLegacyTargets: true, renamedLegacySession: true }])
      expect(prunes).toBe(1)
      expect(sessions()).toEqual(['kawai'])
      expect(windowIds('kawai')).toEqual(before)
      expect(tmux('display-message', '-p', '-t', `=kawai:${before[1]}`, '#{pane_pid}')).toBe(pane)
      expect(db.getSessionById('tracked')?.currentWindow).toBe(`kawai:${before[1]}`)
      expect(db.getActiveSessions().map((s) => s.sessionId)).toEqual(['tracked'])
      db.db.close()
    })

    test('T5: a raced rename leaves agentboard untouched and rewrites nothing', () => {
      // Same private server as T3: reset to a lone windowed `agentboard`
      // (the new session first, so the server never runs out of sessions).
      tmux('new-session', '-d', '-s', 'agentboard', '-n', 'one', 'sleep 600')
      for (const name of sessions()) if (name !== 'agentboard') tmux('kill-session', '-t', `=${name}`)
      const before = windowIds('agentboard')
      const db = initDatabase({ path: ':memory:' })
      db.insertSession(makeRow('tracked', `agentboard:${before[0]}`))
      // Real tmux on the private socket; the race: another start creates
      // `kawai` just before this one renames.
      const runTmux = (args: string[]) => {
        const plain = args[0] === '-u' ? args.slice(1) : args
        if (plain[0] === 'rename-session') tmux('new-session', '-d', '-s', 'kawai', '-n', 'racer', 'sleep 600')
        return tmux(...plain) + '\n'
      }
      const manager = new SessionManager('kawai', { runTmux, legacySessionName: 'agentboard' })
      const results: Array<ReturnType<SessionManager['ensureSession']>> = []
      const ensureSession = manager.ensureSession.bind(manager)
      ensureManagedSessionAtStartup({
        ensureSession: () => { const result = ensureSession(); results.push(result); return result },
        scrubLeakedGlobalEnvironment: () => [],
      }, db, { managedSession: 'kawai', prune: () => {} })

      expect(results.map((result) => [result.renamedLegacySession, result.rewriteLegacyTargets])).toEqual([[false, false]])
      expect(sessions()).toEqual(['agentboard', 'kawai'])
      expect(windowIds('agentboard')).toEqual(before)
      expect(db.getSessionById('tracked')?.currentWindow).toBe(`agentboard:${before[0]}`)
      db.db.close()
    })

    // Review F3: the production prune in a child whose launch env names the private socket.
    // @covers: runtime-naming › Legacy per-connection tmux sessions are pruned › Leftover legacy viewer sessions are removed
    test('T7/T8: the prune kills a grouped viewer of a live base, never an independent or orphaned windowed ws-prefixed session', () => {
      for (const name of sessions()) if (name !== 'kawai') tmux('kill-session', '-t', `=${name}`)
      // A viewer grouped with the base: its windows live on in `kawai`.
      tmux('new-session', '-d', '-s', 'agentboard-ws-viewer', '-t', '=kawai')
      // An independent session that only carries the prefix, with a window of its own.
      tmux('new-session', '-d', '-s', 'agentboard-ws-independent', '-n', 'owned-window', 'sleep 600')
      // Two viewers whose base is gone: the group's windows live only in them.
      tmux('new-session', '-d', '-s', 'orphan-base', '-n', 'orphan-window', 'sleep 600')
      tmux('new-session', '-d', '-s', 'kawai-ws-orphan-a', '-t', '=orphan-base')
      tmux('new-session', '-d', '-s', 'kawai-ws-orphan-b', '-t', '=orphan-base')
      tmux('kill-session', '-t', '=orphan-base')
      const socket = tmux('display-message', '-p', '-t', '=kawai', '#{socket_path}')
      expect(socket.startsWith(tmuxTmpDir)).toBe(true)

      const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: tmuxTmpDir, TMUX_TMPDIR: tmuxTmpDir, TMUX_SESSION: 'kawai' }
      const child = Bun.spawnSync([process.execPath, path.join(import.meta.dir, 'fixtures', 'pruneWsSessionsProbe.ts')], { env, stdout: 'pipe', stderr: 'pipe' })
      expect({ exit: child.exitCode, stderr: child.stderr.toString() }).toEqual({ exit: 0, stderr: expect.any(String) })

      expect(sessions()).toEqual(['agentboard-ws-independent', 'kawai', 'kawai-ws-orphan-a', 'kawai-ws-orphan-b'])
      expect(tmux('list-windows', '-t', '=agentboard-ws-independent', '-F', '#{window_name}')).toBe('owned-window')
      expect(tmux('list-windows', '-t', '=kawai-ws-orphan-a', '-F', '#{window_name}')).toBe('orphan-window')
      expect(child.stdout.toString() + child.stderr.toString()).toContain('ws_sessions_pruned')
    })

    function runProbe(tmuxSession: string | null, ...args: string[]) {
      const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: tmuxTmpDir, TMUX_TMPDIR: tmuxTmpDir }
      if (tmuxSession !== null) env.TMUX_SESSION = tmuxSession
      const child = Bun.spawnSync([process.execPath, path.join(import.meta.dir, 'fixtures', 'pruneWsSessionsProbe.ts'), ...args], { env, stdout: 'pipe', stderr: 'pipe' })
      expect({ exit: child.exitCode, stderr: child.stderr.toString() }).toEqual({ exit: 0, stderr: expect.any(String) })
      return child.stdout.toString() + child.stderr.toString()
    }

    // Review F3 round 2: the configured base is never pruned, even under the legacy ws prefix.
    test('T8: a configured base named agentboard-ws-work keeps its windows while its unattached grouped peer exists', () => {
      for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
      tmux('new-session', '-d', '-s', 'agentboard-ws-work', '-n', 'owned-window', 'sleep 600')
      tmux('new-session', '-d', '-s', 'peer', '-t', '=agentboard-ws-work')
      expect(tmux('display-message', '-p', '-t', '=peer', '#{socket_path}').startsWith(tmuxTmpDir)).toBe(true)

      const output = runProbe('agentboard-ws-work')

      expect(sessions()).toEqual(['agentboard-ws-work', 'peer'])
      expect(tmux('list-windows', '-t', '=agentboard-ws-work', '-F', '#{window_name}')).toBe('owned-window')
      expect(output).not.toContain('ws_sessions_pruned')
    })

    // Review F5: a group name outside [A-Za-z0-9_-] is guarded and pruned, never skipped.
    test('T7: with TMUX_SESSION unset, a detached legacy viewer grouped with work+ops is pruned and work+ops keeps its window', () => {
      for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
      tmux('new-session', '-d', '-s', 'work+ops', '-n', 'owned-window', 'sleep 600')
      tmux('new-session', '-d', '-s', 'agentboard-ws-review', '-t', '=work+ops')
      expect(tmux('display-message', '-p', '-t', '=work+ops', '#{socket_path}').startsWith(tmuxTmpDir)).toBe(true)

      const output = runProbe(null)

      expect(sessions()).toEqual(['work+ops'])
      expect(tmux('list-windows', '-t', '=work+ops', '-F', '#{window_name}')).toBe('owned-window')
      expect(output).toContain('ws_sessions_pruned')
      expect(output).not.toContain('ws_session_prune_skipped')
    })

    // Review F5 round 2: a group literally named #[literal], which an escaped `==` read as unequal.
    test('T7: with TMUX_SESSION unset, a detached legacy viewer grouped with #[literal] by its id is pruned and #[literal] keeps its window', () => {
      for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
      tmux('new-session', '-d', '-s', '#[literal]', '-n', 'owned-window', 'sleep 600')
      const ownerId = tmux('display-message', '-p', '-t', '=#[literal]:', '#{session_id}')
      tmux('new-session', '-d', '-s', 'agentboard-ws-viewer', '-t', ownerId)
      expect(tmux('display-message', '-p', '-t', '=agentboard-ws-viewer:', '#{session_group}')).toBe('#[literal]')
      expect(tmux('display-message', '-p', '-t', ownerId, '#{socket_path}').startsWith(tmuxTmpDir)).toBe(true)

      const output = runProbe(null)

      expect(sessions()).toEqual(['#[literal]'])
      expect(tmux('list-windows', '-t', ownerId, '-F', '#{window_name}')).toBe('owned-window')
      expect(output).toContain('ws_sessions_pruned')
      expect(output).not.toContain('ws_session_prune_skipped')
    })

    // Review F3 round 2: the survivor removed after the prune's final client-side listing.
    test('I3: a viewer whose base disappears after the final listing, just before the kill, keeps the windows', () => {
      for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
      tmux('new-session', '-d', '-s', 'kawai', '-n', 'owned-window', 'sleep 600')
      tmux('new-session', '-d', '-s', 'agentboard-ws-viewer', '-t', '=kawai')
      expect(tmux('display-message', '-p', '-t', '=kawai', '#{socket_path}').startsWith(tmuxTmpDir)).toBe(true)

      const output = runProbe('kawai', '--kill-before-kill', 'kawai')

      expect(sessions()).toEqual(['agentboard-ws-viewer'])
      expect(tmux('list-windows', '-t', '=agentboard-ws-viewer', '-F', '#{window_name}')).toBe('owned-window')
      expect(output).not.toContain('ws_sessions_pruned')
    })

    // Review F3 round 2: the server evaluates the guard and kills in one step, on its current sessions.
    test('the server-side guard kills a viewer only while a distinct non-prunable member of its group holds the windows', () => {
      for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
      const prefixes = ['kawai-ws-', 'agentboard-ws-']
      const id = (name: string) => tmux('display-message', '-p', '-t', `${name}:`, '#{session_id}')
      const guardedKill = (viewer: string, group: string, base = 'kawai') => {
        const viewerId = id(viewer)
        tmux('if-shell', '-F', '-t', viewerId, wsPruneGuard(viewerId, group, base, prefixes)!, `kill-session -t '${viewerId}'`)
        return sessions()
      }
      tmux('new-session', '-d', '-s', 'kawai', '-n', 'owned-window', 'sleep 600')
      tmux('new-session', '-d', '-s', 'kawai-ws-a', '-t', '=kawai')
      tmux('new-session', '-d', '-s', 'agentboard-ws-b', '-t', '=kawai')
      expect(tmux('display-message', '-p', '-t', 'kawai:', '#{socket_path}').startsWith(tmuxTmpDir)).toBe(true)

      // A wrong group, or the configured base itself, is never killed.
      expect(guardedKill('kawai-ws-a', 'other')).toEqual(['agentboard-ws-b', 'kawai', 'kawai-ws-a'])
      expect(guardedKill('kawai', 'kawai')).toEqual(['agentboard-ws-b', 'kawai', 'kawai-ws-a'])
      // The positive case: the base survives and keeps the windows.
      expect(guardedKill('kawai-ws-a', 'kawai')).toEqual(['agentboard-ws-b', 'kawai'])
      // The survivor is removed after the listing: the remaining viewer holds the windows and is kept.
      tmux('new-session', '-d', '-s', 'kawai-ws-c', '-t', '=kawai')
      tmux('kill-session', '-t', '=kawai')
      expect(guardedKill('agentboard-ws-b', 'kawai')).toEqual(['agentboard-ws-b', 'kawai-ws-c'])
      expect(guardedKill('kawai-ws-c', 'kawai')).toEqual(['agentboard-ws-b', 'kawai-ws-c'])
      expect(tmux('list-windows', '-t', 'kawai-ws-c:', '-F', '#{window_name}')).toBe('owned-window')
    })

    // Review F5: escaped literals compare exactly on the server for format and glob characters.
    test('the server-side guard prunes a viewer of a group whose name holds format or glob characters, and no wrong group', () => {
      const prefixes = ['kawai-ws-', 'agentboard-ws-']
      for (const group of ['work+ops', '#[literal]', '##[x]', 'a,b', 'a#b', 'a}b', 'a{b', 'a#{b}', 'a#,b', 'a*b', 'a?b', 'a[b]', 'a\\\\b', 'a b', "a'b", 'ünï']) {
        for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
        // Each entry is a name as tmux stores it: `new-session -s` expands formats
        // (`#{` and `#,` arrive only through `##`) and stores a backslash doubled.
        const createAs = group.replace(/#(?=[{,])/g, '##').replace(/\\\\/g, '\\')
        tmux('new-session', '-d', '-s', createAs, '-n', 'owned-window', 'sleep 600')
        expect(sessions()).toEqual([group])
        tmux('new-session', '-d', '-s', 'agentboard-ws-v', '-t', `=${group}`)
        expect(tmux('display-message', '-p', '-t', `=${group}`, '#{socket_path}').startsWith(tmuxTmpDir)).toBe(true)
        const viewerId = tmux('display-message', '-p', '-t', '=agentboard-ws-v:', '#{session_id}')
        expect(viewerId).toMatch(/^\$[0-9]+$/)
        const kill = (named: string) => tmux('if-shell', '-F', '-t', viewerId, wsPruneGuard(viewerId, named, 'kawai', prefixes)!, `kill-session -t '${viewerId}'`)
        kill(`${group}x`)
        expect({ group, sessions: sessions() }).toEqual({ group, sessions: [group, 'agentboard-ws-v'].sort() })
        kill(group)
        expect({ group, sessions: sessions() }).toEqual({ group, sessions: [group] })
        expect(tmux('list-windows', '-t', `=${group}`, '-F', '#{window_name}')).toBe('owned-window')
      }
    })

    // Review F5 round 2: a name never matches as a pattern, so a near miss never turns into a kill.
    test('the server-side guard never matches a near-miss group, and excludes a configured base by its exact literal name', () => {
      const prefixes = ['kawai-ws-', 'agentboard-ws-']
      const start = (group: string) => {
        for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
        tmux('new-session', '-d', '-s', group, '-n', 'owned-window', 'sleep 600')
        tmux('new-session', '-d', '-s', 'agentboard-ws-v', '-t', `=${group}`)
        expect(tmux('display-message', '-p', '-t', `=${group}`, '#{socket_path}').startsWith(tmuxTmpDir)).toBe(true)
        return tmux('display-message', '-p', '-t', '=agentboard-ws-v:', '#{session_id}')
      }
      // [actual group, guard group]: each guard group read as a glob would match the actual one.
      for (const [actual, named] of [['axb', 'a*b'], ['axb', 'a?b'], ['ab', 'a[b]'], ['ab', 'a\\b'], ['#literal', '#[literal]'], ['xliteral', '#[literal]']]) {
        const viewerId = start(actual!)
        tmux('if-shell', '-F', '-t', viewerId, wsPruneGuard(viewerId, named!, 'kawai', prefixes)!, `kill-session -t '${viewerId}'`)
        expect({ actual, named, sessions: sessions() }).toEqual({ actual, named, sessions: [actual!, 'agentboard-ws-v'].sort() })
      }
      // A configured base under a ws prefix with glob and format characters is never pruned by its own guard.
      const base = 'agentboard-ws-#[b]*'
      for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
      tmux('new-session', '-d', '-s', base, '-n', 'owned-window', 'sleep 600')
      tmux('new-session', '-d', '-s', 'peer', '-t', `=${base}`)
      tmux('new-session', '-d', '-s', 'agentboard-ws-x', '-t', `=${base}`)
      const baseId = tmux('display-message', '-p', '-t', `=${base}:`, '#{session_id}')
      tmux('if-shell', '-F', '-t', baseId, wsPruneGuard(baseId, base, base, prefixes)!, `kill-session -t '${baseId}'`)
      expect(sessions()).toEqual([base, 'agentboard-ws-x', 'peer'].sort())
      // A ws viewer that the base's name would match as a glob is still pruned: the base exclusion is exact.
      const viewerId = tmux('display-message', '-p', '-t', '=agentboard-ws-x:', '#{session_id}')
      tmux('if-shell', '-F', '-t', viewerId, wsPruneGuard(viewerId, base, base, prefixes)!, `kill-session -t '${viewerId}'`)
      expect(sessions()).toEqual([base, 'peer'].sort())
      expect(tmux('list-windows', '-t', baseId, '-F', '#{window_name}')).toBe('owned-window')
    })

    // Regression test for the "server exited unexpectedly" flake: an emptying
    // kill (each reset loop before a new setup) removes the last session, and
    // tmux's exit-empty default then ends the server, so the next command can
    // reach the socket while that server is still shutting down. The
    // invariant: the same private server must serve the command that follows
    // an emptying kill (beforeAll keeps it alive with exit-empty off). With
    // that fix removed this test fails on every run: the server exits and the
    // next new-session lands on a different server's pid, or fails with
    // "server exited unexpectedly".
    test('A3: the private server keeps its pid across an emptying kill and the next new-session', () => {
      tmux('new-session', '-d', '-s', 'a3-holder', '-n', 'pid-probe', 'sleep 600')
      const pidBefore = tmux('display-message', '-p', '-t', '=a3-holder:', '#{pid}')
      expect(pidBefore).toMatch(/^\d+$/)
      for (const name of sessions()) tmux('kill-session', '-t', `=${name}`)
      tmux('new-session', '-d', '-s', 'a3-next', '-n', 'after-reset', 'sleep 600')
      const pidAfter = tmux('display-message', '-p', '-t', '=a3-next:', '#{pid}')
      expect(pidAfter).toBe(pidBefore)
      tmux('kill-session', '-t', '=a3-next')
    })
  })
}
