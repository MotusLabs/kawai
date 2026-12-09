// typecheckRoot.test.ts - The root half of `bun run typecheck`
// (typecheck-stale-buildinfo): the compiler's exit status passes through
// untouched except one. A heap failure (SIGABRT, status 134) while the
// project's build info exists removes that file and runs the compiler once
// more clean; any other status, a missing build info or a file that cannot
// be removed returns the first status after a single run. The real command
// in a disposable tree is src/server/__tests__/typecheckCommand.test.ts.
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildInfoPath, type RootTypecheckDeps, typecheckRoot } from '../../../scripts/lib/typecheckRoot'

const REPO_ROOT = path.resolve(import.meta.dir, '..', '..', '..')

const owned: string[] = []
afterEach(() => {
  for (const dir of owned) fs.rmSync(dir, { recursive: true, force: true })
})

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'typecheck-root-'))
  owned.push(dir)
  return dir
}

/** The dependencies around a scripted compiler: `statuses` are returned by
 * successive runs; the build info is a real file in a temporary directory
 * unless `absent` leaves the named path without one. */
function harness(options: {
  statuses: number[]
  buildInfo?: string | null
  absent?: boolean
  remove?: RootTypecheckDeps['removeBuildInfo']
}) {
  const dir = tempRoot()
  const file = options.buildInfo === undefined ? path.join(dir, 'tsc.tsbuildinfo') : options.buildInfo
  if (file !== null && !options.absent) fs.writeFileSync(file, 'stale build info')
  const seen: Array<{ buildInfoPresent: boolean }> = []
  const notices: string[] = []
  const statuses = [...options.statuses]
  const deps: RootTypecheckDeps = {
    spawn: async () => {
      seen.push({ buildInfoPresent: file !== null && fs.existsSync(file) })
      const status = statuses.shift()
      if (status === undefined) throw new Error('the compiler ran more times than scripted')
      return status
    },
    buildInfo: () => file,
    removeBuildInfo: options.remove ?? ((target) => fs.rmSync(target)),
    notice: (target) => notices.push(target),
  }
  return { deps, file, seen, notices }
}

describe('typecheckRoot', () => {
  for (const status of [0, 1, 2, 3]) {
    test(`a compiler exit of ${status} is returned after one run, build info in place`, async () => {
      const { deps, file, seen, notices } = harness({ statuses: [status] })
      expect(await typecheckRoot(deps)).toBe(status)
      expect([seen, notices]).toEqual([[{ buildInfoPresent: true }], []])
      expect(fs.existsSync(file!)).toBe(true)
    })
  }

  // 130 SIGINT, 137 SIGKILL (the cgroup's OOM killer), 143 SIGTERM: a
  // compiler killed by anything but a heap failure is reported as it died.
  for (const status of [130, 137, 143]) {
    test(`a compiler killed by a signal (status ${status}) is returned after one run, build info in place`, async () => {
      const { deps, file, seen, notices } = harness({ statuses: [status] })
      expect(await typecheckRoot(deps)).toBe(status)
      expect([seen, notices]).toEqual([[{ buildInfoPresent: true }], []])
      expect(fs.existsSync(file!)).toBe(true)
    })
  }

  test('a heap failure removes the build info, names it, and returns the clean rerun status', async () => {
    const { deps, file, seen, notices } = harness({ statuses: [134, 0] })
    expect(await typecheckRoot(deps)).toBe(0)
    expect(seen).toEqual([{ buildInfoPresent: true }, { buildInfoPresent: false }])
    expect(notices).toEqual([file!])
    expect(fs.existsSync(file!)).toBe(false)
  })

  test('type errors of the clean rerun are returned with their own status', async () => {
    const { deps, seen, notices } = harness({ statuses: [134, 2] })
    expect(await typecheckRoot(deps)).toBe(2)
    expect(seen).toEqual([{ buildInfoPresent: true }, { buildInfoPresent: false }])
    expect(notices).toHaveLength(1)
  })

  test('a heap failure of the clean rerun is returned without a third run', async () => {
    const { deps, seen, notices } = harness({ statuses: [134, 134] })
    expect(await typecheckRoot(deps)).toBe(134)
    expect(seen).toEqual([{ buildInfoPresent: true }, { buildInfoPresent: false }])
    expect(notices).toHaveLength(1)
  })

  test('a heap failure of a project that keeps no build info is returned after one run', async () => {
    const { deps, seen, notices } = harness({ statuses: [134, 0], buildInfo: null })
    expect(await typecheckRoot(deps)).toBe(134)
    expect([seen, notices]).toEqual([[{ buildInfoPresent: false }], []])
  })

  test('a heap failure with no build info file to remove is returned after one run, without a notice', async () => {
    const { deps, seen, notices } = harness({ statuses: [134, 0], buildInfo: path.join(tempRoot(), 'absent.tsbuildinfo'), absent: true })
    expect(await typecheckRoot(deps)).toBe(134)
    expect([seen, notices]).toEqual([[{ buildInfoPresent: false }], []])
  })

  test('a build info that cannot be removed is left alone and the failure returned after one run', async () => {
    const target = path.join(tempRoot(), 'kept.tsbuildinfo')
    const { deps, seen, notices } = harness({
      statuses: [134, 0],
      buildInfo: target,
      remove: () => {
        throw new Error('EACCES')
      },
    })
    expect(await typecheckRoot(deps)).toBe(134)
    expect([seen, notices]).toEqual([[{ buildInfoPresent: true }], []])
    expect(fs.readFileSync(target, 'utf8')).toBe('stale build info')
  })
})

describe('buildInfoPath', () => {
  function config(compilerOptions: unknown): string {
    const dir = tempRoot()
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions }))
    return dir
  }

  test('the repository tsconfig names its build info under node_modules', () => {
    expect(buildInfoPath(REPO_ROOT)).toBe(path.join(REPO_ROOT, 'node_modules', '.cache', 'kawai', 'tsc.tsbuildinfo'))
  })

  test('a relative tsBuildInfoFile resolves against the tsconfig directory', () => {
    const dir = config({ incremental: true, tsBuildInfoFile: '.cache/probe.tsbuildinfo' })
    expect(buildInfoPath(dir)).toBe(path.join(dir, '.cache', 'probe.tsbuildinfo'))
  })

  test('a composite project with an absolute tsBuildInfoFile keeps the path', () => {
    const dir = config({ composite: true, tsBuildInfoFile: '/elsewhere/probe.tsbuildinfo' })
    expect(buildInfoPath(dir)).toBe('/elsewhere/probe.tsbuildinfo')
  })

  // No file to name means nothing this could remove; a guessed path could
  // remove something else.
  test.each([
    ['no compilerOptions', {}],
    ['null compilerOptions', { compilerOptions: null }],
    ['incremental without tsBuildInfoFile', { compilerOptions: { incremental: true } }],
    ['tsBuildInfoFile without incremental or composite', { compilerOptions: { tsBuildInfoFile: 'probe.tsbuildinfo' } }],
    ['incremental false', { compilerOptions: { incremental: false, tsBuildInfoFile: 'probe.tsbuildinfo' } }],
    ['an empty tsBuildInfoFile', { compilerOptions: { incremental: true, tsBuildInfoFile: '' } }],
    ['a non-string tsBuildInfoFile', { compilerOptions: { incremental: true, tsBuildInfoFile: 7 } }],
  ])('%s names no build info', (_label, tsconfig) => {
    const dir = tempRoot()
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(tsconfig))
    expect(buildInfoPath(dir)).toBeNull()
  })

  test.each([
    ['no tsconfig.json', null],
    ['a tsconfig.json that is not JSON', '{ "compilerOptions": { // a comment\n } }'],
    ['a tsconfig.json whose root is not an object', '[{"compilerOptions":{"incremental":true,"tsBuildInfoFile":"x"}}]'],
  ])('%s names no build info', (_label, tsconfig) => {
    const dir = tempRoot()
    if (tsconfig !== null) fs.writeFileSync(path.join(dir, 'tsconfig.json'), tsconfig)
    expect(buildInfoPath(dir)).toBeNull()
  })
})
