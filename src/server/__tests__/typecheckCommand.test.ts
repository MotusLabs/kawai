// typecheckCommand.test.ts - The root half of `bun run typecheck` as
// package.json runs it (typecheck-stale-buildinfo): the real script, through
// a shell in a disposable tree with a small root project, calls the real
// compiler and keeps its exit status and output. A compiler double first on
// PATH dies of SIGABRT, or with the status 134 a shell reports, while the
// tree's build info exists and is the real compiler otherwise: the command
// removes the build info, runs clean, and passes; with no build info to
// remove, or when the rerun fails too, it returns the failure after exactly
// as many runs. The stock check pipeline runs that script too. The logic
// alone is typecheckRoot.test.ts; the whole command with the package project
// is agentRuntimeCheckIntegration.test.ts.
// @reads: package.json, scripts/typecheck.ts, scripts/lib/typecheckRoot.ts
import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_STEPS } from '../../../scripts/lib/checkRun'
import { buildInfoPath } from '../../../scripts/lib/typecheckRoot'

const REPO_ROOT = path.resolve(import.meta.dir, '..', '..', '..')
const BIN = path.join(REPO_ROOT, 'node_modules', '.bin')
const SCRIPTS = (JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts
const BUILD_INFO = '.cache/probe.tsbuildinfo'
const TYPE_ERROR = "src/rootProbe.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'."
const ABORT = 'probe tsc: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory'
const NOTICE = `typecheck: tsc ran out of heap against its incremental build info (${BUILD_INFO}); removed it and ran clean instead`
/** The first half of the package.json script: what stands before `&&`. */
const ROOT_SEGMENT = SCRIPTS.typecheck!.split('&&')[0].trim()

// The compiler double. It records each call with its arguments and whether
// the build info existed, refuses any arguments but the root command's, and
// dies as Node does out of heap while the build info exists (PROBE_ALWAYS
// also without one): by signal, or by the status a shell reports for it.
const PROBE_TSC = `#!/bin/sh
present=absent
[ -f "$PROBE_BUILD_INFO" ] && present=present
echo "$* build-info=$present" >> "$PROBE_CALLS"
if [ "$1" != "--noEmit" ] || [ "$#" -ne 1 ]; then
  echo "probe tsc: unexpected arguments: $*" >&2
  exit 99
fi
if [ "$present" = present ] || [ "$PROBE_ALWAYS" = 1 ]; then
  echo "${ABORT}" >&2
  if [ "$PROBE_FORM" = status ]; then exit 134; fi
  ulimit -c 0
  kill -s ABRT $$
fi
exec "$PROBE_REAL_TSC" "$@"
`

const owned: string[] = []
afterAll(() => {
  for (const dir of owned) fs.rmSync(dir, { recursive: true, force: true })
})

function write(root: string, relative: string, content: string): void {
  const file = path.join(root, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

/** A disposable tree of the root command: a small incremental root project
 * whose build info stays inside the tree, and the script package.json runs. */
function makeTree(): string {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'typecheck-command-'))
  owned.push(tree)
  write(tree, 'tsconfig.json', JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, types: [], incremental: true, tsBuildInfoFile: BUILD_INFO },
    include: ['src'],
  }))
  write(tree, 'src/rootProbe.ts', 'export const root: number = 1\n')
  for (const script of ['typecheck.ts', 'lib/typecheckRoot.ts']) {
    write(tree, path.join('scripts', script), fs.readFileSync(path.join(REPO_ROOT, 'scripts', script), 'utf8'))
  }
  write(tree, 'stub/tsc', PROBE_TSC)
  fs.chmodSync(path.join(tree, 'stub', 'tsc'), 0o755)
  // The only build info the command may remove is this tree's own.
  const named = buildInfoPath(tree)
  if (named !== path.join(tree, '.cache', 'probe.tsbuildinfo')) throw new Error(`the tree names another build info: ${named}`)
  return tree
}

function buildInfo(tree: string): string {
  return path.join(tree, BUILD_INFO)
}

/** Runs the root command through a shell in the tree, with the repository's
 * node_modules/.bin on PATH as `bun run` puts it, and the double first unless
 * `stub` is false. `vars` reach the double and the script. */
function runRoot(tree: string, options: { stub?: boolean; vars?: Record<string, string> } = {}) {
  const calls = path.join(tree, 'calls.log')
  fs.rmSync(calls, { force: true })
  const { stub = true, vars = {} } = options
  const result = Bun.spawnSync(['sh', '-c', ROOT_SEGMENT], {
    cwd: tree,
    env: {
      ...process.env,
      PATH: `${stub ? `${path.join(tree, 'stub')}:` : ''}${BIN}:${process.env.PATH ?? ''}`,
      PROBE_CALLS: calls,
      PROBE_BUILD_INFO: buildInfo(tree),
      PROBE_REAL_TSC: path.join(BIN, 'tsc'),
      ...vars,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return {
    code: result.exitCode,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
    calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [],
  }
}

describe('the root half of bun run typecheck', () => {
  test("the package.json script starts with the root runner", () => {
    expect(ROOT_SEGMENT).toBe('bun scripts/typecheck.ts')
    // What the runner names for the tree: the tsconfig's file, inside it.
    const tree = makeTree()
    expect(buildInfoPath(tree)).toBe(path.join(tree, '.cache', 'probe.tsbuildinfo'))
  })

  // The stock pipeline runs the package.json script, as the commit hook
  // does, so a recorded pass sits above the recovery rather than beside it.
  test('the stock check pipeline runs typecheck through the package.json script', () => {
    expect(DEFAULT_STEPS.filter((step) => step.name === 'typecheck').map((step) => step.command)).toEqual([['bun', 'run', 'typecheck']])
  })

  test('the root command compiles the project and writes the build info its tsconfig names', () => {
    const tree = makeTree()
    const run = runRoot(tree, { stub: false })
    expect([run.code, run.stdout, run.stderr]).toEqual([0, '', ''])
    expect(fs.statSync(buildInfo(tree)).size).toBeGreaterThan(0)
  })

  test('a type error is passed through with its status and output', () => {
    const tree = makeTree()
    write(tree, 'src/rootProbe.ts', "export const root: number = 'not a number'\n")
    const run = runRoot(tree)
    expect([run.code, run.stdout, run.stderr]).toEqual([2, TYPE_ERROR, ''])
    expect(run.calls).toEqual(['--noEmit build-info=absent'])
  })

  // Both forms of one death: the runner spawns the compiler itself and reads
  // the signal; a compiler wrapper hands on the status. The compiler's own
  // output passes through, so the failed attempt's message stays.
  const staleRunPasses = (form: string) => {
    const tree = makeTree()
    write(tree, BUILD_INFO, 'stale build info')
    const run = runRoot(tree, { vars: { PROBE_FORM: form } })
    expect([run.code, run.stdout, run.stderr]).toEqual([0, '', [ABORT, NOTICE].join('\n')])
    expect(run.calls).toEqual(['--noEmit build-info=present', '--noEmit build-info=absent'])
    // The rerun was the real compiler and started from nothing.
    expect(fs.statSync(buildInfo(tree)).size).toBeGreaterThan('stale build info'.length)
  }

  test('a heap failure the compiler dies of (SIGABRT) removes the build info and the clean rerun passes', () => {
    staleRunPasses('signal')
  })

  test('a heap failure a wrapper reports as status 134 removes the build info and the clean rerun passes', () => {
    staleRunPasses('status')
  })

  test('a heap failure with no build info to remove is returned after one run', () => {
    const tree = makeTree()
    const run = runRoot(tree, { vars: { PROBE_ALWAYS: '1' } })
    expect([run.code, run.stdout, run.stderr]).toEqual([134, '', ABORT])
    expect(run.calls).toEqual(['--noEmit build-info=absent'])
    expect(fs.existsSync(buildInfo(tree))).toBe(false)
  })

  test('a heap failure of the clean rerun is returned after two runs', () => {
    const tree = makeTree()
    write(tree, BUILD_INFO, 'stale build info')
    const run = runRoot(tree, { vars: { PROBE_ALWAYS: '1' } })
    expect([run.code, run.stdout, run.stderr]).toEqual([134, '', [ABORT, NOTICE, ABORT].join('\n')])
    expect(run.calls).toEqual(['--noEmit build-info=present', '--noEmit build-info=absent'])
  })

  test('type errors of the clean rerun are reported with its status', () => {
    const tree = makeTree()
    write(tree, 'src/rootProbe.ts', "export const root: number = 'not a number'\n")
    write(tree, BUILD_INFO, 'stale build info')
    const run = runRoot(tree)
    expect([run.code, run.stdout, run.stderr]).toEqual([2, TYPE_ERROR, [ABORT, NOTICE].join('\n')])
    expect(run.calls).toEqual(['--noEmit build-info=present', '--noEmit build-info=absent'])
  })
})
