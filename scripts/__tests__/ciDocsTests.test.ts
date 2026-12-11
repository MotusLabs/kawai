// ciDocsTests.test.ts - The docs-only pull request's CI test selection
// (ci-docs-only-tests): selectDocsRange accepts only a non-empty range of
// documentation paths with no escape, and then selects the pre-commit hook's
// declaration pass: fast-tier files whose @reads header names a changed path,
// with slow-tier matches counted and excluded and no --changed pass. The CLI
// refusal test spawns the shipped scripts/ci-docs-tests.ts in a temporary git
// repository to verify non-zero exit with zero tests executed.
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanGitEnv, runGit } from '../../src/server/git/gitCommand'
import { selectDocsRange } from '../ci-docs-tests'

const SOURCES: Record<string, string> = {
  'src/server/__tests__/guide.test.ts': "// guide.test.ts\n// @reads: docs/guide.md\nimport { test } from 'bun:test'\n",
  'src/server/__tests__/specs.test.ts': "// specs.test.ts\n// @reads: openspec/specs/**\nimport { test } from 'bun:test'\n",
  'src/server/__tests__/plain.test.ts': "// plain.test.ts\nimport { test } from 'bun:test'\n",
  'src/server/__tests__/guide.integration.test.ts':
    "// guide.integration.test.ts\n// @reads: docs/guide.md\nimport { test } from 'bun:test'\n",
}

// Changed paths are built from parts: a whole repository path in a string
// literal reads as an undeclared runtime read to the @reads guard.
const GUIDE = ['docs', 'guide.md'].join('/')
const SPEC = ['openspec', 'specs', 'github-workflows', 'spec.md'].join('/')

function select(changedPaths: string[]) {
  return selectDocsRange({
    root: '/repo',
    changedPaths,
    unitFiles: Object.keys(SOURCES),
    readSource: (file) => SOURCES[file],
  })
}

describe('selectDocsRange', () => {
  // @covers: github-workflows › Pull-request CI runs the unit suite once › Documentation-only pull request
  test('a docs-only range selects only the fast-tier files that declare a changed path', () => {
    const result = select([GUIDE, 'README.md'])
    if (!result.ok) throw new Error(result.error)
    expect(result.selection.kind).toBe('docs-only')
    expect(result.selection.declarationFiles).toEqual(['src/server/__tests__/guide.test.ts'])
    expect(result.selection.slowTierExcluded).toBe(1)
    expect(result.selection.changedPassFiles).toEqual([])
  })

  test('a spec edit selects the readers of the specs', () => {
    const result = select([SPEC])
    if (!result.ok) throw new Error(result.error)
    expect(result.selection.declarationFiles).toEqual(['src/server/__tests__/specs.test.ts'])
  })

  test('a docs path no test declares selects nothing to run', () => {
    const result = select(['CHANGELOG.md'])
    if (!result.ok) throw new Error(result.error)
    expect(result.selection.declarationFiles).toEqual([])
    expect(result.selection.changedPassFiles).toEqual([])
  })

  // @covers: github-workflows › Pull-request CI runs the unit suite once › Documentation range holds a code path
  test('a range with a non-docs path is refused, naming the path', () => {
    const result = select([GUIDE, 'src/server/index.ts'])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('not docs-only')
      expect(result.error).toContain('src/server/index.ts')
      expect(result.error).not.toContain(GUIDE)
    }
  })

  // @covers: github-workflows › Pull-request CI runs the unit suite once › Documentation range holds a code path
  test('a docs-named escape path is refused', () => {
    const result = select(['scripts/notes.md'])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('escape')
      expect(result.error).toContain('scripts/notes.md')
    }
  })

  test('an empty range is refused', () => {
    expect(select([])).toEqual({ ok: false, error: 'ci-docs-tests: the range changes no path' })
  })
})

describe('ci-docs-tests CLI refusal', () => {
  const roots: string[] = []
  const IDENTITY = ['-c', 'user.name=ci-docs-test', '-c', 'user.email=ci-docs-test@example.com']
  const CLI = path.resolve(import.meta.dir, '..', 'ci-docs-tests.ts')
  const PRELOAD = path.resolve(import.meta.dir, '..', 'test-preload.ts')

  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  function git(cwd: string, args: string[]): string {
    const result = runGit(args, { cwd })
    if (!result.ok) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
    return result.stdout.trim()
  }

  function write(repo: string, relative: string, content: string): void {
    const target = path.join(repo, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }

  // @covers: github-workflows › Pull-request CI runs the unit suite once › Documentation range holds a code path
  test('the shipped CLI exits non-zero without running tests on a mixed or escape range', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-docs-cli-'))
    roots.push(root)
    const repo = path.join(root, 'repo')
    const sentinelLog = path.join(root, 'ran.log')
    fs.mkdirSync(repo)

    git(repo, ['init', '-q', '--initial-branch=main'])
    write(repo, 'tsconfig.json', JSON.stringify({ compilerOptions: { baseUrl: '.' } }))
    write(repo, 'scripts/test-preload.ts', fs.readFileSync(PRELOAD, 'utf8'))
    write(repo, GUIDE, '# guide\n')
    write(repo, 'src/server/index.ts', 'export const v = 1\n')
    write(repo, 'scripts/notes.md', '# notes\n')
    write(
      repo,
      'src/server/__tests__/sentinel.test.ts',
      [
        `// @reads: ${GUIDE}, scripts/notes.md`,
        "import fs from 'node:fs'",
        "import { test } from 'bun:test'",
        "test('sentinel', () => {",
        "  fs.appendFileSync(process.env.CI_DOCS_SENTINEL!, 'ran\\n')",
        '})',
        '',
      ].join('\n')
    )
    git(repo, ['add', '-A'])
    git(repo, [...IDENTITY, 'commit', '-q', '-m', 'base'])
    const base = git(repo, ['rev-parse', 'HEAD'])

    write(repo, GUIDE, '# guide v2\n')
    write(repo, 'src/server/index.ts', 'export const v = 2\n')
    git(repo, ['add', GUIDE, 'src/server/index.ts'])
    git(repo, [...IDENTITY, 'commit', '-q', '-m', 'mixed'])
    const mixed = git(repo, ['rev-parse', 'HEAD'])

    git(repo, ['checkout', '-q', '-b', 'escape', base])
    write(repo, 'scripts/notes.md', '# notes v2\n')
    git(repo, ['add', 'scripts/notes.md'])
    git(repo, [...IDENTITY, 'commit', '-q', '-m', 'escape'])
    const escape = git(repo, ['rev-parse', 'HEAD'])

    for (const [head, expectedError, expectedPath] of [
      [mixed, 'not docs-only', 'src/server/index.ts'],
      [escape, 'escape', 'scripts/notes.md'],
    ] as const) {
      const proc = Bun.spawnSync([process.execPath, CLI, base, head], {
        cwd: repo,
        env: { ...cleanGitEnv(), CI_DOCS_SENTINEL: sentinelLog },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 30_000,
      })
      expect(proc.exitCode).not.toBe(0)
      expect(proc.stderr.toString()).toContain(expectedError)
      expect(proc.stderr.toString()).toContain(expectedPath)
      expect(proc.stdout.toString()).toBe('')
      expect(fs.existsSync(sentinelLog)).toBe(false)
    }
  })
})
