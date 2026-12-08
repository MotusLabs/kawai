// Scoped and forced Git status on the same watcher/coordinator path as bootstrap.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanGitEnv } from '../git/gitCommand'
import { WorkspaceCoordinator } from '../workspace/workspaceCoordinator'
import { WorkspaceWatcher } from '../workspace/workspaceWatcher'

const GIT = Bun.which('git')!
const WRAPPER = `#!/bin/sh
if [ "$#" -eq 5 ] && [ "$1" = --no-optional-locks ] && [ "$2" = -C ] && [ "$4" = status ] && [ "$5" = --porcelain ]; then
  printf '%s\\n' "$3" >> "$STATUS_TEST_LOG"
  if [ "$3" = "$STATUS_TEST_FAIL_PATH" ]; then
    export GIT_INDEX_FILE="$STATUS_TEST_BAD_INDEX"
  fi
fi
exec "$STATUS_TEST_REAL_GIT" "$@"
`

let root: string
let main: string
let edited: string
let peer: string
let paths: string[]
let log: string
let originalEnv: Map<string, string | undefined>
let stopWatcher: (() => void) | undefined

function git(worktree: string, ...args: string[]): string {
  const result = Bun.spawnSync([GIT, '-C', worktree, ...args], {
    env: cleanGitEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return result.stdout.toString().trim()
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-worktree-status-')))
  main = path.join(root, 'main')
  edited = path.join(root, 'edited')
  peer = path.join(root, 'peer')
  paths = [main, edited, peer].sort()
  log = path.join(root, 'status.log')
  const badIndex = path.join(root, 'invalid-index')
  fs.writeFileSync(badIndex, 'a deliberately invalid Git index')
  fs.writeFileSync(log, '')
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'git'), WRAPPER, { mode: 0o755 })
  const fixtureEnv = {
    PATH: bin + path.delimiter + (process.env.PATH ?? ''),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    STATUS_TEST_REAL_GIT: GIT,
    STATUS_TEST_LOG: log,
    STATUS_TEST_FAIL_PATH: '',
    STATUS_TEST_BAD_INDEX: badIndex,
  }
  originalEnv = new Map(Object.keys(fixtureEnv).map((key) => [key, process.env[key]]))
  Object.assign(process.env, fixtureEnv)
  fs.mkdirSync(path.join(main, 'src', 'nested'), { recursive: true })
  fs.writeFileSync(path.join(main, 'src', 'nested', 'tracked.txt'), 'aa\n')
  git(main, 'init', '-q', '-b', 'main')
  git(main, 'add', '.')
  git(main, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'init')
  git(main, 'worktree', 'add', '-q', '--detach', edited)
  git(main, 'worktree', 'add', '-q', '--detach', peer)
})

afterEach(() => {
  stopWatcher?.()
  stopWatcher = undefined
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  fs.rmSync(root, { recursive: true, force: true })
})

function takeCalls(): string[] {
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).sort()
  fs.writeFileSync(log, '')
  return calls
}

function startDiscovery() {
  const events = new Map<string, (file: string) => void>()
  let debounce: (() => void) | undefined
  let tick: (() => void) | undefined
  let inFlight: Promise<void> | undefined
  const coordinator = new WorkspaceCoordinator({
    getSeeds: () => [main],
    broadcast: (snapshot) => watcher.updateTargets(snapshot),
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
  stopWatcher = () => watcher.stop()

  function dirty(worktree: string): boolean | undefined {
    return coordinator.getSnapshot()?.repositories[0]?.worktrees.find((result) => result.path === worktree)?.dirty
  }
  return {
    coordinator,
    dirty,
    expectGitParity() {
      for (const worktree of paths) {
        expect(dirty(worktree)).toBe(git(worktree, '--no-optional-locks', 'status', '--porcelain') !== '')
      }
    },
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

// @covers: workspace-navigation › Check worktree dirty state by refresh scope › A warm scope has no worktree status inputs
// @covers: workspace-navigation › Check worktree dirty state by refresh scope › A refresh needs a full repository check
test('D01: cold, unrelated scope and 30-second timer run N, zero and N statuses', async () => {
  fs.writeFileSync(path.join(peer, 'new.txt'), 'dirty throughout\n')
  const discovery = startDiscovery()
  await discovery.coordinator.requestRefresh()
  expect(takeCalls()).toEqual(paths)
  discovery.expectGitParity()

  await discovery.coordinator.refreshPaths([path.join(root, 'elsewhere', 'changed.txt')])
  expect(takeCalls()).toEqual([])
  expect(discovery.dirty(peer)).toBe(true)
  discovery.expectGitParity()

  await discovery.reconcile()
  expect(takeCalls()).toEqual(paths)
  discovery.expectGitParity()
})

// @covers: workspace-navigation › Check worktree dirty state by refresh scope › A warm scope affects one worktree
test('D02: a watch on one linked checkout checks only that checkout and preserves its peers', async () => {
  fs.writeFileSync(path.join(peer, 'previous.txt'), 'already dirty\n')
  const discovery = startDiscovery()
  await discovery.coordinator.requestRefresh()
  expect(takeCalls()).toEqual(paths)
  expect(discovery.dirty(edited)).toBe(false)
  expect(discovery.dirty(peer)).toBe(true)

  fs.writeFileSync(path.join(edited, 'new.txt'), 'changed\n')
  await discovery.scoped(edited, 'new.txt')
  expect(takeCalls()).toEqual([edited])
  expect(discovery.dirty(edited)).toBe(true)
  discovery.expectGitParity()
})

// @covers: workspace-navigation › Check worktree dirty state by refresh scope › Reconciliation recovers missed nested changes
test('D03: the timer checks every checkout and publishes an unwatched nested edit', async () => {
  const discovery = startDiscovery()
  await discovery.coordinator.requestRefresh()
  expect(takeCalls()).toEqual(paths)
  expect(discovery.dirty(edited)).toBe(false)
  fs.writeFileSync(path.join(edited, 'src', 'nested', 'tracked.txt'), 'bb\n')

  await discovery.reconcile()
  expect(discovery.dirty(edited)).toBe(true)
  expect(takeCalls()).toEqual(paths)
  discovery.expectGitParity()
})

// @covers: workspace-navigation › Check worktree dirty state by refresh scope › A status probe fails
test('D08: a nonzero Git status reports clean, retries outside scope and then reuses success', async () => {
  const discovery = startDiscovery()
  await discovery.coordinator.requestRefresh()
  expect(takeCalls()).toEqual(paths)

  fs.writeFileSync(path.join(edited, 'new.txt'), 'dirty\n')
  process.env.STATUS_TEST_FAIL_PATH = edited
  await discovery.scoped(edited, 'new.txt')
  expect(takeCalls()).toEqual([edited])
  expect(discovery.dirty(edited)).toBe(false)

  process.env.STATUS_TEST_FAIL_PATH = ''
  await discovery.scoped(peer, 'other.txt')
  expect(takeCalls()).toEqual([edited, peer].sort())
  expect(discovery.dirty(edited)).toBe(true)
  discovery.expectGitParity()

  await discovery.scoped(peer, 'other.txt')
  expect(takeCalls()).toEqual([peer])
  expect(discovery.dirty(edited)).toBe(true)
})
