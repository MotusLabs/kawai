// update-merge-trailers (D1–D3): tables O, S, T, C and M of the design,
// committed verbatim — the update-branch adapter's trailer path over stub
// gh adapters, the `teams.json` setting over a real TeamCaps, one trailer
// line, the update command's fields (direct and promotion), and the message.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanGitEnv } from '../git/gitCommand'
import { TeamCaps, teamCapsFile } from '../team/teamCaps'
import { clearTeamCache } from '../team/teamIdentity'
import { updateBranchAdapter, type LandingAdapters } from '../plans/execution/executionLanding'
import type { EffectRow } from '../plans/execution/executionRows'
import type { GithubOutcome } from '../plans/landing/github'
import { commandUpdateMerge, isUpdateMergeTrailer, updateMergeFields, updateMergeMessage } from '../plans/landing/updateMerge'
import type { PromotionRow } from '../plans/landing/integration/integrationStore'
import { planPromotionStep } from '../plans/landing/integration/promotionPlanner'

const PIN = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const TRAILERS = ['Model-Vendor: none']
const MESSAGE = "Merge branch 'main' into feature\n\nModel-Vendor: none"
const WITH = { repo: 'o/r', pr: 7, head: PIN, branch: 'feature', baseBranch: 'main', trailers: TRAILERS }
const WITHOUT = { repo: 'o/r', pr: 7, head: PIN }

type View = 'error' | { state: string; head: string }
type Merge = 'ok' | 409 | 500 | null
type Outcome = 'requested' | 'refused' | 'error'

/** Table O: id, command, `gh pr view`, the merges API's answer, the outcome, the gh calls in order. */
const O_TABLE: Array<[string, Record<string, unknown>, View, Merge, Outcome, string[]]> = [
  ['O1', WITHOUT, { state: 'OPEN', head: PIN }, null, 'requested', ['update-branch']],
  ['O2', WITH, 'error', null, 'error', ['pr view']],
  ['O3', WITH, { state: 'CLOSED', head: PIN }, null, 'refused', ['pr view']],
  ['O4', WITH, { state: 'OPEN', head: OTHER }, null, 'refused', ['pr view']],
  ['O5', WITH, { state: 'OPEN', head: PIN }, 'ok', 'requested', ['pr view', 'merges']],
  ['O6', WITH, { state: 'OPEN', head: PIN }, 409, 'refused', ['pr view', 'merges']],
  ['O7', WITH, { state: 'OPEN', head: PIN }, 500, 'error', ['pr view', 'merges']],
]

const failure = (argv: string[], httpStatus: number, message: string) =>
  ({ ok: false as const, error: { argv, exitCode: 1, httpStatus, message } })

function stubAdapters(view: View, merge: Merge, calls: string[], merged: string[][]): LandingAdapters {
  const unused = async (): Promise<never> => { throw new Error('not called by the update-branch adapter') }
  return {
    fetch: unused, isAncestor: unused, mergeTree: unused, lsRemoteHead: unused, prMerge: unused,
    prView: async (repo, pr) => {
      expect([repo, pr]).toEqual(['o/r', 7])
      calls.push('pr view')
      if (view === 'error') return failure(['gh', 'pr', 'view'], 502, 'Server Error')
      return { ok: true, data: { number: pr, url: 'https://example.internal/pr/7', state: view.state, headRefOid: view.head, mergeCommit: null } }
    },
    updateBranch: async (repo, pr, head): Promise<GithubOutcome<null>> => {
      expect([repo, pr, head]).toEqual(['o/r', 7, PIN])
      calls.push('update-branch')
      return { ok: true, data: null }
    },
    mergeBranch: async (repo, branch, headRef, message): Promise<GithubOutcome<null>> => {
      calls.push('merges')
      merged.push([repo, branch, headRef, message])
      if (merge === 409) return failure(['gh', 'api'], 409, 'Merge conflict')
      if (merge === 500) return failure(['gh', 'api'], 500, 'Server Error')
      return { ok: true, data: null }
    },
  }
}

const effectOf = (command: Record<string, unknown>) => ({ command }) as unknown as EffectRow

describe('the update-branch adapter (table O)', () => {
  // @covers: plan-execution › Branch updates can carry the team's trailers › No trailers configured
  // @covers: plan-execution › Branch updates can carry the team's trailers › Head moved before the merge
  test('every row: outcome and gh calls', async () => {
    for (const [id, command, view, merge, expected, expectedCalls] of O_TABLE) {
      const calls: string[] = []
      const merged: string[][] = []
      const result = await updateBranchAdapter(stubAdapters(view, merge, calls, merged)).call(effectOf(command))
      expect([id, calls]).toEqual([id, expectedCalls])
      if (expected === 'error') {
        expect([id, result.ok]).toEqual([id, false])
        continue
      }
      expect([id, result.ok]).toEqual([id, true])
      const outcome = result.ok ? result.outcome as { requested: boolean; conflict?: boolean; head: string; message?: string } : null
      expect([id, outcome?.requested, outcome?.head]).toEqual([id, expected === 'requested', PIN])
      if (expected === 'refused') expect([id, outcome?.conflict]).toEqual([id, true])
      if (id === 'O3') expect(outcome?.message).toContain('closed')
      if (id === 'O4') expect(outcome?.message).toBe(`the pull request's head is ${OTHER}, not the reviewed ${PIN}`)
      if (id === 'O5') expect(merged).toEqual([['o/r', 'feature', 'main', MESSAGE]])
      if (id === 'O6') expect(outcome?.message).toBe('Merge conflict')
    }
  })

  test('a command with an invalid trailer list or a missing branch name reads as absent', () => {
    expect(commandUpdateMerge(WITH)).toEqual({ branch: 'feature', baseBranch: 'main', trailers: TRAILERS })
    expect(commandUpdateMerge(WITHOUT)).toBeNull()
    expect(commandUpdateMerge({ ...WITH, trailers: ['no colon here'] })).toBeNull()
    expect(commandUpdateMerge({ ...WITH, branch: '' })).toBeNull()
    expect(commandUpdateMerge({ ...WITH, baseBranch: 7 })).toBeNull()
  })

  // @covers: plan-execution › Branch updates can carry the team's trailers › A malformed list is ignored
  test('O1: incomplete, mixed-invalid, and oversized commands use the legacy adapter', async () => {
    const variants = [
      ['missing trailers', { trailers: undefined }], ['empty list', { trailers: [] }],
      ['missing branch', { branch: undefined }], ['missing base', { baseBranch: undefined }],
      ['mixed-invalid', { trailers: ['A: b', 'malformed'] }],
      ['oversized', { trailers: Array.from({ length: 9 }, (_, i) => `T${i}: v`) }],
    ] as const
    const routes: Array<{ variant: string; calls: string[] }> = []
    for (const [variant, fields] of variants) {
      const calls: string[] = []
      const adapter = updateBranchAdapter(stubAdapters({ state: 'OPEN', head: PIN }, 'ok', calls, []))
      expect(await adapter.call(effectOf({ ...WITH, ...fields }))).toEqual({ ok: true, outcome: { requested: true, head: PIN } })
      routes.push({ variant, calls })
    }
    expect(routes).toEqual(variants.map(([variant]) => ({ variant, calls: ['update-branch'] })))
  })

  test('O5: all eight valid trailers reach merges in order', async () => {
    const trailers = Array.from({ length: 8 }, (_, i) => `T${i}: v`)
    const calls: string[] = []
    const merged: string[][] = []
    const adapter = updateBranchAdapter(stubAdapters({ state: 'OPEN', head: PIN }, 'ok', calls, merged))
    expect(await adapter.call(effectOf({ ...WITH, trailers }))).toEqual({ ok: true, outcome: { requested: true, head: PIN } })
    expect(calls).toEqual(['pr view', 'merges'])
    expect(merged).toEqual([['o/r', 'feature', 'main', `Merge branch 'main' into feature\n\n${trailers.join('\n')}`]])
  })
})

/** Table T: id, value, valid. */
const T_TABLE: Array<[string, unknown, boolean]> = [
  ['T1', 'Model-Vendor: none', true],
  ['T2', 'Signed-off-by: A <a@example.test>', true],
  ['T3', 'no colon here', false],
  ['T4', 'Model-Vendor:none', false],
  ['T5', ' Model-Vendor: none', false],
  ['T6', 'Model-Vendor: ', false],
  ['T7', 'A: b\nC: d', false],
  ['T8', `A: ${'x'.repeat(198)}`, false],
  ['T9', 42, false],
]

describe('one trailer line (table T) and the message (table M)', () => {
  test('table T', () => {
    for (const [id, value, valid] of T_TABLE) expect([id, isUpdateMergeTrailer(value)]).toEqual([id, valid])
    expect(isUpdateMergeTrailer(`A: ${'x'.repeat(197)}`)).toBe(true)
  })

  test('M1: the subject, a blank line, the trailers; M2: no trailers, the subject alone', () => {
    expect(updateMergeMessage('main', 'feature', TRAILERS)).toBe(MESSAGE)
    expect(updateMergeMessage('main', 'feature', ['A: b', 'C: d'])).toBe("Merge branch 'main' into feature\n\nA: b\nC: d")
    expect(updateMergeMessage('main', 'feature', [])).toBe("Merge branch 'main' into feature")
  })
})

const NOW = '2026-11-29T10:00:00.000Z'
const FLOOR = { lint: ['lint'], typecheck: ['typecheck'], 'unit-tests': ['test'], 'ci-e2e': ['e2e'] }

function promotion(): PromotionRow {
  return {
    id: 'promo-1', teamId: 'team', planId: 'plan-1', branch: 'integration/p', number: 1, commandId: 'cmd',
    fromSha: 'f'.repeat(40), throughSeq: 2, targetBranch: 'main', promotionBranch: 'integration/p-promote-1',
    floor: { version: 1, map: FLOOR }, prNumber: 9, prUrl: null, headSha: null, step: 'up-to-date', moves: 0,
    ci: null, rerunAt: null, ciWindowFrom: null, state: 'running', outcome: null, outcomeDetail: null,
    mergeSha: null, treeVerified: null, fastForwarded: null, fastForwardNote: null, cancelReason: null,
    startedAt: '2026-11-29T09:00:00.000Z', finishedAt: null,
  } as PromotionRow
}

describe('the update command (table C)', () => {
  // @covers: plan-execution › Branch updates can carry the team's trailers › No trailers configured
  test('C1, C2: the direct command gains the fields only with trailers', () => {
    const base = { repo: 'o/r', pr: 7, head: PIN }
    expect({ ...base, ...updateMergeFields([], 'feature', 'main') }).toEqual(base)
    expect(Object.keys({ ...base, ...updateMergeFields([], 'feature', 'main') })).toEqual(['repo', 'pr', 'head'])
    expect({ ...base, ...updateMergeFields(TRAILERS, 'feature', 'main') }).toEqual({ ...base, branch: 'feature', baseBranch: 'main', trailers: TRAILERS })
    expect(updateMergeFields(TRAILERS, null, 'main')).toEqual({})
  })

  test('C3, C4: the promotion asks with the promotion branch and the target, only with trailers', () => {
    const reads = { step: 'up-to-date' as const, promotionHead: 'h', targetHead: 't', contains: false, conflicts: [] }
    const input = { promotion: promotion(), effects: [], slot: null, heldChanges: [], now: NOW, repo: 'o/r', main: '/main', reads }
    expect(planPromotionStep({ ...input, updateMergeTrailers: TRAILERS })).toEqual({
      kind: 'effect',
      effect: { kind: 'update-branch', effectKey: 'promo:promo-1:update-branch:0', command: { repo: 'o/r', pr: 9, head: 'h', branch: 'integration/p-promote-1', baseBranch: 'main', trailers: TRAILERS } },
    })
    expect(planPromotionStep(input)).toEqual({ kind: 'effect', effect: { kind: 'update-branch', effectKey: 'promo:promo-1:update-branch:0', command: { repo: 'o/r', pr: 9, head: 'h' } } })
  })
})

// cleanGitEnv: under the pre-commit hook git exports GIT_DIR/GIT_INDEX_FILE,
// and a raw spawn would run these commands against the hook's repository.
function git(args: string[], cwd?: string) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
}

const UNSET = Symbol('unset')
/** Table S: id, the team's value, the top level's value, the settings' list (undefined = absent), logged. */
const S_TABLE: Array<[string, unknown, unknown, readonly string[] | undefined, boolean]> = [
  ['S1', UNSET, UNSET, undefined, false],
  ['S2', ['Model-Vendor: none'], UNSET, ['Model-Vendor: none'], false],
  ['S3', UNSET, ['A: b'], ['A: b'], false],
  ['S4', [], ['A: b'], undefined, false],
  ['S5', ['no colon here'], UNSET, undefined, true],
  ['S6', ['A: b\nC: d'], ['A: b'], ['A: b'], true],
  ['S7', Array.from({ length: 9 }, (_, i) => `T${i}: v`), UNSET, undefined, true],
  ['S8', 'A: b', UNSET, undefined, true],
]

describe('the setting (table S)', () => {
  let root: string
  let repo: string
  let teamId: string
  let home: string

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-update-trailers-')))
    repo = path.join(root, 'repo')
    git(['init', '-q', repo])
    git(['-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init'], repo)
    teamId = path.join(repo, '.git')
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
  beforeEach(() => {
    clearTeamCache()
    home = fs.mkdtempSync(path.join(root, 'home-'))
  })

  // @covers: plan-execution › Branch updates can carry the team's trailers › A malformed list is ignored
  test('every row: the team over the top level, and a malformed list logged and ignored', async () => {
    for (const [id, team, top, expected, logged] of S_TABLE) {
      const content = {
        planExecution: { floorChecks: FLOOR, ...(top === UNSET ? {} : { updateMergeTrailers: top }) },
        teams: { [repo]: { planExecution: team === UNSET ? {} : { updateMergeTrailers: team } } },
      }
      fs.mkdirSync(path.dirname(teamCapsFile(home)), { recursive: true })
      fs.writeFileSync(teamCapsFile(home), JSON.stringify(content))
      clearTeamCache()
      const errors: string[] = []
      const settings = await new TeamCaps({ homeDir: home, onErrors: e => errors.push(...e) }).planExecution(teamId)
      expect([id, 'updateMergeTrailers' in settings, settings.updateMergeTrailers]).toEqual([id, expected !== undefined, expected])
      expect([id, errors.some(e => e.includes('updateMergeTrailers must be a list of at most 8'))]).toEqual([id, logged])
    }
  })
})
