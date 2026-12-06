// tmuxSessionRename.integration.test.ts - Checkpoint 4.6 of
// rename-agentboard-to-kawai on a real tmux server behind a private
// TMUX_TMPDIR socket (never the owner's server, I4): the production
// `SessionManager.ensureSession` (default tmux runner and default legacy
// name) renames a windowed `agentboard` session to `kawai` with every window
// kept, and bootstrap's rewrite moves the stored targets (T3). A raced rename
// (T5) leaves `agentboard` untouched and rewrites nothing.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { SessionManager } from '../SessionManager'
import { config } from '../config'
import { initDatabase } from '../db'
import { LEGACY_TMUX_SESSION } from '../tmuxFormat'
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
      const result = manager.ensureSession()
      if (result.rewriteLegacyTargets) {
        db.rewriteWindowSessionPrefix(LEGACY_TMUX_SESSION, 'kawai', { clearTarget: result.renamedLegacySession })
      }

      expect(result).toEqual({ canPruneWsSessions: true, rewriteLegacyTargets: true, renamedLegacySession: true })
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
      const result = manager.ensureSession()
      if (result.rewriteLegacyTargets) {
        db.rewriteWindowSessionPrefix(LEGACY_TMUX_SESSION, 'kawai', { clearTarget: result.renamedLegacySession })
      }

      expect(result.renamedLegacySession).toBe(false)
      expect(result.rewriteLegacyTargets).toBe(false)
      expect(sessions()).toEqual(['agentboard', 'kawai'])
      expect(windowIds('agentboard')).toEqual(before)
      expect(db.getSessionById('tracked')?.currentWindow).toBe(`agentboard:${before[0]}`)
      db.db.close()
    })
  })
}
