// Scoped and forced Git status on the same watcher/coordinator path as bootstrap.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fixtureGit as git, fixtureGitExe as GIT, startStatusDiscovery } from './helpers/worktreeStatusDiscovery'

const WRAPPER = `#!/bin/sh
if [ "$1" = --git-dir ] && [ "$2" = "$STATUS_TEST_FAIL_LISTING" ] && [ "$3" = worktree ] && [ "$4" = list ]; then
  exit 1
fi
if [ "$#" -eq 5 ] && [ "$1" = --no-optional-locks ] && [ "$2" = -C ] && [ "$4" = status ] && [ "$5" = --porcelain ]; then
  printf '%s\\n' "$3" >> "$STATUS_TEST_LOG"
  if [ "$3" = "$STATUS_TEST_FAIL_PATH" ]; then
    export GIT_INDEX_FILE="$STATUS_TEST_BAD_INDEX"
  fi
  if [ -n "$STATUS_TEST_GATE" ]; then
    "$STATUS_TEST_REAL_GIT" "$@"
    result=$?
    printf '%s\n' "$3" > "$STATUS_TEST_GATE/ready-$$"
    while [ ! -f "$STATUS_TEST_GATE/release-$$" ] && [ ! -f "$STATUS_TEST_GATE/release-all" ]; do
      sleep 0.01
    done
    exit "$result"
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

function initRepository(repository: string, linked: string[]) {
  fs.mkdirSync(path.join(repository, 'src', 'nested'), { recursive: true })
  fs.writeFileSync(path.join(repository, 'src', 'nested', 'tracked.txt'), 'aa\n')
  git(repository, 'init', '-q', '-b', 'main')
  git(repository, 'add', '.')
  git(repository, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'init')
  for (const checkout of linked) git(repository, 'worktree', 'add', '-q', '--detach', checkout)
}

function secondRepository() {
  const repository = path.join(root, 'second')
  const linked = [path.join(root, 'second-a'), path.join(root, 'second-b')]
  initRepository(repository, linked)
  return { seed: repository, checkouts: [repository, ...linked].sort() }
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
    STATUS_TEST_FAIL_LISTING: '',
    STATUS_TEST_GATE: '',
  }
  originalEnv = new Map(Object.keys(fixtureEnv).map((key) => [key, process.env[key]]))
  Object.assign(process.env, fixtureEnv)
  initRepository(main, [edited, peer])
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

function startDiscovery(getSeeds = () => [main]) {
  const discovery = startStatusDiscovery(getSeeds)
  stopWatcher = discovery.stop
  return {
    ...discovery,
    expectGitParity() {
      for (const worktree of paths) {
        expect(discovery.dirty(worktree)).toBe(git(worktree, '--no-optional-locks', 'status', '--porcelain') !== '')
      }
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

async function until(condition: () => boolean) {
  const deadline = Date.now() + 6000
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('Git child barrier did not advance')
    await Bun.sleep(5)
  }
}

// @covers: workspace-navigation › Bound workspace dirty-check dispatch › Concurrent repository refresh keeps the live-child cap
// @covers: workspace-navigation › Bound workspace dirty-check dispatch › Output failure before exit retains the slot
// @covers: workspace-navigation › Check worktree dirty state by refresh scope › A refresh arrives during a pass
test('D11: two repositories share four status slots until exit and publish the forced pass before its queued scope', async () => {
  const other = secondRepository()
  const all = [...paths, ...other.checkouts].sort()
  const app = startDiscovery(() => [main, other.seed])
  await app.coordinator.requestRefresh()
  expect(takeCalls()).toEqual(all)
  for (const checkout of all) fs.writeFileSync(path.join(checkout, 'new.txt'), 'dirty\n')

  const gate = path.join(root, 'gate')
  fs.mkdirSync(gate)
  process.env.STATUS_TEST_GATE = gate
  const spawn = Bun.spawn
  const starts: Array<{ pid: number; worktree: string }> = []
  const live = new Set<number>()
  let peak = 0
  let brokenOutput: ReadableStreamDefaultController<Uint8Array> | undefined
  const spy = spyOn(Bun, 'spawn').mockImplementation(((args: string[], options: Parameters<typeof Bun.spawn>[1]) => {
    const child = spawn(args, options)
    if (args[0] !== 'git' || args[4] !== 'status') return child
    expect(args).toEqual(['git', '--no-optional-locks', '-C', args[3], 'status', '--porcelain'])
    starts.push({ pid: child.pid, worktree: args[3] })
    live.add(child.pid)
    peak = Math.max(peak, live.size)
    void child.exited.then(() => { live.delete(child.pid) })
    if (starts.length === 1) {
      void new Response(child.stdout as ReadableStream<Uint8Array>).text()
      Object.defineProperty(child, 'stdout', {
        value: new ReadableStream<Uint8Array>({ start(controller) { brokenOutput = controller } }),
      })
    }
    return child
  }) as typeof Bun.spawn)

  const ready = (pid: number) => fs.existsSync(path.join(gate, `ready-${pid}`))
  const release = (pid: number) => fs.writeFileSync(path.join(gate, `release-${pid}`), '')
  const initial = app.publications[0]
  const forced = app.reconcile()
  try {
    await until(() => starts.length >= 4 && starts.slice(0, 4).every(({ pid }) => ready(pid)))
    expect(starts).toHaveLength(4)
    const failed = starts[0]
    const sameRepo = paths.includes(failed.worktree) ? paths : other.checkouts
    const changed = starts.slice(1).find(({ worktree }) => sameRepo.includes(worktree))!.worktree
    brokenOutput!.error(new Error('output read failed while Git still owns its slot'))
    await Bun.sleep(40)
    expect(live.has(failed.pid)).toBe(true)
    expect(starts).toHaveLength(4)
    expect(app.publications).toEqual([initial])
    expect(app.coordinator.getSnapshot()).toBe(initial)

    fs.unlinkSync(path.join(changed, 'new.txt'))
    await app.scoped(changed, 'new.txt')
    release(failed.pid)
    await until(() => starts.length >= 5)
    expect(live.has(failed.pid)).toBe(false)
    expect(starts).toHaveLength(5)
    expect(app.publications).toEqual([initial])

    fs.writeFileSync(path.join(gate, 'release-all'), '')
    await forced
    expect(peak).toBe(4)
    expect(starts.slice(0, all.length).map(({ worktree }) => worktree).sort()).toEqual(all)
    expect(starts.slice(all.length).map(({ worktree }) => worktree).sort()).toEqual([changed, failed.worktree].sort())
    expect(app.publications).toHaveLength(3)
    const flags = (index: number) => Object.fromEntries(
      app.publications[index].repositories.flatMap((repo) => repo.worktrees.map((worktree) => [worktree.path, worktree.dirty])),
    )
    expect(flags(1)).toEqual(Object.fromEntries(all.map((checkout) => [checkout, checkout !== failed.worktree])))
    expect(flags(2)).toEqual(Object.fromEntries(all.map((checkout) => [checkout, checkout !== changed])))
    expect(app.coordinator.getSnapshot()).toBe(app.publications[2])
    for (const checkout of all) {
      expect(app.dirty(checkout)).toBe(git(checkout, '--no-optional-locks', 'status', '--porcelain') !== '')
    }
  } finally {
    brokenOutput?.error(new Error('closing the test output stream'))
    fs.writeFileSync(path.join(gate, 'release-all'), '')
    await forced
    spy.mockRestore()
  }
})

// @covers: workspace-navigation › Check worktree dirty state by refresh scope › Reconciliation recovers missed nested changes
test('D04: the timer finds unwatched nested untracked additions and removals', async () => {
  const app = startDiscovery()
  await app.coordinator.requestRefresh()
  expect(takeCalls()).toEqual(paths)
  const file = path.join(edited, 'src', 'nested', 'untracked')
  fs.writeFileSync(file, '')
  await app.reconcile()
  expect(takeCalls()).toEqual(paths)
  expect(app.dirty(edited)).toBe(true)
  fs.unlinkSync(file)
  await app.reconcile()
  expect(takeCalls()).toEqual(paths)
  expect(app.dirty(edited)).toBe(false)
  app.expectGitParity()
})

// @covers: workspace-navigation › Check worktree dirty state by refresh scope › A refresh needs a full repository check
test('D05: shared metadata and ambiguous roots check the affected repository', async () => {
  const other = secondRepository()
  const app = startDiscovery(() => [main, other.seed])
  await app.coordinator.requestRefresh()
  expect(takeCalls()).toEqual([...paths, ...other.checkouts].sort())

  fs.writeFileSync(path.join(edited, 'local.ignored'), '')
  await app.scoped(edited, 'local.ignored')
  expect(takeCalls()).toEqual([edited])
  expect(app.dirty(edited)).toBe(true)
  const common = path.join(main, '.git')
  fs.appendFileSync(path.join(common, 'info', 'exclude'), '\n*.ignored\n')
  await app.coordinator.refreshPaths([path.join(common, 'info', 'exclude')])
  expect(takeCalls()).toEqual(paths)
  expect(app.dirty(edited)).toBe(false)

  // The shared ancestor contains both discovered repositories.
  await app.coordinator.refreshPaths([root])
  expect(takeCalls()).toEqual([...paths, ...other.checkouts].sort())
  app.expectGitParity()
})

test('D05: a nested checkout event selects it and its containing checkout, leaving sibling checkouts alone', async () => {
  const nested = path.join(main, '.worktrees', 'nested')
  fs.appendFileSync(path.join(main, '.git', 'info', 'exclude'), '\n.worktrees/\n')
  git(main, 'worktree', 'add', '-q', '--detach', nested)
  paths = [...paths, nested].sort()
  const app = startDiscovery()
  await app.coordinator.requestRefresh()
  expect(takeCalls()).toEqual(paths)
  fs.writeFileSync(path.join(nested, 'new.txt'), '')
  await app.scoped(nested, 'new.txt')
  expect(takeCalls()).toEqual([main, nested].sort())
  expect(app.dirty(nested)).toBe(true)
  app.expectGitParity()
})

test('D06: new seeds, attached revisions and new registrations each select the full repository', async () => {
  let seeds = [main]
  const app = startDiscovery(() => seeds)
  await app.coordinator.requestRefresh()
  takeCalls()
  seeds = [main, peer]
  await app.coordinator.requestRefresh()
  expect(takeCalls()).toEqual(paths)
  git(peer, 'switch', '-q', '-c', 'fixture-branch')
  await app.scoped(edited, 'new.txt')
  expect(takeCalls()).toEqual(paths)
  expect(app.coordinator.getSnapshot()?.repositories[0].worktrees.find((wt) => wt.path === peer)?.branch).toBe('fixture-branch')
  const newCheckout = path.join(root, 'new-checkout')
  git(main, 'worktree', 'add', '-q', '--detach', newCheckout)
  paths = [...paths, newCheckout].sort()
  await app.scoped(edited, 'new.txt')
  expect(takeCalls()).toEqual(paths)
  app.expectGitParity()
})

// @covers: workspace-navigation › Check worktree dirty state by refresh scope › A worktree disappears or returns at the same path
test('D07: a replacement at the same HEAD, a prunable checkout and a retired registration are refreshed', async () => {
  const app = startDiscovery()
  fs.writeFileSync(path.join(edited, 'new.txt'), 'dirty')
  await app.coordinator.requestRefresh()
  expect(app.dirty(edited)).toBe(true)
  takeCalls()

  // Move the old checkout aside so the replacement cannot reuse its inode.
  const old = path.join(root, 'old')
  fs.renameSync(edited, old)
  fs.cpSync(old, edited, { recursive: true })
  fs.unlinkSync(path.join(edited, 'new.txt'))
  await app.scoped(peer, 'new.txt')
  expect(takeCalls()).toEqual(paths)
  expect(app.dirty(edited)).toBe(false)

  fs.rmSync(edited, { recursive: true })
  await app.scoped(peer, 'new.txt')
  expect(takeCalls()).toEqual(paths)
  expect(app.dirty(edited)).toBe(false)
  git(main, 'worktree', 'prune', '--expire', 'now')
  await app.scoped(peer, 'new.txt')
  expect(takeCalls()).toEqual([main, peer].sort())
  expect(app.dirty(edited)).toBeUndefined()
  git(main, 'worktree', 'add', '-q', '--detach', edited)
  fs.writeFileSync(path.join(edited, 'new.txt'), 'dirty again')
  await app.scoped(peer, 'new.txt')
  expect(takeCalls()).toEqual(paths)
  app.expectGitParity()
})

test('D10: a failed listing stays stale without blocking another repository or reusing observations on recovery', async () => {
  const other = secondRepository()
  const app = startDiscovery(() => [main, other.seed])
  fs.writeFileSync(path.join(edited, 'new.txt'), '')
  await app.coordinator.requestRefresh()
  takeCalls()
  process.env.STATUS_TEST_FAIL_LISTING = path.join(main, '.git')
  fs.writeFileSync(path.join(other.seed, 'new.txt'), '')
  await app.reconcile()
  expect(takeCalls()).toEqual(other.checkouts)
  expect(app.dirty(other.seed)).toBe(true)
  expect(app.dirty(edited)).toBe(true)
  expect(app.coordinator.getSnapshot()?.repositories.find((repo) => repo.commonDir === process.env.STATUS_TEST_FAIL_LISTING)?.stale).toBe(true)

  process.env.STATUS_TEST_FAIL_LISTING = ''
  fs.unlinkSync(path.join(edited, 'new.txt'))
  await app.scoped(peer, 'new.txt')
  expect(takeCalls()).toEqual(paths)
  expect(app.dirty(edited)).toBe(false)
  expect(app.coordinator.getSnapshot()?.repositories.every((repo) => !repo.stale)).toBe(true)
  app.expectGitParity()
})

test('P1: seeded tracked, staged and untracked edits match Git without rewriting index or checkout', async () => {
  const app = startDiscovery()
  let seed = 0x57445331
  for (let i = 0; i < 24; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const checkout = paths[(seed >>> 16) % paths.length]
    const file = path.join(checkout, 'src/nested/tracked.txt')
    const extra = path.join(checkout, 'new.txt')
    const caseType = (seed >>> 8) % 6
    git(checkout, 'reset', '-q', '--hard', 'HEAD')
    fs.rmSync(extra, { force: true })
    if (caseType === 1 || caseType === 2) fs.writeFileSync(file, 'bb\n')
    if (caseType === 2) git(checkout, 'add', 'src/nested/tracked.txt')
    if (caseType === 3) fs.unlinkSync(file)
    if (caseType === 4) fs.chmodSync(file, 0o755)
    if (caseType === 5) fs.writeFileSync(extra, 'untracked\n')
    const inputs = paths.flatMap((worktree) => [
      path.resolve(worktree, git(worktree, 'rev-parse', '--git-path', 'index')),
      path.join(worktree, 'src/nested/tracked.txt'),
      path.join(worktree, 'new.txt'),
    ])
    const read = (name: string) => fs.existsSync(name) ? [fs.lstatSync(name).mode, fs.readFileSync(name)] : null
    const before = inputs.map(read)
    await app.reconcile()
    expect(takeCalls()).toEqual(paths)
    app.expectGitParity()
    expect(inputs.map(read)).toEqual(before)
  }
})

// @covers: workspace-navigation › Check worktree dirty state by refresh scope › A refresh arrives during a pass
test('D09/P2: seeded force orderings dominate earlier scopes and retain events arriving during force', async () => {
  const other = secondRepository()
  const app = startDiscovery(() => [main, other.seed])
  let seed = 0x57445332
  for (let i = 0; i < 24; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    for (const checkout of paths) fs.rmSync(path.join(checkout, 'late.txt'), { force: true })
    await app.reconcile()
    takeCalls()
    const active = paths[(seed >>> 16) % paths.length]
    const gate = path.join(root, `ordering-${i}`)
    fs.mkdirSync(gate)
    process.env.STATUS_TEST_GATE = gate
    const first = app.scoped(active, 'first.txt')
    const readyFiles = () => fs.readdirSync(gate).filter((name) => name.startsWith('ready-'))
    try {
      await until(() => readyFiles().length === 1)
      const original = readyFiles()[0]
      expect(takeCalls()).toEqual([active])
      const failed = (seed & 2) !== 0
      if (failed) process.env.STATUS_TEST_FAIL_LISTING = path.join(other.seed, '.git')
      const queueScope = () => app.scoped(active, 'early.txt')
      if (seed & 1) {
        await queueScope()
        await app.reconcile()
      } else {
        await app.reconcile()
        await queueScope()
      }
      fs.writeFileSync(path.join(gate, original.replace('ready-', 'release-')), '')
      const lateTarget = () => readyFiles().filter((name) => name !== original)
        .map((name) => fs.readFileSync(path.join(gate, name), 'utf8').trim())
        .find((checkout) => paths.includes(checkout))
      await until(() => lateTarget() !== undefined)
      const late = lateTarget()!
      fs.writeFileSync(path.join(late, 'late.txt'), 'after Git read status')
      await app.scoped(late, 'late.txt')
      fs.writeFileSync(path.join(gate, 'release-all'), '')
      await first
      expect(takeCalls()).toEqual([...paths, ...(failed ? [] : other.checkouts), late].sort())
      expect(app.dirty(late)).toBe(true)
      const isolated = app.coordinator.getSnapshot()?.repositories.find((repo) => repo.commonDir === path.join(other.seed, '.git'))
      expect(isolated?.stale).toBe(failed)
    } finally {
      fs.writeFileSync(path.join(gate, 'release-all'), '')
      await first
      process.env.STATUS_TEST_GATE = ''
      process.env.STATUS_TEST_FAIL_LISTING = ''
    }
  }
}, 30_000)
