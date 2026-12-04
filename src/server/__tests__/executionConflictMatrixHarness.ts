// Execution cases reuse the real round planner, store and Git remote. Only
// the proof boundary and clock are scripted, so a case can interrupt a read
// or replace one observation without advancing a different round.
import { expect } from 'bun:test'
import type { CiCheck } from '../../shared/planExecution'
import type { ConflictReads } from '../plans/execution/conflictProof'
import type { ExecutorDeps } from '../plans/execution/executor'
import type { PrPins } from '../plans/landing/github'
import { gitFetch, isAncestor, lsRemoteHead, mergeTree } from '../plans/landing/gitRemote'
import { createMatrixBench, createMatrixWorld, git, originHead, pushCommit, startedExecution, submitWork, type MatrixWorld } from './executionMatrixHarness'

const REPO = 'acme/conflict-matrix'
const GITHUB = `https://github.com/${REPO}.git`
const ghUnavailable = { ok: false as const, error: { argv: ['gh'], exitCode: 1, httpStatus: null, message: 'offline fixture' } }

export async function createConflictMatrixWorld(): Promise<MatrixWorld> {
  const matrix = await createMatrixWorld('kawai-conflict-matrix-')
  git(['config', `url.${matrix.origin}.insteadOf`, GITHUB], matrix.world.repo)
  git(['remote', 'set-url', 'origin', GITHUB], matrix.world.repo)
  return matrix
}

export interface ConflictScript {
  checks?: CiCheck[]
  actionsUnavailable?: boolean
  statusesUnavailable?: boolean
  initial?: (pins: PrPins) => PrPins | null | Promise<PrPins | null>
  final?: (pins: PrPins) => PrPins | null | Promise<PrPins | null>
  ref?: ConflictReads['ref']
  fetch?: ConflictReads['fetch']
  predict?: ConflictReads['predict']
  isAncestor?: ConflictReads['isAncestor']
}

export async function openConflictMatrixCase(matrix: MatrixWorld, change: string, limit?: number, keepRunning = false) {
  const h = createMatrixBench(matrix, { database: 'template' })
  const executors = [h.executor]
  try {
    h.gh.defaultChecks = []
    const executionId = await startedExecution(h, [{ change }, ...(keepRunning ? [{ change: `${change}-dependent`, dependsOn: [change] }] : [])])
    if (limit !== undefined) h.bench.db.db.prepare('UPDATE plan_executions SET max_failed_fix_rounds = ? WHERE id = ?').run(limit, executionId)
    await h.tick()
    const row = () => h.executions.change(executionId, change)!
    const taskId = row().taskId!
    const worktree = row().worktree!
    const branch = row().branch!
    const startBase = row().baselineCommit!
    const file = `${change}.txt`
    const base = pushCommit(matrix, 'master', file, 'base\n')
    const head = await submitWork(h, executionId, change, file, 'implementation\n')
    await h.tick()
    const round = () => h.executions.rounds(executionId, change).at(-1)!
    const original = round()
    const prNumber = row().prNumber!
    const script: ConflictScript = {}
    const calls: string[][] = []
    let offered: PrPins | null = null
    let pinnedOriginBase: string | null = null
    const expectedRef = (cwd: string, ref: string) => {
      expect(cwd).toBe(worktree)
      expect([`refs/heads/${branch}`, 'refs/heads/master']).toContain(ref)
    }
    const reads: ConflictReads = {
      async pr(repo, number, phase) {
        expect([repo, number]).toEqual([REPO, prNumber])
        calls.push([phase, repo, String(number)])
        const pins: PrPins = {
          number, state: 'OPEN', headRepository: REPO, isCrossRepository: false, headRefName: branch,
          headRefOid: originHead(matrix, branch) ?? '', baseRefName: 'master', baseRefOid: startBase,
          mergeable: 'CONFLICTING',
        }
        const read = phase === 'mergeability' ? script.initial : script.final
        const answer = read === undefined ? pins : await read(pins)
        if (phase === 'mergeability') {
          offered = answer
          pinnedOriginBase = null
        }
        return answer === null ? ghUnavailable : { ok: true, data: answer }
      },
      ref: async (cwd, ref, remote) => {
        expectedRef(cwd, ref)
        expect(remote).toBeUndefined()
        calls.push(['ref', cwd, ref])
        const result = await (script.ref ?? lsRemoteHead)(cwd, ref, remote)
        if (ref === 'refs/heads/master' && pinnedOriginBase === null && result.ok) pinnedOriginBase = result.sha
        return result
      },
      fetch: (cwd, remote, ref) => {
        expect(remote).toBe('origin')
        expectedRef(cwd, ref!)
        calls.push(['fetch', cwd, ref!])
        return (script.fetch ?? gitFetch)(cwd, remote, ref)
      },
      predict: (cwd, ours, theirs) => {
        if (offered === null || pinnedOriginBase === null) throw new Error('Git proof was read without PR and origin pins')
        expect([cwd, ours, theirs]).toEqual([worktree, offered.headRefOid, pinnedOriginBase])
        calls.push(['proof', cwd, ours, theirs])
        return (script.predict ?? mergeTree)(cwd, ours, theirs)
      },
      isAncestor: (cwd, ancestor, descendant) => {
        expect(cwd).toBe(worktree)
        expect(ancestor).toMatch(/^[0-9a-f]{40}$/)
        expect([offered?.headRefOid, pinnedOriginBase]).toContain(descendant)
        calls.push(['ancestry', cwd, ancestor, descendant])
        return (script.isAncestor ?? isAncestor)(cwd, ancestor, descendant)
      },
    }
    const build = (overrides: Partial<ExecutorDeps> = {}) => {
      const target = h.makeExecutor({
        roundAdapters: {
          ...h.roundAdapters, conflicts: reads,
          checkRuns: async (repo, sha) => {
            expect([repo, sha]).toEqual([REPO, round().commitSha])
            calls.push(['checks', repo, sha])
            if (script.actionsUnavailable) return ghUnavailable
            return { ok: true, data: (script.checks ?? h.gh.defaultChecks).filter(check => check.source === 'actions') }
          },
          statuses: async (repo, sha) => {
            expect([repo, sha]).toEqual([REPO, round().commitSha])
            calls.push(['statuses', repo, sha])
            if (script.statusesUnavailable) return ghUnavailable
            return { ok: true, data: (script.checks ?? h.gh.defaultChecks).filter(check => check.source === 'status') }
          },
        },
        ...overrides,
      })
      executors.push(target)
      return target
    }
    let executor = build()
    const tick = () => executor.tick(matrix.world.team.teamId)
    const restart = async (overrides: Partial<ExecutorDeps> = {}) => {
      executor.close()
      executor = build(overrides)
      await executor.startup()
    }
    const handoffs = () => h.tasks.store.assignmentsOf(taskId).filter(assignment => assignment.handoffKind != null)
    const attempts = () => h.executions.attempts(executionId, change)
    const close = () => {
      for (const entry of executors) entry.close()
      h.bench.db.close()
    }
    return { h, matrix, executionId, change, file, base, head, prNumber, original, taskId, worktree, branch, row, round, script, calls,
      executor: () => executor, tick, restart, handoffs, attempts, close }
  } catch (error) {
    for (const entry of executors) entry.close()
    h.bench.db.close()
    throw error
  }
}

export type ConflictMatrixCase = Awaited<ReturnType<typeof openConflictMatrixCase>>
