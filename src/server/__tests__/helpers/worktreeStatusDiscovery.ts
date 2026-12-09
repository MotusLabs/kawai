import { expect } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import type { WorkspaceSnapshot } from '../../../shared/workspace'
import { cleanGitEnv } from '../../git/gitCommand'
import { WorkspaceCoordinator } from '../../workspace/workspaceCoordinator'
import { WorkspaceWatcher } from '../../workspace/workspaceWatcher'

export const fixtureGitExe = Bun.which('git')!

export function fixtureGit(worktree: string, ...args: string[]): string {
  const result = Bun.spawnSync([fixtureGitExe, '-C', worktree, ...args], {
    env: cleanGitEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return result.stdout.toString().trim()
}

export function startStatusDiscovery(getSeeds: () => string[]) {
  const events = new Map<string, (file: string) => void>()
  let debounce: (() => void) | undefined
  let tick: (() => void) | undefined
  let inFlight: Promise<void> | undefined
  const publications: WorkspaceSnapshot[] = []
  const coordinator = new WorkspaceCoordinator({
    getSeeds,
    broadcast: (snapshot) => {
      publications.push(snapshot)
      watcher.updateTargets(snapshot)
    },
  })
  const watcher = new WorkspaceWatcher({
    host: {
      isWatchable: fs.existsSync,
      watchDirectory(directory, callback) {
        events.set(directory, callback)
        return { close: () => { events.delete(directory) } }
      },
      setDebounceTimer(callback, ms) {
        expect(ms).toBe(400)
        debounce = callback
        return callback
      },
      clearDebounceTimer() { debounce = undefined },
      setReconciliationInterval(callback, ms) {
        expect(ms).toBe(30_000)
        tick = callback
        return callback
      },
      clearReconciliationInterval() { tick = undefined },
    },
    onPathsChanged: (changed) => { inFlight = coordinator.refreshPaths(changed) },
    onReconcile: () => { inFlight = coordinator.reconcile() },
  })
  watcher.start()

  function dirty(worktree: string): boolean | undefined {
    return coordinator.getSnapshot()?.repositories.flatMap((repo) => repo.worktrees).find((result) => result.path === worktree)?.dirty
  }
  return {
    coordinator,
    dirty,
    publications,
    stop: () => watcher.stop(),
    async scoped(worktree: string, filename: string) {
      expect(events.has(worktree)).toBe(true)
      events.get(worktree)!(path.join(worktree, filename))
      expect(debounce).toBeDefined()
      debounce!()
      await inFlight
    },
    async reconcile() {
      expect(tick).toBeDefined()
      tick!()
      await inFlight
    },
  }
}
