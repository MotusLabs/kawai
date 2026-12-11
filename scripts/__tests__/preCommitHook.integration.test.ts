// preCommitHook.integration.test.ts — the commit hook end to end (per-result-
// suite task 3.1; the MODIFIED "The commit hook reuses recorded passes"
// scenarios; I1 and I3). Real `git commit` in a temporary repository runs
// this checkout's scripts/pre-commit.ts through core.hooksPath; the real
// test runner runs the fixture's tests, and the real scripts/check.ts runs
// stub lint/typecheck/test steps and writes real records. The log names
// every step and test a commit ran.
// @reads: AGENTS.md, docs/**
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { indexTreeRecorded } from '../pre-commit'
import { createHookRepo, fixtureTest, type HookRepo } from './helpers/hookRepo'

let fixture: HookRepo

beforeEach(() => {
  fixture = createHookRepo()
})

afterEach(() => {
  fixture.remove()
})

const FULL_CHECK_STEPS = ['step:lint', 'step:typecheck', 'step:test']
const LINT_TYPECHECK = ['step:lint', 'step:typecheck']

function stage(relative: string, content: string): void {
  fixture.write(relative, content)
  fixture.git(['add', relative])
}

describe('the commit hook in a temporary repository', () => {
  // @covers: dev-checks › The commit hook reuses recorded passes › Source change
  test('a source change runs lint, typecheck, and only its affected test, and records nothing (I1)', () => {
    stage('src/shared/leaf.ts', 'export const leaf = 1 // edited\n')
    const result = fixture.commit(['-m', 'leaf'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual([...LINT_TYPECHECK, 'ran:leaf'])
    expect(result.output).toContain('ran 1 test file(s) (declaration: 0, changed: 1)')
    expect(fixture.records()).toEqual([])
  })

  // @covers: dev-checks › Source commits run lint, typecheck, and affected tests › Leaf module change
  test('a leaf module change runs lint, typecheck, and every test importing it, excluding unrelated tests', () => {
    fixture.write('src/shared/sharedLeaf.ts', 'export const sharedLeaf = 1\n')
    const importers = ['sharedA', 'sharedB', 'sharedC']
    for (const name of importers) {
      fixture.write(
        `src/shared/__tests__/${name}.test.ts`,
        fixtureTest(name, "import { sharedLeaf } from '../sharedLeaf'\nconst check = () => expect(sharedLeaf).toBe(1)")
      )
    }
    fixture.write('src/shared/__tests__/unrelated.test.ts', fixtureTest('unrelated', 'const check = () => {}'))
    fixture.git([
      'add',
      'src/shared/sharedLeaf.ts',
      ...importers.map((name) => `src/shared/__tests__/${name}.test.ts`),
      'src/shared/__tests__/unrelated.test.ts',
    ])
    expect(fixture.commit(['--no-verify', '-m', 'add shared leaf and importers']).code).toBe(0)
    fixture.takeLog()

    stage('src/shared/sharedLeaf.ts', 'export const sharedLeaf = 1 // edited\n')
    const result = fixture.commit(['-m', 'edit shared leaf'])
    expect(result.code, result.output).toBe(0)
    const log = fixture.takeLog()
    expect(log.slice(0, 2)).toEqual(LINT_TYPECHECK)
    expect(log.slice(2).sort()).toEqual(importers.map((name) => `ran:${name}`))
    expect(result.output).toContain('ran 3 test file(s) (declaration: 0, changed: 3)')
    expect(fixture.records()).toEqual([])
  })

  // @covers: dev-checks › Docs-only commits run the tests that read them › AGENTS.md edit
  // @covers: dev-checks › The commit hook reuses recorded passes › Documentation read by a test
  test('a docs-only change declared by a test runs that test with lint and typecheck, and records nothing (I1)', () => {
    stage('AGENTS.md', '# agents, edited\n')
    const result = fixture.commit(['-m', 'agents'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual([...LINT_TYPECHECK, 'ran:agents'])
    expect(fixture.records()).toEqual([])
  })

  // @covers: dev-checks › Docs-only commits run the tests that read them › Unread doc
  test('a docs-only change nothing declares runs lint and typecheck only, and records nothing (I1)', () => {
    stage('docs/guide.md', '# guide, edited\n')
    const result = fixture.commit(['-m', 'guide'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual(LINT_TYPECHECK)
    expect(fixture.records()).toEqual([])
  })

  // @covers: dev-checks › Source commits run lint, typecheck, and affected tests › Nothing affected
  test('a change no test reaches runs lint and typecheck and no test file, and records nothing (I1)', () => {
    stage('src/shared/lone.ts', 'export const lone = 2\n')
    const result = fixture.commit(['-m', 'lone'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual(LINT_TYPECHECK)
    expect(result.output).toContain('ran 0 test file(s)')
    expect(fixture.records()).toEqual([])
  })

  test('a failing affected test refuses the commit', () => {
    stage('src/shared/leaf.ts', 'export const leaf = 2\n')
    const head = fixture.git(['rev-parse', 'HEAD'])
    const result = fixture.commit(['-m', 'broken leaf'])
    expect(result.code).not.toBe(0)
    expect(fixture.git(['rev-parse', 'HEAD'])).toBe(head)
  })

  test('a hook run inside a full check keeps its own report (nested KAWAI_TEST_JUNIT_DIR)', () => {
    // The suite a full check runs carries KAWAI_TEST_JUNIT_DIR; a hook the
    // suite spawns must still count from its own report, not lose it to the
    // check's directory (bun test takes the last --reporter-outfile).
    const nested = fs.mkdtempSync(path.join(os.tmpdir(), 'nested-junit-'))
    const previous = process.env.KAWAI_TEST_JUNIT_DIR
    process.env.KAWAI_TEST_JUNIT_DIR = nested
    try {
      stage('src/shared/leaf.ts', 'export const leaf = 1 // nested\n')
      const result = fixture.commit(['-m', 'leaf nested'])
      expect(result.code).toBe(0)
      expect(result.output).toContain('ran 1 test file(s) (declaration: 0, changed: 1)')
      // The runner plans zero reports in the injected directory (D5/EV10).
      expect(fs.readdirSync(nested)).toEqual(['planned.json'])
      expect(JSON.parse(fs.readFileSync(path.join(nested, 'planned.json'), 'utf8'))).toEqual({ reports: [] })
    } finally {
      if (previous === undefined) delete process.env.KAWAI_TEST_JUNIT_DIR
      else process.env.KAWAI_TEST_JUNIT_DIR = previous
      fs.rmSync(nested, { recursive: true, force: true })
    }
  })

  // @covers: dev-checks › Changes outside the import graph run the full check › Lockfile change
  test('an escape path runs the full check, which records the tree (I3)', () => {
    stage('bun.lock', 'lock 2\n')
    const result = fixture.commit(['-m', 'lock'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual(FULL_CHECK_STEPS)
    expect(result.output).toContain('escape matched bun.lock; running the full check')
    expect(fixture.records()).toHaveLength(1)
  }, 60_000)

  // @covers: dev-checks › Source commits run lint, typecheck, and affected tests › Working-tree changes contribute
  test('an escape through an unstaged path alone still runs the full check (I3)', () => {
    stage('src/shared/lone.ts', 'export const lone = 3\n')
    fixture.write('bun.lock', 'lock 3, unstaged\n')
    const result = fixture.commit(['-m', 'lone with an unstaged lock'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual(FULL_CHECK_STEPS)
    expect(result.output).toContain('unstaged/untracked paths affected selection: bun.lock')
  }, 60_000)

  test('a failing full check on an escape refuses the commit (I3)', () => {
    stage('bun.lock', 'lock 4\n')
    fixture.fail('test')
    const result = fixture.commit(['-m', 'lock'])
    expect(result.code).not.toBe(0)
    expect(fixture.takeLog()).toEqual(FULL_CHECK_STEPS)
    expect(fixture.records()).toEqual([])
  }, 60_000)

  // @covers: dev-checks › Changes outside the import graph run the full check › Lockfile change
  // @covers: dev-checks › The commit hook reuses recorded passes › Repeated full-check escape
  test('a repeated escape whose content key passed reports the recorded pass and runs no step', () => {
    stage('bun.lock', 'lock 5\n')
    expect(fixture.check().code).toBe(0)
    expect(fixture.takeLog()).toEqual(FULL_CHECK_STEPS)
    const result = fixture.commit(['-m', 'lock'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual([])
    expect(result.output).toContain('check: recorded pass')
  }, 60_000)

  // These two amend createHookRepo's own initial commit, like the R3 case
  // below: its checked `git commit` already leaves a clean index equal to
  // HEAD, the precondition a staged lone.ts edit plus a hooked setup commit
  // used to build here (task-f5001d7f A17).
  // @covers: dev-checks › The commit hook reuses recorded passes › Message-only amend
  test('a message-only amend after a full pass runs lint and typecheck only', () => {
    const tree = fixture.git(['rev-parse', 'HEAD^{tree}']).trim()
    expect(fixture.check().code).toBe(0)
    const before = fixture.records()
    fixture.takeLog()
    const result = fixture.commit(['--amend', '-m', 'lone, reworded'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual(LINT_TYPECHECK)
    expect(result.output).toContain('the index tree has a recorded full pass')
    expect(fixture.records()).toEqual(before)
    expect(fixture.git(['rev-parse', 'HEAD^{tree}']).trim()).toBe(tree)
  }, 60_000)

  test('a message-only amend beside an unstaged bun.lock edit runs the full check (I3)', () => {
    const tree = fixture.git(['rev-parse', 'HEAD^{tree}']).trim()
    expect(fixture.check().code).toBe(0)
    fixture.takeLog()
    fixture.write('bun.lock', 'lock 9, unstaged\n')
    const result = fixture.commit(['--amend', '-m', 'lone, reworded'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual(FULL_CHECK_STEPS)
    expect(result.output).toContain('escape matched bun.lock; running the full check')
    expect(fixture.git(['rev-parse', 'HEAD^{tree}']).trim()).toBe(tree)
  }, 60_000)

  // The amended commit is createHookRepo's own initial commit: the
  // constructor's checked `git commit` already leaves a clean index equal to
  // HEAD, which is the precondition a staged edit plus a setup commit used to
  // build here, so this case spends its budget on the check and the amend.
  test('a message-only amend whose record is unreadable runs the full check (R3)', () => {
    const tree = fixture.git(['rev-parse', 'HEAD^{tree}']).trim()
    expect(fixture.check().code).toBe(0)
    fixture.takeLog()
    const [name] = fixture.records()
    fs.writeFileSync(path.join(fixture.repo, '.git', 'kawai-checks', name), '{ not json')
    const result = fixture.commit(['--amend', '-m', 'fixture, reworded'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual(FULL_CHECK_STEPS)
    expect(result.output).toContain('no recorded full pass for the index tree')
    expect(fixture.git(['rev-parse', 'HEAD^{tree}']).trim()).toBe(tree)
  }, 60_000)

  test('the amend gate reads no record when write-tree fails (R3)', () => {
    expect(indexTreeRecorded(fixture.root, undefined)).toBe(false)
    expect(indexTreeRecorded(fixture.repo, path.join(fixture.root, 'missing-dir', 'index'))).toBe(false)
  })

  test('a message-only amend of an unchecked commit runs the full check, which records the tree', () => {
    stage('src/shared/lone.ts', 'export const lone = 7\n')
    expect(fixture.commit(['--no-verify', '-m', 'lone, unchecked']).code).toBe(0)
    fixture.takeLog()
    const result = fixture.commit(['--amend', '-m', 'lone, reworded'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual(FULL_CHECK_STEPS)
    expect(fixture.records()).toHaveLength(1)
  }, 60_000)

  test('a broken unstaged source edit outside the commit refuses it, and the hook names the edit', () => {
    stage('src/shared/lone.ts', 'export const lone = 8\n')
    fixture.write('src/shared/leaf.ts', 'export const leaf = 2 // unstaged, broken\n')
    const result = fixture.commit(['-m', 'lone'])
    expect(result.code).not.toBe(0)
    expect(result.output).toContain(
      'working-tree source edits outside this commit may have selected tests: src/shared/leaf.ts'
    )
  })

  test('the shipped pre-commit shim refuses with a message outside a repository (R6)', () => {
    const [name, verb] = ['pre-commit', 'commit']
    const outside = path.join(fixture.root, 'outside')
    fs.mkdirSync(outside)
    const result = Bun.spawnSync(['sh', path.join(import.meta.dir, '..', '..', '.githooks', name)], {
      cwd: outside,
      env: { PATH: process.env.PATH ?? '', HOME: fixture.root, GIT_CEILING_DIRECTORIES: fixture.root },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toContain(`${name}: cannot resolve the repository root; ${verb} refused`)
  })

  test('a working tree greener than the commit passes the commit hook: the push is the certificate', () => {
    stage('src/shared/leaf.ts', 'export const leaf = 2 // staged, broken\n')
    fixture.write('src/shared/leaf.ts', 'export const leaf = 1 // working tree, fixed\n')
    const result = fixture.commit(['-m', 'leaf, broken in the commit'])
    expect(result.code).toBe(0)
    expect(fixture.takeLog()).toEqual([...LINT_TYPECHECK, 'ran:leaf'])
    // The committed tree has no full-pass record; pre-push refuses it
    // (prePush.integration.test.ts).
    expect(fixture.records()).toEqual([])
  })
})
